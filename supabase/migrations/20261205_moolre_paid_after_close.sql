-- A Moolre payment that lands on the customer's own closed unpaid order (5 Dec 2026, YG-E5C0CD231D: the customer was
-- still on Moolre's page when they ordered the same number again; our check asked Moolre, "not paid yet", so the first
-- order was closed; 80 seconds later they finished paying it, and nothing was sent). Same rule as Paystack
-- (reopenCancelledUnpaidOrder in _shared/paymentSettlement.ts): nothing was bought, so the paid order is reopened and
-- delivered; a newer UNPAID order for the same number gives way (closed as cancelled_duplicate_unpaid); a newer PAID or
-- sent one means a person must look, and nothing is sent. Only for orders closed as cancelled_by_customer_unpaid: an
-- order we closed as a duplicate, or an admin cancelled, is never reopened by a late payment.

create or replace function phase1.moolre_settle(p_reference text, p_amount numeric, p_value numeric, p_txid text, p_source text default 'webhook')
returns jsonb language plpgsql security definer set search_path to '' as $function$
declare
  i phase1.payment_intents%rowtype; o phase1.orders%rowtype; x phase1.orders%rowtype;
  v_expected numeric; v_meta jsonb; v_now timestamptz := now();
  v_supplier uuid; v_code text; v_cost numeric; v_sender text; v_blocker text;
begin
  select * into i from phase1.payment_intents where provider = 'moolre' and provider_reference = p_reference for update;
  if i.id is null then
    if p_reference like 'SVPAY-%' then return phase1.moolre_settle_service(p_reference, p_amount, p_value, p_txid, p_source); end if;
    return jsonb_build_object('status', 'no_intent');
  end if;
  if i.status = 'succeeded' then return jsonb_build_object('status', 'already_settled', 'purpose', i.purpose); end if;

  v_expected := coalesce((i.metadata->>'chargedAmount')::numeric, i.amount);
  if p_amount is null or i.currency <> 'GHS' or abs(round(p_amount * 100) - round(v_expected * 100)) > 2 then
    perform phase1.admin_alert('moolre:amount:' || p_reference, 'Moolre payment does not match',
      'Moolre says ' || coalesce(p_amount::text, '?') || ' was paid for ' || p_reference || ', expected ' || v_expected::text || '. Nothing was credited.', '/admin/finance');
    return jsonb_build_object('status', 'error', 'error', 'amount_mismatch');
  end if;
  if i.status::text in ('cancelled', 'failed', 'refunded') then
    perform phase1.admin_alert('moolre:closed:' || p_reference, 'Moolre payment for a closed payment',
      p_reference || ' was paid at Moolre but our record is ' || i.status::text || '. Nothing was credited: check it by hand.', '/admin/finance');
    return jsonb_build_object('status', 'error', 'error', 'closed_payment');
  end if;
  v_meta := coalesce(i.metadata, '{}'::jsonb) || jsonb_build_object('transactionId', p_txid, 'settledVia', p_source, 'moolreValue', p_value);

  if i.purpose = 'wallet_deposit' then
    perform phase1.credit_wallet_deposit(i.id, p_reference);
    update phase1.payment_intents set metadata = v_meta, updated_at = v_now where id = i.id;
    perform phase1.moolre_book_fee(p_reference, p_amount, p_value);
    return jsonb_build_object('status', 'settled', 'purpose', i.purpose);
  end if;

  if i.purpose = 'agent_subscription' then
    update phase1.payment_intents set status = 'succeeded', verified_at = v_now, metadata = v_meta, updated_at = v_now where id = i.id;
    perform phase1.agent_activate_subscription(i.id);
    perform phase1.moolre_book_fee(p_reference, p_amount, p_value);
    return jsonb_build_object('status', 'settled', 'purpose', i.purpose);
  end if;

  -- A sub-agent's fee to their parent (network-pay). If it cannot be applied, the money is kept as paid and the admins
  -- are told (Admin -> Agents can apply it again with admin_network_fee_reapply).
  if i.purpose = 'network_fee' then
    update phase1.payment_intents set status = 'succeeded', verified_at = v_now, metadata = v_meta, updated_at = v_now where id = i.id;
    begin
      perform phase1.network_fee_paid(i.id);
    exception when others then
      perform phase1.admin_alert('moolre:netfee:' || p_reference, 'Sub-agent fee paid (Moolre) but not applied',
        p_reference || ' was paid through Moolre but could not be applied: ' || left(sqlerrm, 150) || '. Apply it again from Admin -> Agents.', '/admin/agents');
    end;
    perform phase1.moolre_book_fee(p_reference, p_amount, p_value);
    return jsonb_build_object('status', 'settled', 'purpose', i.purpose);
  end if;

  -- An agent's domain (domain-purchase).
  if i.purpose = 'domain_purchase' then
    update phase1.payment_intents set status = 'succeeded', verified_at = v_now, metadata = v_meta, updated_at = v_now where id = i.id;
    perform phase1.moolre_book_fee(p_reference, p_amount, p_value);
    return phase1.moolre_domain_paid(i.id);
  end if;

  if i.purpose = 'guest_data_purchase' and i.order_id is not null then
    select * into o from phase1.orders where id = i.order_id for update;
    update phase1.payment_intents set status = 'succeeded', verified_at = v_now, metadata = v_meta, updated_at = v_now where id = i.id;
    if o.payment_status = 'succeeded' or o.paid_at is not null then
      update phase1.payment_intents set metadata = v_meta || jsonb_build_object('needsReview', 'order_already_paid') where id = i.id;
      insert into phase1.order_events (order_id, event_type, from_status, to_status, message, metadata)
      values (o.id, 'payment.duplicate', o.status::text, o.status::text, 'A second payment came in through Moolre for an order already paid. Nothing more was sent: refund or credit the customer by hand.', jsonb_build_object('provider', 'moolre', 'reference', p_reference, 'amount', p_amount));
      perform phase1.admin_alert('moolre:dup:' || p_reference, 'Paid twice (Moolre)', o.order_reference || ' was already paid; a Moolre payment of ' || p_amount::text || ' also came in. Nothing more was sent.', '/admin/orders');
      return jsonb_build_object('status', 'needs_review', 'error', 'order_already_paid');
    end if;

    -- The customer's own unpaid order, closed before Moolre's payment landed: reopen it to deliver (see the top).
    if o.status::text = 'cancelled' and o.closed_reason = 'cancelled_by_customer_unpaid' and o.paid_at is null
       and coalesce(o.payment_status::text, '') <> 'refunded' and o.supplier_purchase_id is null
       and o.supplier_order_reference is null and o.wallet_ledger_entry_id is null then
      for x in select * from phase1.orders where recipient_phone_normalized = o.recipient_phone_normalized and is_open and id <> o.id
               order by id for update loop
        if not (x.status::text = 'awaiting_payment' and x.paid_at is null and x.supplier_purchase_id is null
                and x.supplier_order_reference is null and x.wallet_ledger_entry_id is null
                and coalesce(x.payment_status::text, '') <> 'succeeded') then
          v_blocker := x.order_reference; exit;
        end if;
      end loop;
      if v_blocker is null then
        for x in select * from phase1.orders where recipient_phone_normalized = o.recipient_phone_normalized and is_open and id <> o.id loop
          update phase1.orders set status = 'cancelled', payment_status = 'abandoned', is_open = false, closed_at = v_now,
            closed_reason = 'cancelled_duplicate_unpaid', updated_at = v_now where id = x.id;
          insert into phase1.order_events (order_id, event_type, from_status, to_status, message, metadata)
          values (x.id, 'order.cancelled_duplicate', x.status::text, 'cancelled',
            'Unpaid duplicate: the earlier order for this number (' || o.order_reference || ') was paid through Moolre and reopened. No money moved.',
            jsonb_build_object('paidOrder', o.order_reference, 'reference', p_reference));
        end loop;
        update phase1.orders set status = 'awaiting_payment', is_open = true, closed_at = null, closed_reason = null, failure_reason = null, updated_at = v_now
        where id = o.id;
        insert into phase1.order_events (order_id, event_type, from_status, to_status, message, metadata)
        values (o.id, 'order.reopened', 'cancelled', 'awaiting_payment', 'Moolre confirmed the payment after the unpaid order was closed; reopened to deliver.',
          jsonb_build_object('provider', 'moolre', 'reference', p_reference, 'closedReason', o.closed_reason));
        select * into o from phase1.orders where id = o.id;
      end if;
    end if;

    if o.status::text in ('cancelled', 'refunded', 'failed') then
      update phase1.payment_intents set metadata = v_meta || jsonb_build_object('needsReview', 'order_closed') where id = i.id;
      insert into phase1.order_events (order_id, event_type, from_status, to_status, message, metadata)
      values (o.id, 'payment.after_close', o.status::text, o.status::text,
        'Paid through Moolre after the order was closed. Nothing was sent: deliver or refund by hand.'
          || case when v_blocker is not null then ' Another order for this number (' || v_blocker || ') is already paid or on its way.' else '' end,
        jsonb_build_object('provider', 'moolre', 'reference', p_reference, 'amount', p_amount, 'otherOrder', v_blocker));
      perform phase1.admin_alert('moolre:closed:' || p_reference, 'Paid after the order closed (Moolre)',
        o.order_reference || ' was ' || o.status::text || ' when ' || p_amount::text || ' came in through Moolre. Nothing was sent.'
          || case when v_blocker is not null then ' ' || v_blocker || ' for the same number is already paid: refund one.' else '' end, '/admin/orders');
      return jsonb_build_object('status', 'needs_review', 'error', 'order_closed');
    end if;

    update phase1.orders set payment_status = 'succeeded', status = case when status = 'awaiting_payment' then 'paid' else status end,
      paid_by_user_id = i.user_id, paid_at = v_now, payment_provider = 'moolre', updated_at = v_now
    where id = o.id;
    insert into phase1.order_events (order_id, event_type, from_status, to_status, message, metadata)
    values (o.id, 'payment.succeeded', o.status::text, 'paid', 'Moolre confirmed data purchase payment' || case when p_source = 'reconcile' then ' (reconciled)' else '' end,
      jsonb_build_object('provider', 'moolre', 'reference', p_reference, 'amount', p_amount, 'paidByUserId', i.user_id));

    if o.supplier_purchase_id is null and o.supplier_order_reference is null then
      -- The same rule as every other send (fulfillment.ts): the bundle's pinned supplier, else the network's
      -- "Delivered by" supplier. Never the supplier written on the order when it was created: that is a stale
      -- default (5 Dec 2026: MTN orders carried DataBundlesHub while MTN was set to DataSika).
      select s.id, s.code, coalesce(m.supplier_price, p.cost_price) into v_supplier, v_code, v_cost
      from phase1.data_products p join phase1.networks n on n.id = p.network_id
      join phase1.suppliers s on s.id = coalesce(p.forced_supplier_id, n.preferred_supplier_id)
      left join phase1.supplier_product_mappings m on m.product_id = p.id and m.supplier_id = s.id and m.is_active
      where p.id = o.product_id order by m.id limit 1;
      v_sender := phase1.supplier_sender(v_code);
      if v_supplier is not null and v_sender is not null then
        update phase1.orders set status = 'processing', supplier_id = v_supplier, cost_amount = coalesce(v_cost, cost_amount),
          supplier_idempotency_key = coalesce(supplier_idempotency_key, gen_random_uuid()::text), supplier_retry_after = v_now, updated_at = v_now
        where id = o.id;
        perform phase1.api_wake_sender(v_supplier, v_sender);
        return jsonb_build_object('status', 'settled', 'purpose', i.purpose, 'queued', v_code);
      end if;
      perform phase1.admin_alert('moolre:nosender:' || p_reference, 'Paid order needs sending (Moolre)', o.order_reference || ' is paid but its supplier has no automatic sender. Send it from Orders.', '/admin/orders');
    end if;
    return jsonb_build_object('status', 'settled', 'purpose', i.purpose, 'queued', null);
  end if;

  update phase1.payment_intents set status = 'succeeded', verified_at = v_now, metadata = v_meta, updated_at = v_now where id = i.id;
  return jsonb_build_object('status', 'settled_unhandled_purpose', 'purpose', i.purpose);
end $function$;
revoke all on function phase1.moolre_settle(text, numeric, numeric, text, text) from public, anon, authenticated;

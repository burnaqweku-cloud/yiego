-- Moolre: the customer pays only our price + 4% (6 Dec 2026, owner: "when they select 4.1 for 1GB they should still be
-- able to pay along with just 4 percent like they used to pay with Paystack ... the loss will be on our side").
-- Moolre adds its fee on its own page (1%, min GH₵0.50, max GH₵10, + network fee up to 1%, on the link amount), so every
-- Moolre link now asks for less: phase1.moolre_ask(total) = the largest amount whose total after Moolre's fees is not
-- above our price (GH₵4.26 → 3.72; 9.36 → 8.77; 21.84 → 21.13). The same rule is moolreAsk in
-- supabase/functions/_shared/moolreCore.ts (tested with the same table in src/lib/moolre.test.ts). Settlement accepts
-- the asked amount (or the full amount, for links made before), the order still shows what the customer paid us, and
-- the difference (price − what Moolre credited) is booked to moolre_fees and shown as "Moolre charges".

create or replace function phase1.moolre_customer_pesewas(p_ask bigint)
returns bigint language sql immutable set search_path to '' as $$
  select p_ask + least(1000, greatest(50, round(p_ask / 100.0)::bigint)) + round(p_ask / 100.0)::bigint
$$;

create or replace function phase1.moolre_ask(p_total numeric)
returns numeric language plpgsql immutable set search_path to '' as $$
declare t bigint; x bigint;
begin
  if p_total is null then return null; end if;
  t := round(p_total * 100)::bigint;
  if t <= 0 then return p_total; end if;
  x := floor((t - 50) / 1.01);
  if x > 5000 then x := floor(t / 1.02); end if;
  if x > 100000 then x := floor((t - 1000) / 1.01); end if;
  x := greatest(0, x);
  while phase1.moolre_customer_pesewas(x + 1) <= t loop x := x + 1; end loop;
  while x > 0 and phase1.moolre_customer_pesewas(x) > t loop x := x - 1; end loop;
  if x < 10 then return round(t / 100.0, 2); end if;
  return round(x / 100.0, 2);
end $$;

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
  -- Since 6 Dec 2026 the link asks Moolre for less (phase1.moolre_ask) so the customer pays only our price after Moolre
  -- adds its fee; Moolre then reports the asked amount. Links made before asked the full amount: both are right.
  if p_amount is null or i.currency <> 'GHS'
     or (abs(round(p_amount * 100) - round(v_expected * 100)) > 2 and abs(round(p_amount * 100) - round(phase1.moolre_ask(v_expected) * 100)) > 2) then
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
    perform phase1.moolre_book_fee(p_reference, v_expected, p_value);
    return jsonb_build_object('status', 'settled', 'purpose', i.purpose);
  end if;

  if i.purpose = 'agent_subscription' then
    update phase1.payment_intents set status = 'succeeded', verified_at = v_now, metadata = v_meta, updated_at = v_now where id = i.id;
    perform phase1.agent_activate_subscription(i.id);
    perform phase1.moolre_book_fee(p_reference, v_expected, p_value);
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
    perform phase1.moolre_book_fee(p_reference, v_expected, p_value);
    return jsonb_build_object('status', 'settled', 'purpose', i.purpose);
  end if;

  -- An agent's domain (domain-purchase).
  if i.purpose = 'domain_purchase' then
    update phase1.payment_intents set status = 'succeeded', verified_at = v_now, metadata = v_meta, updated_at = v_now where id = i.id;
    perform phase1.moolre_book_fee(p_reference, v_expected, p_value);
    return phase1.moolre_domain_paid(i.id);
  end if;

  if i.purpose = 'guest_data_purchase' and i.order_id is not null then
    select * into o from phase1.orders where id = i.order_id for update;
    update phase1.payment_intents set status = 'succeeded', verified_at = v_now, metadata = v_meta, updated_at = v_now where id = i.id;
    if o.payment_status = 'succeeded' or o.paid_at is not null then
      update phase1.payment_intents set metadata = v_meta || jsonb_build_object('needsReview', 'order_already_paid') where id = i.id;
      insert into phase1.order_events (order_id, event_type, from_status, to_status, message, metadata)
      values (o.id, 'payment.duplicate', o.status::text, o.status::text, 'A second payment came in through Moolre for an order already paid. Nothing more was sent: refund or credit the customer by hand.', jsonb_build_object('provider', 'moolre', 'reference', p_reference, 'amount', v_expected, 'moolreAmount', p_amount));
      perform phase1.admin_alert('moolre:dup:' || p_reference, 'Paid twice (Moolre)', o.order_reference || ' was already paid; a Moolre payment of ' || v_expected::text || ' also came in. Nothing more was sent.', '/admin/orders');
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
        jsonb_build_object('provider', 'moolre', 'reference', p_reference, 'amount', v_expected, 'moolreAmount', p_amount, 'otherOrder', v_blocker));
      perform phase1.admin_alert('moolre:closed:' || p_reference, 'Paid after the order closed (Moolre)',
        o.order_reference || ' was ' || o.status::text || ' when ' || v_expected::text || ' came in through Moolre. Nothing was sent.'
          || case when v_blocker is not null then ' ' || v_blocker || ' for the same number is already paid: refund one.' else '' end, '/admin/orders');
      return jsonb_build_object('status', 'needs_review', 'error', 'order_closed');
    end if;

    update phase1.orders set payment_status = 'succeeded', status = case when status = 'awaiting_payment' then 'paid' else status end,
      paid_by_user_id = i.user_id, paid_at = v_now, payment_provider = 'moolre', updated_at = v_now
    where id = o.id;
    insert into phase1.order_events (order_id, event_type, from_status, to_status, message, metadata)
    values (o.id, 'payment.succeeded', o.status::text, 'paid', 'Moolre confirmed data purchase payment' || case when p_source = 'reconcile' then ' (reconciled)' else '' end,
      jsonb_build_object('provider', 'moolre', 'reference', p_reference, 'amount', v_expected, 'moolreAmount', p_amount, 'paidByUserId', i.user_id));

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

-- Checkers / AFA: Moolre reports the asked amount; it counts as the full price.
create or replace function phase1.moolre_settle_service(p_reference text, p_amount numeric, p_value numeric, p_txid text, p_source text)
returns jsonb language plpgsql security definer set search_path to '' as $function$
declare o phase1.service_orders%rowtype; v_result text; v_total numeric; v_paid numeric;
begin
  select * into o from phase1.service_orders where pay_reference = p_reference for update;
  if o.id is null then return jsonb_build_object('status', 'no_intent'); end if;
  if o.payment_method <> 'moolre' then
    perform phase1.admin_alert('moolre:svmethod:' || p_reference, 'Moolre payment for a checker/AFA order',
      o.reference || ' was paid through Moolre (' || coalesce(p_amount::text, '?') || ') but was set up for ' || o.payment_method || '. Nothing was sent: check it by hand.', '/admin/services');
    return jsonb_build_object('status', 'error', 'error', 'wrong_method');
  end if;
  v_total := coalesce(o.amount, 0) + coalesce(o.fee_amount, 0);
  v_paid := case when p_amount is not null and abs(round(p_amount * 100) - round(phase1.moolre_ask(v_total) * 100)) <= 2 then v_total else p_amount end;
  v_result := phase1.service_payment_received(p_reference, v_paid);
  if v_result in ('underpaid', 'not_ours', 'missing') then
    perform phase1.admin_alert('moolre:sv:' || p_reference, 'Moolre payment does not match',
      'Moolre says ' || coalesce(p_amount::text, '?') || ' was paid for ' || o.reference || ' (' || v_result || '). Nothing was sent.', '/admin/services');
    return jsonb_build_object('status', 'error', 'error', v_result);
  end if;
  perform phase1.moolre_book_fee(o.reference, v_paid, p_value);
  return jsonb_build_object('status', 'settled', 'purpose', 'service_purchase', 'result', v_result, 'source', p_source, 'transactionId', p_txid);
end $function$;
revoke all on function phase1.moolre_settle_service(text, numeric, numeric, text, text) from public, anon, authenticated;

-- Orders profit: before Moolre's transaction list has the payment, its charge is the price − the callback's value.
create or replace function phase1.admin_orders_profit(p_from timestamptz default null, p_to timestamptz default null, p_source text default 'all')
returns jsonb language plpgsql stable security definer set search_path to 'phase1', 'public' as $function$
declare v jsonb;
begin
  if not phase1.caller_is_admin() then raise exception 'admin_required'; end if;
  with d as (
    select o.amount, o.cost_amount, coalesce(o.agent_margin, 0) as agent_cut, coalesce(o.parent_margin, 0) as parent_cut,
           pay.via, coalesce(pay.charged - o.amount, 0) as checkout_fee, pay.gateway_fee,
           coalesce((select sum(pe.amount) from phase1.partner_earnings pe where pe.order_id = o.id and pe.status::text <> 'void'), 0) as partner_cut
    from phase1.orders o
    left join lateral (
      select pi.provider::text as via, pi.amount as charged,
             case when pi.provider::text = 'moolre' then
               coalesce(
                 (select greatest(pi.amount - mi.value, 0) from phase1.moolre_inflows mi
                   where mi.externalref = pi.provider_reference and mi.value is not null order by mi.created_at limit 1),
                 (select greatest(pi.amount - nullif(e.payload->'data'->>'value', '')::numeric, 0)
                    from phase1.payment_events e
                   where e.provider::text = 'moolre' and e.provider_reference = pi.provider_reference and e.event_type = 'payment.succeeded' limit 1))
             else
               (select case when e.provider::text = 'paystack' then nullif(e.payload->'data'->>'fees', '')::numeric / 100
                            else nullif(e.payload->'data'->>'fee', '')::numeric end
                  from phase1.payment_events e
                 where e.provider::text = pi.provider::text and e.provider_reference = pi.provider_reference
                   and e.event_type = 'charge.success' limit 1)
             end as gateway_fee
      from phase1.payment_intents pi
      where pi.order_id = o.id and pi.status::text = 'succeeded' order by pi.verified_at desc nulls last limit 1) pay on true
    where o.status = 'delivered' and o.paid_at is not null
      and (p_from is null or o.paid_at >= p_from) and (p_to is null or o.paid_at < p_to)
      and (coalesce(p_source, 'all') = 'all' or (p_source = 'agents') = (o.agent_id is not null))
  )
  select jsonb_build_object(
    'delivered', count(*),
    'sales', round(coalesce(sum(amount), 0), 2),
    'supplier_cost', round(coalesce(sum(coalesce(cost_amount, 0)), 0), 2),
    'agent_earnings', round(coalesce(sum(agent_cut), 0), 2),
    'parent_share', round(coalesce(sum(parent_cut), 0), 2),
    'partner_commission', round(coalesce(sum(partner_cut), 0), 2),
    'checkout_fees', round(coalesce(sum(checkout_fee), 0), 2),
    'paystack_charges', round(coalesce(sum(gateway_fee) filter (where via = 'paystack'), 0), 2),
    'kora_charges', round(coalesce(sum(gateway_fee) filter (where via = 'kora'), 0), 2),
    'moolre_charges', round(coalesce(sum(gateway_fee) filter (where via = 'moolre'), 0), 2),
    'other_charges', round(coalesce(sum(gateway_fee) filter (where via not in ('paystack', 'kora')), 0), 2),
    'no_cost_recorded', count(*) filter (where cost_amount is null),
    'no_charge_recorded', count(*) filter (where via is not null and gateway_fee is null),
    'profit', round(coalesce(sum(amount - coalesce(cost_amount, 0) - agent_cut - parent_cut - partner_cut + checkout_fee - coalesce(gateway_fee, 0)), 0), 2)
  ) into v from d;
  return v;
end $function$;

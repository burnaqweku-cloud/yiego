-- Moolre takes checker and AFA payments too, and sub-agent fees (network-pay) and domains (domain-purchase) (DY Services, service-pay), the same way Paystack does: when the Moolre switch
-- is on for the buyer, service-pay opens a Moolre link for the order's SVPAY- reference and marks the order 'moolre'.
-- The callback (moolre-webhook) or service-pay's own check asks Moolre, then moolre_settle settles it once.
-- Finance: a service order paid through Moolre is money on our Moolre wallet (moolre_held). Moolre's charge (amount paid
-- less what reached the wallet) goes to moolre_fees, for services, top-ups and agent plans alike.

alter table phase1.service_orders drop constraint if exists service_orders_payment_method_check;
alter table phase1.service_orders add constraint service_orders_payment_method_check check (payment_method in ('wallet', 'paystack', 'moolre'));

create or replace function phase1.service_paid(p_order uuid)
returns text language plpgsql security definer set search_path to 'phase1', 'public' as $function$
declare o phase1.service_orders;
begin
  select * into o from phase1.service_orders where id = p_order for update;
  if o.id is null then return 'missing'; end if;
  if o.paid_at is null then
    if o.status not in ('awaiting_payment','expired','cancelled') then return o.status; end if;
    update phase1.service_orders set paid_at = now(), updated_at = now() where id = o.id;
    perform phase1.finance_post('service_paid', o.reference, now(), o.amount + o.fee_amount,
      jsonb_build_array(jsonb_build_object('account', case o.payment_method when 'wallet' then 'customer_wallets' when 'moolre' then 'moolre_held' else 'paystack_transit' end, 'amount', o.amount + o.fee_amount),
                        jsonb_build_object('account','services_owed','amount', -o.amount), jsonb_build_object('account','fee_income','amount', -o.fee_amount)),
      'auto', null, null, jsonb_build_object('order', o.id, 'via', o.payment_method));
  end if;
  return phase1.service_fulfil(o.id);
end $function$;

-- An agent plan paid through Moolre (agent-subscribe v21) sits on our Moolre wallet (applied live 5 Dec 2026, before this file).
CREATE OR REPLACE FUNCTION phase1.agent_activate_subscription(p_intent_id uuid)
 RETURNS jsonb
 LANGUAGE plpgsql
 SECURITY DEFINER
 SET search_path TO 'phase1', 'public'
AS $function$
declare i record; v_agent uuid; v_promo uuid; v_until date; v_base numeric; v_fee numeric; v_months int; v_status text; v_cash text;
begin
  select * into i from phase1.payment_intents where id=p_intent_id and purpose='agent_subscription' and status='succeeded';
  if i.id is null then return jsonb_build_object('skipped','intent_not_succeeded'); end if;
  v_agent := (i.metadata->>'agent_id')::uuid; v_promo := nullif(i.metadata->>'promo_id','')::uuid;
  v_months := greatest(coalesce((i.metadata->>'months')::int, 1), 1);
  v_base := coalesce((i.metadata->>'baseAmount')::numeric, i.amount); v_fee := coalesce((i.metadata->>'feeAmount')::numeric, 0);
  if exists (select 1 from phase1.finance_entries where kind='agent_subscription' and reference=i.provider_reference) then return jsonb_build_object('skipped','already_applied'); end if;
  select status::text into v_status from phase1.agents where id=v_agent;
  update phase1.agents set
    paid_until = (case when v_status='active' then greatest(coalesce(paid_until, current_date), current_date) else current_date end + (v_months || ' months')::interval)::date,
    status = case when status in ('awaiting_payment','paused','lapsed') then 'active' else status end,
    updated_at=now()
  where id=v_agent returning paid_until into v_until;
  if v_promo is not null then update phase1.agent_promos set uses = uses + 1 where id=v_promo; end if;
  -- Where the money comes from: a gateway payment sits in Paystack transit; a wallet payment releases customer-wallet
  -- liability; an earnings payment releases what we owed the agent.
  v_cash := case i.provider::text when 'wallet' then 'customer_wallets' when 'earnings' then 'owed_to_agents' when 'moolre' then 'moolre_held' else 'paystack_transit' end;
  perform phase1.finance_post('agent_subscription', i.provider_reference, coalesce(i.verified_at, now()), i.amount,
    jsonb_build_array(jsonb_build_object('account', v_cash, 'amount', i.amount), jsonb_build_object('account','agent_subscriptions','amount', -v_base), jsonb_build_object('account','fee_income','amount', -v_fee)),
    'auto', null, (case when v_months=1 then 'Agent monthly subscription' else 'Agent ' || v_months || '-month subscription' end) || case i.provider::text when 'wallet' then ' (paid from wallet)' when 'earnings' then ' (paid from earnings)' else '' end,
    jsonb_build_object('agent_id', v_agent, 'promo_id', v_promo, 'base', v_base, 'fee', v_fee, 'months', v_months, 'via', i.provider::text), null);
  return jsonb_build_object('agent_id', v_agent, 'paid_until', v_until, 'months', v_months);
end $function$;

-- Moolre's charge on one payment, booked once per reference (nothing when Moolre does not say what reached the wallet).
create or replace function phase1.moolre_book_fee(p_reference text, p_amount numeric, p_value numeric)
returns void language plpgsql security definer set search_path to '' as $fn$
begin
  if p_value is null or p_amount is null or round(p_amount - p_value, 2) <= 0 then return; end if;
  perform phase1.finance_post('gateway_fee', p_reference, now(), round(p_amount - p_value, 2),
    jsonb_build_array(jsonb_build_object('account','moolre_fees','amount', round(p_amount - p_value, 2)), jsonb_build_object('account','moolre_held','amount', -round(p_amount - p_value, 2))),
    'auto', null, null, jsonb_build_object('gateway','moolre'));
end $fn$;
revoke all on function phase1.moolre_book_fee(text, numeric, numeric) from public, anon, authenticated;

-- A checker/AFA order paid through Moolre (SVPAY- reference, no payment intent).
create or replace function phase1.moolre_settle_service(p_reference text, p_amount numeric, p_value numeric, p_txid text, p_source text)
returns jsonb language plpgsql security definer set search_path to '' as $fn$
declare o phase1.service_orders%rowtype; v_result text;
begin
  select * into o from phase1.service_orders where pay_reference = p_reference for update;
  if o.id is null then return jsonb_build_object('status', 'no_intent'); end if;
  if o.payment_method <> 'moolre' then
    perform phase1.admin_alert('moolre:svmethod:' || p_reference, 'Moolre payment for a checker/AFA order',
      o.reference || ' was paid through Moolre (' || coalesce(p_amount::text, '?') || ') but was set up for ' || o.payment_method || '. Nothing was sent: check it by hand.', '/admin/services');
    return jsonb_build_object('status', 'error', 'error', 'wrong_method');
  end if;
  v_result := phase1.service_payment_received(p_reference, p_amount);
  if v_result in ('underpaid', 'not_ours', 'missing') then
    perform phase1.admin_alert('moolre:sv:' || p_reference, 'Moolre payment does not match',
      'Moolre says ' || coalesce(p_amount::text, '?') || ' was paid for ' || o.reference || ' (' || v_result || '). Nothing was sent.', '/admin/services');
    return jsonb_build_object('status', 'error', 'error', v_result);
  end if;
  perform phase1.moolre_book_fee(o.reference, p_amount, p_value);
  return jsonb_build_object('status', 'settled', 'purpose', 'service_purchase', 'result', v_result, 'source', p_source, 'transactionId', p_txid);
end $fn$;
revoke all on function phase1.moolre_settle_service(text, numeric, numeric, text, text) from public, anon, authenticated;
grant execute on function phase1.moolre_settle_service(text, numeric, numeric, text, text) to service_role;

-- A sub-agent fee paid through Moolre sits on our Moolre wallet, not at Paystack (otherwise unchanged).
create or replace function phase1.network_fee_paid(p_intent_id uuid)
 RETURNS jsonb
 LANGUAGE plpgsql
 SECURITY DEFINER
 SET search_path TO 'phase1', 'public'
AS $function$
declare i record; v_agent uuid; v_parent uuid; v_base numeric; v_fee numeric; v_months int; v_until date; v_status text; v_coupon uuid; v_sub_name text;
begin
  select * into i from phase1.payment_intents where id = p_intent_id and purpose = 'network_fee' and status = 'succeeded';
  if i.id is null then return jsonb_build_object('skipped','intent_not_succeeded'); end if;
  if exists (select 1 from phase1.finance_entries where kind = 'network_fee' and reference = i.provider_reference) then return jsonb_build_object('skipped','already_applied'); end if;
  v_agent := (i.metadata->>'agent_id')::uuid; v_months := greatest(coalesce((i.metadata->>'months')::int, 1), 1); v_coupon := nullif(i.metadata->>'coupon_id','')::uuid;
  v_base := coalesce((i.metadata->>'baseAmount')::numeric, i.amount); v_fee := coalesce((i.metadata->>'feeAmount')::numeric, 0);
  select parent_agent_id, status::text, store_name into v_parent, v_status, v_sub_name from phase1.agents where id = v_agent;
  if v_agent is null or v_sub_name is null then raise exception 'network_fee: sub-agent % not found', v_agent; end if;
  if v_parent is null then raise exception 'network_fee: agent % has no parent', v_agent; end if;
  update phase1.agents set paid_until = (case when v_status='active' then greatest(coalesce(paid_until, current_date), current_date) else current_date end + (v_months || ' months')::interval)::date,
    status = case when status in ('awaiting_payment','paused','lapsed') then 'active' else status end, updated_at = now() where id = v_agent returning paid_until into v_until;
  if v_coupon is not null then update phase1.network_coupons set uses = uses + 1 where id = v_coupon; end if;
  perform phase1.agent_ledger_post(v_parent, 'credit', 'sale', v_base, i.provider_reference, 'Agent fee from ' || v_sub_name);
  perform phase1.finance_post('network_fee', i.provider_reference, coalesce(i.verified_at, now()), i.amount,
    jsonb_build_array(jsonb_build_object('account', case i.provider::text when 'moolre' then 'moolre_held' else 'paystack_transit' end,'amount', i.amount), jsonb_build_object('account','owed_to_agents','amount', -v_base), jsonb_build_object('account','fee_income','amount', -v_fee)),
    'auto', null, 'Sub-agent fee, passed to parent agent', jsonb_build_object('agent_id', v_agent, 'parent_agent_id', v_parent, 'base', v_base, 'fee', v_fee, 'months', v_months, 'coupon_id', v_coupon, 'via', i.provider::text), null);
  perform net.http_post('https://nhxgebulvqhtiiotetoo.supabase.co/functions/v1/agent-notify',
    jsonb_build_object('kind','network_fee','intentId', i.id), '{}'::jsonb,
    jsonb_build_object('Content-Type','application/json','x-yiego-internal-secret',(select value from phase1.internal_secrets where key='cron')), 15000);
  return jsonb_build_object('agent_id', v_agent, 'paid_until', v_until);
end $function$;

-- A domain paid through Moolre: the same as the Paystack trigger (payment_events_domain_purchase), booked to moolre_held.
create or replace function phase1.moolre_domain_paid(p_intent uuid)
returns jsonb language plpgsql security definer set search_path to 'phase1', 'public' as $fn$
declare v_intent phase1.payment_intents%rowtype; v_order phase1.domain_orders%rowtype; v_store text;
begin
  select * into v_intent from phase1.payment_intents where id = p_intent;
  select * into v_order from phase1.domain_orders where intent_id = v_intent.id and status = 'pending_payment' for update;
  if v_order.id is null then
    perform phase1.admin_alert('moolre:domain:' || v_intent.provider_reference, 'Domain paid (Moolre), order not waiting',
      v_intent.provider_reference || ' was paid through Moolre but its domain order is not waiting for payment. Check it by hand.', '/admin/domains');
    return jsonb_build_object('status', 'needs_review', 'error', 'domain_order_not_open');
  end if;
  update phase1.domain_orders set status = 'paid', paid_at = now() where id = v_order.id;
  perform phase1.finance_post('domain_paid', 'domain:' || v_order.id::text || ':paid', now(), v_order.price,
    jsonb_build_array(jsonb_build_object('account','moolre_held','amount', v_intent.amount), jsonb_build_object('account','domains_pending','amount', -v_order.price), jsonb_build_object('account','fees_pending','amount', -(v_intent.amount - v_order.price))),
    'auto', null, 'Domain ' || v_order.domain || ' paid by agent', jsonb_build_object('domain_order_id', v_order.id, 'via', 'moolre'), null, null);
  begin
    perform net.http_post('https://nhxgebulvqhtiiotetoo.supabase.co/functions/v1/agent-notify', jsonb_build_object('kind','domain_paid','domainOrderId', v_order.id), '{}'::jsonb,
      jsonb_build_object('Content-Type','application/json','x-yiego-internal-secret',(select value from phase1.internal_secrets where key='cron')), 15000);
    select store_name into v_store from phase1.agents where id = v_order.agent_id;
    perform phase1.admin_alert('domain_paid:' || v_order.id, 'Domain paid: ' || v_order.domain, coalesce(v_store, 'An agent') || ' paid GH₵ ' || to_char(v_order.price, 'FM999990.00') || '. Connect it in Admin → Domains.', '/admin/domains');
  exception when others then null;
  end;
  return jsonb_build_object('status', 'settled', 'purpose', 'domain_purchase');
end $fn$;
revoke all on function phase1.moolre_domain_paid(uuid) from public, anon, authenticated;

create or replace function phase1.moolre_settle(p_reference text, p_amount numeric, p_value numeric, p_txid text, p_source text DEFAULT 'webhook'::text)
 RETURNS jsonb
 LANGUAGE plpgsql
 SECURITY DEFINER
 SET search_path TO ''
AS $function$
declare
  i phase1.payment_intents%rowtype; o phase1.orders%rowtype;
  v_expected numeric; v_meta jsonb; v_now timestamptz := now();
  v_supplier uuid; v_code text; v_cost numeric; v_sender text;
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
    if o.status::text in ('cancelled', 'refunded', 'failed') then
      update phase1.payment_intents set metadata = v_meta || jsonb_build_object('needsReview', 'order_closed') where id = i.id;
      insert into phase1.order_events (order_id, event_type, from_status, to_status, message, metadata)
      values (o.id, 'payment.after_close', o.status::text, o.status::text, 'Paid through Moolre after the order was closed. Nothing was sent: deliver or refund by hand.', jsonb_build_object('provider', 'moolre', 'reference', p_reference, 'amount', p_amount));
      perform phase1.admin_alert('moolre:closed:' || p_reference, 'Paid after the order closed (Moolre)', o.order_reference || ' was ' || o.status::text || ' when ' || p_amount::text || ' came in through Moolre. Nothing was sent.', '/admin/orders');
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

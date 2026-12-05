-- Moolre, step 2 (5 Dec 2026, owner: "Go"): Moolre takes real payments on the site, admin accounts first.
-- Payments start in edge function moolre-pay; Moolre's signed callback (moolre-webhook) is checked again with Moolre and
-- then settled here, in one transaction, by phase1.moolre_settle. A paid data order is queued for its supplier exactly
-- like an API order (status processing + supplier_retry_after) and that supplier's own resend loop sends it through
-- fulfillOrder, so every duplicate-send guard stays in one place.

-- Money paid through Moolre sits on our Moolre wallet until it is paid out.
insert into phase1.finance_accounts (code, name, kind, sort_order) values
  ('moolre_held', 'Moolre (balance)', 'asset', 12),
  ('moolre_fees', 'Moolre fees', 'expense', 53)
on conflict (code) do nothing;

-- Who pays through Moolre: off | master | admins | everyone. Set to master (the owner's account only) on 5 Dec 2026
-- after another admin account was seen buying; changed by SQL for now.
insert into phase1.site_settings (key, value, updated_at) values ('moolre', '{"mode": "master"}'::jsonb, now())
on conflict (key) do nothing;

create or replace function phase1.moolre_on_for(p_user uuid)
returns boolean language sql stable security definer set search_path to '' as $fn$
  select case coalesce((select s.value->>'mode' from phase1.site_settings s where s.key = 'moolre'), 'off')
    when 'everyone' then true
    when 'admins' then p_user is not null and exists (select 1 from phase1.admin_users a where a.user_id = p_user and a.is_active)
    when 'master' then p_user is not null and exists (select 1 from phase1.admin_users a where a.user_id = p_user and a.is_active and a.role = 'master')
    else false end
$fn$;
revoke all on function phase1.moolre_on_for(uuid) from public, anon, authenticated;
grant execute on function phase1.moolre_on_for(uuid) to service_role;

-- The site asks this before paying online: true = start the payment with moolre-pay instead of the usual function.
create or replace function phase1.my_moolre_checkout()
returns boolean language sql stable security definer set search_path to '' as $fn$
  -- Store customers and agents stay on the usual checkout: a store's customers must never meet our name, and agents'
  -- own buys belong to their store. moolre-pay hands any that still arrive to the usual function.
  select auth.uid() is not null and phase1.moolre_on_for(auth.uid())
    and not exists (select 1 from phase1.profiles p where p.id = auth.uid() and p.home_store_id is not null)
    and not exists (select 1 from phase1.agents a where a.user_id = auth.uid())
$fn$;
revoke all on function phase1.my_moolre_checkout() from public, anon;
grant execute on function phase1.my_moolre_checkout() to authenticated, service_role;

-- The edge function that re-sends queued orders for a supplier (each one claims the order before sending).
create or replace function phase1.supplier_sender(p_code text)
returns text language sql immutable set search_path to '' as $fn$
  select case p_code
    when 'databundleshub' then 'sync-dbh-order-status'
    when 'instantdatagh' then 'sync-instantdata-order-status'
    when 'datasika' then 'sync-datasika-order-status'
    when 'emmadataking' then 'sync-emmadataking-order-status'
  end
$fn$;

-- Settles one Moolre payment, after moolre-webhook (or moolre-pay's status check) has asked Moolre itself.
-- p_amount: what Moolre says was paid; p_value: what reached our wallet (amount less Moolre's fee).
-- Safe to call twice: the payment row is locked and a settled payment is never settled again.
create or replace function phase1.moolre_settle(p_reference text, p_amount numeric, p_value numeric, p_txid text, p_source text default 'webhook')
returns jsonb language plpgsql security definer set search_path to '' as $fn$
declare
  i phase1.payment_intents%rowtype; o phase1.orders%rowtype;
  v_expected numeric; v_meta jsonb; v_now timestamptz := now();
  v_supplier uuid; v_code text; v_cost numeric; v_sender text;
begin
  select * into i from phase1.payment_intents where provider = 'moolre' and provider_reference = p_reference for update;
  if i.id is null then return jsonb_build_object('status', 'no_intent'); end if;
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
    return jsonb_build_object('status', 'settled', 'purpose', i.purpose);
  end if;

  if i.purpose = 'agent_subscription' then
    update phase1.payment_intents set status = 'succeeded', verified_at = v_now, metadata = v_meta, updated_at = v_now where id = i.id;
    perform phase1.agent_activate_subscription(i.id);
    return jsonb_build_object('status', 'settled', 'purpose', i.purpose);
  end if;

  if i.purpose = 'guest_data_purchase' and i.order_id is not null then
    select * into o from phase1.orders where id = i.order_id for update;
    -- The payment is recorded first, so the finance trigger on the order already sees it was paid through Moolre.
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

    -- Queue it for its supplier (the product's pinned supplier, else the network's), as API orders are.
    if o.supplier_purchase_id is null and o.supplier_order_reference is null then
      select s.id, s.code, coalesce(m.supplier_price, p.cost_price) into v_supplier, v_code, v_cost
      from phase1.data_products p join phase1.networks n on n.id = p.network_id
      join phase1.suppliers s on s.id = coalesce(o.supplier_id, p.forced_supplier_id, n.preferred_supplier_id)
      left join phase1.supplier_product_mappings m on m.product_id = p.id and m.supplier_id = s.id and m.is_active
      where p.id = o.product_id order by m.id limit 1;
      v_sender := phase1.supplier_sender(v_code);
      if v_supplier is not null and v_sender is not null then
        update phase1.orders set status = 'processing', supplier_id = v_supplier, cost_amount = coalesce(cost_amount, v_cost),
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
end $fn$;
revoke all on function phase1.moolre_settle(text, numeric, numeric, text, text) from public, anon, authenticated;
grant execute on function phase1.moolre_settle(text, numeric, numeric, text, text) to service_role;

-- Finance: an order or top-up paid through Moolre is money on our Moolre wallet (moolre_held), with the same 4% checkout
-- fee as Paystack and Kora. Moolre's own charge (amount paid less what reached the wallet) is booked to moolre_fees.
create or replace function phase1.finance_post_deposit(p_intent_id uuid)
returns void language plpgsql security definer set search_path to 'phase1', 'public' as $fn$
declare pi record;
begin
  select * into pi from phase1.payment_intents where id=p_intent_id and purpose='wallet_deposit' and status='succeeded';
  if not found then return; end if;
  -- A top-up paid through Kora sits at Kora, through Moolre on our Moolre wallet, not at Paystack.
  perform phase1.finance_post('wallet_deposit', pi.provider_reference, coalesce(pi.verified_at, pi.updated_at), pi.amount,
    jsonb_build_array(jsonb_build_object('account', case pi.provider::text when 'kora' then 'kora_held' when 'moolre' then 'moolre_held' else 'paystack_transit' end,'amount', pi.amount),
                      jsonb_build_object('account','customer_wallets','amount', -pi.amount)),
    'auto', null, null, jsonb_build_object('user_id', pi.user_id, 'via', pi.provider));
end $fn$;

create or replace function phase1.finance_post_order(p_order_id uuid)
returns void language plpgsql security definer set search_path to 'phase1', 'public' as $fn$
declare o record; v_fee numeric; v_via text; v_float text; v_delivered_at timestamptz; v_refunded_at timestamptz; v_pending numeric; v_fee_postings jsonb := '[]'::jsonb; v_gw_fee numeric; v_held text;
begin
  select o1.*, s.code as supplier_code into o from phase1.orders o1 left join phase1.suppliers s on s.id=o1.supplier_id where o1.id=p_order_id;
  if not found or o.paid_at is null then return; end if;
  if exists (select 1 from phase1.payment_intents pi where pi.order_id=o.id and pi.provider='paystack' and pi.status='succeeded') then v_via := 'paystack';
  elsif exists (select 1 from phase1.payment_intents pi where pi.order_id=o.id and pi.provider='kora' and pi.status='succeeded') then v_via := 'kora';
  elsif exists (select 1 from phase1.payment_intents pi where pi.order_id=o.id and pi.provider='moolre' and pi.status='succeeded') then v_via := 'moolre';
  -- A Kora order is booked a moment before its payment is marked confirmed: no wallet debit + a Kora checkout = paid through Kora.
  elsif o.payment_provider = 'kora' and not exists (select 1 from phase1.wallet_ledger_entries w where w.order_id=o.id and w.type='purchase') then v_via := 'kora';
  elsif o.payment_provider = 'moolre' and not exists (select 1 from phase1.wallet_ledger_entries w where w.order_id=o.id and w.type='purchase') then v_via := 'moolre';
  else v_via := 'wallet'; end if;
  v_fee := case when v_via in ('paystack','kora','moolre') then round(o.amount * 0.04, 2) else 0 end;
  if v_via in ('paystack','kora','moolre') then
    v_held := case v_via when 'paystack' then 'paystack_transit' when 'kora' then 'kora_held' else 'moolre_held' end;
    perform phase1.finance_post('order_paid', o.order_reference, o.paid_at, o.amount + v_fee,
      jsonb_build_array(jsonb_build_object('account',v_held,'amount', o.amount + v_fee), jsonb_build_object('account','owed_deliveries','amount', -o.amount), jsonb_build_object('account','fees_pending','amount', -v_fee)),
      'auto', o.supplier_id, null, jsonb_build_object('via',v_via,'base',o.amount,'fee',v_fee));
    -- Kora takes its fee off the balance at once (Paystack's is booked when the payout settles).
    if v_via='kora' then
      select round((e.payload->'data'->>'fee')::numeric, 2) into v_gw_fee from phase1.payment_events e join phase1.payment_intents pi on pi.provider_reference=e.provider_reference
        where pi.order_id=o.id and pi.provider='kora' and e.provider='kora' and e.event_type='charge.success' limit 1;
      if coalesce(v_gw_fee,0) > 0 then
        perform phase1.finance_post('gateway_fee', o.order_reference, o.paid_at, v_gw_fee,
          jsonb_build_array(jsonb_build_object('account','kora_fees','amount', v_gw_fee), jsonb_build_object('account','kora_held','amount', -v_gw_fee)),
          'auto', o.supplier_id, null, jsonb_build_object('gateway','kora'));
      end if;
    end if;
    -- Moolre takes its charge before the money reaches the wallet: paid amount less the value it credited.
    if v_via='moolre' then
      select round(pi.amount - (pi.metadata->>'moolreValue')::numeric, 2) into v_gw_fee from phase1.payment_intents pi
        where pi.order_id=o.id and pi.provider='moolre' and pi.status='succeeded' and pi.metadata ? 'moolreValue'
        order by pi.verified_at desc nulls last limit 1;
      if coalesce(v_gw_fee,0) > 0 then
        perform phase1.finance_post('gateway_fee', o.order_reference, o.paid_at, v_gw_fee,
          jsonb_build_array(jsonb_build_object('account','moolre_fees','amount', v_gw_fee), jsonb_build_object('account','moolre_held','amount', -v_gw_fee)),
          'auto', o.supplier_id, null, jsonb_build_object('gateway','moolre'));
      end if;
    end if;
  else
    perform phase1.finance_post('order_paid', o.order_reference, o.paid_at, o.amount,
      jsonb_build_array(jsonb_build_object('account','customer_wallets','amount', o.amount), jsonb_build_object('account','owed_deliveries','amount', -o.amount)),
      'auto', o.supplier_id, null, jsonb_build_object('via','wallet','base',o.amount));
  end if;
  if o.status = 'delivered' then
    v_float := case when o.supplier_code is not null then 'float_'||o.supplier_code else null end;
    select max(created_at) into v_delivered_at from phase1.order_events where order_id=o.id and to_status='delivered';
    v_pending := phase1.order_fee_pending(o.order_reference);
    if v_pending > 0 then v_fee_postings := jsonb_build_array(jsonb_build_object('account','fees_pending','amount', v_pending), jsonb_build_object('account','fee_income','amount', -v_pending)); end if;
    perform phase1.finance_post('order_delivered', o.order_reference, coalesce(v_delivered_at, o.updated_at), o.amount,
      jsonb_build_array(jsonb_build_object('account','owed_deliveries','amount', o.amount), jsonb_build_object('account','revenue','amount', -o.amount))
      || case when v_float is not null and coalesce(o.cost_amount,0) > 0 then jsonb_build_array(jsonb_build_object('account','cost_of_bundles','amount', o.cost_amount), jsonb_build_object('account',v_float,'amount', -o.cost_amount)) else '[]'::jsonb end
      || v_fee_postings,
      'auto', o.supplier_id, case when v_float is null or coalesce(o.cost_amount,0)=0 then 'No supplier cost recorded on this order' end, jsonb_build_object('cost', o.cost_amount, 'supplier', o.supplier_code, 'fee_recognised', v_pending));
  elsif o.status = 'refunded' then
    select max(created_at) into v_refunded_at from phase1.order_events where order_id=o.id and to_status='refunded';
    perform phase1.finance_post('order_refunded', o.order_reference, coalesce(v_refunded_at, o.updated_at), o.amount,
      jsonb_build_array(jsonb_build_object('account','owed_deliveries','amount', o.amount), jsonb_build_object('account','refunds_due','amount', -o.amount)),
      'auto', o.supplier_id, null, jsonb_build_object('failure_reason', o.failure_reason));
  end if;
end $fn$;

-- Order profit: Moolre's charge is what was paid less what reached the wallet (its callback's amount and value).
CREATE OR REPLACE FUNCTION phase1.admin_orders_profit(p_from timestamp with time zone DEFAULT NULL::timestamp with time zone, p_to timestamp with time zone DEFAULT NULL::timestamp with time zone, p_source text DEFAULT 'all'::text)
 RETURNS jsonb
 LANGUAGE plpgsql
 STABLE SECURITY DEFINER
 SET search_path TO 'phase1', 'public'
AS $function$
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
             (select case when e.provider::text = 'paystack' then nullif(e.payload->'data'->>'fees', '')::numeric / 100
                          when e.provider::text = 'moolre' then greatest(nullif(e.payload->'data'->>'amount', '')::numeric - nullif(e.payload->'data'->>'value', '')::numeric, 0)
                          else nullif(e.payload->'data'->>'fee', '')::numeric end
                from phase1.payment_events e
               where e.provider::text = pi.provider::text and e.provider_reference = pi.provider_reference
                 and e.event_type = case when pi.provider::text = 'moolre' then 'payment.succeeded' else 'charge.success' end limit 1) as gateway_fee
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
    'other_charges', round(coalesce(sum(gateway_fee) filter (where via not in ('paystack', 'kora')), 0), 2),
    'no_cost_recorded', count(*) filter (where cost_amount is null),
    'no_charge_recorded', count(*) filter (where via is not null and gateway_fee is null),
    'profit', round(coalesce(sum(amount - coalesce(cost_amount, 0) - agent_cut - parent_cut - partner_cut + checkout_fee - coalesce(gateway_fee, 0)), 0), 2)
  ) into v from d;
  return v;
end $function$;

-- Payment guard watches Moolre too (alerts only; it never switches anything to or from Moolre).
create or replace function phase1.payment_guard_run()
returns jsonb language plpgsql security definer set search_path to 'phase1', 'public' as $fn$
declare p text; v_last timestamptz; v_attempts int; v_payers int; v_live text; v_switched boolean; v_title text; v_body text; a record; v_out jsonb := '[]'::jsonb;
begin
  select value->>'provider' into v_live from phase1.site_settings where key = 'payment_gateway';
  foreach p in array array['paystack','kora','moolre'] loop
    select max(coalesce(i.verified_at, i.updated_at)) into v_last from phase1.payment_intents i where i.provider::text = p and i.status = 'succeeded';
    select count(*), count(distinct coalesce(i.user_id::text, i.order_id::text, i.id::text)) into v_attempts, v_payers
      from phase1.payment_intents i
      where i.provider::text = p and i.status <> 'succeeded' and i.created_at > greatest(coalesce(v_last, 'epoch'), now() - interval '12 hours') and i.created_at < now() - interval '3 minutes';
    v_out := v_out || jsonb_build_object('provider', p, 'attempts', v_attempts, 'payers', v_payers, 'last_ok', v_last);
    if v_attempts < 10 or v_payers < 6 then continue; end if;
    if p = 'kora' and v_live <> 'kora' then continue; end if;
    v_switched := false;
    if p = 'kora' and v_live = 'kora' then
      update phase1.site_settings set value = jsonb_set(value, '{provider}', '"paystack"'), updated_at = now() where key = 'payment_gateway';
      v_switched := true; v_live := 'paystack';
    end if;
    v_title := case when v_switched then 'Kora is failing: switched to Paystack' else initcap(p) || ' payments are failing' end;
    v_body := v_attempts || ' payment attempts and none went through since ' || coalesce(to_char(v_last at time zone 'Africa/Accra', 'DD Mon HH24:MI'), 'a long time') || ' (Ghana time).'
      || case when v_switched then ' New payments now go through Paystack.' when p = v_live or p = 'paystack' or p = 'moolre' then ' Customers may be unable to pay. Check now.' else '' end;
    for a in select user_id from phase1.admin_users where is_active loop
      perform phase1.push_enqueue('alert', 'guard:' || p || ':' || to_char(now(), 'YYYYMMDDHH24') || ':' || a.user_id, v_title, v_body, '/admin/finance', null, null, a.user_id);
    end loop;
  end loop;
  insert into phase1.site_settings (key, value, updated_at) values ('payment_guard', jsonb_build_object('checked_at', now(), 'gateways', v_out), now())
  on conflict (key) do update set value = excluded.value, updated_at = now();
  return v_out;
end $fn$;

-- Switched on for customers by the owner, 5 Dec 2026 15:30 Lagos ("let's make it active for people").
update phase1.site_settings set value = '{"mode": "everyone"}'::jsonb, updated_at = now() where key = 'moolre';

-- Moolre's fee counted as money we lose (5 Dec 2026, owner: "let's just keep treating it that way"). Moolre's payment
-- callbacks say amount = value (nothing taken), but Moolre's transaction list shows a fee (1%, at least GH₵0.50) and a
-- network fee on every collection, and the balance has not gone down by them yet. Until Moolre says otherwise, profit
-- takes them off: Orders profit per order (the fee Moolre lists on that payment), and Finance as "fees still to come"
-- on top of the live balance (only what the balance has not already lost).

create table if not exists phase1.moolre_inflows (
  transactionid text primary key,
  externalref text,
  created_at timestamptz,
  amount numeric,
  value numeric,
  fee numeric,
  networkfee numeric,
  seen_at timestamptz not null default now()
);
create index if not exists moolre_inflows_externalref_idx on phase1.moolre_inflows (externalref);
alter table phase1.moolre_inflows enable row level security;
revoke all on phase1.moolre_inflows from public, anon, authenticated;

create or replace function phase1.moolre_num(p text)
returns numeric language sql immutable set search_path to '' as $$
  select case when p ~ '^-?[0-9]+(\.[0-9]+)?$' then p::numeric end
$$;

create or replace function phase1.moolre_watch_run()
returns jsonb language plpgsql security definer set search_path to '' as $fn$
declare
  -- Payouts before the watch started are known (the owner's GH₵200 to DataSika at 16:33 UTC): kept, never alerted.
  v_since constant timestamptz := '2026-12-05 18:00:00+00';
  r record; t jsonb; v_status int; v_content text; v jsonb; v_new int := 0; v_alerts int := 0; v_id bigint; v_account text;
  o record; m record; v_bal numeric; v_bal_at timestamptz; v_body text; v_ts timestamptz;
begin
  -- 1. Read the answers that have arrived (the balance first, so an alert can say what is left).
  perform phase1.moolre_balance_collect();
  for r in select id, request_id, requested_at from phase1.moolre_tx_reads where read_at is null order by id limit 5 loop
    select h.status_code, h.content into v_status, v_content from net._http_response h where h.id = r.request_id;
    if not found then
      if r.requested_at < now() - interval '5 minutes' then update phase1.moolre_tx_reads set read_at = now(), ok = false, note = 'no answer' where id = r.id; end if;
      continue;
    end if;
    begin v := v_content::jsonb; exception when others then v := null; end;
    if v_status = 200 and v->>'status' = '1' and jsonb_typeof(v->'data'->'transactions') = 'array' then
      for t in select * from jsonb_array_elements(v->'data'->'transactions') loop
        continue when coalesce(t->>'txstatus', '') <> '1' or coalesce(t->>'transactionid', '') = '';
        begin v_ts := nullif(t->>'created_at', '')::timestamptz; exception when others then v_ts := null; end;
        if t->>'txtype' = '2' then
          insert into phase1.moolre_outflows (transactionid, created_at, amount, value, payee, thirdpartyref, raw, quiet)
          values (t->>'transactionid', v_ts, phase1.moolre_num(t->>'amount'), phase1.moolre_num(t->>'value'),
            left(coalesce(t->>'payee', ''), 60), left(coalesce(t->>'thirdpartyref', ''), 60), t,
            coalesce(v_ts, now()) < v_since)
          on conflict (transactionid) do nothing;
          if found then v_new := v_new + 1; end if;
        elsif t->>'txtype' = '1' then
          -- Money in, with the fee Moolre lists on it (kept up to date if Moolre changes it).
          insert into phase1.moolre_inflows (transactionid, externalref, created_at, amount, value, fee, networkfee)
          values (t->>'transactionid', nullif(t->>'externalref', ''), v_ts, phase1.moolre_num(t->>'amount'), phase1.moolre_num(t->>'value'),
            phase1.moolre_num(t->>'fee'), phase1.moolre_num(t->>'networkfee'))
          on conflict (transactionid) do update set value = excluded.value, fee = excluded.fee, networkfee = excluded.networkfee
            where (phase1.moolre_inflows.value, phase1.moolre_inflows.fee, phase1.moolre_inflows.networkfee)
              is distinct from (excluded.value, excluded.fee, excluded.networkfee);
        end if;
      end loop;
      update phase1.moolre_tx_reads set read_at = now(), ok = true, seen = jsonb_array_length(v->'data'->'transactions') where id = r.id;
    else
      update phase1.moolre_tx_reads set read_at = now(), ok = false,
        note = left(coalesce(v->>'code', '') || ' ' || coalesce(v->>'message', 'http ' || coalesce(v_status::text, '?')), 200) where id = r.id;
    end if;
  end loop;

  -- 2. One phone notification per money-out, to the master account(s) only.
  for o in select * from phase1.moolre_outflows where alerted_at is null and not quiet order by created_at loop
    -- A balance asked for after the payout already has it taken off.
    select b.balance, b.read_at into v_bal, v_bal_at from phase1.moolre_balance_reads b
      where b.ok and b.requested_at >= coalesce(o.created_at, now()) order by b.read_at desc limit 1;
    v_body := 'GH₵' || to_char(coalesce(o.amount, 0), 'FM999999990.00') || ' sent to ' || coalesce(nullif(o.payee, ''), 'an unknown number')
      || ' at ' || lower(to_char(coalesce(o.created_at, now()) at time zone 'Africa/Lagos', 'FMHH12:MIam'))
      || case when o.value is not null and o.value <> o.amount then ' (GH₵' || to_char(o.value, 'FM999999990.00') || ' left the wallet, fee included)' else '' end
      || '.' || case when v_bal_at is not null then ' Moolre balance now GH₵' || to_char(v_bal, 'FM999999990.00') || '.' else '' end
      || ' Moolre ref ' || o.transactionid || '.';
    for m in select u.user_id from phase1.admin_users u where u.role = 'master' and u.is_active loop
      perform phase1.push_enqueue('alert', 'moolre_out:' || o.transactionid || ':' || m.user_id, 'Money left Moolre', v_body, '/admin/finance', null, null, m.user_id);
    end loop;
    update phase1.moolre_outflows set alerted_at = now() where transactionid = o.transactionid;
    v_alerts := v_alerts + 1;
  end loop;

  -- 3. Ask again (answers are read on the next run), and ask for the balance so the next alert can say it.
  v_account := phase1.moolre_credentials()->>'account';
  if v_account is not null and not exists (select 1 from phase1.moolre_tx_reads where requested_at > now() - interval '60 seconds') then
    v_id := net.http_post('https://api.moolre.com/open/account/status',
      jsonb_build_object('type', 2, 'accountnumber', v_account, 'status', 1, 'limit', 1000,
        'from', to_char((now() - interval '6 hours') at time zone 'UTC', 'YYYY-MM-DD"T"HH24:MI:SS"Z"')), '{}'::jsonb,
      jsonb_build_object('Content-Type', 'application/json',
        'X-API-USER', (select decrypted_secret from vault.decrypted_secrets where name = 'MOOLRE_API_USER'),
        'X-API-KEY', (select decrypted_secret from vault.decrypted_secrets where name = 'MOOLRE_PRIVATE_KEY')), 20000);
    insert into phase1.moolre_tx_reads (request_id) values (v_id);
    perform phase1.moolre_balance_request();
  end if;
  delete from phase1.moolre_tx_reads where requested_at < now() - interval '3 days';
  return jsonb_build_object('new_outflows', v_new, 'alerted', v_alerts);
end $fn$;
revoke all on function phase1.moolre_watch_run() from public, anon, authenticated;

-- Fees Moolre lists that its balance has not lost yet. Worked out at the moment of the balance reading made with the
-- latest transaction list: everything paid in (amounts) − everything out (values) − that balance = what Moolre has
-- already kept back, whether at payment time or later;
-- the listed fees beyond that are still to come. ok = false when the transaction list is older than 15 minutes.
create or replace function phase1.moolre_fees_pending()
returns jsonb language plpgsql stable security definer set search_path to '' as $fn$
declare v_list_at timestamptz; v_bal numeric; v_t timestamptz; v_in numeric; v_listed numeric; v_out numeric; v_taken numeric;
begin
  select max(requested_at) into v_list_at from phase1.moolre_tx_reads where ok;
  if v_list_at is null or v_list_at < now() - interval '15 minutes' then return jsonb_build_object('ok', false); end if;
  select balance, requested_at into v_bal, v_t from phase1.moolre_balance_reads
    where ok and requested_at <= v_list_at + interval '10 seconds' order by requested_at desc limit 1;
  if v_t is null then return jsonb_build_object('ok', false); end if;
  -- Money in counted at what the customer paid (amount), so a fee Moolre takes the moment a payment lands (value below
  -- amount) shows as taken too, never counted a second time as still to come.
  select coalesce(sum(coalesce(amount, value)), 0), coalesce(sum(coalesce(fee, 0) + coalesce(networkfee, 0)), 0) into v_in, v_listed
    from phase1.moolre_inflows where coalesce(created_at, seen_at) <= v_t;
  select coalesce(sum(value), 0) into v_out from phase1.moolre_outflows where coalesce(created_at, seen_at) <= v_t;
  v_taken := greatest(0, v_in - v_out - v_bal);
  return jsonb_build_object('ok', true, 'pending', round(greatest(0, v_listed - v_taken), 2), 'listed', round(v_listed, 2),
    'taken', round(v_taken, 2), 'at', v_t);
end $fn$;
revoke all on function phase1.moolre_fees_pending() from public, anon, authenticated;

create or replace function phase1.admin_moolre_balance(p_refresh boolean default false)
returns jsonb language plpgsql security definer set search_path to '' as $fn$
declare v_last record; v_pending boolean; v_fees jsonb;
begin
  if not phase1.caller_is_admin() then raise exception 'admin_required'; end if;
  perform phase1.moolre_balance_collect();
  if p_refresh then perform phase1.moolre_balance_request(); end if;
  select balance, read_at into v_last from phase1.moolre_balance_reads where ok order by read_at desc limit 1;
  v_pending := exists (select 1 from phase1.moolre_balance_reads where read_at is null);
  v_fees := phase1.moolre_fees_pending();
  return jsonb_build_object('ok', v_last.read_at is not null, 'balance', v_last.balance, 'read_at', v_last.read_at, 'pending', v_pending,
    'fees_ok', coalesce((v_fees->>'ok')::boolean, false), 'fees_pending', v_fees->'pending',
    'fees_listed', v_fees->'listed', 'fees_taken', v_fees->'taken');
end $fn$;

-- Orders profit: a Moolre order's charge is the fee + network fee Moolre lists on its payment (null until the list
-- has it, so it shows as "no payment charge on record" for a few minutes). other_charges still includes Moolre (older
-- copies of the site add it up that way); moolre_charges is the Moolre part of it.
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
               (select coalesce(mi.fee, 0) + coalesce(mi.networkfee, 0) from phase1.moolre_inflows mi
                 where mi.externalref = pi.provider_reference order by mi.created_at limit 1)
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

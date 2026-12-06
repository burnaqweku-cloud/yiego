-- Moolre's fee is paid by the customer, not us (6 Dec 2026, owner: "they already added charges on check out page and
-- customers are already paying for it ... stop counting it as ours"). A GH₵4.26 order shows GH₵4.80 on Moolre's page
-- (4.26 + 0.50 fee + 0.04 network fee) and the full 4.26 reaches our balance. So the fee Moolre LISTS on a payment is
-- not our cost. Our cost is only what did not reach us: what the customer owed us (the payment intent's amount) minus
-- what Moolre put in our balance (value). Today that is 0; if Moolre ever charges us instead (a setting on their side,
-- or us asking Moolre for less so the customer pays only our price), the same rule counts it.

-- Orders profit: a Moolre order's charge = intent amount − value Moolre credited (from its transaction list, else the
-- callback); never the listed fee.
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
                 (select greatest(nullif(e.payload->'data'->>'amount', '')::numeric - nullif(e.payload->'data'->>'value', '')::numeric, 0)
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

-- Finance: the only Moolre fees that are ours are what Moolre kept from what we were due (amount − value on its list).
-- The fees it lists on top, which the customer paid, are left out, so "not taken yet" is 0 and Money at Moolre is its
-- live balance.
create or replace function phase1.moolre_fees_pending()
returns jsonb language plpgsql stable security definer set search_path to '' as $fn$
declare v_list_at timestamptz; v_bal numeric; v_t timestamptz; v_in numeric; v_listed numeric; v_out numeric; v_taken numeric;
begin
  select max(requested_at) into v_list_at from phase1.moolre_tx_reads where ok;
  if v_list_at is null or v_list_at < now() - interval '15 minutes' then return jsonb_build_object('ok', false); end if;
  select balance, requested_at into v_bal, v_t from phase1.moolre_balance_reads
    where ok and requested_at <= v_list_at + interval '10 seconds' order by requested_at desc limit 1;
  if v_t is null then return jsonb_build_object('ok', false); end if;
  select coalesce(sum(coalesce(amount, value)), 0), coalesce(sum(greatest(coalesce(amount, value) - coalesce(value, amount), 0)), 0) into v_in, v_listed
    from phase1.moolre_inflows where coalesce(created_at, seen_at) <= v_t;
  select coalesce(sum(value), 0) into v_out from phase1.moolre_outflows where coalesce(created_at, seen_at) <= v_t;
  v_taken := greatest(0, v_in - v_out - v_bal);
  return jsonb_build_object('ok', true, 'pending', round(greatest(0, v_listed - v_taken), 2), 'listed', round(v_listed, 2),
    'taken', round(v_taken, 2), 'at', v_t);
end $fn$;
revoke all on function phase1.moolre_fees_pending() from public, anon, authenticated;

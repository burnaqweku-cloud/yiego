-- Other businesses on the shared Paystack account must never enter DataYego Finance.
-- Covers all three stages: pending receipts, scheduled payouts and successful payouts booked to bank.
-- DataYego's own historical/future subaccount codes belong in this list; the main account (null subaccount) is ours.
insert into phase1.site_settings (key, value)
values ('paystack_finance', '{"subaccounts":["ACCT_ovz8ajvm3swvf5o"]}'::jsonb)
on conflict (key) do nothing;

create or replace function phase1.paystack_settlement_is_ours(p_raw jsonb)
returns boolean language sql stable as $$
  select case
    when nullif(p_raw->'subaccount'->>'subaccount_code', '') is null then true
    else exists (
      select 1 from phase1.site_settings s
      cross join lateral jsonb_array_elements_text(coalesce(s.value->'subaccounts', '[]'::jsonb)) as own(code)
      where s.key = 'paystack_finance'
        and own.code = p_raw->'subaccount'->>'subaccount_code'
    )
  end
$$;
revoke all on function phase1.paystack_settlement_is_ours(jsonb) from public, anon, authenticated;

create or replace function phase1.admin_paystack_foreign_pending(p_cutoff timestamptz default null)
returns jsonb language plpgsql stable security definer set search_path to 'phase1','public' as $$
declare v_cut timestamptz; v_own_cut timestamptz; v jsonb; v_scheduled jsonb;
begin
  if not phase1.caller_is_admin() then raise exception 'admin_required'; end if;
  select max(s.settlement_date) into v_own_cut
  from phase1.paystack_settlements s
  where phase1.paystack_settlement_is_ours(s.raw);
  v_cut := coalesce(p_cutoff, v_own_cut, now() - interval '2 days');
  select jsonb_build_object('cutoff', v_cut, 'count', count(*),
    'gross', round(coalesce(sum((payload->'data'->>'amount')::numeric),0)/100, 2),
    'fees', round(coalesce(sum(coalesce((payload->'data'->>'fees')::numeric,0)),0)/100, 2),
    'net', round(coalesce(sum((payload->'data'->>'amount')::numeric - coalesce((payload->'data'->>'fees')::numeric,0)),0)/100, 2))
  into v
  from phase1.payment_events e
  where e.provider::text = 'paystack' and e.event_type = 'charge.success'
    and coalesce(e.payload->'data'->>'currency','GHS') = 'GHS'
    and coalesce((e.payload->'data'->>'paid_at')::timestamptz, e.received_at) >= v_cut
    and not exists (select 1 from phase1.payment_intents pi where pi.provider_reference = e.provider_reference);
  select coalesce(jsonb_agg(s.id order by s.id), '[]'::jsonb) into v_scheduled
  from phase1.paystack_settlements s
  where lower(s.status) in ('pending', 'processing')
    and not phase1.paystack_settlement_is_ours(s.raw);
  return v || jsonb_build_object('scheduled_ids', v_scheduled);
end $$;
revoke all on function phase1.admin_paystack_foreign_pending(timestamptz) from public, anon;
grant execute on function phase1.admin_paystack_foreign_pending(timestamptz) to authenticated;

create or replace function phase1.finance_apply_paystack_settlement(p_id bigint, p_status text, p_gross numeric, p_net numeric, p_fees numeric, p_settlement_date timestamptz, p_raw jsonb)
returns jsonb language plpgsql security definer set search_path to 'phase1','public' as $$
declare v_entry uuid; v_seed record; v_action text := 'unchanged'; v_gross numeric;
begin
  insert into phase1.paystack_settlements (id, status, gross, net, fees, settlement_date, raw)
  values (p_id, p_status, p_gross, p_net, p_fees, p_settlement_date, p_raw)
  on conflict (id) do update set status=excluded.status, gross=excluded.gross, net=excluded.net, fees=excluded.fees, settlement_date=excluded.settlement_date, raw=excluded.raw, updated_at=now();
  -- Record another business's payout for reconciliation, but never book it to our bank or transit accounts.
  if not phase1.paystack_settlement_is_ours(p_raw) then
    return jsonb_build_object('id', p_id, 'action', 'foreign_excluded');
  end if;
  if p_status <> 'success' then return jsonb_build_object('id', p_id, 'action', 'not_settled', 'status', p_status); end if;
  if coalesce(p_settlement_date, now()) < phase1.finance_start_at() then return jsonb_build_object('id', p_id, 'action', 'pre_launch_ignored'); end if;
  if exists (select 1 from phase1.paystack_settlements where id=p_id and entry_id is not null) then return jsonb_build_object('id', p_id, 'action', 'already_booked'); end if;
  -- Gross for the books is net + fees: a fee-only record posts its fee, and a deduction (a refund Paystack took out of
  -- the settlement, already booked by refund_paid) is never mistaken for a fee.
  v_gross := round(coalesce(p_net, 0) + coalesce(p_fees, 0), 2);
  select e.* into v_seed from phase1.finance_entries e
   where e.kind='paystack_payout' and e.source='seed' and abs(e.amount - p_net) < 0.01
     and e.occurred_at::date = coalesce(p_settlement_date, now())::date
     and not exists (select 1 from phase1.finance_entries r where r.reverses=e.id) limit 1;
  if found then
    perform phase1.finance_post('reversal', null, now(), v_seed.amount,
      (select jsonb_agg(jsonb_build_object('account',account,'amount',-amount)) from phase1.finance_postings where entry_id=v_seed.id),
      'auto', null, 'Replaced by Paystack settlement '||p_id, jsonb_build_object('of_kind','paystack_payout','of_reference',v_seed.reference), null, v_seed.id);
    v_action := 'replaced_seed';
  else v_action := 'booked'; end if;
  v_entry := phase1.finance_record_payout(null, p_net, coalesce(p_settlement_date, now()), 'paystack:'||p_id, v_gross, 'Paystack settlement '||p_id, 'auto');
  update phase1.paystack_settlements set entry_id=v_entry, updated_at=now() where id=p_id;
  return jsonb_build_object('id', p_id, 'action', v_action, 'net', p_net, 'fees', p_fees);
end $$;

-- Correct already-booked foreign payouts without deleting financial history. A reversal is written only once.
do $$
declare v record;
begin
  for v in
    select s.id as settlement_id, e.id, e.amount, e.reference
    from phase1.paystack_settlements s
    join phase1.finance_entries e on e.id = s.entry_id
    where not phase1.paystack_settlement_is_ours(s.raw)
      and not exists (select 1 from phase1.finance_entries r where r.reverses = e.id)
  loop
    perform phase1.finance_post('reversal', null, now(), v.amount,
      (select jsonb_agg(jsonb_build_object('account', account, 'amount', -amount))
       from phase1.finance_postings where entry_id = v.id),
      'auto', null, 'Excluded another business payout '||v.settlement_id,
      jsonb_build_object('of_kind', 'paystack_payout', 'of_reference', v.reference, 'reason', 'foreign_subaccount'),
      null, v.id);
  end loop;
end $$;

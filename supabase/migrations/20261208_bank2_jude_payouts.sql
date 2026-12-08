-- Bank 2 (8 Dec 2026, owner): Paystack payouts changed hands on 7 Dec 2026. The old sub account (ACCT_ovz8ajvm3swvf5o,
-- "ISHMAEL AMUZU") paid the person who held the master balance ("bank"); its last payout is 8 Dec (GH₵643.03), and that
-- money, like the rest of the bank, is being sent to suppliers bit by bit. The new sub account (ACCT_4ppsut75ts8j92x,
-- JUDE ANTWI YEBOAH, MTN MoMo 0557375894) pays a second person, so its payouts are booked to a second bank, "bank2".
-- Which bank a payout is booked to goes by sub account (owner: "the 643 is going to the old payout account"):
-- site_settings paystack_finance.payout_banks maps a sub account code to a bank account; anything not listed is "bank".

insert into phase1.finance_accounts (code, name, kind, supplier_id, sort_order)
values ('bank2', 'Bank 2 (Jude · 0557375894)', 'asset', null, 11)
on conflict (code) do nothing;

update phase1.site_settings
set value = value || jsonb_build_object('payout_banks', coalesce(value->'payout_banks', '{}'::jsonb) || '{"ACCT_4ppsut75ts8j92x": "bank2"}'::jsonb),
    updated_at = now()
where key = 'paystack_finance';

-- The bank a Paystack settlement lands in: by its sub account, from paystack_finance.payout_banks; else 'bank'.
create or replace function phase1.paystack_payout_bank(p_raw jsonb)
returns text language sql stable security definer set search_path to 'phase1', 'public' as $$
  select coalesce(
    (select case when s.value->'payout_banks'->>(p_raw->'subaccount'->>'subaccount_code') in ('bank', 'bank2')
                 then s.value->'payout_banks'->>(p_raw->'subaccount'->>'subaccount_code') end
       from phase1.site_settings s where s.key = 'paystack_finance'),
    'bank')
$$;
revoke all on function phase1.paystack_payout_bank(jsonb) from public, anon, authenticated;
grant execute on function phase1.paystack_payout_bank(jsonb) to service_role;

-- finance_record_payout gains p_account (default 'bank', so the manual "record payout" form is unchanged).
drop function if exists phase1.finance_record_payout(uuid, numeric, timestamptz, text, numeric, text, text);
create or replace function phase1.finance_record_payout(p_actor uuid, p_net numeric, p_occurred_at timestamptz,
  p_reference text default null, p_gross numeric default null, p_note text default null, p_source text default 'manual',
  p_account text default 'bank')
returns uuid language plpgsql security definer set search_path to 'phase1', 'public' as $function$
declare v_gross numeric; v_fees numeric; v_account text := coalesce(p_account, 'bank');
begin
  if p_source = 'manual' then perform phase1.finance_assert_admin(p_actor); end if;
  if v_account not in ('bank', 'bank2') then raise exception 'account must be bank or bank2'; end if;
  v_gross := coalesce(p_gross, p_net);
  v_fees := round(v_gross - p_net, 2);
  return phase1.finance_post('paystack_payout', coalesce(p_reference, 'payout:'||to_char(p_occurred_at,'YYYY-MM-DD')||':'||p_net), p_occurred_at, p_net,
    jsonb_build_array(jsonb_build_object('account', v_account, 'amount', p_net),
                      jsonb_build_object('account','paystack_fees','amount', v_fees),
                      jsonb_build_object('account','paystack_transit','amount', -v_gross)),
    p_source, null, p_note, jsonb_build_object('gross', v_gross, 'fees', v_fees, 'bank', v_account), p_actor);
end $function$;
revoke all on function phase1.finance_record_payout(uuid, numeric, timestamptz, text, numeric, text, text, text) from public, anon;
grant execute on function phase1.finance_record_payout(uuid, numeric, timestamptz, text, numeric, text, text, text) to authenticated, service_role;

create or replace function phase1.finance_apply_paystack_settlement(p_id bigint, p_status text, p_gross numeric, p_net numeric, p_fees numeric, p_settlement_date timestamp with time zone, p_raw jsonb)
returns jsonb language plpgsql security definer set search_path to 'phase1', 'public' as $function$
declare v_entry uuid; v_seed record; v_action text := 'unchanged'; v_gross numeric; v_bank text;
begin
  insert into phase1.paystack_settlements (id, status, gross, net, fees, settlement_date, raw)
  values (p_id, p_status, p_gross, p_net, p_fees, p_settlement_date, p_raw)
  on conflict (id) do update set status=excluded.status, gross=excluded.gross, net=excluded.net, fees=excluded.fees, settlement_date=excluded.settlement_date, raw=excluded.raw, updated_at=now();
  -- Record another business's payout for reconciliation, but never book it to our bank or transit accounts.
  if not phase1.paystack_settlement_is_ours(p_raw) then return jsonb_build_object('id', p_id, 'action', 'foreign_excluded'); end if;
  if p_status <> 'success' then return jsonb_build_object('id', p_id, 'action', 'not_settled', 'status', p_status); end if;
  if coalesce(p_settlement_date, now()) < phase1.finance_start_at() then return jsonb_build_object('id', p_id, 'action', 'pre_launch_ignored'); end if;
  if exists (select 1 from phase1.paystack_settlements where id=p_id and entry_id is not null) then return jsonb_build_object('id', p_id, 'action', 'already_booked'); end if;
  -- Gross for the books is net + fees: a fee-only record posts its fee, and a deduction (a refund Paystack took out of
  -- the settlement, already booked by refund_paid) is never mistaken for a fee.
  v_gross := round(coalesce(p_net, 0) + coalesce(p_fees, 0), 2);
  -- Which bank: by sub account (8 Dec 2026: the new sub account pays bank 2).
  v_bank := phase1.paystack_payout_bank(p_raw);
  select e.* into v_seed from phase1.finance_entries e where e.kind='paystack_payout' and e.source='seed' and abs(e.amount - p_net) < 0.01 and e.occurred_at::date = coalesce(p_settlement_date, now())::date and not exists (select 1 from phase1.finance_entries r where r.reverses=e.id) limit 1;
  if found then
    perform phase1.finance_post('reversal', null, now(), v_seed.amount, (select jsonb_agg(jsonb_build_object('account',account,'amount',-amount)) from phase1.finance_postings where entry_id=v_seed.id), 'auto', null, 'Replaced by Paystack settlement '||p_id, jsonb_build_object('of_kind','paystack_payout','of_reference',v_seed.reference), null, v_seed.id);
    v_action := 'replaced_seed';
  else v_action := 'booked'; end if;
  v_entry := phase1.finance_record_payout(null, p_net, coalesce(p_settlement_date, now()), 'paystack:'||p_id, v_gross, 'Paystack settlement '||p_id, 'auto', v_bank);
  update phase1.paystack_settlements set entry_id=v_entry, updated_at=now() where id=p_id;
  return jsonb_build_object('id', p_id, 'action', v_action, 'net', p_net, 'fees', p_fees, 'bank', v_bank);
end $function$;

-- Money paid from bank 2: supplier top-ups, business costs, capital returned, expenses.
create or replace function phase1.finance_record_topup(p_actor uuid, p_supplier_code text, p_amount numeric, p_occurred_at timestamp with time zone, p_paid_from text DEFAULT 'outside_funding'::text, p_fee numeric DEFAULT NULL::numeric, p_note text DEFAULT NULL::text, p_reference text DEFAULT NULL::text)
 RETURNS uuid LANGUAGE plpgsql SECURITY DEFINER SET search_path TO 'phase1', 'public'
AS $function$
declare s record; v_fee numeric; v_ref text;
begin
  perform phase1.finance_assert_master(p_actor);
  select * into s from phase1.suppliers where code=p_supplier_code;
  if not found then raise exception 'unknown_supplier'; end if;
  -- kora_held (6 Nov 2026) / moolre_held (5 Dec 2026): a payout from the Kora or Moolre balance straight to the supplier's MoMo.
  -- bank2 (8 Dec 2026): from the second bank (Jude's MoMo, where Paystack pays out from 8 Dec 2026).
  if p_paid_from not in ('bank','bank2','outside_funding','kora_held','moolre_held') then raise exception 'paid_from must be bank, bank2, outside_funding, kora_held or moolre_held'; end if;
  v_fee := coalesce(p_fee, round(p_amount * coalesce((s.metadata->>'topup_fee_rate')::numeric, 0), 2));
  v_ref := coalesce(p_reference, 'topup:'||p_supplier_code||':'||to_char(p_occurred_at,'YYYYMMDDHH24MISS')||':'||p_amount);
  return phase1.finance_post('supplier_topup', v_ref, p_occurred_at, p_amount,
    jsonb_build_array(jsonb_build_object('account','float_'||p_supplier_code,'amount', p_amount),
                      jsonb_build_object('account','supplier_topup_fees','amount', v_fee),
                      jsonb_build_object('account',p_paid_from,'amount', -(p_amount + v_fee))),
    'manual', s.id, p_note, jsonb_build_object('fee', v_fee, 'paid_from', p_paid_from), p_actor);
end $function$;

create or replace function phase1.finance_master_adjust(p_kind text, p_amount numeric, p_reason text, p_occurred_at timestamp with time zone DEFAULT now(), p_from text DEFAULT 'bank'::text)
 RETURNS uuid LANGUAGE plpgsql SECURITY DEFINER SET search_path TO 'phase1', 'public'
AS $function$
declare v_actor uuid := auth.uid(); v_amt numeric := round(abs(coalesce(p_amount,0)), 2); v_reason text := left(trim(coalesce(p_reason,'')), 300); v_from text := coalesce(p_from,'bank');
begin
  if not phase1.caller_is_admin(v_actor, true) then raise exception 'master_admin_required'; end if;
  if v_amt <= 0 then raise exception 'amount_required'; end if;
  if length(v_reason) < 3 then raise exception 'reason_required'; end if;
  -- p_from (6 Nov 2026): which pocket the money leaves or enters: 'bank', 'bank2' (8 Dec 2026) or 'kora_held' (the Kora GHS balance).
  if v_from not in ('bank','bank2','kora_held') then raise exception 'from_invalid'; end if;
  if p_kind = 'add' then
    return phase1.finance_post('master_adjustment', 'master:add:'||to_char(clock_timestamp(),'YYYYMMDDHH24MISSMS'), coalesce(p_occurred_at, now()), v_amt,
      jsonb_build_array(jsonb_build_object('account',v_from,'amount', v_amt), jsonb_build_object('account','outside_funding','amount', -v_amt)), 'manual', null, v_reason, jsonb_build_object('kind','add','from',v_from), v_actor);
  elsif p_kind = 'withdraw' then
    return phase1.finance_post('master_adjustment', 'master:withdraw:'||to_char(clock_timestamp(),'YYYYMMDDHH24MISSMS'), coalesce(p_occurred_at, now()), -v_amt,
      jsonb_build_array(jsonb_build_object('account',v_from,'amount', -v_amt), jsonb_build_object('account','outside_funding','amount', v_amt)), 'manual', null, v_reason, jsonb_build_object('kind','withdraw','from',v_from), v_actor);
  elsif p_kind = 'spend' then
    return phase1.finance_post('master_adjustment', 'master:spend:'||to_char(clock_timestamp(),'YYYYMMDDHH24MISSMS'), coalesce(p_occurred_at, now()), -v_amt,
      jsonb_build_array(jsonb_build_object('account',v_from,'amount', -v_amt), jsonb_build_object('account','other_expenses','amount', v_amt)), 'manual', null, v_reason, jsonb_build_object('kind','spend','from',v_from), v_actor);
  end if;
  raise exception 'kind_invalid';
end $function$;

create or replace function phase1.finance_record_expense(p_actor uuid, p_amount numeric, p_occurred_at timestamp with time zone, p_note text, p_paid_from text DEFAULT 'bank'::text)
 RETURNS uuid LANGUAGE plpgsql SECURITY DEFINER SET search_path TO 'phase1', 'public'
AS $function$
begin
  perform phase1.finance_assert_admin(p_actor);
  if p_paid_from not in ('bank','bank2','outside_funding') then raise exception 'paid_from must be bank, bank2 or outside_funding'; end if;
  return phase1.finance_post('expense', null, p_occurred_at, p_amount,
    jsonb_build_array(jsonb_build_object('account','other_expenses','amount', p_amount),
                      jsonb_build_object('account',p_paid_from,'amount', -p_amount)),
    'manual', null, p_note, '{}'::jsonb, p_actor);
end $function$;

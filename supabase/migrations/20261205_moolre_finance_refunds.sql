-- Moolre on the Finance page, a switch for the owner, and refunds of Moolre-paid data orders (5 Dec 2026, owner "Go").

-- 1. Money at Moolre, read live from Moolre (like Kora). Reading the balance needs the PRIVATE key, so it never leaves
--    the database: the request is made here with pg_net (headers built from the vault inside this function) and the
--    answer is kept in moolre_balance_reads. Admins only ever see the balance.
create table if not exists phase1.moolre_balance_reads (
  id bigserial primary key,
  request_id bigint,
  requested_at timestamptz not null default now(),
  read_at timestamptz,
  balance numeric,
  ok boolean,
  note text
);
alter table phase1.moolre_balance_reads enable row level security;
revoke all on phase1.moolre_balance_reads from public, anon, authenticated;

create or replace function phase1.moolre_balance_collect()
returns void language plpgsql security definer set search_path to '' as $fn$
declare r record; v_status int; v_content text; v_error text; v jsonb; v_bal text;
begin
  for r in select id, request_id, requested_at from phase1.moolre_balance_reads where read_at is null order by id desc limit 5 loop
    select h.status_code, h.content, h.error_msg into v_status, v_content, v_error from net._http_response h where h.id = r.request_id;
    if not found then
      if r.requested_at < now() - interval '2 minutes' then
        update phase1.moolre_balance_reads set read_at = now(), ok = false, note = 'no answer' where id = r.id;
      end if;
      continue;
    end if;
    begin v := v_content::jsonb; exception when others then v := null; end;
    v_bal := v->'data'->>'balance';
    if v_status = 200 and v_bal ~ '^-?[0-9]+(\.[0-9]+)?$' then
      update phase1.moolre_balance_reads set read_at = now(), ok = true, balance = v_bal::numeric, note = left(v->>'code', 20) where id = r.id;
    else
      update phase1.moolre_balance_reads set read_at = now(), ok = false,
        note = left(coalesce(v->>'code', '') || ' ' || coalesce(v->>'message', v_error, 'http ' || coalesce(v_status::text, '?')), 200) where id = r.id;
    end if;
  end loop;
end $fn$;
revoke all on function phase1.moolre_balance_collect() from public, anon, authenticated;

create or replace function phase1.moolre_balance_request()
returns bigint language plpgsql security definer set search_path to '' as $fn$
declare v_id bigint; v_account text;
begin
  -- One question to Moolre every 15 seconds at most, whoever is looking.
  if exists (select 1 from phase1.moolre_balance_reads where requested_at > now() - interval '15 seconds') then return null; end if;
  v_account := phase1.moolre_credentials()->>'account';
  if v_account is null then return null; end if;
  v_id := net.http_post('https://api.moolre.com/open/account/status',
    jsonb_build_object('type', 1, 'accountnumber', v_account), '{}'::jsonb,
    jsonb_build_object('Content-Type', 'application/json',
      'X-API-USER', (select decrypted_secret from vault.decrypted_secrets where name = 'MOOLRE_API_USER'),
      'X-API-KEY', (select decrypted_secret from vault.decrypted_secrets where name = 'MOOLRE_PRIVATE_KEY')), 20000);
  insert into phase1.moolre_balance_reads (request_id) values (v_id);
  delete from phase1.moolre_balance_reads where requested_at < now() - interval '30 days';
  return v_id;
end $fn$;
revoke all on function phase1.moolre_balance_request() from public, anon, authenticated;

-- What Finance shows: the newest good reading, and whether a newer question is still on its way.
create or replace function phase1.admin_moolre_balance(p_refresh boolean default false)
returns jsonb language plpgsql security definer set search_path to '' as $fn$
declare v_last record; v_pending boolean;
begin
  if not phase1.caller_is_admin() then raise exception 'admin_required'; end if;
  perform phase1.moolre_balance_collect();
  if p_refresh then perform phase1.moolre_balance_request(); end if;
  select balance, read_at into v_last from phase1.moolre_balance_reads where ok order by read_at desc limit 1;
  v_pending := exists (select 1 from phase1.moolre_balance_reads where read_at is null);
  return jsonb_build_object('ok', v_last.read_at is not null, 'balance', v_last.balance, 'read_at', v_last.read_at, 'pending', v_pending);
end $fn$;
revoke all on function phase1.admin_moolre_balance(boolean) from public, anon;
grant execute on function phase1.admin_moolre_balance(boolean) to authenticated;

-- 2. The business's own money moved from Moolre to the master balance (like Move from Kora). Moolre's figure on the
--    Finance page is read live, so it has already gone down by the amount and Moolre's charge; only the amount that
--    reached the master balance is recorded, and capital does not move.
create or replace function phase1.finance_move_from_moolre(p_amount numeric, p_note text default null, p_occurred_at timestamptz default now())
returns uuid language plpgsql security definer set search_path to 'phase1', 'public' as $fn$
declare v_actor uuid := auth.uid(); v_amt numeric := round(coalesce(p_amount, 0), 2);
  v_note text := nullif(left(btrim(coalesce(p_note, '')), 300), '');
begin
  if not phase1.caller_is_admin(v_actor, true) then raise exception 'master_admin_required'; end if;
  if v_amt <= 0 or v_amt > 100000 then raise exception 'amount_required'; end if;
  if p_occurred_at > now() + interval '5 minutes' then raise exception 'date_in_future'; end if;
  return phase1.finance_post('master_adjustment', 'master:move_in:' || to_char(clock_timestamp(), 'YYYYMMDDHH24MISSMS'), coalesce(p_occurred_at, now()), v_amt,
    jsonb_build_array(jsonb_build_object('account', 'bank', 'amount', v_amt), jsonb_build_object('account', 'moolre_held', 'amount', -v_amt)),
    'manual', null, coalesce(v_note, 'Moved from Moolre to the master balance'),
    jsonb_build_object('kind', 'move_in', 'from', 'moolre_held', 'charge', 0), v_actor);
end $fn$;
revoke all on function phase1.finance_move_from_moolre(numeric, text, timestamptz) from public, anon;
grant execute on function phase1.finance_move_from_moolre(numeric, text, timestamptz) to authenticated;

-- 3. The Moolre switch on Finance -> Payment gateway (master admin with the two-step check).
create or replace function phase1.admin_moolre_mode()
returns jsonb language plpgsql stable security definer set search_path to '' as $fn$
begin
  if not phase1.caller_is_admin() then raise exception 'admin_required'; end if;
  return jsonb_build_object('mode', coalesce((select value->>'mode' from phase1.site_settings where key = 'moolre'), 'off'),
    'is_master', phase1.caller_is_admin(null, true));
end $fn$;
revoke all on function phase1.admin_moolre_mode() from public, anon;
grant execute on function phase1.admin_moolre_mode() to authenticated;

create or replace function phase1.master_set_moolre_mode(p_mode text)
returns jsonb language plpgsql security definer set search_path to '' as $fn$
begin
  if not phase1.caller_is_admin(auth.uid(), true) then raise exception 'master_admin_required'; end if;
  if p_mode not in ('off', 'everyone', 'admins', 'master') then raise exception 'mode_invalid'; end if;
  insert into phase1.site_settings (key, value, updated_at, updated_by) values ('moolre', jsonb_build_object('mode', p_mode), now(), auth.uid())
  on conflict (key) do update set value = excluded.value, updated_at = now(), updated_by = auth.uid();
  return jsonb_build_object('mode', p_mode);
end $fn$;
revoke all on function phase1.master_set_moolre_mode(text) from public, anon;
grant execute on function phase1.master_set_moolre_mode(text) to authenticated;

-- 4. Refunds of data orders paid through Moolre (Moolre has no refund API).
--    To the wallet: the customer's DataYego wallet gets back everything they paid (fee included), like a full gateway refund.
create or replace function phase1.refund_moolre_order_to_wallet(p_order_id uuid, p_reason text default 'Refund')
returns jsonb language plpgsql security definer set search_path to 'phase1', 'public' as $fn$
declare v_order phase1.orders%rowtype; v_wallet phase1.wallets%rowtype; v_charged numeric;
begin
  select * into v_order from phase1.orders where id = p_order_id for update;
  if not found then raise exception 'order_not_found'; end if;
  if v_order.payment_status <> 'succeeded' then raise exception 'order_not_paid'; end if;
  if v_order.status in ('refunded', 'delivered', 'cancelled') then raise exception 'order_terminal'; end if;
  if v_order.wallet_ledger_entry_id is not null then raise exception 'order_wallet_paid'; end if;
  select amount into v_charged from phase1.payment_intents where order_id = v_order.id and status = 'succeeded' and provider = 'moolre' order by verified_at desc limit 1;
  if v_charged is null then raise exception 'not_moolre_paid'; end if;
  if v_order.user_id is null then raise exception 'no_account'; end if;
  select * into v_wallet from phase1.wallets where user_id = v_order.user_id for update;
  if v_wallet.id is null then raise exception 'wallet_not_found'; end if;
  update phase1.wallets set balance = balance + v_charged, updated_at = now() where id = v_wallet.id;
  insert into phase1.wallet_ledger_entries (wallet_id, user_id, direction, type, amount, balance_before, balance_after, status, reference, order_id, note)
  values (v_wallet.id, v_wallet.user_id, 'credit', 'refund', v_charged, v_wallet.balance, v_wallet.balance + v_charged, 'posted', v_order.order_reference, v_order.id, coalesce(p_reason, 'Refund'));
  update phase1.orders set status = 'refunded', payment_status = 'refunded', refunded_at = now(), refund_method = 'wallet', refund_reason = p_reason,
    admin_resolution_status = null, admin_resolution_reason = null, updated_at = now()
  where id = p_order_id;
  return jsonb_build_object('refunded', true, 'method', 'wallet', 'amount', v_charged);
end $fn$;
revoke all on function phase1.refund_moolre_order_to_wallet(uuid, text) from public, anon, authenticated;
grant execute on function phase1.refund_moolre_order_to_wallet(uuid, text) to service_role;

--    Books the money leaving: to the wallet (the debt moves to customer_wallets) or sent by MoMo from the Moolre wallet
--    (moolre_held, records only: Finance reads Moolre live). The 4% fee goes back the same way as a Paystack refund's.
create or replace function phase1.finance_clear_moolre_refund(p_order_id uuid, p_refund_reference text, p_at timestamptz, p_method text)
returns uuid language plpgsql security definer set search_path to 'phase1', 'public' as $fn$
declare o record; v_charged numeric; v_fee numeric; v_pending numeric; v_fee_account text; v_out text;
begin
  select id, order_reference, amount, supplier_id, paid_at into o from phase1.orders where id = p_order_id;
  if o.id is null or o.paid_at < phase1.finance_start_at() then return null; end if;
  if exists (select 1 from phase1.finance_entries where kind = 'refund_paid' and reference = o.order_reference) then return null; end if;
  select amount into v_charged from phase1.payment_intents where order_id = o.id and status = 'succeeded' and provider = 'moolre' order by verified_at desc limit 1;
  if v_charged is null then return null; end if;
  v_fee := round(v_charged - o.amount, 2);
  v_pending := phase1.order_fee_pending(o.order_reference);
  v_fee_account := case when v_pending >= v_fee - 0.005 then 'fees_pending' else 'fee_income' end;
  v_out := case when p_method = 'wallet' then 'customer_wallets' else 'moolre_held' end;
  return phase1.finance_post('refund_paid', o.order_reference, p_at, v_charged,
    jsonb_build_array(jsonb_build_object('account', 'refunds_due', 'amount', o.amount), jsonb_build_object('account', v_fee_account, 'amount', v_fee), jsonb_build_object('account', v_out, 'amount', -v_charged)),
    'auto', o.supplier_id, case when p_method = 'wallet' then 'Moolre payment refunded to the customer''s wallet, fee included' else 'Moolre payment refunded by MoMo from the Moolre wallet, fee included (ref ' || coalesce(p_refund_reference, '?') || ')' end,
    jsonb_build_object('refundReference', p_refund_reference, 'method', p_method, 'gateway', 'moolre', 'fee', v_fee), null);
end $fn$;
revoke all on function phase1.finance_clear_moolre_refund(uuid, text, timestamptz, text) from public, anon, authenticated;

create or replace function phase1.order_events_refund_trigger()
 RETURNS trigger
 LANGUAGE plpgsql
 SECURITY DEFINER
 SET search_path TO 'phase1', 'public'
AS $function$
begin
  if new.event_type = 'refund.completed' and new.metadata->>'gateway' = 'moolre' then
    perform phase1.finance_clear_moolre_refund(new.order_id, new.metadata->>'refundReference', coalesce(new.created_at, now()), new.metadata->>'method');
  elsif new.event_type = 'refund.completed' and new.metadata->>'method' = 'paystack' then
    perform phase1.finance_clear_paystack_refund(new.order_id, new.metadata->>'refundReference', coalesce(new.created_at, now()));
  elsif new.event_type = 'refund.completed' and new.metadata->>'method' = 'kora' then
    perform phase1.finance_clear_kora_refund(new.order_id, new.metadata->>'refundReference', coalesce(new.created_at, now()));
  end if;
  return new;
exception when others then return new;
end $function$;

-- 5. A supplier top-up paid from the Moolre wallet (owner, 5 Dec 2026: GH₵200 sent from Moolre to DataSika). Like Kora:
--    only a record (moolre_held), since Finance reads Moolre's balance live and it has already gone down.
CREATE OR REPLACE FUNCTION phase1.finance_record_topup(p_actor uuid, p_supplier_code text, p_amount numeric, p_occurred_at timestamp with time zone, p_paid_from text DEFAULT 'outside_funding'::text, p_fee numeric DEFAULT NULL::numeric, p_note text DEFAULT NULL::text, p_reference text DEFAULT NULL::text)
 RETURNS uuid
 LANGUAGE plpgsql
 SECURITY DEFINER
 SET search_path TO 'phase1', 'public'
AS $function$
declare s record; v_fee numeric; v_ref text;
begin
  perform phase1.finance_assert_master(p_actor);
  select * into s from phase1.suppliers where code=p_supplier_code;
  if not found then raise exception 'unknown_supplier'; end if;
  -- kora_held (6 Nov 2026) / moolre_held (5 Dec 2026): a payout from the Kora or Moolre balance straight to the supplier's MoMo.
  if p_paid_from not in ('bank','outside_funding','kora_held','moolre_held') then raise exception 'paid_from must be bank, outside_funding, kora_held or moolre_held'; end if;
  v_fee := coalesce(p_fee, round(p_amount * coalesce((s.metadata->>'topup_fee_rate')::numeric, 0), 2));
  v_ref := coalesce(p_reference, 'topup:'||p_supplier_code||':'||to_char(p_occurred_at,'YYYYMMDDHH24MISS')||':'||p_amount);
  return phase1.finance_post('supplier_topup', v_ref, p_occurred_at, p_amount,
    jsonb_build_array(jsonb_build_object('account','float_'||p_supplier_code,'amount', p_amount),
                      jsonb_build_object('account','supplier_topup_fees','amount', v_fee),
                      jsonb_build_object('account',p_paid_from,'amount', -(p_amount + v_fee))),
    'manual', s.id, p_note, jsonb_build_object('fee', v_fee, 'paid_from', p_paid_from), p_actor);
end $function$;

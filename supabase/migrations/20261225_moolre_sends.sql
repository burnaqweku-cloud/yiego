-- Money out of the Moolre wallet from the admin panel (25 Dec 2026, owner approved the picture: "I don't actually need
-- to go into Moolre dashboard"). Two uses: refunding a Moolre-paid order to the customer's MoMo (Refund → To their
-- MoMo), and "Send money" from the Moolre balance (supplier top-ups, expenses, moves to the bank, money for the owner).
-- Refund charges (owner: "the charges comes from their money"): by default the customer gets what Moolre credited us
-- for the payment minus Moolre's charge to send it, so neither Moolre's collection charge nor its send charge is ours;
-- "Us" sends everything they paid and we pay the send charge.
--
-- Moolre's API (docs.moolre.com): validate a name with POST /open/transact/validate (public or private key), send with
-- POST /open/transact/transfer (private key only), check with POST /open/transact/status (idtype 1 = our externalref).
-- txstatus 0 pending, 1 successful, 2 failed, 3 not found. The private key never leaves the database: every request is
-- made here through pg_net (sent only after the transaction commits), and the answer is read on the next run.
--
-- Never twice: one row per attempt in phase1.moolre_sends with its own externalref (dymr_<id>), fixed before anything is
-- sent; a refund takes the order's send lock first and only one open or paid refund per order can exist (unique index);
-- a send is never repeated. An answer we cannot read is only ever followed by status checks by reference; "not found"
-- after 10 minutes means nothing left. Only Moolre's "successful" marks a refund refunded or books a send.
-- Moolre's send charge: 1% of the amount, at least GH₵0.50, at most GH₵5 (every Moolre payout so far), booked from
-- Moolre's own answer when it gives one.

create table if not exists phase1.moolre_sends (
  id uuid primary key,
  reference text not null unique,
  kind text not null check (kind in ('refund', 'send')),
  order_id uuid references phase1.orders(id),
  purpose text not null check (purpose in ('refund', 'supplier_topup', 'expense', 'to_bank', 'to_bank2', 'owner_withdrawal')),
  supplier_code text,
  note text,
  momo_number text not null check (momo_number ~ '^0[0-9]{9}$'),
  momo_network text not null check (momo_network in ('mtn', 'telecel', 'at')),
  resolved_name text,
  amount numeric(12,2) not null check (amount > 0),
  fee numeric(12,2),
  paid_total numeric(12,2),
  credited numeric(12,2),
  customer_pays boolean,
  reason text,
  state text not null default 'sending' check (state in ('sending', 'pending', 'unclear', 'success', 'failed')),
  message text,
  moolre_txid text,
  request_id bigint,
  request_read_at timestamptz,
  status_request_id bigint,
  status_requested_at timestamptz,
  status_read_at timestamptz,
  entry_id uuid,
  created_by uuid,
  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now(),
  check (kind <> 'refund' or (order_id is not null and purpose = 'refund')),
  check (purpose <> 'supplier_topup' or supplier_code is not null)
);
create unique index if not exists moolre_sends_one_refund_per_order on phase1.moolre_sends (order_id)
  where kind = 'refund' and state in ('sending', 'pending', 'unclear', 'success');
create index if not exists moolre_sends_open_idx on phase1.moolre_sends (state) where state in ('sending', 'pending', 'unclear');
create index if not exists moolre_sends_created_idx on phase1.moolre_sends (created_at desc);
alter table phase1.moolre_sends enable row level security;
revoke all on phase1.moolre_sends from public, anon, authenticated;

create table if not exists phase1.moolre_name_checks (
  id bigserial primary key,
  momo_number text not null,
  momo_network text not null,
  request_id bigint,
  requested_by uuid,
  requested_at timestamptz not null default now(),
  read_at timestamptz,
  ok boolean,
  name text,
  note text
);
alter table phase1.moolre_name_checks enable row level security;
revoke all on phase1.moolre_name_checks from public, anon, authenticated;

-- ---------------------------------------------------------------- helpers

create or replace function phase1.moolre_send_fee(p_amount numeric)
returns numeric language sql immutable set search_path = '' as $$
  select least(5.00, greatest(0.50, round(coalesce(p_amount, 0) * 0.01, 2)))
$$;

-- The largest amount that, with Moolre's send charge on top, fits inside p_total.
create or replace function phase1.moolre_send_amount_within(p_total numeric)
returns numeric language plpgsql immutable set search_path = '' as $$
declare a numeric;
begin
  if p_total is null or p_total <= 0.50 then return 0; end if;
  a := round(p_total - phase1.moolre_send_fee(p_total), 2);
  while (a + 0.01) + phase1.moolre_send_fee(a + 0.01) <= p_total loop a := a + 0.01; end loop;
  while a > 0 and a + phase1.moolre_send_fee(a) > p_total loop a := a - 0.01; end loop;
  return greatest(a, 0);
end $$;

create or replace function phase1.moolre_momo_normal(p_number text)
returns text language sql immutable set search_path = '' as $$
  select case when d ~ '^0[2-5][0-9]{8}$' then d end
  from (select case when x ~ '^233[0-9]{9}$' then '0' || substr(x, 4) when x ~ '^[2-5][0-9]{8}$' then '0' || x else x end as d
        from (select regexp_replace(coalesce(p_number, ''), '[^0-9]', '', 'g') as x) a) b
$$;

create or replace function phase1.moolre_channel(p_network text)
returns text language sql immutable set search_path = '' as $$
  select case p_network when 'mtn' then 'MTN' when 'telecel' then 'TELECEL' when 'at' then 'AT' end
$$;

create or replace function phase1.moolre_network_guess(p_number text)
returns text language sql stable set search_path = '' as $$
  select case phase1.network_for_prefix(p_number) when 'MTN' then 'mtn' when 'Telecel' then 'telecel' when 'AirtelTigo' then 'at' end
$$;

create or replace function phase1.moolre_latest_balance()
returns numeric language sql stable security definer set search_path = '' as $$
  select balance from phase1.moolre_balance_reads where ok and balance is not null and read_at > now() - interval '15 minutes' order by read_at desc limit 1
$$;

create or replace function phase1.moolre_transfer_request(p_reference text, p_number text, p_network text, p_amount numeric, p_message text)
returns bigint language plpgsql security definer set search_path = '' as $$
declare v_account text := phase1.moolre_credentials()->>'account';
begin
  if v_account is null then raise exception 'moolre_not_set_up'; end if;
  return net.http_post('https://api.moolre.com/open/transact/transfer',
    jsonb_build_object('type', 1, 'channel', phase1.moolre_channel(p_network), 'currency', 'GHS', 'amount', to_char(p_amount, 'FM999999990.00'),
      'receiver', p_number, 'externalref', p_reference, 'reference', left(coalesce(p_message, 'DataYego'), 60), 'accountnumber', v_account),
    '{}'::jsonb,
    jsonb_build_object('Content-Type', 'application/json',
      'X-API-USER', (select decrypted_secret from vault.decrypted_secrets where name = 'MOOLRE_API_USER'),
      'X-API-KEY', (select decrypted_secret from vault.decrypted_secrets where name = 'MOOLRE_PRIVATE_KEY')), 30000);
end $$;

create or replace function phase1.moolre_transfer_status_request(p_reference text)
returns bigint language plpgsql security definer set search_path = '' as $$
declare v_account text := phase1.moolre_credentials()->>'account';
begin
  if v_account is null then return null; end if;
  return net.http_post('https://api.moolre.com/open/transact/status',
    jsonb_build_object('type', 1, 'idtype', 1, 'id', p_reference, 'accountnumber', v_account), '{}'::jsonb,
    jsonb_build_object('Content-Type', 'application/json',
      'X-API-USER', (select decrypted_secret from vault.decrypted_secrets where name = 'MOOLRE_API_USER'),
      'X-API-KEY', (select decrypted_secret from vault.decrypted_secrets where name = 'MOOLRE_PUBKEY')), 20000);
end $$;

revoke all on function phase1.moolre_transfer_request(text, text, text, numeric, text) from public, anon, authenticated;
revoke all on function phase1.moolre_transfer_status_request(text) from public, anon, authenticated;
revoke all on function phase1.moolre_latest_balance() from public, anon, authenticated;

-- ---------------------------------------------------------------- name check

create or replace function phase1.admin_moolre_name_check(p_number text, p_network text)
returns bigint language plpgsql security definer set search_path = '' as $$
declare v_uid uuid := auth.uid(); v_num text := phase1.moolre_momo_normal(p_number); v_account text; v_req bigint; v_id bigint;
begin
  if not phase1.caller_is_admin(v_uid, true) then raise exception 'not_allowed'; end if;
  if v_num is null then raise exception 'bad_number'; end if;
  if p_network is null or p_network not in ('mtn', 'telecel', 'at') then raise exception 'bad_network'; end if;
  if (select count(*) from phase1.moolre_name_checks where requested_by = v_uid and requested_at > now() - interval '1 hour') >= 60 then raise exception 'too_many_checks'; end if;
  v_account := phase1.moolre_credentials()->>'account';
  if v_account is null then raise exception 'moolre_not_set_up'; end if;
  v_req := net.http_post('https://api.moolre.com/open/transact/validate',
    jsonb_build_object('type', 1, 'receiver', v_num, 'channel', phase1.moolre_channel(p_network), 'currency', 'GHS', 'accountnumber', v_account), '{}'::jsonb,
    jsonb_build_object('Content-Type', 'application/json',
      'X-API-USER', (select decrypted_secret from vault.decrypted_secrets where name = 'MOOLRE_API_USER'),
      'X-API-KEY', (select decrypted_secret from vault.decrypted_secrets where name = 'MOOLRE_PUBKEY')), 20000);
  insert into phase1.moolre_name_checks (momo_number, momo_network, request_id, requested_by) values (v_num, p_network, v_req, v_uid) returning id into v_id;
  delete from phase1.moolre_name_checks where requested_at < now() - interval '30 days';
  return v_id;
end $$;

create or replace function phase1.admin_moolre_name_result(p_id bigint)
returns jsonb language plpgsql security definer set search_path = '' as $$
declare c phase1.moolre_name_checks; v_status int; v_content text; v_error text; v jsonb; v_name text;
begin
  if not phase1.caller_is_admin(auth.uid(), true) then raise exception 'not_allowed'; end if;
  select * into c from phase1.moolre_name_checks where id = p_id and requested_by = auth.uid() for update;
  if c.id is null then raise exception 'not_found'; end if;
  if c.read_at is null then
    select h.status_code, h.content, h.error_msg into v_status, v_content, v_error from net._http_response h where h.id = c.request_id;
    if not found then
      if c.requested_at < now() - interval '40 seconds' then
        update phase1.moolre_name_checks set read_at = now(), ok = false, note = 'Moolre did not answer' where id = c.id returning * into c;
      else
        return jsonb_build_object('state', 'waiting');
      end if;
    else
      begin v := v_content::jsonb; exception when others then v := null; end;
      v_name := case when jsonb_typeof(v->'data') = 'string' then btrim(v->>'data') end;
      if v_status = 200 and coalesce(v->>'status', '') = '1' and coalesce(v_name, '') <> '' then
        update phase1.moolre_name_checks set read_at = now(), ok = true, name = left(v_name, 120) where id = c.id returning * into c;
      else
        update phase1.moolre_name_checks set read_at = now(), ok = false,
          note = left(coalesce(v->>'message', v_error, 'http ' || coalesce(v_status::text, '?')), 200) where id = c.id returning * into c;
      end if;
    end if;
  end if;
  return jsonb_build_object('state', case when c.ok then 'found' else 'not_found' end, 'name', c.name, 'note', c.note,
    'number', c.momo_number, 'network', c.momo_network);
end $$;

-- ---------------------------------------------------------------- refund amounts

-- What a MoMo refund of a Moolre-paid order sends: by default what Moolre credited us minus its send charge.
create or replace function phase1.moolre_refund_amounts(p_order uuid, p_customer_pays boolean)
returns jsonb language plpgsql stable security definer set search_path = '' as $$
declare o phase1.orders; pi phase1.payment_intents; v_credited numeric; v_payer text; v_amount numeric; v_fee numeric;
begin
  select * into o from phase1.orders where id = p_order;
  if o.id is null then return null; end if;
  select * into pi from phase1.payment_intents where order_id = o.id and status = 'succeeded' and provider = 'moolre' order by verified_at desc nulls last, created_at desc limit 1;
  if pi.id is null then return jsonb_build_object('moolre', false); end if;
  select value into v_credited from phase1.moolre_inflows where externalref = pi.provider_reference and value > 0 order by created_at desc limit 1;
  if v_credited is null then
    select nullif(pe.payload->'data'->>'value', '')::numeric into v_credited from phase1.payment_events pe
     where pe.provider = 'moolre' and pe.payload->'data'->>'externalref' = pi.provider_reference and pe.payload->'data'->>'txstatus' = '1'
       and coalesce(pe.payload->'data'->>'value', '') ~ '^[0-9]+(\.[0-9]+)?$' limit 1;
  end if;
  v_credited := least(coalesce(v_credited, pi.amount), pi.amount);
  select phase1.moolre_momo_normal(pe.payload->'data'->>'payee') into v_payer from phase1.payment_events pe
   where pe.provider = 'moolre' and pe.payload->'data'->>'externalref' = pi.provider_reference and coalesce(pe.payload->'data'->>'payee', '') <> '' limit 1;
  if coalesce(p_customer_pays, true) then
    v_amount := phase1.moolre_send_amount_within(v_credited);
  else
    v_amount := pi.amount;
  end if;
  v_fee := phase1.moolre_send_fee(v_amount);
  return jsonb_build_object('moolre', true, 'paid', pi.amount, 'credited', v_credited, 'collection_charge', round(pi.amount - v_credited, 2),
    'amount', v_amount, 'fee', v_fee, 'kept', round(pi.amount - v_amount, 2), 'payer', v_payer, 'network', phase1.moolre_network_guess(v_payer),
    'payment_reference', pi.provider_reference, 'paid_at', o.paid_at);
end $$;
revoke all on function phase1.moolre_refund_amounts(uuid, boolean) from public, anon, authenticated;

-- Why a Moolre-paid order cannot be refunded by MoMo right now, or null.
create or replace function phase1.moolre_refund_problem(o phase1.orders)
returns text language sql stable security definer set search_path = '' as $$
  select case
    when o.payment_status::text <> 'succeeded' then 'not_paid'
    when o.status::text in ('delivered', 'refunded', 'cancelled') then 'order_' || o.status::text
    when o.wallet_ledger_entry_id is not null then 'wallet_paid'
    when o.supplier_order_reference is not null and lower(coalesce(o.supplier_status, '')) not in ('refunded', 'refund', 'failed') then 'with_supplier'
    when o.send_lock_until is not null and o.send_lock_until > now() then 'order_busy'
    when exists (select 1 from phase1.moolre_sends s where s.order_id = o.id and s.kind = 'refund' and s.state in ('sending', 'pending', 'unclear')) then 'refund_in_progress'
    when exists (select 1 from phase1.moolre_sends s where s.order_id = o.id and s.kind = 'refund' and s.state = 'success') then 'already_refunded'
  end
$$;
revoke all on function phase1.moolre_refund_problem(phase1.orders) from public, anon, authenticated;

create or replace function phase1.admin_moolre_refund_quote(p_reference text, p_customer_pays boolean default true)
returns jsonb language plpgsql security definer set search_path = '' as $$
declare o phase1.orders; q jsonb;
begin
  if not phase1.caller_is_admin(auth.uid(), false) then raise exception 'not_allowed'; end if;
  select * into o from phase1.orders where order_reference = upper(btrim(coalesce(p_reference, '')));
  if o.id is null then raise exception 'order_not_found'; end if;
  q := phase1.moolre_refund_amounts(o.id, p_customer_pays);
  if not coalesce((q->>'moolre')::boolean, false) then return jsonb_build_object('moolre', false); end if;
  return q || jsonb_build_object('reference', o.order_reference, 'order_amount', o.amount, 'has_account', o.user_id is not null,
    'problem', phase1.moolre_refund_problem(o), 'balance', phase1.moolre_latest_balance(), 'customer_pays', coalesce(p_customer_pays, true));
end $$;

-- ---------------------------------------------------------------- start a refund / a send

create or replace function phase1.admin_moolre_refund_start(p_reference text, p_number text, p_network text, p_name_check bigint,
  p_customer_pays boolean, p_amount numeric, p_reason text default null)
returns jsonb language plpgsql security definer set search_path = '' as $$
declare v_uid uuid := auth.uid(); o phase1.orders; q jsonb; v_num text := phase1.moolre_momo_normal(p_number); c phase1.moolre_name_checks;
  v_id uuid := gen_random_uuid(); v_ref text; v_amount numeric; v_fee numeric; v_bal numeric; v_problem text; v_req bigint;
begin
  if not phase1.caller_is_admin(v_uid, true) then raise exception 'not_allowed'; end if;
  if v_num is null then raise exception 'bad_number'; end if;
  if p_network is null or p_network not in ('mtn', 'telecel', 'at') then raise exception 'bad_network'; end if;
  select * into o from phase1.orders where order_reference = upper(btrim(coalesce(p_reference, ''))) for update;
  if o.id is null then raise exception 'order_not_found'; end if;
  v_problem := phase1.moolre_refund_problem(o);
  if v_problem is not null then raise exception 'not_refundable:%', v_problem; end if;
  q := phase1.moolre_refund_amounts(o.id, coalesce(p_customer_pays, true));
  if not coalesce((q->>'moolre')::boolean, false) then raise exception 'not_moolre_paid'; end if;
  v_amount := (q->>'amount')::numeric; v_fee := (q->>'fee')::numeric;
  if v_amount is null or v_amount <= 0 then raise exception 'nothing_to_send'; end if;
  if p_amount is null or abs(v_amount - p_amount) > 0.001 then raise exception 'amount_changed:%', v_amount; end if;
  select * into c from phase1.moolre_name_checks where id = p_name_check and requested_by = v_uid and momo_number = v_num and momo_network = p_network
     and ok and read_at > now() - interval '15 minutes';
  if c.id is null then raise exception 'name_not_checked'; end if;
  v_bal := phase1.moolre_latest_balance();
  if v_bal is not null and v_bal < v_amount + v_fee then raise exception 'balance_low:%', v_bal; end if;
  v_ref := 'dymr_' || replace(v_id::text, '-', '');
  update phase1.orders set send_lock_until = now() + interval '7 days', updated_at = now() where id = o.id;
  insert into phase1.moolre_sends (id, reference, kind, order_id, purpose, momo_number, momo_network, resolved_name, amount, fee, paid_total, credited, customer_pays, reason, created_by)
  values (v_id, v_ref, 'refund', o.id, 'refund', v_num, p_network, c.name, v_amount, v_fee, (q->>'paid')::numeric, (q->>'credited')::numeric, coalesce(p_customer_pays, true),
          left(nullif(btrim(coalesce(p_reason, '')), ''), 300), v_uid);
  insert into phase1.order_events (order_id, event_type, message, metadata, created_by)
  values (o.id, 'refund.moolre_started', 'Refund of ' || to_char(v_amount, 'FM999990.00') || ' GHS sent from the Moolre wallet to ' || v_num || ' (' || c.name || ')',
          jsonb_build_object('reference', v_ref, 'amount', v_amount, 'fee', v_fee, 'customerPays', coalesce(p_customer_pays, true), 'number', v_num), v_uid);
  v_req := phase1.moolre_transfer_request(v_ref, v_num, p_network, v_amount, 'Refund ' || o.order_reference);
  update phase1.moolre_sends set request_id = v_req where id = v_id;
  insert into phase1.audit_logs (actor_user_id, action, target_type, target_id, after_value, reason)
  values (v_uid, 'moolre_refund_started', 'order', o.id, jsonb_build_object('reference', v_ref, 'amount', v_amount, 'fee', v_fee, 'number', v_num, 'name', c.name), 'Refund to MoMo from Moolre');
  return jsonb_build_object('id', v_id, 'reference', v_ref, 'amount', v_amount, 'fee', v_fee);
end $$;

create or replace function phase1.admin_moolre_send_start(p_number text, p_network text, p_amount numeric, p_purpose text,
  p_supplier text, p_note text, p_name_check bigint)
returns jsonb language plpgsql security definer set search_path = '' as $$
declare v_uid uuid := auth.uid(); v_num text := phase1.moolre_momo_normal(p_number); c phase1.moolre_name_checks; v_id uuid := gen_random_uuid();
  v_ref text; v_amount numeric := round(coalesce(p_amount, 0), 2); v_fee numeric; v_bal numeric; v_note text := left(nullif(btrim(coalesce(p_note, '')), ''), 200); v_req bigint;
begin
  if not phase1.caller_is_admin(v_uid, true) then raise exception 'not_allowed'; end if;
  if v_num is null then raise exception 'bad_number'; end if;
  if p_network is null or p_network not in ('mtn', 'telecel', 'at') then raise exception 'bad_network'; end if;
  if p_purpose is null or p_purpose not in ('supplier_topup', 'expense', 'to_bank', 'to_bank2', 'owner_withdrawal') then raise exception 'bad_purpose'; end if;
  if p_purpose = 'supplier_topup' and not exists (select 1 from phase1.suppliers where code = p_supplier) then raise exception 'bad_supplier'; end if;
  if p_purpose in ('expense', 'owner_withdrawal') and v_note is null then raise exception 'note_required'; end if;
  if v_amount < 1 or v_amount > 20000 then raise exception 'bad_amount'; end if;
  if exists (select 1 from phase1.moolre_sends where kind = 'send' and momo_number = v_num and amount = v_amount and state <> 'failed' and created_at > now() - interval '3 minutes') then
    raise exception 'duplicate_recent';
  end if;
  select * into c from phase1.moolre_name_checks where id = p_name_check and requested_by = v_uid and momo_number = v_num and momo_network = p_network
     and ok and read_at > now() - interval '15 minutes';
  if c.id is null then raise exception 'name_not_checked'; end if;
  v_fee := phase1.moolre_send_fee(v_amount);
  v_bal := phase1.moolre_latest_balance();
  if v_bal is not null and v_bal < v_amount + v_fee then raise exception 'balance_low:%', v_bal; end if;
  v_ref := 'dymr_' || replace(v_id::text, '-', '');
  insert into phase1.moolre_sends (id, reference, kind, purpose, supplier_code, note, momo_number, momo_network, resolved_name, amount, fee, created_by)
  values (v_id, v_ref, 'send', p_purpose, case when p_purpose = 'supplier_topup' then p_supplier end, v_note, v_num, p_network, c.name, v_amount, v_fee, v_uid);
  v_req := phase1.moolre_transfer_request(v_ref, v_num, p_network, v_amount, coalesce(v_note, 'DataYego'));
  update phase1.moolre_sends set request_id = v_req where id = v_id;
  insert into phase1.audit_logs (actor_user_id, action, target_type, target_id, after_value, reason)
  values (v_uid, 'moolre_send_started', 'moolre_send', v_id, jsonb_build_object('reference', v_ref, 'amount', v_amount, 'fee', v_fee, 'number', v_num, 'name', c.name, 'purpose', p_purpose, 'supplier', p_supplier), v_note);
  return jsonb_build_object('id', v_id, 'reference', v_ref, 'amount', v_amount, 'fee', v_fee);
end $$;

-- ---------------------------------------------------------------- finishing

create or replace function phase1.moolre_send_finish(p_id uuid, p_state text, p_txid text, p_fee numeric, p_message text)
returns text language plpgsql security definer set search_path = '' as $$
declare s phase1.moolre_sends; v_fee numeric; v_to text; v_label text; v_entry uuid;
begin
  select * into s from phase1.moolre_sends where id = p_id for update;
  if s.id is null or s.state in ('success', 'failed') then return s.state; end if;
  if p_state = 'success' then
    v_fee := case when p_fee is not null and p_fee >= 0 and p_fee <= 10 then round(p_fee, 2) else s.fee end;
    update phase1.moolre_sends set state = 'success', moolre_txid = coalesce(p_txid, moolre_txid), fee = v_fee, message = p_message, updated_at = now() where id = s.id;
    if s.kind = 'refund' then
      update phase1.orders set status = 'refunded', payment_status = 'refunded', refunded_at = now(), refund_method = 'moolre_momo', refund_reference = s.reference,
        refund_reason = coalesce(s.reason, 'Refund'), admin_resolution_status = null, admin_resolution_reason = null, send_lock_until = null, updated_at = now()
      where id = s.order_id;
      insert into phase1.order_events (order_id, event_type, from_status, to_status, message, metadata, created_by)
      values (s.order_id, 'refund.completed', null, 'refunded',
        'Refunded via moolre_momo (ref ' || s.reference || ') — ' || coalesce(s.reason, 'Refund'),
        jsonb_build_object('gateway', 'moolre', 'method', 'momo', 'refundReference', s.reference, 'refundAmount', s.amount, 'sendFee', v_fee,
          'customerPaysCharges', s.customer_pays, 'paid', s.paid_total, 'credited', s.credited, 'number', s.momo_number, 'moolreTransactionId', p_txid), s.created_by);
    else
      v_to := case s.purpose when 'supplier_topup' then 'float_' || s.supplier_code when 'expense' then 'other_expenses'
        when 'to_bank' then 'bank' when 'to_bank2' then 'bank2' else 'outside_funding' end;
      v_label := case s.purpose when 'supplier_topup' then 'Supplier top-up (' || s.supplier_code || ')' when 'expense' then 'Business expense'
        when 'to_bank' then 'Moved to bank' when 'to_bank2' then 'Moved to bank 2' else 'Taken out by the owner' end;
      v_entry := phase1.finance_post('moolre_send', s.id::text, now(), s.amount,
        jsonb_build_array(jsonb_build_object('account', v_to, 'amount', s.amount),
          jsonb_build_object('account', 'moolre_fees', 'amount', v_fee),
          jsonb_build_object('account', 'moolre_held', 'amount', -(s.amount + v_fee))),
        'manual', case when s.purpose = 'supplier_topup' then (select id from phase1.suppliers where code = s.supplier_code) end,
        v_label || ' from the Moolre wallet to ' || s.momo_number || coalesce(' (' || s.resolved_name || ')', '') || coalesce(' · ' || s.note, ''),
        jsonb_build_object('purpose', s.purpose, 'reference', s.reference, 'moolre_txid', p_txid, 'moolre_charge', v_fee, 'number', s.momo_number), s.created_by, null);
      update phase1.moolre_sends set entry_id = v_entry where id = s.id;
    end if;
    return 'success';
  end if;
  update phase1.moolre_sends set state = 'failed', message = left(coalesce(p_message, 'Failed at Moolre. Nothing left the wallet.'), 300), updated_at = now() where id = s.id;
  if s.kind = 'refund' then
    update phase1.orders set send_lock_until = null, updated_at = now() where id = s.order_id and refund_reference is distinct from s.reference;
    insert into phase1.order_events (order_id, event_type, message, metadata, created_by)
    values (s.order_id, 'refund.moolre_failed', 'Moolre refund did not go through: ' || left(coalesce(p_message, 'failed'), 200) || '. Nothing left the Moolre wallet.',
            jsonb_build_object('reference', s.reference), s.created_by);
  end if;
  perform phase1.payout_owner_alert('moolre_send_failed:' || s.id, 'Moolre send failed',
    to_char(s.amount, 'FM999990.00') || ' GHS to ' || s.momo_number || ' did not go through: ' || left(coalesce(p_message, 'failed'), 120) || '. Nothing left the Moolre wallet.');
  return 'failed';
end $$;
revoke all on function phase1.moolre_send_finish(uuid, text, text, numeric, text) from public, anon, authenticated;

create or replace function phase1.moolre_sends_collect()
returns int language plpgsql security definer set search_path = '' as $$
declare s record; v_status int; v_content text; v_error text; v jsonb; v_tx text; v_code text; v_msg text; v_fee numeric; n int := 0;
begin
  for s in select * from phase1.moolre_sends where state in ('sending', 'pending', 'unclear') order by created_at limit 20 for update skip locked loop
    n := n + 1;
    -- 1) the answer to the transfer request itself
    if s.request_read_at is null then
      select h.status_code, h.content, h.error_msg into v_status, v_content, v_error from net._http_response h where h.id = s.request_id;
      if not found then
        if s.created_at < now() - interval '2 minutes' then
          update phase1.moolre_sends set request_read_at = now(), state = 'unclear', message = 'No answer from Moolre yet. Checking by reference.', updated_at = now() where id = s.id;
        end if;
        continue;
      end if;
      begin v := v_content::jsonb; exception when others then v := null; end;
      v_tx := v->'data'->>'txstatus'; v_code := coalesce(v->>'code', ''); v_msg := left(coalesce(v->>'message', v_error, 'http ' || coalesce(v_status::text, '?')), 200);
      v_fee := case when coalesce(v->'data'->>'fee', '') ~ '^[0-9]+(\.[0-9]+)?$' then (v->'data'->>'fee')::numeric end;
      if v_status = 200 and v_tx = '1' then
        update phase1.moolre_sends set request_read_at = now() where id = s.id;
        perform phase1.moolre_send_finish(s.id, 'success', v->'data'->>'transactionid', v_fee, v_msg);
        continue;
      elsif v_status = 200 and v_tx = '2' then
        update phase1.moolre_sends set request_read_at = now() where id = s.id;
        perform phase1.moolre_send_finish(s.id, 'failed', null, null, v_msg);
        continue;
      elsif v_code in ('400_INSUFFICIENT_BALANCE', '400_INVALID_ACCOUNT') or v_msg ~* '^(insufficient balance|invalid account)' then
        update phase1.moolre_sends set request_read_at = now() where id = s.id;
        perform phase1.moolre_send_finish(s.id, 'failed', null, null, v_msg);
        continue;
      elsif v_status = 200 and v_tx = '0' then
        update phase1.moolre_sends set request_read_at = now(), state = 'pending', moolre_txid = v->'data'->>'transactionid', message = v_msg, updated_at = now() where id = s.id;
      else
        update phase1.moolre_sends set request_read_at = now(), state = 'unclear', message = 'Answer not clear (' || v_msg || '). Checking by reference.', updated_at = now() where id = s.id;
      end if;
      select * into s from phase1.moolre_sends where id = s.id;
    end if;
    -- 2) the answer to the last status check
    if s.status_request_id is not null and s.status_read_at is null then
      select h.status_code, h.content, h.error_msg into v_status, v_content, v_error from net._http_response h where h.id = s.status_request_id;
      if found then
        begin v := v_content::jsonb; exception when others then v := null; end;
        v_tx := v->'data'->>'txstatus'; v_code := coalesce(v->>'code', ''); v_msg := left(coalesce(v->>'message', v_error, 'http ' || coalesce(v_status::text, '?')), 200);
        update phase1.moolre_sends set status_read_at = now() where id = s.id;
        if v_status = 200 and v_tx = '1' then
          perform phase1.moolre_send_finish(s.id, 'success', v->'data'->>'transactionid', null, v_msg); continue;
        elsif v_status = 200 and v_tx = '2' then
          perform phase1.moolre_send_finish(s.id, 'failed', null, null, v_msg); continue;
        elsif (v_tx = '3' or v_code in ('SS07', '200_NOT_FOUND')) and s.created_at < now() - interval '10 minutes' then
          perform phase1.moolre_send_finish(s.id, 'failed', null, null, 'Moolre has no such transfer after 10 minutes'); continue;
        end if;
      elsif s.status_requested_at < now() - interval '1 minute' then
        update phase1.moolre_sends set status_read_at = now() where id = s.id;
      end if;
    end if;
    -- 3) ask again by reference, at most once a minute
    if s.request_read_at is not null and (s.status_requested_at is null or s.status_requested_at < now() - interval '1 minute') then
      update phase1.moolre_sends set status_request_id = phase1.moolre_transfer_status_request(s.reference), status_requested_at = now(), status_read_at = null, updated_at = now()
      where id = s.id;
    end if;
  end loop;
  return n;
end $$;
revoke all on function phase1.moolre_sends_collect() from public, anon, authenticated;

-- ---------------------------------------------------------------- reading

create or replace function phase1.admin_moolre_send_status(p_id uuid)
returns jsonb language plpgsql security definer set search_path = '' as $$
declare s phase1.moolre_sends;
begin
  if not phase1.caller_is_admin(auth.uid(), false) then raise exception 'not_allowed'; end if;
  perform phase1.moolre_sends_collect();
  select * into s from phase1.moolre_sends where id = p_id;
  if s.id is null then raise exception 'not_found'; end if;
  return jsonb_build_object('id', s.id, 'state', s.state, 'message', s.message, 'amount', s.amount, 'fee', s.fee, 'reference', s.reference);
end $$;

create or replace function phase1.admin_moolre_sends(p_limit int default 4)
returns jsonb language plpgsql security definer set search_path = '' as $$
begin
  if not phase1.caller_is_admin(auth.uid(), false) then raise exception 'not_allowed'; end if;
  return coalesce((select jsonb_agg(to_jsonb(x) order by x.created_at desc) from (
    select s.id, s.reference, s.moolre_txid as transfer_code, s.momo_number, s.momo_network, s.amount, s.fee, s.purpose, sp.name as supplier_name,
           coalesce(s.note, case when s.kind = 'refund' then (select o.order_reference from phase1.orders o where o.id = s.order_id) end) as note,
           s.resolved_name, s.state, s.message, s.created_at, s.updated_at
    from phase1.moolre_sends s left join phase1.suppliers sp on sp.code = s.supplier_code
    order by s.created_at desc limit least(greatest(coalesce(p_limit, 4), 1), 50)) x), '[]'::jsonb);
end $$;

create or replace function phase1.admin_moolre_send_history(
  p_state text default 'all', p_kind text default 'all', p_search text default null, p_before timestamptz default null, p_limit int default 30)
returns jsonb language plpgsql stable security definer set search_path = '' as $function$
declare
  v_limit int := least(greatest(coalesce(p_limit, 30), 1), 100);
  v_state text := coalesce(p_state, 'all');
  v_kind text := coalesce(p_kind, 'all');
  v_q text := lower(nullif(btrim(coalesce(p_search, '')), ''));
  v_digits text; v_rows jsonb; v_n int;
  v_from timestamptz := date_trunc('month', now() at time zone 'Africa/Accra') at time zone 'Africa/Accra';
  v_month jsonb;
begin
  if not phase1.caller_is_admin(auth.uid(), false) then raise exception 'not_allowed'; end if;
  if v_state not in ('all', 'paid', 'failed') or v_kind not in ('all', 'refund', 'supplier_topup', 'expense', 'bank', 'owner_withdrawal') then raise exception 'bad_filter'; end if;
  if v_q is not null and length(v_q) > 80 then v_q := left(v_q, 80); end if;
  v_digits := nullif(regexp_replace(coalesce(v_q, ''), '\D', '', 'g'), '');
  if v_digits is not null and length(v_digits) < 3 then v_digits := null; end if;
  with f as (
    select s.id, s.reference, s.moolre_txid as transfer_code, s.momo_number, s.momo_network, s.amount, s.fee, s.purpose, sp.name as supplier_name,
           coalesce(s.note, o.order_reference) as note, s.resolved_name, s.state, s.message, s.created_at, s.updated_at
    from phase1.moolre_sends s left join phase1.suppliers sp on sp.code = s.supplier_code left join phase1.orders o on o.id = s.order_id
    where (p_before is null or s.created_at < p_before)
      and (v_state = 'all' or (v_state = 'paid' and s.state = 'success') or (v_state = 'failed' and s.state = 'failed'))
      and (v_kind = 'all' or (v_kind = 'bank' and s.purpose in ('to_bank', 'to_bank2')) or s.purpose = v_kind)
      and (v_q is null
           or position(v_q in lower(coalesce(s.resolved_name, ''))) > 0
           or position(v_q in lower(s.reference)) > 0
           or position(v_q in lower(coalesce(s.moolre_txid, ''))) > 0
           or position(v_q in lower(coalesce(s.note, ''))) > 0
           or position(v_q in lower(coalesce(o.order_reference, ''))) > 0
           or (v_digits is not null and position(v_digits in s.momo_number) > 0))
    order by s.created_at desc
    limit v_limit + 1)
  select coalesce(jsonb_agg(to_jsonb(r) - 'rn' order by r.created_at desc) filter (where r.rn <= v_limit), '[]'::jsonb), count(*)
    into v_rows, v_n
  from (select f.*, row_number() over (order by f.created_at desc) as rn from f) r;
  select jsonb_build_object('paid', coalesce(sum(s.amount) filter (where s.state = 'success'), 0), 'count', count(*) filter (where s.state = 'success'),
      'charges', coalesce(sum(s.fee) filter (where s.state = 'success'), 0), 'failed', count(*) filter (where s.state = 'failed'))
    into v_month from phase1.moolre_sends s where s.created_at >= v_from;
  return jsonb_build_object('rows', v_rows, 'has_more', v_n > v_limit, 'month', v_month);
end $function$;

revoke all on function phase1.admin_moolre_name_check(text, text) from public, anon;
revoke all on function phase1.admin_moolre_name_result(bigint) from public, anon;
revoke all on function phase1.admin_moolre_refund_quote(text, boolean) from public, anon;
revoke all on function phase1.admin_moolre_refund_start(text, text, text, bigint, boolean, numeric, text) from public, anon;
revoke all on function phase1.admin_moolre_send_start(text, text, numeric, text, text, text, bigint) from public, anon;
revoke all on function phase1.admin_moolre_send_status(uuid) from public, anon;
revoke all on function phase1.admin_moolre_sends(int) from public, anon;
revoke all on function phase1.admin_moolre_send_history(text, text, text, timestamptz, int) from public, anon;
grant execute on function phase1.admin_moolre_name_check(text, text), phase1.admin_moolre_name_result(bigint), phase1.admin_moolre_refund_quote(text, boolean),
  phase1.admin_moolre_refund_start(text, text, text, bigint, boolean, numeric, text), phase1.admin_moolre_send_start(text, text, numeric, text, text, text, bigint),
  phase1.admin_moolre_send_status(uuid), phase1.admin_moolre_sends(int), phase1.admin_moolre_send_history(text, text, text, timestamptz, int) to authenticated;

-- ---------------------------------------------------------------- booking a MoMo refund that kept the charges

create or replace function phase1.finance_clear_moolre_refund(p_order_id uuid, p_refund_reference text, p_at timestamp with time zone, p_method text)
returns uuid language plpgsql security definer set search_path to 'phase1', 'public' as $function$
declare o record; v_charged numeric; v_fee numeric; v_pending numeric; v_fee_account text; v_out text; ev record; v_refunded numeric; v_send numeric; v_retained numeric;
begin
  select id, order_reference, amount, supplier_id, paid_at into o from phase1.orders where id = p_order_id;
  if o.id is null or o.paid_at < phase1.finance_start_at() then return null; end if;
  if exists (select 1 from phase1.finance_entries where kind = 'refund_paid' and reference = o.order_reference) then return null; end if;
  select amount into v_charged from phase1.payment_intents where order_id = o.id and status = 'succeeded' and provider = 'moolre' order by verified_at desc limit 1;
  if v_charged is null then return null; end if;
  v_fee := round(v_charged - o.amount, 2);
  v_pending := phase1.order_fee_pending(o.order_reference);
  v_fee_account := case when v_pending >= v_fee - 0.005 then 'fees_pending' else 'fee_income' end;
  if p_method = 'momo' then
    -- Sent from the Moolre wallet by the admin panel: the event says what they got and Moolre's send charge.
    select (e.metadata->>'refundAmount')::numeric as refunded, coalesce((e.metadata->>'sendFee')::numeric, 0) as send into ev
      from phase1.order_events e where e.order_id = o.id and e.event_type = 'refund.completed' and e.metadata->>'gateway' = 'moolre' and e.metadata->>'method' = 'momo'
      order by e.created_at desc limit 1;
    v_refunded := least(coalesce(ev.refunded, v_charged), v_charged); v_send := coalesce(ev.send, 0); v_retained := round(v_charged - v_refunded, 2);
    return phase1.finance_post('refund_paid', o.order_reference, p_at, v_refunded,
      jsonb_build_array(jsonb_build_object('account', 'refunds_due', 'amount', o.amount), jsonb_build_object('account', v_fee_account, 'amount', v_fee),
        jsonb_build_object('account', 'moolre_fees', 'amount', v_send), jsonb_build_object('account', 'moolre_held', 'amount', -(v_refunded + v_send)),
        jsonb_build_object('account', 'fee_income', 'amount', -v_retained)),
      'auto', o.supplier_id, 'Moolre payment refunded to MoMo from the Moolre wallet: ' || to_char(v_refunded, 'FM999990.00') || ' sent, Moolre charge ' || to_char(v_send, 'FM990.00')
        || case when v_retained > 0 then ', ' || to_char(v_retained, 'FM990.00') || ' kept for Moolre''s charges' else '' end || ' (ref ' || coalesce(p_refund_reference, '?') || ')',
      jsonb_build_object('refundReference', p_refund_reference, 'method', 'momo', 'gateway', 'moolre', 'fee', v_fee, 'refunded', v_refunded, 'sendFee', v_send, 'retained', v_retained), null);
  end if;
  v_out := case when p_method = 'wallet' then 'customer_wallets' else 'moolre_held' end;
  return phase1.finance_post('refund_paid', o.order_reference, p_at, v_charged,
    jsonb_build_array(jsonb_build_object('account', 'refunds_due', 'amount', o.amount), jsonb_build_object('account', v_fee_account, 'amount', v_fee), jsonb_build_object('account', v_out, 'amount', -v_charged)),
    'auto', o.supplier_id, case when p_method = 'wallet' then 'Moolre payment refunded to the customer''s wallet, fee included' else 'Moolre payment refunded by MoMo from the Moolre wallet, fee included (ref ' || coalesce(p_refund_reference, '?') || ')' end,
    jsonb_build_object('refundReference', p_refund_reference, 'method', p_method, 'gateway', 'moolre', 'fee', v_fee), null);
end $function$;

-- ---------------------------------------------------------------- the runner

do $$
begin
  if exists (select 1 from cron.job where jobname = 'moolre-sends') then perform cron.unschedule('moolre-sends'); end if;
  perform cron.schedule('moolre-sends', '* * * * *', 'select phase1.moolre_sends_collect()');
end $$;

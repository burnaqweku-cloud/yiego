-- Agent withdrawals paid from the Moolre wallet (27 Dec 2026, owner: "can we also do another option for Moolre, whereby
-- we can toggle off Paystack and Moolre will be the one to be paying them ... that one cedis will be our own, even though
-- Moolre has its own charges"; owner approved the picture). A switch picks Paystack or Moolre for agents' withdrawals
-- (site_settings agent_payout_paystack.via). With Moolre: "Pay with Moolre" on each waiting withdrawal, and auto-pay
-- sends from Moolre with the same checks as Paystack's. The agent's GH₵1 fee stays ours; Moolre's charge (1%, at least
-- GH₵0.50, at most GH₵5) is our cost. Paid only when Moolre confirms; one open or paid Moolre send per withdrawal; while
-- Moolre has it nobody can mark it paid, reject it, move it or send it by Paystack.

-- 1. Where things are kept --------------------------------------------------------------------------------------------
alter table phase1.agent_payouts add column if not exists send_via text;
alter table phase1.agent_payouts drop constraint if exists agent_payouts_send_via_check;
alter table phase1.agent_payouts add constraint agent_payouts_send_via_check check (send_via is null or send_via in ('paystack', 'moolre'));

alter table phase1.moolre_sends add column if not exists payout_id uuid references phase1.agent_payouts(id);
alter table phase1.moolre_sends add column if not exists auto boolean not null default false;
alter table phase1.moolre_sends drop constraint if exists moolre_sends_kind_check;
alter table phase1.moolre_sends add constraint moolre_sends_kind_check check (kind in ('refund', 'send', 'payout'));
alter table phase1.moolre_sends drop constraint if exists moolre_sends_purpose_check;
alter table phase1.moolre_sends add constraint moolre_sends_purpose_check
  check (purpose in ('refund', 'agent_payout', 'supplier_topup', 'expense', 'to_bank', 'to_bank2', 'owner_withdrawal'));
alter table phase1.moolre_sends drop constraint if exists moolre_sends_payout_check;
alter table phase1.moolre_sends add constraint moolre_sends_payout_check check (kind <> 'payout' or (payout_id is not null and purpose = 'agent_payout'));
create unique index if not exists moolre_sends_one_payout on phase1.moolre_sends (payout_id)
  where kind = 'payout' and state in ('sending', 'pending', 'unclear', 'success');

alter table phase1.moolre_name_checks add column if not exists payout_id uuid references phase1.agent_payouts(id);
create index if not exists moolre_name_checks_payout_idx on phase1.moolre_name_checks (payout_id) where payout_id is not null;

-- 2. Small helpers ------------------------------------------------------------------------------------------------------
create or replace function phase1.payout_settings()
returns jsonb language sql stable security definer set search_path = '' as $$
  select coalesce((select value from phase1.site_settings where key = 'agent_payout_paystack'), '{}'::jsonb)
$$;
revoke all on function phase1.payout_settings() from public, anon, authenticated;

-- Words of 3+ letters, any order or case: "KWAME A MENSAH" matches "Mensah Kwame" (same rule as namesMatch in rules.ts).
create or replace function phase1.payout_name_words(p text)
returns text[] language sql immutable set search_path = '' as $$
  select coalesce(array_agg(distinct w), '{}'::text[])
  from regexp_split_to_table(lower(regexp_replace(coalesce(p, ''), '[^A-Za-z[:space:]]', ' ', 'g')), '[[:space:]]+') w where length(w) >= 3
$$;
create or replace function phase1.payout_names_match(p_resolved text, p_given text)
returns boolean language sql immutable set search_path = '' as $$
  select case when cardinality(phase1.payout_name_words(p_given)) = 0 then null
    else phase1.payout_name_words(p_given) && phase1.payout_name_words(p_resolved) end
$$;

-- Moolre's name for a MoMo number (pg_net, public key). Service only; callers decide who may ask.
create or replace function phase1.moolre_validate_request(p_number text, p_network text)
returns bigint language plpgsql security definer set search_path = '' as $$
declare v_account text := phase1.moolre_credentials()->>'account';
begin
  if v_account is null then raise exception 'moolre_not_set_up'; end if;
  return net.http_post('https://api.moolre.com/open/transact/validate',
    jsonb_build_object('type', 1, 'receiver', p_number, 'channel', phase1.moolre_channel(p_network), 'currency', 'GHS', 'accountnumber', v_account), '{}'::jsonb,
    jsonb_build_object('Content-Type', 'application/json',
      'X-API-USER', (select decrypted_secret from vault.decrypted_secrets where name = 'MOOLRE_API_USER'),
      'X-API-KEY', (select decrypted_secret from vault.decrypted_secrets where name = 'MOOLRE_PUBKEY')), 20000);
end $$;
revoke all on function phase1.moolre_validate_request(text, text) from public, anon, authenticated;

create or replace function phase1.admin_moolre_name_check(p_number text, p_network text)
returns bigint language plpgsql security definer set search_path = '' as $$
declare v_uid uuid := auth.uid(); v_num text := phase1.moolre_momo_normal(p_number); v_req bigint; v_id bigint;
begin
  if not phase1.caller_is_admin(v_uid, true) then raise exception 'not_allowed'; end if;
  if v_num is null then raise exception 'bad_number'; end if;
  if p_network is null or p_network not in ('mtn', 'telecel', 'at') then raise exception 'bad_network'; end if;
  if (select count(*) from phase1.moolre_name_checks where requested_by = v_uid and requested_at > now() - interval '1 hour') >= 60 then raise exception 'too_many_checks'; end if;
  v_req := phase1.moolre_validate_request(v_num, p_network);
  insert into phase1.moolre_name_checks (momo_number, momo_network, request_id, requested_by) values (v_num, p_network, v_req, v_uid) returning id into v_id;
  delete from phase1.moolre_name_checks where requested_at < now() - interval '30 days' and payout_id is null;
  return v_id;
end $$;

-- 3. The switch -----------------------------------------------------------------------------------------------------------
-- One auto-pay switch for whichever pays. Paystack's sender reads only "auto", so while Moolre pays, "auto" is kept false
-- (Paystack's sweep and trigger stand down) and Moolre's own flag is "moolre_auto". Switching carries auto-pay across, and
-- auto-pay only ever picks up requests made after it took over (auto_since / moolre_auto_since).
create or replace function phase1.admin_payout_settings()
returns jsonb language plpgsql stable security definer set search_path = '' as $$
declare s jsonb := phase1.payout_settings(); v_via text := coalesce(s->>'via', 'paystack');
begin
  if not phase1.caller_is_admin(auth.uid(), false) then raise exception 'not_allowed'; end if;
  return jsonb_build_object('via', v_via,
    'auto', case when v_via = 'moolre' then coalesce((s->>'moolre_auto')::boolean, false) else coalesce((s->>'auto')::boolean, false) end,
    'max_auto', coalesce((s->>'max_auto')::numeric, 200), 'low_balance', coalesce((s->>'low_balance')::numeric, 100));
end $$;

create or replace function phase1.admin_set_payout_via(p_via text)
returns jsonb language plpgsql security definer set search_path = '' as $$
declare v_old jsonb := phase1.payout_settings(); v_new jsonb; v_auto boolean;
begin
  if not phase1.caller_is_admin(null, true) then raise exception 'not_allowed'; end if;
  if p_via is null or p_via not in ('paystack', 'moolre') then raise exception 'bad_via'; end if;
  if coalesce(v_old->>'via', 'paystack') = p_via then return v_old; end if;
  if p_via = 'moolre' then
    v_auto := coalesce((v_old->>'auto')::boolean, false);
    v_new := v_old || jsonb_build_object('via', 'moolre', 'auto', false, 'moolre_auto', v_auto)
      || case when v_auto then jsonb_build_object('moolre_auto_since', now()) else '{}'::jsonb end;
  else
    v_auto := coalesce((v_old->>'moolre_auto')::boolean, false);
    v_new := v_old || jsonb_build_object('via', 'paystack', 'moolre_auto', false, 'auto', v_auto)
      || case when v_auto then jsonb_build_object('auto_since', now()) else '{}'::jsonb end;
  end if;
  insert into phase1.site_settings (key, value, updated_at, updated_by) values ('agent_payout_paystack', v_new, now(), auth.uid())
  on conflict (key) do update set value = excluded.value, updated_at = now(), updated_by = auth.uid();
  insert into phase1.audit_logs (actor_user_id, action, target_type, before_value, after_value)
  values (auth.uid(), 'agent_payout_via_changed', 'site_settings', v_old, v_new);
  return v_new;
end $$;

-- Auto-pay on/off now applies to whichever pays (same name, so older copies of the page keep working).
create or replace function phase1.admin_set_payout_paystack(p_auto boolean)
returns jsonb language plpgsql security definer set search_path to 'phase1', 'public' as $function$
declare v_old jsonb; v_new jsonb;
begin
  if not phase1.caller_is_admin(null, true) then raise exception 'not_allowed'; end if;
  select value into v_old from phase1.site_settings where key = 'agent_payout_paystack';
  v_old := coalesce(v_old, '{"max_auto": 200, "low_balance": 100}'::jsonb);
  if coalesce(v_old->>'via', 'paystack') = 'moolre' then
    v_new := v_old || jsonb_build_object('moolre_auto', coalesce(p_auto, false), 'auto', false);
    if coalesce(p_auto, false) and not coalesce((v_old->>'moolre_auto')::boolean, false) then v_new := v_new || jsonb_build_object('moolre_auto_since', now()); end if;
  else
    v_new := v_old || jsonb_build_object('auto', coalesce(p_auto, false));
    if coalesce(p_auto, false) and not coalesce((v_old->>'auto')::boolean, false) then v_new := v_new || jsonb_build_object('auto_since', now()); end if;
  end if;
  insert into phase1.site_settings (key, value, updated_at, updated_by) values ('agent_payout_paystack', v_new, now(), auth.uid())
  on conflict (key) do update set value = excluded.value, updated_at = now(), updated_by = auth.uid();
  insert into phase1.audit_logs (actor_user_id, action, target_type, before_value, after_value)
  values (auth.uid(), 'agent_payout_paystack_auto', 'site_settings', v_old, v_new);
  return v_new;
end $function$;

-- 4. Sending a withdrawal from Moolre ---------------------------------------------------------------------------------------
create or replace function phase1.agent_payout_moolre_hold(p_payout uuid, p_reason text)
returns boolean language plpgsql security definer set search_path = '' as $$
declare po phase1.agent_payouts; v_who text;
begin
  update phase1.agent_payouts set ps_state = 'held', ps_message = left(p_reason, 300), ps_updated_at = now(), send_via = 'moolre'
  where id = p_payout and status::text in ('requested', 'approved') and ps_state is null returning * into po;
  if po.id is null then return false; end if;
  select coalesce(nullif(trim(store_name), ''), slug, 'An agent') into v_who from phase1.agents where id = po.agent_id;
  perform phase1.payout_owner_alert('payout_moolre_held:' || po.id, 'Withdrawal waiting for you',
    v_who || ' · GH₵' || to_char(po.net, 'FM999999990.00') || ' to ' || po.momo_number || '. Not sent by Moolre: ' || left(p_reason, 160));
  return true;
end $$;

-- What's in the way of paying a withdrawal from Moolre right now, or null.
create or replace function phase1.agent_payout_moolre_problem(po phase1.agent_payouts)
returns text language sql stable security definer set search_path = '' as $$
  select case
    when po.status::text not in ('requested', 'approved') then 'payout_not_open'
    when po.ps_state in ('sending', 'pending', 'otp', 'success') then case when po.send_via = 'moolre' then 'with_moolre' else 'with_paystack' end
    when exists (select 1 from phase1.agent_payout_transfers t where t.payout_id = po.id and t.state not in ('failed', 'reversed')) then 'with_paystack'
    when exists (select 1 from phase1.moolre_sends m where m.payout_id = po.id and m.state in ('sending', 'pending', 'unclear', 'success')) then 'with_moolre'
    when po.momo_network is null or po.momo_network not in ('mtn', 'telecel', 'at') then 'network_missing'
    when phase1.moolre_momo_normal(po.momo_number) is null then 'bad_number'
    when coalesce(po.net, 0) <= 0 then 'nothing_to_send'
  end
$$;
revoke all on function phase1.agent_payout_moolre_problem(phase1.agent_payouts) from public, anon, authenticated;

-- The one place a withdrawal leaves through Moolre (manual and auto). Row lock + checks + the send row before the request.
create or replace function phase1.agent_payout_moolre_start(p_payout uuid, p_by uuid, p_auto boolean, p_name_check bigint)
returns jsonb language plpgsql security definer set search_path = '' as $$
declare po phase1.agent_payouts; c phase1.moolre_name_checks; v_num text; v_charge numeric; v_bal numeric; v_problem text; v_id uuid := gen_random_uuid();
  v_ref text; v_req bigint; v_who text;
begin
  select * into po from phase1.agent_payouts where id = p_payout for update;
  if po.id is null then raise exception 'payout_not_found'; end if;
  v_problem := phase1.agent_payout_moolre_problem(po);
  if v_problem is not null then raise exception '%', v_problem; end if;
  if p_auto and po.ps_state is not null then raise exception 'auto_once'; end if;
  v_num := phase1.moolre_momo_normal(po.momo_number);
  select * into c from phase1.moolre_name_checks where id = p_name_check and momo_number = v_num and momo_network = po.momo_network
     and ok and read_at > now() - interval '15 minutes'
     and (case when p_auto then payout_id = po.id and requested_by is null else requested_by = p_by end);
  if c.id is null then raise exception 'name_not_checked'; end if;
  v_charge := phase1.moolre_send_fee(po.net);
  v_bal := phase1.moolre_latest_balance();
  if v_bal is not null and v_bal < po.net + v_charge then raise exception 'balance_low:%', v_bal; end if;
  select coalesce(nullif(trim(store_name), ''), slug, 'An agent') into v_who from phase1.agents where id = po.agent_id;
  v_ref := 'dymr_' || replace(v_id::text, '-', '');
  insert into phase1.moolre_sends (id, reference, kind, purpose, payout_id, note, momo_number, momo_network, resolved_name, amount, fee, auto, created_by)
  values (v_id, v_ref, 'payout', 'agent_payout', po.id, left(v_who, 120), v_num, po.momo_network, c.name, po.net, v_charge, coalesce(p_auto, false), p_by);
  -- Approved, so the agent can no longer cancel it while Moolre sends it.
  update phase1.agent_payouts set status = 'approved', reviewed_by = coalesce(reviewed_by, p_by), reviewed_at = coalesce(reviewed_at, now()),
    ps_state = 'sending', ps_message = null, ps_updated_at = now(), send_via = 'moolre'
  where id = po.id;
  v_req := phase1.moolre_transfer_request(v_ref, v_num, po.momo_network, po.net, 'DataYego earnings');
  update phase1.moolre_sends set request_id = v_req where id = v_id;
  insert into phase1.audit_logs (actor_user_id, action, target_type, target_id, after_value, reason)
  values (p_by, 'moolre_payout_started', 'agent_payout', po.id,
    jsonb_build_object('reference', v_ref, 'amount', po.net, 'charge', v_charge, 'number', v_num, 'name', c.name, 'auto', coalesce(p_auto, false)), 'Agent withdrawal from Moolre');
  return jsonb_build_object('id', v_id, 'reference', v_ref, 'amount', po.net, 'fee', v_charge);
end $$;
revoke all on function phase1.agent_payout_moolre_start(uuid, uuid, boolean, bigint) from public, anon, authenticated;

create or replace function phase1.admin_moolre_payout_preview(p_payout uuid)
returns jsonb language plpgsql security definer set search_path = '' as $$
declare po phase1.agent_payouts; v_who text; v_charge numeric;
begin
  if not phase1.caller_is_admin(auth.uid(), false) then raise exception 'not_allowed'; end if;
  select * into po from phase1.agent_payouts where id = p_payout;
  if po.id is null then raise exception 'payout_not_found'; end if;
  select coalesce(nullif(trim(store_name), ''), slug, 'An agent') into v_who from phase1.agents where id = po.agent_id;
  v_charge := phase1.moolre_send_fee(po.net);
  return jsonb_build_object('id', po.id, 'who', v_who, 'number', phase1.moolre_momo_normal(po.momo_number), 'network', po.momo_network, 'given_name', po.momo_name,
    'amount', po.amount, 'fee', po.fee, 'net', po.net, 'charge', v_charge, 'keep', round(coalesce(po.fee, 0) - v_charge, 2),
    'balance', phase1.moolre_latest_balance(), 'problem', phase1.agent_payout_moolre_problem(po));
end $$;

create or replace function phase1.admin_moolre_payout_start(p_payout uuid, p_name_check bigint)
returns jsonb language plpgsql security definer set search_path = '' as $$
begin
  if not phase1.caller_is_admin(auth.uid(), true) then raise exception 'not_allowed'; end if;
  return phase1.agent_payout_moolre_start(p_payout, auth.uid(), false, p_name_check);
end $$;

-- 5. Auto-pay from Moolre -------------------------------------------------------------------------------------------------
-- First the checks that need no network, then Moolre's name for the number; the decision is made by agent_payout_moolre_auto_run
-- (every minute, from moolre_sends_collect) once Moolre has answered. Same rules and order as Paystack's autoHoldReason.
create or replace function phase1.agent_payout_moolre_auto_begin(p_payout uuid)
returns text language plpgsql security definer set search_path = '' as $$
declare po phase1.agent_payouts; s jsonb := phase1.payout_settings(); v_max numeric := coalesce((s->>'max_auto')::numeric, 200); v_reason text; v_num text; v_req bigint;
begin
  select * into po from phase1.agent_payouts where id = p_payout;
  if po.id is null or po.status::text <> 'requested' or po.ps_state is not null then return 'skip'; end if;
  if exists (select 1 from phase1.moolre_name_checks where payout_id = po.id) or exists (select 1 from phase1.moolre_sends where payout_id = po.id) then return 'skip'; end if;
  v_num := phase1.moolre_momo_normal(po.momo_number);
  v_reason := case
    when po.momo_network is null or po.momo_network not in ('mtn', 'telecel', 'at') then 'No MoMo network chosen.'
    when v_num is null then 'The payout number is not a MoMo number.'
    when coalesce(po.net, 0) <= 0 then 'Nothing to send.'
    when po.net > v_max then 'Above the auto-pay limit of GH₵' || to_char(v_max, 'FM999990.00') || '.'
    when exists (select 1 from phase1.agent_payout_number_changes x where x.agent_id = po.agent_id and x.created_at > now() - interval '24 hours') then 'Payout number was changed in the last 24 hours.'
    when phase1.moolre_credentials()->>'account' is null then 'Moolre is not set up.'
  end;
  if v_reason is not null then perform phase1.agent_payout_moolre_hold(po.id, v_reason); return 'held'; end if;
  v_req := phase1.moolre_validate_request(v_num, po.momo_network);
  insert into phase1.moolre_name_checks (momo_number, momo_network, request_id, requested_by, payout_id) values (v_num, po.momo_network, v_req, null, po.id);
  return 'checking';
end $$;
revoke all on function phase1.agent_payout_moolre_auto_begin(uuid) from public, anon, authenticated;

create or replace function phase1.agent_payout_moolre_auto_run()
returns int language plpgsql security definer set search_path = '' as $$
declare s jsonb := phase1.payout_settings(); c record; po phase1.agent_payouts; v_state text; v_name text; v_match boolean; v_reason text;
  v_bal numeric; v_charge numeric; n int := 0;
begin
  if coalesce(s->>'via', 'paystack') <> 'moolre' or not coalesce((s->>'moolre_auto')::boolean, false) then return 0; end if;
  for c in select nc.id, nc.payout_id from phase1.moolre_name_checks nc join phase1.agent_payouts p on p.id = nc.payout_id
     where nc.payout_id is not null and nc.requested_by is null and nc.requested_at > now() - interval '1 hour'
       and p.status::text = 'requested' and p.ps_state is null
       and not exists (select 1 from phase1.moolre_sends m where m.payout_id = nc.payout_id)
       and nc.id = (select max(x.id) from phase1.moolre_name_checks x where x.payout_id = nc.payout_id)
     order by nc.id limit 10 for update of nc skip locked loop
    v_state := phase1.moolre_name_check_collect(c.id);
    if v_state = 'waiting' then continue; end if;
    select * into po from phase1.agent_payouts where id = c.payout_id;
    select name into v_name from phase1.moolre_name_checks where id = c.id;
    v_match := phase1.payout_names_match(v_name, po.momo_name);
    v_charge := phase1.moolre_send_fee(po.net);
    v_bal := phase1.moolre_latest_balance();
    v_reason := case
      when v_state <> 'found' then 'Moolre could not find ' || po.momo_number || ' on that network. Check the number and network.'
      when v_match is null then 'No name on the withdrawal to compare with ' || v_name || '.'
      when not v_match then 'Name on the MoMo is ' || v_name || ', the agent gave ' || po.momo_name || '.'
      when v_bal is null then 'Could not read the Moolre balance.'
      when v_bal < po.net + v_charge then 'Moolre balance is GH₵' || to_char(v_bal, 'FM999990.00') || '. Top up to pay it.'
    end;
    if v_reason is not null then
      perform phase1.agent_payout_moolre_hold(po.id, v_reason);
    else
      begin
        perform phase1.agent_payout_moolre_start(po.id, null, true, c.id);
      exception when others then
        perform phase1.agent_payout_moolre_hold(po.id, left(sqlerrm, 200));
      end;
    end if;
    n := n + 1;
  end loop;
  -- Requests a wake-up missed: only those made since Moolre auto-pay took over, at least a minute old.
  for c in select p.id from phase1.agent_payouts p
     where p.status::text = 'requested' and p.ps_state is null
       and p.created_at >= coalesce((s->>'moolre_auto_since')::timestamptz, now()) and p.created_at < now() - interval '1 minute'
       and not exists (select 1 from phase1.moolre_name_checks x where x.payout_id = p.id)
       and not exists (select 1 from phase1.moolre_sends m where m.payout_id = p.id)
     order by p.created_at limit 10 loop
    perform phase1.agent_payout_moolre_auto_begin(c.id);
    n := n + 1;
  end loop;
  return n;
end $$;
revoke all on function phase1.agent_payout_moolre_auto_run() from public, anon, authenticated;

-- New withdrawal: whichever pays, if its auto-pay is on.
create or replace function phase1.agent_payout_paystack_auto_trigger()
returns trigger language plpgsql security definer set search_path to 'phase1', 'public' as $function$
declare s jsonb := phase1.payout_settings();
begin
  if new.status::text = 'requested' then
    if coalesce(s->>'via', 'paystack') = 'moolre' then
      if coalesce((s->>'moolre_auto')::boolean, false) then perform phase1.agent_payout_moolre_auto_begin(new.id); end if;
    elsif coalesce((s->>'auto')::boolean, false) then
      perform phase1.agent_payout_paystack_call(jsonb_build_object('action', 'auto', 'payoutId', new.id));
    end if;
  end if;
  return new;
exception when others then return new; -- never blocks a withdrawal request
end $function$;

-- Paystack's claim marks the withdrawal as Paystack's, so the page knows whose words to use.
do $do$
declare v_def text;
begin
  v_def := pg_get_functiondef('phase1.agent_payout_paystack_claim(uuid,uuid,boolean,text)'::regprocedure);
  if position('send_via' in v_def) = 0 then
    v_def := replace(v_def, $a$ps_state = 'sending', ps_message = null, ps_updated_at = now()
  where id = po.id;$a$, $a$ps_state = 'sending', ps_message = null, ps_updated_at = now(), send_via = 'paystack'
  where id = po.id;$a$);
    if position('send_via' in v_def) = 0 then raise exception 'agent_payout_paystack_claim text not found'; end if;
    -- Never claim a withdrawal Moolre has.
    v_def := replace(v_def, $a$  if po.ps_state in ('sending', 'pending', 'otp', 'success') then raise exception 'already_with_paystack: %', po.ps_state; end if;$a$,
      $a$  if po.ps_state in ('sending', 'pending', 'otp', 'success') then raise exception 'already_with_paystack: %', po.ps_state; end if;
  if exists (select 1 from phase1.moolre_sends m where m.payout_id = po.id and m.state in ('sending', 'pending', 'unclear', 'success')) then raise exception 'with_moolre: Moolre is sending this withdrawal'; end if;$a$);
    if position('with_moolre' in v_def) = 0 then raise exception 'agent_payout_paystack_claim guard text not found'; end if;
    execute v_def;
  end if;
end $do$;

revoke all on function phase1.admin_payout_settings() from public, anon;
revoke all on function phase1.admin_set_payout_via(text) from public, anon;
revoke all on function phase1.admin_moolre_payout_preview(uuid) from public, anon;
revoke all on function phase1.admin_moolre_payout_start(uuid, bigint) from public, anon;
grant execute on function phase1.admin_payout_settings(), phase1.admin_set_payout_via(text), phase1.admin_moolre_payout_preview(uuid),
  phase1.admin_moolre_payout_start(uuid, bigint) to authenticated;
revoke all on function phase1.agent_payout_moolre_hold(uuid, text) from public, anon, authenticated;

-- 6. Moolre sends: payouts finish, auto-pay runs every minute, lists show them -----------------------------------
create or replace function phase1.moolre_send_finish(p_id uuid, p_state text, p_txid text, p_fee numeric, p_message text)
returns text language plpgsql security definer set search_path = '' as $$
declare s phase1.moolre_sends; v_fee numeric; v_to text; v_label text; v_entry uuid; po phase1.agent_payouts; v_who text;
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
    elsif s.kind = 'payout' then
      select * into po from phase1.agent_payouts where id = s.payout_id for update;
      select coalesce(nullif(trim(store_name), ''), slug, 'An agent') into v_who from phase1.agents where id = po.agent_id;
      if po.status::text in ('requested', 'approved') then
        update phase1.agent_payouts set status = 'paid', paid_at = now(), paid_reference = coalesce(p_txid, s.reference), paid_from = 'moolre', paid_charge = v_fee,
          ps_state = 'success', ps_message = null, ps_updated_at = now(), send_via = 'moolre',
          reviewed_by = coalesce(reviewed_by, s.created_by), reviewed_at = coalesce(reviewed_at, now())
        where id = po.id;
        -- The agent's withdrawal fee is ours and Moolre's charge is our cost (owner, 27 Dec 2026).
        v_entry := phase1.finance_post('agent_payout', po.id::text, now(), po.amount,
          jsonb_build_array(jsonb_build_object('account', 'owed_to_agents', 'amount', po.amount),
            jsonb_build_object('account', 'moolre_held', 'amount', -(po.net + v_fee)),
            jsonb_build_object('account', 'moolre_fees', 'amount', v_fee),
            jsonb_build_object('account', 'agent_payout_fees', 'amount', -po.fee)),
          'auto', null, 'Agent payout to ' || po.momo_number || ' from the Moolre wallet (' || coalesce(p_txid, s.reference) || ')',
          jsonb_build_object('agent_id', po.agent_id, 'fee', po.fee, 'paid_from', 'moolre', 'moolre_charge', v_fee, 'reference', s.reference,
            'moolre_txid', p_txid, 'auto', s.auto), s.created_by);
        update phase1.moolre_sends set entry_id = v_entry where id = s.id;
        if s.auto then
          perform phase1.payout_owner_alert('payout_moolre_paid:' || po.id, 'Agent paid by Moolre',
            'Sent GH₵' || to_char(po.net, 'FM999999990.00') || ' to ' || v_who || ' · ' || po.momo_number || coalesce(' (' || s.resolved_name || ')', '') || '.');
        end if;
        begin perform phase1.agent_payout_paystack_call(jsonb_build_object('action', 'paid_email', 'payoutId', po.id)); exception when others then null; end;
      else
        perform phase1.payout_owner_alert('payout_moolre_odd:' || s.id, 'Check a Moolre payout',
          'Moolre paid GH₵' || to_char(s.amount, 'FM999999990.00') || ' to ' || s.momo_number || ' (' || coalesce(v_who, 'an agent') || '), but that withdrawal was already ' || coalesce(po.status::text, 'gone') || '. Check it.');
      end if;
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
  if s.kind = 'payout' then
    update phase1.agent_payouts set ps_state = 'failed', ps_message = left(coalesce(p_message, 'Moolre could not send it'), 300), ps_updated_at = now()
    where id = s.payout_id and status::text in ('requested', 'approved') and send_via = 'moolre' and ps_state in ('sending', 'pending');
    select coalesce(nullif(trim(a.store_name), ''), a.slug, 'an agent') into v_who from phase1.agent_payouts p join phase1.agents a on a.id = p.agent_id where p.id = s.payout_id;
    perform phase1.payout_owner_alert('payout_moolre_failed:' || s.id, 'Moolre payout failed',
      'Moolre could not pay GH₵' || to_char(s.amount, 'FM999990.00') || ' to ' || coalesce(v_who, 'an agent') || ' · ' || s.momo_number || ': ' || left(coalesce(p_message, 'failed'), 120) || '. Nothing left the Moolre wallet. It is back on Waiting.');
    return 'failed';
  end if;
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
  begin perform phase1.agent_payout_moolre_auto_run(); exception when others then null; end;
  return n;
end $$;

create or replace function phase1.moolre_name_check_collect(p_id bigint)
returns text language plpgsql security definer set search_path = '' as $$
declare c phase1.moolre_name_checks; v_status int; v_content text; v_error text; v jsonb; v_name text;
begin
  select * into c from phase1.moolre_name_checks where id = p_id for update;
  if c.id is null then return 'not_found'; end if;
  if c.read_at is null then
    select h.status_code, h.content, h.error_msg into v_status, v_content, v_error from net._http_response h where h.id = c.request_id;
    if not found then
      if c.requested_at < now() - interval '40 seconds' then
        update phase1.moolre_name_checks set read_at = now(), ok = false, note = 'Moolre did not answer' where id = c.id returning * into c;
      else
        return 'waiting';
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
  return case when c.ok then 'found' else 'not_found' end;
end $$;
revoke all on function phase1.moolre_name_check_collect(bigint) from public, anon, authenticated;

create or replace function phase1.admin_moolre_name_result(p_id bigint)
returns jsonb language plpgsql security definer set search_path = '' as $$
declare c phase1.moolre_name_checks; v_state text;
begin
  if not phase1.caller_is_admin(auth.uid(), true) then raise exception 'not_allowed'; end if;
  if not exists (select 1 from phase1.moolre_name_checks where id = p_id and requested_by = auth.uid()) then raise exception 'not_found'; end if;
  v_state := phase1.moolre_name_check_collect(p_id);
  if v_state = 'waiting' then return jsonb_build_object('state', 'waiting'); end if;
  select * into c from phase1.moolre_name_checks where id = p_id;
  return jsonb_build_object('state', v_state, 'name', c.name, 'note', c.note, 'number', c.momo_number, 'network', c.momo_network);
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
  if v_state not in ('all', 'paid', 'failed') or v_kind not in ('all', 'refund', 'agent_payout', 'supplier_topup', 'expense', 'bank', 'owner_withdrawal') then raise exception 'bad_filter'; end if;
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
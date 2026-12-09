-- Agents say which network their payout MoMo number is on (owner, 9 Dec 2026: Fred Data hub's GH₵20 went out as MTN
-- to a Telecel MoMo number and never arrived; "anybody that wants to request for payout ... should be able to put the
-- network of their payout mobile number"). The prefix can't be trusted (ported numbers keep their old prefix), so the
-- agent picks it, once. Agents who saved a number before this are asked on the Earnings page before they can withdraw.
--   agents.momo_network / agent_payouts.momo_network   'mtn' | 'telecel' | 'at'
--   agent_set_payout_number(number, name, network)    new number + its network (the 2-argument one stays for older
--                                                     copies of the site; a new number saved that way has no network,
--                                                     so the agent is asked again)
--   agent_set_payout_network(network)                 the network of the number already saved
--   agent_request_payout                              copies the network onto the withdrawal
-- Withdrawing without a network is refused by 20261209b_payout_network_required.sql, applied once the site is published.

alter table phase1.agents add column if not exists momo_network text;
alter table phase1.agent_payouts add column if not exists momo_network text;
alter table phase1.agent_payout_number_changes add column if not exists old_network text;
alter table phase1.agent_payout_number_changes add column if not exists new_network text;
do $$ begin
  alter table phase1.agents add constraint agents_momo_network_check check (momo_network in ('mtn', 'telecel', 'at'));
exception when duplicate_object then null; end $$;
do $$ begin
  alter table phase1.agent_payouts add constraint agent_payouts_momo_network_check check (momo_network in ('mtn', 'telecel', 'at'));
exception when duplicate_object then null; end $$;

create or replace function phase1.payout_network_normal(p text)
returns text language sql immutable as $$
  select case lower(btrim(coalesce(p, '')))
    when 'mtn' then 'mtn'
    when 'telecel' then 'telecel' when 'vodafone' then 'telecel'
    when 'at' then 'at' when 'airteltigo' then 'at'
    else null end
$$;

-- The one place a payout number changes. p_network null keeps the saved network only when the number is unchanged.
drop function if exists phase1.agent_payout_number_apply(uuid, text, text, text, uuid);
create or replace function phase1.agent_payout_number_apply(p_agent uuid, p_number text, p_name text, p_source text, p_by uuid default null, p_network text default null)
returns jsonb language plpgsql security definer set search_path = phase1, public as $$
declare a phase1.agents; v_num text; v_name text; v_net text; v_moved int := 0;
begin
  select * into a from phase1.agents where id = p_agent for update;
  if a.id is null then raise exception 'not_an_agent'; end if;
  v_num := phase1.payout_number_normal(p_number);
  if v_num is null then raise exception 'bad_momo_number'; end if;
  v_name := nullif(btrim(regexp_replace(coalesce(p_name, ''), '\s+', ' ', 'g')), '');
  if v_name is null or length(v_name) < 3 or length(v_name) > 80 then raise exception 'bad_momo_name'; end if;
  if p_network is not null then
    v_net := phase1.payout_network_normal(p_network);
    if v_net is null then raise exception 'bad_momo_network'; end if;
  elsif v_num = coalesce(a.momo_number, '') then
    v_net := a.momo_network;
  end if;
  if v_num = coalesce(a.momo_number, '') and v_name = coalesce(a.momo_name, '') and v_net is not distinct from a.momo_network then
    return jsonb_build_object('number', v_num, 'name', v_name, 'network', v_net, 'changed', false, 'moved', 0);
  end if;
  update phase1.agents set momo_number = v_num, momo_name = v_name, momo_network = v_net, updated_at = now() where id = a.id;
  update phase1.agent_payouts set momo_number = v_num, momo_name = v_name, momo_network = v_net,
    note = btrim(coalesce(note, '') || ' Payout number changed by the agent to ' || v_num || coalesce(' (' || v_net || ')', '') || ' before it was paid.')
  where agent_id = a.id and status in ('requested', 'approved');
  get diagnostics v_moved = row_count;
  insert into phase1.agent_payout_number_changes (agent_id, old_number, new_number, old_name, new_name, old_network, new_network, source, changed_by, moved_payouts)
  values (a.id, a.momo_number, v_num, a.momo_name, v_name, a.momo_network, v_net, p_source, coalesce(p_by, auth.uid()), v_moved);
  -- Tell the agent's phones, so a change they didn't make doesn't go unnoticed.
  if a.momo_number is not null and a.momo_number <> v_num then
    begin
      perform phase1.push_enqueue('alert', 'payout_number:' || a.id || ':' || extract(epoch from now())::bigint, 'Payout number changed',
        'Your earnings will now be paid to ' || left(v_num, 3) || '****' || right(v_num, 3) || '. If you didn''t do this, contact support now.',
        '/agent/earnings', null, null, a.user_id);
    exception when others then null;
    end;
  end if;
  return jsonb_build_object('number', v_num, 'name', v_name, 'network', v_net, 'changed', true, 'moved', v_moved);
end $$;

create or replace function phase1.agent_set_payout_number(p_number text, p_name text, p_network text)
returns jsonb language plpgsql security definer set search_path = phase1, public as $$
declare a phase1.agents;
begin
  if auth.uid() is null then raise exception 'not_signed_in'; end if;
  select * into a from phase1.agents where user_id = auth.uid() order by created_at limit 1;
  if a.id is null then raise exception 'not_an_agent'; end if;
  if phase1.payout_network_normal(p_network) is null then raise exception 'bad_momo_network'; end if;
  if (select count(*) from phase1.agent_payout_number_changes where agent_id = a.id and created_at > now() - interval '1 day') >= 5 then
    raise exception 'too_many_changes';
  end if;
  return phase1.agent_payout_number_apply(a.id, p_number, p_name, 'agent', null, p_network);
end $$;

-- Only the network of the number already saved (agents who saved a number before 9 Dec 2026).
create or replace function phase1.agent_set_payout_network(p_network text)
returns jsonb language plpgsql security definer set search_path = phase1, public as $$
declare a phase1.agents; v_net text; v_moved int := 0;
begin
  if auth.uid() is null then raise exception 'not_signed_in'; end if;
  select * into a from phase1.agents where user_id = auth.uid() order by created_at limit 1 for update;
  if a.id is null then raise exception 'not_an_agent'; end if;
  if a.momo_number is null then raise exception 'momo_number_missing'; end if;
  v_net := phase1.payout_network_normal(p_network);
  if v_net is null then raise exception 'bad_momo_network'; end if;
  if v_net is not distinct from a.momo_network then
    return jsonb_build_object('number', a.momo_number, 'network', v_net, 'changed', false, 'moved', 0);
  end if;
  if (select count(*) from phase1.agent_payout_number_changes where agent_id = a.id and created_at > now() - interval '1 day') >= 5 then
    raise exception 'too_many_changes';
  end if;
  update phase1.agents set momo_network = v_net, updated_at = now() where id = a.id;
  update phase1.agent_payouts set momo_network = v_net where agent_id = a.id and status in ('requested', 'approved');
  get diagnostics v_moved = row_count;
  insert into phase1.agent_payout_number_changes (agent_id, old_number, new_number, old_name, new_name, old_network, new_network, source, changed_by, moved_payouts)
  values (a.id, a.momo_number, a.momo_number, a.momo_name, a.momo_name, a.momo_network, v_net, 'agent_network', auth.uid(), v_moved);
  return jsonb_build_object('number', a.momo_number, 'network', v_net, 'changed', true, 'moved', v_moved);
end $$;

-- The withdrawal carries the network it must be sent on.
create or replace function phase1.agent_request_payout(p_amount numeric)
returns jsonb language plpgsql security definer set search_path = phase1, public as $$
declare g record; plan jsonb; v_min numeric; v_rate numeric; v_feemin numeric; v_fee numeric; v_id uuid;
begin
  select * into g from phase1.agents where user_id=auth.uid(); if g.id is null then raise exception 'not_an_agent'; end if;
  if g.momo_number is null then raise exception 'momo_number_missing'; end if;
  select value into plan from phase1.site_settings where key='agent_plan';
  v_min := (plan->>'payout_minimum')::numeric; v_rate := (plan->>'payout_fee_rate')::numeric; v_feemin := (plan->>'payout_fee_minimum')::numeric;
  if p_amount < v_min then raise exception 'below_minimum:%', v_min; end if;
  if p_amount > g.earnings_balance then raise exception 'insufficient_earnings'; end if;
  if exists (select 1 from phase1.agent_payouts where agent_id=g.id and status in ('requested','approved')) then raise exception 'payout_already_pending'; end if;
  v_fee := greatest(round(p_amount * v_rate, 2), v_feemin);
  insert into phase1.agent_payouts (agent_id, amount, fee, net, momo_number, momo_name, momo_network) values (g.id, p_amount, v_fee, p_amount - v_fee, g.momo_number, g.momo_name, g.momo_network) returning id into v_id;
  perform phase1.agent_ledger_post(g.id, 'debit', 'payout', p_amount, v_id::text, 'Payout requested (held)');
  return jsonb_build_object('id', v_id, 'amount', p_amount, 'fee', v_fee, 'net', p_amount - v_fee);
end $$;

revoke execute on function phase1.agent_payout_number_apply(uuid, text, text, text, uuid, text) from public, anon, authenticated;
revoke execute on function phase1.agent_set_payout_number(text, text, text) from public, anon;
grant execute on function phase1.agent_set_payout_number(text, text, text) to authenticated;
revoke execute on function phase1.agent_set_payout_network(text) from public, anon;
grant execute on function phase1.agent_set_payout_network(text) to authenticated;
grant execute on function phase1.payout_network_normal(text) to authenticated;

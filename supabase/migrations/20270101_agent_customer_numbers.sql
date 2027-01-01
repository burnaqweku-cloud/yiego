-- 1 Jan 2027 (owner): agents can download their own customers' numbers, to tell them about offers themselves
-- (no texts from our SMS credit). Strictly their own store: every paid data order and paid service (AFA etc.) whose
-- agent_id is this agent, which covers buyers on their store and their own buys from the dashboard. Orders sold by a
-- sub-agent's store carry the sub-agent's agent_id, so they never appear in the parent's list.
-- Staff of the agent see the same list as the agent (same rule as agent_customers).
create or replace function phase1.agent_customer_numbers()
 returns jsonb
 language sql
 stable security definer
 set search_path to 'phase1', 'public'
as $function$
  with me as (select coalesce(
      (select a.id from phase1.agents a where a.user_id = auth.uid() order by a.created_at limit 1),
      (select s.agent_id from phase1.agent_staff s where s.user_id = auth.uid() and s.removed_at is null limit 1)) as id),
  bought as (
    select o.recipient_phone_normalized as phone, coalesce(o.paid_at, o.created_at) as at
    from phase1.orders o
    where o.agent_id = (select id from me) and o.payment_status = 'succeeded' and o.recipient_phone_normalized ~ '^0[0-9]{9}$'
    union all
    select s.phone, coalesce(s.paid_at, s.created_at)
    from phase1.service_orders s
    where s.agent_id = (select id from me) and s.paid_at is not null and s.phone ~ '^0[0-9]{9}$')
  select coalesce(jsonb_agg(jsonb_build_object('phone', x.phone, 'orders', x.n, 'last_order', x.last_at) order by x.last_at desc), '[]'::jsonb)
  from (select phone, count(*) as n, max(at) as last_at from bought group by phone) x
  where (select id from me) is not null
$function$;

revoke all on function phase1.agent_customer_numbers() from public, anon;
grant execute on function phase1.agent_customer_numbers() to authenticated;

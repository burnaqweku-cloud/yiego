-- DataSika delivery tracking (12 Dec 2026). Returns the orders DataSika has accepted, least recently asked about first
-- (never-asked first), so every order gets its turn within Supabase's 30-calls-per-run limit. A failed ask is logged as
-- action 'check_order_status_error' so it still counts as asked.
create or replace function phase1.datasika_poll_queue(p_limit integer default 25)
returns table (id uuid, order_reference text, status text, supplier_status text, supplier_purchase_id text,
               network_id uuid, product_id uuid, supplier_id uuid, last_poll timestamptz)
language sql stable security definer set search_path to ''
as $$
  select o.id, o.order_reference, o.status::text, o.supplier_status, o.supplier_purchase_id,
         o.network_id, o.product_id, o.supplier_id, lp.last_poll
    from phase1.orders o
    join phase1.suppliers s on s.id = o.supplier_id and s.code = 'datasika'
    left join lateral (
      select max(l.created_at) as last_poll from phase1.supplier_api_logs l
       where l.order_id = o.id and l.action in ('check_order_status', 'check_order_status_error')) lp on true
   where o.status::text in ('processing', 'pending_supplier')
     and o.supplier_purchase_id is not null
     and (o.admin_resolution_status is null or o.admin_resolution_status <> 'awaiting_verification')
   order by lp.last_poll asc nulls first, o.updated_at asc
   limit greatest(0, least(coalesce(p_limit, 25), 100));
$$;
revoke all on function phase1.datasika_poll_queue(integer) from public, anon, authenticated;
grant execute on function phase1.datasika_poll_queue(integer) to service_role;
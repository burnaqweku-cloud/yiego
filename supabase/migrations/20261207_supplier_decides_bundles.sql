-- A network's bundles are the bundles of the supplier it is switched to (7 Dec 2026, owner: "If I switch on the instant
-- data own bundle should be the one showing it. If I switch on data [sika] one should be the one that is switched on";
-- no backup supplier). A bundle is on sale only when the supplier that would deliver it (the bundle's own "Always via"
-- supplier, else the network's "Delivered by" supplier) sells it: an active mapping for that supplier, and the supplier
-- active. phase1.product_routable is that one rule; it decides what customers, stores and agents can see (row security
-- on data_products: admins still see everything) and what can be ordered (orders_availability_guard refuses the rest,
-- whoever inserts the order). Nothing changes until a network is switched: on 7 Dec 2026 every active bundle had its
-- supplier's mapping.
--
-- AirtelTigo and Telecel through DataSika: DataSika's adapter only took MTN until now. The repo's adapter takes all
-- three networks, but most functions that send orders still run older copies that refuse anything but MTN before
-- asking DataSika (preflight 'datasika_mtn_only': nothing is sent, nothing charged). Such a refusal is turned straight
-- back into a queued order for DataSika's own sender (sync-datasika-order-status, which runs the new adapter), at most
-- 10 times per order, so the customer's order goes out within a minute instead of waiting in Needs review.
--
-- Also: api_route's sender for DataSika (and EmmaDataKing) comes from phase1.supplier_sender, the same list Moolre uses;
-- it used to know only DataBundlesHub and InstantData.

create or replace function phase1.product_routable(p_product uuid)
returns boolean language sql stable security definer set search_path to 'phase1', 'public' as $$
  select exists (
    select 1 from phase1.data_products p join phase1.networks n on n.id = p.network_id
      join phase1.supplier_product_mappings m on m.product_id = p.id and m.supplier_id = coalesce(p.forced_supplier_id, n.preferred_supplier_id) and m.is_active
      join phase1.suppliers s on s.id = m.supplier_id and s.status = 'active'
    where p.id = p_product)
$$;
grant execute on function phase1.product_routable(uuid) to anon, authenticated, service_role;

drop policy if exists data_products_anon_active_read on phase1.data_products;
create policy data_products_anon_active_read on phase1.data_products for select to anon
  using (is_active = true and phase1.product_routable(id));
drop policy if exists data_products_authenticated_read on phase1.data_products;
create policy data_products_authenticated_read on phase1.data_products for select to authenticated
  using ((is_active = true and phase1.product_routable(id)) or (select private.is_phase1_admin()));

create or replace function phase1.orders_availability_guard()
returns trigger language plpgsql as $$
declare v_reason text;
begin
  select coalesce(case when n.is_paused then n.pause_reason end, case when p.is_paused then p.pause_reason end) into v_reason
  from phase1.data_products p join phase1.networks n on n.id=p.network_id where p.id=new.product_id and (n.is_paused or p.is_paused);
  if v_reason is not null then raise exception 'bundle_unavailable: %', v_reason; end if;
  -- The supplier this network is switched to does not sell this bundle.
  if new.product_id is not null and not phase1.product_routable(new.product_id) then
    raise exception 'bundle_unavailable: This bundle is not available right now.';
  end if;
  return new;
end $$;

create or replace function phase1.orders_datasika_route_requeue()
returns trigger language plpgsql security definer set search_path to 'phase1', 'public' as $$
declare v_ds uuid; v_n int;
begin
  if new.status::text <> 'failed_needs_review' or coalesce(new.failure_reason, '') <> 'preflight_datasika_mtn_only'
     or new.payment_status::text <> 'succeeded' or new.supplier_purchase_id is not null or new.supplier_order_reference is not null then
    return new;
  end if;
  select id into v_ds from phase1.suppliers where code = 'datasika';
  select count(*) into v_n from phase1.order_events where order_id = new.id and event_type = 'supplier.datasika_requeue';
  if v_ds is null or v_n >= 10 then return new; end if;
  new.status := 'processing';
  new.failure_reason := null;
  new.supplier_id := v_ds;
  new.supplier_retry_after := now() + interval '3 seconds';
  insert into phase1.order_events (order_id, event_type, from_status, to_status, message, metadata)
  values (new.id, 'supplier.datasika_requeue', old.status::text, 'processing',
    'Handed to DataSika''s own sender (this copy of the sender only knew DataSika for MTN). Nothing was sent or charged.',
    jsonb_build_object('attempt', v_n + 1));
  perform phase1.api_wake_sender(v_ds, 'sync-datasika-order-status');
  return new;
end $$;
drop trigger if exists zz_orders_datasika_requeue_trg on phase1.orders;
create trigger zz_orders_datasika_requeue_trg before update on phase1.orders
  for each row when (new.failure_reason = 'preflight_datasika_mtn_only') execute function phase1.orders_datasika_route_requeue();

create or replace function phase1.api_route(p_product uuid)
returns jsonb language plpgsql stable security definer set search_path to 'phase1', 'public' as $$
declare p phase1.data_products; n phase1.networks; v_supplier uuid; m record;
begin
  select * into p from phase1.data_products where id = p_product;
  select * into n from phase1.networks where id = p.network_id;
  v_supplier := coalesce(p.forced_supplier_id, n.preferred_supplier_id);
  select mp.supplier_price, s.code, s.id into m from phase1.supplier_product_mappings mp join phase1.suppliers s on s.id = mp.supplier_id
   where mp.product_id = p_product and mp.supplier_id = v_supplier and mp.is_active and s.status = 'active' order by mp.id limit 1;
  if m.id is null then return null; end if;
  return jsonb_build_object('supplier_id', m.id, 'code', m.code, 'cost', coalesce(m.supplier_price, p.cost_price),
    'sender', coalesce(case m.code when 'databundleshub' then 'sync-dbh-order-status' when 'instantdatagh' then 'sync-instantdata-order-status' end, phase1.supplier_sender(m.code)));
end $$;

-- DataSika's AirtelTigo and Telecel bundles, at its live prices of 7 Dec 2026 (its /api-catalog). Only sizes we sell
-- and DataSika sells; it buys by its own product id, looked up live by network + size at each purchase.
insert into phase1.supplier_product_mappings (product_id, supplier_id, supplier_network_code, supplier_capacity, supplier_price, is_active)
select p.id, s.id, v.net, v.gb::text, v.price, true
from (values ('AirtelTigo', 1, 3.80), ('AirtelTigo', 2, 7.80), ('AirtelTigo', 5, 19.30), ('AirtelTigo', 10, 37.50), ('AirtelTigo', 30, 111.50), ('AirtelTigo', 50, 184.50),
             ('Telecel', 10, 36.50), ('Telecel', 15, 55.00), ('Telecel', 20, 72.50), ('Telecel', 30, 108.00), ('Telecel', 40, 143.50), ('Telecel', 50, 178.00)) v(net, gb, price)
join phase1.networks n on n.name = v.net
join phase1.data_products p on p.network_id = n.id and p.capacity_gb = v.gb and p.is_active
join phase1.suppliers s on s.code = 'datasika'
where not exists (select 1 from phase1.supplier_product_mappings x where x.product_id = p.id and x.supplier_id = s.id);

-- A new order carries the supplier it will really be sent to (19 Dec 2026, owner: the "D" letter on a just-paid MTN
-- order made him think it went to DataBundlesHub). Checkouts pick supplier_id from the first active mapping by
-- display order (DataBundlesHub), while sending always uses the bundle's "Always via" supplier, else the network's
-- "Delivered by" (fulfillment.ts, moolre_settle, order_fix_recipient). So until the send, an order showed the wrong
-- supplier letter. This BEFORE INSERT trigger puts the routed supplier on the order when that supplier is active and
-- has an active mapping for the bundle (the same test as product_routable); otherwise it leaves what was given.
-- Nothing about sending changes: the senders never trusted orders.supplier_id before sending.

create or replace function phase1.orders_route_supplier_on_insert()
returns trigger language plpgsql security definer set search_path = phase1, public as $$
declare v uuid;
begin
  if new.product_id is null then return new; end if;
  select coalesce(p.forced_supplier_id, n.preferred_supplier_id) into v
  from phase1.data_products p join phase1.networks n on n.id = p.network_id where p.id = new.product_id;
  if v is not null and v is distinct from new.supplier_id and exists (
    select 1 from phase1.supplier_product_mappings m join phase1.suppliers s on s.id = m.supplier_id
    where m.product_id = new.product_id and m.supplier_id = v and m.is_active and s.status = 'active') then
    new.supplier_id := v;
  end if;
  return new;
exception when others then return new;
end $$;

drop trigger if exists aa_orders_route_supplier_trg on phase1.orders;
create trigger aa_orders_route_supplier_trg before insert on phase1.orders
  for each row execute function phase1.orders_route_supplier_on_insert();

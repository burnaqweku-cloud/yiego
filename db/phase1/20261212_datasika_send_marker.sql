-- DataSika send marker (12 Dec 2026). A send is written down BEFORE DataSika is called, so a send whose reply is lost
-- (the run was cut off after DataSika took the order but before the reply was saved) is retried with the SAME
-- Idempotency-Key, and DataSika returns that same order instead of making a second one.
-- 12 Dec: YG-570FA38B11, YG-BBAE9010AA and YG-140A43F79A were sent, the reply was lost, and the retry used a new key;
-- only DataSika's own "duplicate_in_flight" check stopped a second charge.
-- How: when an order is claimed for a DataSika send (fulfillment sets orders.supplier_idempotency_key to a new key),
-- a 'purchase' log row is added with http 0 / call_status 'error' and that key, marked placeholder. fulfillment treats
-- an http 0 last try as "no answer" and reuses orders.supplier_idempotency_key on the next send. When the real reply
-- is logged (any outcome, same key), the placeholder is deleted. Only call_status 'success' rows count as purchases
-- anywhere (send guard, cost, balance), so a placeholder never counts as one.
create or replace function phase1.datasika_send_marker()
returns trigger language plpgsql security definer set search_path to ''
as $$
declare v_ds uuid;
begin
  if new.supplier_idempotency_key is null or new.supplier_idempotency_key is not distinct from old.supplier_idempotency_key then return new; end if;
  if new.supplier_purchase_id is not null or new.supplier_order_reference is not null then return new; end if;
  select id into v_ds from phase1.suppliers where code = 'datasika';
  if v_ds is null or new.supplier_id is distinct from v_ds then return new; end if;
  insert into phase1.supplier_api_logs (supplier_id, order_id, action, endpoint, request_payload, response_payload, http_status, call_status, idempotency_key, error_message)
  values (v_ds, new.id, 'purchase', '/api-buy-data', jsonb_build_object('placeholder', true),
    jsonb_build_object('placeholder', true, 'note', 'Send started. Replaced by DataSika''s reply once it is saved. If this is still here, the reply was lost: the next send reuses this key, so DataSika returns the same order instead of making a second one.'),
    0, 'error', new.supplier_idempotency_key, 'send started; reply not saved yet');
  return new;
end $$;

create or replace function phase1.datasika_send_marker_clear()
returns trigger language plpgsql security definer set search_path to ''
as $$
begin
  if new.action <> 'purchase' or new.idempotency_key is null or coalesce(new.response_payload->>'placeholder', '') = 'true' then return new; end if;
  delete from phase1.supplier_api_logs
   where order_id = new.order_id and supplier_id = new.supplier_id and action = 'purchase'
     and idempotency_key = new.idempotency_key and response_payload->>'placeholder' = 'true' and id <> new.id;
  return new;
end $$;

drop trigger if exists zz_orders_datasika_send_marker on phase1.orders;
create trigger zz_orders_datasika_send_marker after update of supplier_idempotency_key on phase1.orders
  for each row execute function phase1.datasika_send_marker();
drop trigger if exists zz_supplier_logs_clear_send_marker on phase1.supplier_api_logs;
create trigger zz_supplier_logs_clear_send_marker after insert on phase1.supplier_api_logs
  for each row execute function phase1.datasika_send_marker_clear();
revoke all on function phase1.datasika_send_marker() from public, anon, authenticated;
revoke all on function phase1.datasika_send_marker_clear() from public, anon, authenticated;
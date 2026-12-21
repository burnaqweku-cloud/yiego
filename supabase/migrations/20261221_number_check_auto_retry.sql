-- DataSika refuses an order with "number_check_unavailable" ("We couldn't verify this number right now. Please try
-- again shortly.", HTTP 403, no DataSika reference, nothing charged) when it cannot check the number with MTN. Those
-- orders sat in Admin → Orders received → Waiting to deliver → "Number check" until someone pressed Retry all
-- (21 Dec 2026: 7 in 20 minutes). Owner, 21 Dec 2026: "automatically resend it instead of me going to the admin panel
-- every time ... it don't send duplicate orders". Like the DataBundlesHub busy retry, this turns the refusal back into
-- processing with a retry time; sync-datasika-order-status (every minute) re-sends it through fulfillOrder, which
-- takes the order's send lock, refuses while any earlier purchase may still be alive (sendGuard), claims the order
-- atomically and uses a fresh idempotency key only after a clear refusal like this one. Never another supplier.
-- Only: paid, DataSika, no DataSika purchase id or reference, not refunded, not on MTN verification or wrong-network
-- hold. 12 automatic re-sends per order (2, 5, 10, 15 min, then every 30 min: about 4½ hours), counted by event
-- 'supplier.number_check_retry'; after that it stays in the Number check tab for a person.

create or replace function phase1.orders_number_check_retry()
returns trigger language plpgsql as $$
declare
  v_ds uuid;
  v_tries int;
  v_wait int;
  v_at timestamptz;
  c_waits constant int[] := array[2, 5, 10, 15, 30, 30, 30, 30, 30, 30, 30, 30];
begin
  if new.status = 'failed_needs_review' and new.payment_status = 'succeeded'
     and (coalesce(new.failure_reason, '') ~* '^number_check_unavailable' or new.supplier_status = 'number_check_unavailable')
     and new.supplier_purchase_id is null and new.supplier_order_reference is null
     and new.refund_reference is null
     and coalesce(new.admin_resolution_status, '') not in ('awaiting_verification', 'wrong_network', 'refunded')
     and (old.status is distinct from new.status or old.failure_reason is distinct from new.failure_reason
          or old.supplier_status is distinct from new.supplier_status) then
    select id into v_ds from phase1.suppliers where code = 'datasika';
    if v_ds is null or new.supplier_id is distinct from v_ds then return new; end if;
    select count(*) into v_tries from phase1.order_events e where e.order_id = new.id and e.event_type = 'supplier.number_check_retry';
    if v_tries >= array_length(c_waits, 1) then return new; end if;
    v_wait := c_waits[v_tries + 1];
    v_at := now() + make_interval(mins => v_wait);
    new.status := 'processing';
    new.failure_reason := null;
    new.supplier_retry_after := v_at;
    insert into phase1.order_events (order_id, event_type, from_status, to_status, message, metadata)
    values (new.id, 'supplier.number_check_retry', old.status::text, 'processing',
            'DataSika couldn''t check this number with MTN and charged nothing. Sending again automatically in ' || v_wait
              || ' minutes (attempt ' || (v_tries + 1) || ' of ' || array_length(c_waits, 1) || ').',
            jsonb_build_object('supplier', new.supplier_id, 'retry_at', v_at, 'attempt', v_tries + 1));
  end if;
  return new;
end $$;

drop trigger if exists zz_orders_number_check_retry_trg on phase1.orders;
create trigger zz_orders_number_check_retry_trg before update on phase1.orders
  for each row execute function phase1.orders_number_check_retry();

-- The orders already waiting in Number check when this went live (21 Dec 2026): queued once each, a minute apart is
-- not needed (the sender takes 4 a run, one after another).
do $$
declare r record; v_ds uuid;
begin
  select id into v_ds from phase1.suppliers where code = 'datasika';
  for r in
    select o.id, o.status from phase1.orders o
    where o.status = 'failed_needs_review' and o.payment_status = 'succeeded' and o.supplier_id = v_ds
      and coalesce(o.failure_reason, '') ~* '^number_check_unavailable'
      and o.supplier_purchase_id is null and o.supplier_order_reference is null and o.refund_reference is null
      and coalesce(o.admin_resolution_status, '') not in ('awaiting_verification', 'wrong_network', 'refunded')
      and o.paid_at >= now() - interval '3 days'
    for update
  loop
    update phase1.orders set status = 'processing', failure_reason = null, supplier_retry_after = now() + interval '1 minute' where id = r.id;
    insert into phase1.order_events (order_id, event_type, from_status, to_status, message, metadata)
    values (r.id, 'supplier.number_check_retry', r.status::text, 'processing',
            'DataSika couldn''t check this number with MTN and charged nothing. Sending again automatically in 1 minute (attempt 1 of 12).',
            jsonb_build_object('supplier', v_ds, 'retry_at', now() + interval '1 minute', 'attempt', 1, 'source', 'go_live'));
  end loop;
end $$;

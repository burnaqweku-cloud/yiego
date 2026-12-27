-- DataSika refuses a purchase with "duplicate_in_flight" (HTTP 409: "An identical order for this recipient is already
-- in flight. You have not been charged.", refunded: true) when an identical bundle to the same number is already on its
-- way at DataSika. The reference it returns (API-…) is that OTHER order's, not a purchase of ours, and nothing was
-- charged (the purchase log is call_status 'error', so sendGuard does not hold the order). Such orders sat in Needs
-- review for a person (YG-92B6D42039 for a week). Owner, 27 Dec 2026 "Go": resend them automatically, safely.
-- Like the number-check retry: the refusal goes back to processing with a retry time, the DataSika reference it returned
-- is set aside (recorded in the event) so the resend loop picks the order up (it only takes orders with no DataSika
-- reference), and sync-datasika-order-status (every minute) re-sends it through fulfillOrder (send lock, sendGuard,
-- atomic claim, fresh idempotency key after a clear 409 refusal). Waits 10, 20, 30, 60, 60, 60 minutes (about 4 hours)
-- so the other order to that number can finish first; counted by 'supplier.duplicate_retry'; after 6 it stays in Needs
-- review. Only: paid, DataSika, no DataSika purchase id, not refunded, not on MTN verification or wrong-network hold.

create or replace function phase1.orders_duplicate_in_flight_retry()
returns trigger language plpgsql as $$
declare
  v_ds uuid;
  v_tries int;
  v_wait int;
  v_at timestamptz;
  c_waits constant int[] := array[10, 20, 30, 60, 60, 60];
begin
  if new.status = 'failed_needs_review' and new.payment_status = 'succeeded'
     and (coalesce(new.failure_reason, '') ~* '^duplicate_in_flight' or new.supplier_status = 'duplicate_in_flight')
     and new.supplier_purchase_id is null
     and new.refund_reference is null
     and coalesce(new.admin_resolution_status, '') not in ('awaiting_verification', 'wrong_network', 'refunded')
     and (old.status is distinct from new.status or old.failure_reason is distinct from new.failure_reason
          or old.supplier_status is distinct from new.supplier_status) then
    select id into v_ds from phase1.suppliers where code = 'datasika';
    if v_ds is null or new.supplier_id is distinct from v_ds then return new; end if;
    select count(*) into v_tries from phase1.order_events e where e.order_id = new.id and e.event_type = 'supplier.duplicate_retry';
    if v_tries >= array_length(c_waits, 1) then return new; end if;
    v_wait := c_waits[v_tries + 1];
    v_at := now() + make_interval(mins => v_wait);
    insert into phase1.order_events (order_id, event_type, from_status, to_status, message, metadata)
    values (new.id, 'supplier.duplicate_retry', old.status::text, 'processing',
            'DataSika said an identical order to this number was already on its way (' || coalesce(new.supplier_order_reference, 'no reference')
              || ', not ours) and charged nothing. Sending again automatically in ' || v_wait || ' minutes (attempt ' || (v_tries + 1)
              || ' of ' || array_length(c_waits, 1) || ').',
            jsonb_build_object('supplier', new.supplier_id, 'retry_at', v_at, 'attempt', v_tries + 1, 'setAsideReference', new.supplier_order_reference));
    new.status := 'processing';
    new.failure_reason := null;
    new.supplier_status := null;
    new.supplier_order_reference := null;
    new.supplier_retry_after := v_at;
  end if;
  return new;
end $$;

drop trigger if exists zz_orders_duplicate_retry_trg on phase1.orders;
create trigger zz_orders_duplicate_retry_trg before update on phase1.orders
  for each row execute function phase1.orders_duplicate_in_flight_retry();

-- The ones already waiting in Needs review when this went live (27 Dec 2026): queued once each, 2 minutes from now.
do $$
declare r record; v_ds uuid;
begin
  select id into v_ds from phase1.suppliers where code = 'datasika';
  for r in
    select o.id, o.status, o.supplier_order_reference from phase1.orders o
    where o.status = 'failed_needs_review' and o.payment_status = 'succeeded' and o.supplier_id = v_ds
      and (coalesce(o.failure_reason, '') ~* '^duplicate_in_flight' or o.supplier_status = 'duplicate_in_flight')
      and o.supplier_purchase_id is null and o.refund_reference is null
      and coalesce(o.admin_resolution_status, '') not in ('awaiting_verification', 'wrong_network', 'refunded')
      and o.paid_at >= now() - interval '10 days'
    for update
  loop
    insert into phase1.order_events (order_id, event_type, from_status, to_status, message, metadata)
    values (r.id, 'supplier.duplicate_retry', r.status::text, 'processing',
            'DataSika said an identical order to this number was already on its way (' || coalesce(r.supplier_order_reference, 'no reference')
              || ', not ours) and charged nothing. Sending again automatically in 2 minutes (attempt 1 of 6).',
            jsonb_build_object('supplier', v_ds, 'retry_at', now() + interval '2 minutes', 'attempt', 1, 'setAsideReference', r.supplier_order_reference, 'source', 'go_live'));
    update phase1.orders set status = 'processing', failure_reason = null, supplier_status = null, supplier_order_reference = null,
      supplier_retry_after = now() + interval '2 minutes' where id = r.id;
  end loop;
end $$;

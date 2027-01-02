-- 2 Jan 2027 (owner "Yes"): DataSika's "dispatch_failed" refusal when its own supplier is down (HTTP 502,
-- reason dispatch_rejected_5xx, "The order could not be sent to a supplier and has been refunded in full.",
-- refunded: true) is resent automatically, like duplicate_in_flight (20270101b): after 10, 20 and 30 minutes, then
-- every 30 minutes for as long as DataSika gives that same answer. 25 such orders had been sitting in Needs review
-- (17 MTN, 8 Telecel; AG-634E3E1A9B since 30 Dec).
-- DataSika logs that answer as call_status 'success' with its order id, so sendGuard would refuse a resend ("may still
-- be live"). Each resend therefore first records DataSika's own refund on the order (event supplier.refund_confirmed,
-- supplierStatus 'refunded', which sendGuard accepts as the end of that attempt), then sets the DataSika reference and
-- purchase id aside in the event and queues the order for the resend loop (sync-datasika-order-status → fulfillOrder:
-- send lock, sendGuard, atomic claim, fresh idempotency key). Same as the owner-approved manual resend on 1 Jan.
-- Only: paid DataSika orders, DataSika's latest purchase answer is exactly dispatch_failed with a 5xx reason and
-- refunded true, not refunded by us, not on MTN verification or wrong-network hold. dispatch_rejected_400 (wrong
-- number or network) is never resent: those wait for a person. Refunding the order stops it for good.

create or replace function phase1.orders_dispatch_failed_retry()
returns trigger language plpgsql as $$
declare
  v_ds uuid;
  v_log record;
  v_tries int;
  v_wait int;
  v_at timestamptz;
  c_waits constant int[] := array[10, 20, 30];  -- then 30 minutes every time after that
begin
  if new.status = 'failed_needs_review' and new.payment_status = 'succeeded'
     and new.supplier_status = 'refunded'
     and new.refund_reference is null and new.refunded_at is null
     and coalesce(new.admin_resolution_status, '') not in ('awaiting_verification', 'wrong_network', 'refunded')
     and (old.status is distinct from new.status or old.supplier_status is distinct from new.supplier_status) then
    select id into v_ds from phase1.suppliers where code = 'datasika';
    if v_ds is null or new.supplier_id is distinct from v_ds then return new; end if;
    select l.response_payload, l.supplier_reference into v_log from phase1.supplier_api_logs l
      where l.order_id = new.id and l.action = 'purchase' order by l.created_at desc limit 1;
    if v_log.response_payload is null
       or coalesce(v_log.response_payload->>'error', '') <> 'dispatch_failed'
       or coalesce(v_log.response_payload->>'reason', '') !~ '^dispatch_rejected_5[0-9][0-9]$'
       or coalesce(v_log.response_payload->>'refunded', '') <> 'true' then
      return new;
    end if;
    select count(*) into v_tries from phase1.order_events e where e.order_id = new.id and e.event_type = 'supplier.dispatch_retry';
    v_wait := c_waits[least(v_tries + 1, array_length(c_waits, 1))];
    v_at := now() + make_interval(mins => v_wait);
    insert into phase1.order_events (order_id, event_type, from_status, to_status, message, metadata)
    values (new.id, 'supplier.refund_confirmed', old.status::text, 'processing',
            'DataSika could not send it to its supplier (' || (v_log.response_payload->>'reason') || ') and refunded it in full ('
              || coalesce(new.supplier_order_reference, 'no reference') || '). Nothing was delivered.',
            jsonb_build_object('supplier', new.supplier_id, 'supplierStatus', 'refunded', 'status', 'refunded',
              'reason', v_log.response_payload->>'reason', 'setAsideReference', new.supplier_order_reference, 'setAsidePurchaseId', new.supplier_purchase_id)),
           (new.id, 'supplier.dispatch_retry', old.status::text, 'processing',
            'Sending again automatically in ' || v_wait || ' minutes (try ' || (v_tries + 1) || ').',
            jsonb_build_object('supplier', new.supplier_id, 'retry_at', v_at, 'attempt', v_tries + 1));
    new.status := 'processing';
    new.failure_reason := null;
    new.supplier_status := null;
    new.supplier_order_reference := null;
    new.supplier_purchase_id := null;
    new.supplier_retry_after := v_at;
  end if;
  return new;
end $$;

drop trigger if exists zz_orders_dispatch_retry_trg on phase1.orders;
create trigger zz_orders_dispatch_retry_trg before update on phase1.orders
  for each row execute function phase1.orders_dispatch_failed_retry();

-- The ones already waiting in Needs review: queued once each, 2 minutes from now, with DataSika's refund recorded first.
do $$
declare r record; v_ds uuid;
begin
  select id into v_ds from phase1.suppliers where code = 'datasika';
  for r in
    select o.id, o.status, o.supplier_order_reference, o.supplier_purchase_id, l.response_payload->>'reason' as reason
    from phase1.orders o
    join lateral (select x.response_payload from phase1.supplier_api_logs x where x.order_id = o.id and x.action = 'purchase' order by x.created_at desc limit 1) l on true
    where o.status = 'failed_needs_review' and o.payment_status = 'succeeded' and o.supplier_id = v_ds and o.supplier_status = 'refunded'
      and o.refund_reference is null and o.refunded_at is null
      and coalesce(o.admin_resolution_status, '') not in ('awaiting_verification', 'wrong_network', 'refunded')
      and l.response_payload->>'error' = 'dispatch_failed' and l.response_payload->>'reason' ~ '^dispatch_rejected_5[0-9][0-9]$'
      and l.response_payload->>'refunded' = 'true'
      and o.paid_at >= now() - interval '14 days'
    for update of o
  loop
    insert into phase1.order_events (order_id, event_type, from_status, to_status, message, metadata)
    values (r.id, 'supplier.refund_confirmed', r.status::text, 'processing',
            'DataSika could not send it to its supplier (' || r.reason || ') and refunded it in full (' || coalesce(r.supplier_order_reference, 'no reference') || '). Nothing was delivered.',
            jsonb_build_object('supplier', v_ds, 'supplierStatus', 'refunded', 'status', 'refunded', 'reason', r.reason,
              'setAsideReference', r.supplier_order_reference, 'setAsidePurchaseId', r.supplier_purchase_id, 'source', 'dispatch_retry_go_live')),
           (r.id, 'supplier.dispatch_retry', r.status::text, 'processing', 'Sending again automatically in 2 minutes (owner, 2 Jan 2027).',
            jsonb_build_object('supplier', v_ds, 'retry_at', now() + interval '2 minutes', 'attempt', 1, 'source', 'dispatch_retry_go_live'));
    update phase1.orders set status = 'processing', failure_reason = null, supplier_status = null, supplier_order_reference = null,
      supplier_purchase_id = null, supplier_retry_after = now() + interval '2 minutes' where id = r.id;
  end loop;
end $$;

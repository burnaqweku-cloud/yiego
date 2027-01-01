-- 1 Jan 2027 (owner): DataSika's "duplicate_in_flight" refusals (HTTP 409, "an identical order for this recipient is
-- already in flight. You have not been charged.") are resent automatically after 10, 20 and 30 minutes, then every
-- 30 minutes for as long as DataSika keeps giving that same answer. It no longer gives up after about 4 hours: during
-- the MTN hold the other seller's order to the same number stayed stuck for days, and orders sat in Needs review.
-- The safety rules of 20261227c are unchanged:
--   * only the exact duplicate_in_flight refusal (nothing charged) leads to a resend; any other answer, an accepted
--     purchase, a timeout or an error, stops the loop and the order waits in Needs review as before;
--   * only paid DataSika orders with no DataSika purchase id, not refunded, not on MTN verification or wrong-network hold;
--   * every resend goes through fulfillOrder (send lock, sendGuard: never resends after an accepted purchase, atomic
--     claim, a fresh idempotency key only after a clear 409 refusal), one at a time;
--   * refunding the order (refund_reference, or resolution 'refunded') stops it for good.
-- Refusals send the customer nothing (no email or text), and the order never rests in Needs review between tries.

create or replace function phase1.orders_duplicate_in_flight_retry()
returns trigger language plpgsql as $$
declare
  v_ds uuid;
  v_tries int;
  v_wait int;
  v_at timestamptz;
  c_waits constant int[] := array[10, 20, 30];  -- then 30 minutes every time after that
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
    v_wait := c_waits[least(v_tries + 1, array_length(c_waits, 1))];
    v_at := now() + make_interval(mins => v_wait);
    insert into phase1.order_events (order_id, event_type, from_status, to_status, message, metadata)
    values (new.id, 'supplier.duplicate_retry', old.status::text, 'processing',
            'DataSika said an identical order to this number was already on its way (' || coalesce(new.supplier_order_reference, 'no reference')
              || ', not ours) and charged nothing. Sending again automatically in ' || v_wait || ' minutes (try ' || (v_tries + 1) || ').',
            jsonb_build_object('supplier', new.supplier_id, 'retry_at', v_at, 'attempt', v_tries + 1, 'setAsideReference', new.supplier_order_reference));
    new.status := 'processing';
    new.failure_reason := null;
    new.supplier_status := null;
    new.supplier_order_reference := null;
    new.supplier_retry_after := v_at;
  end if;
  return new;
end $$;

-- The ones that had given up under the old 6-try limit and still wait in Needs review: queued again, 2 minutes from now.
do $$
declare r record; v_ds uuid;
begin
  select id into v_ds from phase1.suppliers where code = 'datasika';
  for r in
    select o.id, o.status, o.supplier_order_reference from phase1.orders o
    where o.status = 'failed_needs_review' and o.payment_status = 'succeeded' and o.supplier_id = v_ds
      and (coalesce(o.failure_reason, '') ~* '^duplicate_in_flight' or o.supplier_status = 'duplicate_in_flight')
      and o.supplier_purchase_id is null and o.refund_reference is null and o.refunded_at is null
      and coalesce(o.admin_resolution_status, '') not in ('awaiting_verification', 'wrong_network', 'refunded')
      and not exists (select 1 from phase1.supplier_api_logs l where l.order_id = o.id and l.action = 'purchase' and l.call_status = 'success')
      and o.paid_at >= now() - interval '14 days'
    for update
  loop
    insert into phase1.order_events (order_id, event_type, from_status, to_status, message, metadata)
    values (r.id, 'supplier.duplicate_retry', r.status::text, 'processing',
            'DataSika said an identical order to this number was already on its way (' || coalesce(r.supplier_order_reference, 'no reference')
              || ', not ours) and charged nothing. The resend no longer gives up after 6 tries (1 Jan 2027): sending again in 2 minutes.',
            jsonb_build_object('supplier', v_ds, 'retry_at', now() + interval '2 minutes', 'setAsideReference', r.supplier_order_reference, 'source', 'keeps_going_go_live'));
    update phase1.orders set status = 'processing', failure_reason = null, supplier_status = null, supplier_order_reference = null,
      supplier_retry_after = now() + interval '2 minutes' where id = r.id;
  end loop;
end $$;

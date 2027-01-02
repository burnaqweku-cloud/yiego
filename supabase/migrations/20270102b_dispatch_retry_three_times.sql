-- 2 Jan 2027 13:00 (owner): DataSika "dispatch_failed" (supplier down) orders are resent only 3 times, after 10, 20 and
-- 30 minutes. After the 3rd refusal the order stays in Needs review (supplier_status 'refunded': DataSika gave the money
-- back) and the owner refunds the customer himself; nothing is refunded automatically. Everything else as 20270102.

create or replace function phase1.orders_dispatch_failed_retry()
returns trigger language plpgsql as $$
declare
  v_ds uuid;
  v_log record;
  v_tries int;
  v_wait int;
  v_at timestamptz;
  c_waits constant int[] := array[10, 20, 30];  -- 3 resends, then it stays in Needs review for a person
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
    if v_tries >= array_length(c_waits, 1) then return new; end if;  -- after 3 tries: Needs review, the owner refunds
    v_wait := c_waits[v_tries + 1];
    v_at := now() + make_interval(mins => v_wait);
    insert into phase1.order_events (order_id, event_type, from_status, to_status, message, metadata)
    values (new.id, 'supplier.refund_confirmed', old.status::text, 'processing',
            'DataSika could not send it to its supplier (' || (v_log.response_payload->>'reason') || ') and refunded it in full ('
              || coalesce(new.supplier_order_reference, 'no reference') || '). Nothing was delivered.',
            jsonb_build_object('supplier', new.supplier_id, 'supplierStatus', 'refunded', 'status', 'refunded',
              'reason', v_log.response_payload->>'reason', 'setAsideReference', new.supplier_order_reference, 'setAsidePurchaseId', new.supplier_purchase_id)),
           (new.id, 'supplier.dispatch_retry', old.status::text, 'processing',
            'Sending again automatically in ' || v_wait || ' minutes (try ' || (v_tries + 1) || ' of 3).',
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

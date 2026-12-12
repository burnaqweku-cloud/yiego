-- 12 Dec 2026 (owner: "Why can't I record it myself if DBH or a supplier refunded me and I want to retry the order
-- or retry with another supplier"). YG-38231484A3: DBH accepted the purchase on 24 Nov and later said "failed", never
-- "refunded", so the send guard (_shared/sendGuard.ts) refused every Retry, and "Mark supplier credit confirmed" was a
-- note only.
--
-- Now, when the master admin (two-step) confirms that the supplier credited us back for the order's LAST ACCEPTED
-- purchase, this function also:
--   1. writes order event 'supplier.refund_confirmed' (confirmedStatus refunded, source admin_supplier_credit). The send
--      guard and refund-policy already accept that event as proof, so Retry and Try another supplier can send again
--      (still one send at a time, and a newer accepted purchase locks the order again);
--   2. sets the last attempt's supplier references aside exactly as Retry does (they stay in supplier_api_logs and the
--      timeline), so admin-order-action's "Try another supplier" sees the order as free to send.
-- The evidence note stays in audit_logs only (admin-only); the event message is neutral.
-- Clearing the confirmation renames the admin's event to 'supplier.refund_confirmation_withdrawn' (neither the guard
-- nor refund-policy count it), so the order is locked again unless a supplier has since accepted a new purchase.
-- Confirming is refused while the order is still with a supplier (processing, not on an MTN verification hold) or
-- when no supplier ever accepted a purchase for it. No customer refund, no order status, no money record changes.

CREATE OR REPLACE FUNCTION phase1.admin_set_supplier_credit_confirmation(p_order_id uuid, p_confirmed boolean, p_note text)
 RETURNS void
 LANGUAGE plpgsql
 SECURITY DEFINER
 SET search_path TO ''
AS $function$
DECLARE
  v_order phase1.orders%ROWTYPE;
  v_supplier text;
  v_last_id uuid; v_last_supplier_id uuid; v_last_at timestamptz; v_last_payload jsonb;
  v_last_code text; v_last_name text; v_last_ref text;
  v_withdrawn int := 0;
BEGIN
  IF auth.uid() IS NULL OR coalesce(auth.jwt()->>'aal','aal1') <> 'aal2'
    OR NOT EXISTS (SELECT 1 FROM phase1.admin_users WHERE user_id=auth.uid() AND is_active AND role='master')
    THEN RAISE EXCEPTION 'Administrator and two-factor verification required'; END IF;
  IF p_confirmed IS NULL OR length(btrim(coalesce(p_note,''))) NOT BETWEEN 5 AND 500 THEN RAISE EXCEPTION 'Confirmation evidence required'; END IF;
  SELECT * INTO v_order FROM phase1.orders WHERE id=p_order_id FOR UPDATE;
  IF NOT FOUND THEN RAISE EXCEPTION 'Order not found'; END IF;
  IF v_order.send_lock_until > now() THEN RAISE EXCEPTION 'Supplier send is in progress'; END IF;

  -- The purchase the send guard is waiting on: the last one a supplier accepted for this order.
  SELECT l.id, l.supplier_id, l.created_at, l.response_payload INTO v_last_id, v_last_supplier_id, v_last_at, v_last_payload
    FROM phase1.supplier_api_logs l
   WHERE l.order_id = v_order.id AND l.action = 'purchase' AND l.call_status::text = 'success'
   ORDER BY l.created_at DESC LIMIT 1;

  IF p_confirmed THEN
    IF v_order.payment_status::text <> 'succeeded' OR v_order.status::text NOT IN ('failed_needs_review','failed','paid','processing','pending_supplier') THEN RAISE EXCEPTION 'Order is not open and paid'; END IF;
    IF v_order.status::text IN ('processing','pending_supplier') AND v_order.admin_resolution_status IS DISTINCT FROM 'awaiting_verification' THEN
      RAISE EXCEPTION 'Order is still with the supplier'; END IF;
    IF v_last_id IS NULL THEN RAISE EXCEPTION 'No supplier purchase to confirm'; END IF;

    SELECT code, name INTO v_last_code, v_last_name FROM phase1.suppliers WHERE id = v_last_supplier_id;
    v_last_ref := coalesce(v_last_payload->'data'->>'transactionReference', v_last_payload->>'order_id',
                           v_last_payload->'data'->>'order_id', v_last_payload->'data'->>'requestId');

    IF NOT EXISTS (SELECT 1 FROM phase1.order_events e WHERE e.order_id = v_order.id
                    AND e.event_type = 'supplier.refund_confirmed' AND e.created_at > v_last_at) THEN
      INSERT INTO phase1.order_events(order_id, event_type, from_status, to_status, message, metadata, created_by)
      VALUES (v_order.id, 'supplier.refund_confirmed', v_order.status::text, v_order.status::text,
        coalesce(v_last_name, 'The supplier') || ' credited us back for this order (confirmed by an admin). It can be sent again.',
        jsonb_build_object('confirmedStatus', 'refunded', 'source', 'admin_supplier_credit', 'supplier', v_last_code,
          'supplierReference', v_last_ref, 'purchaseLogId', v_last_id, 'confirmedBy', auth.uid()),
        auth.uid());
    END IF;

    -- Set the old attempt aside as Retry does, so "Try another supplier" can take the order.
    IF v_order.supplier_purchase_id IS NOT NULL OR v_order.supplier_order_reference IS NOT NULL
       OR v_order.supplier_transaction_reference IS NOT NULL OR v_order.supplier_status IS NOT NULL OR v_order.supplier_retry_after IS NOT NULL THEN
      UPDATE phase1.orders SET supplier_purchase_id = NULL, supplier_order_reference = NULL, supplier_transaction_reference = NULL,
        supplier_status = NULL, supplier_retry_after = NULL, updated_at = now() WHERE id = v_order.id;
    END IF;

    SELECT code INTO v_supplier FROM phase1.suppliers WHERE id = v_order.supplier_id;
    INSERT INTO phase1.audit_logs(actor_user_id, action, target_type, target_id, after_value, reason)
    VALUES (auth.uid(), 'order.supplier_credit.confirmed', 'order', v_order.id,
      jsonb_build_object('confirmed', true, 'supplier_code', v_supplier, 'supplier_reference', NULL, 'purchase_id', NULL,
        'credited_supplier', v_last_code, 'credited_reference', v_last_ref, 'purchase_log_id', v_last_id, 'unlocks_resend', true),
      btrim(p_note));
  ELSE
    -- Withdraw the admin's confirmation for the last accepted purchase. One made for an older purchase no longer
    -- matters: the newer purchase already locks the order on its own.
    IF v_last_id IS NOT NULL THEN
      WITH w AS (
        UPDATE phase1.order_events e SET event_type = 'supplier.refund_confirmation_withdrawn',
          message = 'Withdrawn by an admin: ' || coalesce(e.message, ''),
          metadata = coalesce(e.metadata, '{}'::jsonb) || jsonb_build_object('withdrawnBy', auth.uid(), 'withdrawnAt', now())
         WHERE e.order_id = v_order.id AND e.event_type = 'supplier.refund_confirmed'
           AND e.metadata->>'source' = 'admin_supplier_credit' AND e.created_at > v_last_at
        RETURNING 1)
      SELECT count(*) INTO v_withdrawn FROM w;
    END IF;
    SELECT code INTO v_supplier FROM phase1.suppliers WHERE id = v_order.supplier_id;
    INSERT INTO phase1.audit_logs(actor_user_id, action, target_type, target_id, after_value, reason)
    VALUES (auth.uid(), 'order.supplier_credit.cleared', 'order', v_order.id,
      jsonb_build_object('confirmed', false, 'supplier_code', v_supplier, 'supplier_reference', v_order.supplier_order_reference,
        'purchase_id', v_order.supplier_purchase_id, 'withdrawn_events', v_withdrawn),
      btrim(p_note));
  END IF;
END;
$function$;

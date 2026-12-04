-- 4 Dec 2026: DataSika's "number_not_verified" refusal (no charge, no order id) now joins the MTN verification queue like DBH's.
CREATE OR REPLACE FUNCTION phase1.orders_dbh_mtn_approval()
 RETURNS trigger
 LANGUAGE plpgsql
AS $function$
declare v_supplier text;
begin
  -- A supplier refusing an MTN number because MTN has not approved it yet (first-time beneficiary)
  -- is not a failure: hold the order in the verification queue. DBH's wording is matched exactly;
  -- EmmaDataKing's and others by the common phrasings.
  if new.status = 'failed_needs_review' and new.payment_status = 'succeeded'
     and new.failure_reason ~* '(^number_not_verified:|is not approved and has been automatically saved for approval|not (yet )?approved|unapproved|pending approval|awaiting approval|approval (is )?required|not on (the )?approved list)'
     and new.supplier_purchase_id is null and new.supplier_order_reference is null
     and (old.status is distinct from new.status or old.failure_reason is distinct from new.failure_reason) then
    select s.name into v_supplier from phase1.suppliers s where s.id = new.supplier_id;
    new.status := 'processing';
    new.admin_resolution_status := 'awaiting_verification';
    new.admin_resolution_reason := 'MTN is verifying this number before its first bundle. This can take a few weeks. The order has not failed and will be delivered automatically once verification is complete.';
    new.admin_resolution_updated_at := now();
    new.supplier_retry_after := null;
    insert into phase1.order_events (order_id, event_type, from_status, to_status, message, metadata)
    values (new.id, 'supplier.awaiting_mtn_approval', old.status, 'processing', coalesce(v_supplier, 'Supplier') || ': number not yet approved by MTN. Nothing charged. Held in the MTN verification queue.', jsonb_build_object('supplier', new.supplier_id, 'reason', new.failure_reason));
  end if;
  return new;
end $function$;

# MTN verification

Since 20 Oct 2026 DBH verification-held orders are admin-driven. The hourly `verify-mtn-numbers` job was
unscheduled after automatic re-sends bought 123 orders twice from DataBundlesHub on 19 Oct (~GH₵1,050).

## DataSika (automatic)

DataSika-held orders are checked every 3 minutes (25 numbers a run) by `datasika-numbers` (cron `datasika-number-sweep`), or from
**Check all with DataSika now** / a row's **Check** button. It calls `POST /api-eligibility`, branches only on
`can_order_now`, and treats `check_state: still_checking` as pending, not a final no. `phase1.datasika_release_number`
releases only held orders DataSika never accepted back to its sender, writing `supplier.number_approved`.
Signed `datasika-webhook` notifications release on `number.ready`; signature is hex HMAC-SHA256 of the raw body
using the entire `DATASIKA_WEBHOOK_SECRET` (`whsec_…`). Answers live in `phase1.datasika_number_checks`; events are
deduplicated in `phase1.datasika_webhook_events`.

Supabase allows an Edge Function only 30 calls to other Edge Functions per 60 s per run (DataSika is hosted on Supabase Edge Functions), so a run asks at most 25 numbers; the 220 DBH-held orders were moved to DataSika's automatic check on 12 Dec 2026 at the owner's request (event supplier.moved_to_datasika, audit order.moved_to_datasika_check).

The public checker follows MTN's Delivered-by supplier through `phase1.mtn_checker_supplier()`: DataSika has no
submit step (`submit: false`) and v2 callers receive `checking`; DBH keeps its existing flow. Only DBH orders may
be selected or sent from the DBH panels. Backend work is already live; these repository copies must not be reapplied.

Admin → MTN verification:
- **Queue** – orders with `admin_resolution_status = awaiting_verification`. *Check all with DBH* calls
  `admin-mtn-verification {action:"check_all"}`: beneficiary check in batches of 100 (orders + submitted numbers), report
  stored in `phase1.mtn_verification_checks`, answers in `beneficiary_checks`, approved orders get one
  `supplier.number_approved` event. Nothing is sent. *Send selected* calls `{action:"send", orderIds}`.
- **Sent** – `phase1.mtn_verification_sends` joined to orders: outcome (sent / adopted / refused / failed), who, DBH status.
- **Submitted numbers** – numbers submitted without an order.
- **History** – check runs with full reports, and the order events.

Send guards, in order: a lock row per order in `mtn_verification_sends` (unique; refused/failed may be taken over, sent/adopted
never); the number must be approved on a check less than 24h old; an existing DBH attempt is looked up and adopted if alive;
no successful DBH purchase to that number in the last 10 minutes; then `fulfillOrder` (which also refuses when supplier ids
are set and asks DBH for an order held under our reference). Admin → Orders → Retry refuses verification-held orders.

## One payment, one bundle (all suppliers)

`_shared/sendGuard.ts`, called by `fulfillment.sendToSupplier` before any purchase: (1) an atomic per-order lock
(`orders.send_lock_until`, 3-minute expiry) so two callers cannot send at once; (2) if any supplier ever accepted a
purchase for the order, a new purchase is refused until that supplier is on record — in the timeline or a logged status
check — as having refunded / rejected / cancelled it. "failed" is not enough (Emma and DBH re-run failed orders).
Refusals are written as `supplier.fulfillment_blocked` with reason `earlier_attempt_open` or `send_in_progress`.

## Safety rules (12 Dec 2026)

- Every DataSika send is written down before DataSika is called (placeholder purchase row, db/phase1/20261212_datasika_send_marker.sql). If the reply is lost, the next send reuses the same Idempotency-Key, so DataSika returns the same order. The three orders hit by this on 12 Dec (YG-570FA38B11, YG-BBAE9010AA, YG-140A43F79A) were linked to the DataSika orders they already had (event supplier.recovered_after_timeout); DataSika then reported them failed, so they wait for DataSika's refund.
- `phase1.datasika_release_number` (database function, live) only releases a DataSika order that is paid, processing,
  on hold for verification, has no supplier reference, is not under a send/refund lock, has no supplier-accepted purchase
  without a recorded supplier refund (`supplier.refund_confirmed` or `supplier.fallback` after it), and has been released
  fewer than 3 times in the last 24 hours. Rows are locked with `SKIP LOCKED`.
- Every send still goes through `sendGuard` (send lock + no second purchase while an earlier accepted one may be alive)
  and reuses the DataSika Idempotency-Key after a no-answer.
- `refund-order` locks a verification-hold order only while it is still held and unsent, so an order the number check
  just sent cannot also be refunded.
- A DataSika refusal (`number_not_verified`, `number_check_unavailable`) is logged as `call_status error` and costs nothing.
- DataSika delivery tracking runs every 2 minutes: up to 4 re-sends and then status asks up to 25 calls a run, least recently asked first (phase1.datasika_poll_queue), because of Supabase's 30-calls-per-run limit.

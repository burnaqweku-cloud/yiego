# MTN return SMS — prepared, not scheduled

## Read-only audience check, 30 November 2026

- All paid main-site data and service purchases, across the full history: 7,381.
- Unique valid buyer contacts before exclusions: 1,470.
- Eligible unique buyer contacts: 1,232 (1,230 data buyers, 3 service buyers; one bought both).
- One purchase has no valid buyer contact. Do not silently text its bundle recipient: a recipient may not be the buyer.
- Use the account's phone for signed-in purchases and the checkout contact for guest purchases. Deduplicate by the canonical Ghana number, not by account or order.
- Exclude store-linked profiles and contacts appearing on store purchases, agents/sub-agents, administrator accounts, API contacts, non-active profiles and recorded opt-outs. The opt-out register currently records email; exclude a linked phone as well.
- Recount immediately before scheduling. These figures are a snapshot, not a recipient list or a promise of handset delivery.

## Proposed customer message

> We are back. You can now place your orders again. Thank you for your patience. Order here: datayego.com

103 characters, GSM-7, one SMS segment. Avoid network names, "data", "bundle", "airtime" and https links in the customer text, following the earlier delivery tests. Wording alone cannot guarantee delivery; test the exact message on the existing approved internal test numbers and check handset receipt/provider delivery reports before releasing the customer batch.

## Sending requirements

- MTN was still paused during this check. Nothing has been sent, queued, or scheduled.
- Wait for the owner's start date/time (Africa/Accra) and confirmation that ordering is actually available. Do not announce reopening just because the anticipated maintenance date has arrived.
- Use the existing sender Dyverify and sms_queue's unique dedupe_key, four-minute claim and result-recording protections. No new messaging service is needed.
- One campaign customer per minute, Ghana daytime only. With 1,232 recipients, that is 20 hours 32 minutes of sending slots, spread across daytime windows. Existing approval and verification messages must retain their own processing.
- Do not insert an entire overdue campaign as pending rows with past not_before times: service_outbox_claim takes up to three due rows per call, which could cause a catch-up burst. Release at most one campaign row per minute and only after the previous campaign row is recorded; never retry a provider-ambiguous send blindly.
- Any campaign-specific retry schedule must be bounded, wake on enqueue, and remove itself when drained. Do not change the existing verification or approval jobs for this campaign.
- Recheck available SMS credits before releasing all recipients; the database last reported 1,946 credits, which may be a stale provider reading.

## Outstanding

Owner's start time and confirmation MTN is available; exact-message internal delivery test; bounded campaign scheduling and readback. No live SQL writes or customer contact took place during preparation.
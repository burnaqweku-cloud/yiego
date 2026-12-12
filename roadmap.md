# Roadmap

## MTN return banner
- [x] Built a compact main-site MTN-is-back banner matching the green/amber look, with truthful live availability, a shop link and persistent dismissal; it automatically hides after 4 December at 8:00 a.m. Ghana time or if MTN is paused again.
- [x] Three visibility-rule tests pass; browser checks at 320, 360, 390, 430, 640, 768, 1024, 1280, 1440, 1920 and 2560 pixels found no overflow or page errors, and dismissal and the /shop action work. Awaiting publishing.
- [x] Added the MTN return banner to every agent/sub-agent store in its own template colours and voice, with no DataYego wording and a store-local MTN catalogue link/dismissal. All 24 browser checks passed: classic, market and studio main/sub-agent stores at 320, 390, 768 and 1280 pixels, with no overflow/page errors; every phone buying link and dismissal worked. Awaiting publishing.

## MTN return website notification
- [x] Activated “We are back — MTN orders are available again” in the website notification bell at 1:01 a.m. on 1 December 2026 Ghana time at the owner's request, ending 4 December at 8:00 a.m.; cancelled the 8:00 a.m. job, queued no app push, and verified guests see it while agent-store customers remain excluded.

## MTN return app notification
- [x] Sent “We are back” through the existing targeted app-notification queue to 20 eligible own-customer accounts; agents, sub-agents, store customers and guest devices were excluded. All 20 notifications were accepted for delivery; no additional email or SMS was queued.
- [x] Expanded the same app notification to every eligible app device without repeating it on the first 20 customers' devices: 67 more accepted (46 agents minus one stale registration, 21 signed-out devices and the master admin). One agent's outdated registration was rejected as unregistered and removed; 87 of 88 eligible devices accepted the notification overall.
- [x] With the owner's explicit confirmation, sent the corrected app wording “We are back — You can now place your MTN order again. Thank you for your patience.” to the same eligible devices; all 87 active devices accepted it, including the master admin.

## MTN return text campaign
- [x] Count unique past main-site buyers across the full data and service order history, excluding store customers, agents, admins, API buyers and recorded opt-outs: 1,232 unique buyer contacts (30 Nov snapshot; recount before release).
- [x] Prepare a short one-segment message without wording previously blocked by phone networks; audience and queue-safety findings saved in docs/mtn-return-sms.md. No live writes or texts sent.
- [ ] Test the exact message on approved internal numbers and confirm actual delivery before customer sending — awaiting confirmation MTN is available.
- [ ] Schedule through the existing held text queue at one customer per minute in Ghana daytime, with deduplication and no interference with other messages — awaiting the owner's start time and confirmation MTN is available.

## MTN maintenance updates and notice switch
- [x] Add a prominent WhatsApp-channel invitation to the main-site MTN maintenance banner and shop panel, using the existing official channel link.
- [x] Add matching store-safe notices that use each store's own WhatsApp link, never the DataYego name or channel.
- [x] Build a separate master-admin MTN maintenance notice switch; Off hides the special banner/panels without changing MTN purchase availability.
- [x] Run focused tests and phone-browser checks for the main site and Oscaria's store, including On/Off states and ordinary paused MTN bundles; typecheck and latest preview build pass.
- [x] Apply and verify the public/admin setting functions on the active external database using the workspace's saved connection: visitor reads the setting as On, both admin functions refused to a visitor, and a rolled-back master-admin (aal2) test switched Off → public read false → On with no row left behind. Phone browser on the real backend: shop banner + notice panel and Oscaria's store strip render, no page errors. 34 focused tests pass.
- [ ] Verify saving through the owner's signed-in master-admin screen (Admin → Operations → Status → MTN maintenance notice) — requires their account session and two-step check; the rolled-back database check does not replace that screen check.

## Delivery-speed switch live activation
- [x] Older delivery-progress panel in checkout, order history and tracking obeys Off; figures stay hidden until the switch loads. All 53 focused tests pass; phone browser with controlled switch replies verifies tracking On → Off (no supplier reads when off) and shop speed claims hidden. These latest screen changes await publishing.
- [x] Apply the saved delivery-speed SQL to the active external database; verify on/off feed and admin readback in a rolled-back transaction, anonymous grants denied, and non-admin calls rejected. Current setting remains on, unchanged.
- [ ] Verify saving through the owner's signed-in master-admin screen — requires their external-account session and two-step check; database checks do not replace that screen check.

## North-star delivery measurement
- [x] Count a data bundle only when an existing admin completion action confirms delivery or a supplier action newly returns delivered; never count tracking-page views, pending orders or repeated terminal-status checks.
- [x] Register project.data_bundle_delivered with only network and completion source, validate its schema and test success/failure behavior. Four delivery tests and eleven consent regressions pass; schema and collector validation pass.
- [ ] Include automatic supplier cron completions — blocked because they run without a browser and the available product-event mechanism only accepts the injected browser global; these deliveries remain outside this browser-event count.

## TikTok Pixel measurement
- [x] Install one consent-aware TikTok Pixel (DBOPTQJC77U4J2JR53N0), with a regional advertising-consent banner, persistent choices, Global Privacy Control handling and Cookie settings on main/store pages. Published browser check: rejection sent zero TikTok requests; acceptance loaded the Pixel and event endpoints successfully with no request failures.
- [ ] Report one CompletePayment event for confirmed main-site, storefront and wallet-funded data orders; code and deduplication tests are complete, no monetary value is guessed, and no test purchase was sent. Real TikTok Events Manager receipt remains unverified until an eligible confirmed payment or provider test event.
- [x] Update the published privacy policy and bundled fallback with TikTok data, purposes, consent and withdrawal details.
- [x] Run focused consent/deduplication tests and live browser checks for regional blocking, acceptance and withdrawal; no CompletePayment request was generated during the installation check.
- [ ] Complete TikTok's Set up events, Verify Pixel setup and Set up business funnel screens with CompletePayment as the final successful-payment event — requires the owner's TikTok account interface.

## Paid-only order creation
- [x] Inspect live phase1 order/intent schema and lifecycle/Finance/promotion triggers read-only; document the approved design and safety checks in docs/paid-only-orders-readiness.md. No live records or payment paths changed.
- [ ] Separate new unpaid checkout intents from orders and preserve wallet/legacy, promotion, partner and storefront flows — blocked by external function deployment access and inability to compare deployed payment entrypoints safely; do not activate a partial change.
- [ ] Run atomic settlement/concurrency tests, deploy all payment and callback paths together, and verify a successful real payment through the customer screen — requires external deployment access and a real payment. This change is not live.

## Returning to admin
- [x] Prevent identical resumed sessions from restarting the admin gate; recheck changed tokens without unmounting the page and with actions disabled, reject stale account responses and fail closed on errors.
- [x] Five regression tests reproduced failures before the fix and pass after it; preview build OK. Public browser tab return keeps the document, signed-out admin redirects to /auth, no page errors.
- [ ] Verify returning in the owner's real signed-in admin session — external authenticated browser session unavailable; publishing and owner device check remain needed.

## Partner programme
- [x] Live tables, rates (Starter 40%, Pro 60%, Premier contact team), delivery-only earnings, refund void, Finance "Partner earnings owed"; rolled-back live test passes.
- [x] Partner links, partner dashboard, admin Partners page, account shortcut.
- [ ] Signed-in browser check of partner/admin pages and a real payout - needs owner session.

## Kora Finance cash balances
- [x] Read live pending and available GHS from Kora and use their total instead of the book Kora figure; private reader deployed and tested.
- [x] Confirmed Kora supplier funding, costs and withdrawals record from Kora; corrected today's two payments once (book Kora now matches 74.79).
- [ ] Fix the underlying confirmation timing so future Kora payments are not booked as wallet first - needs a careful payment-confirmation change.
- [x] 48 focused tests pass; signed-out access is blocked. Signed-in Finance page not browser-checked (no session for the live database).

## Returning shopper unpaid-order recovery
- [x] Surface saved unpaid orders before another checkout, automatically show verified details, and offer continue payment or confirmed cancel/change bundle through the shared main/store checkout. Deploy missing unpaid-order-action and narrowly update the recovered live guest checkout to return protected recovery references and device capabilities.
- [x] Six tests pass, preview build OK; desktop/360px browser reads a temporary unpaid order from the live service, Keep order leaves it unchanged, confirmed cancellation reads back cancelled/abandoned/closed and returns to bundle selection. Only the temporary test record was removed; no customer order, charge or supplier request changed.
- [x] Let a new recipient check out without cancelling an older unpaid order; recover only when the same recipient is entered. Eight tests pass; guest browser reached an enabled payment review for another number and same-number recovery still opened, with the old order and device token untouched and no page errors.
- [ ] Verify a real signed-in account and resumed Paystack payment end to end — requires the owner's external-account session and an actual payment; guest cancel/change is verified. Publish the updated customer screens.

## Admin historical order lookup
- [x] Search order references against the full protected order history in the main lookup and both order-list searches; exact reference matches ignore browsing filters, while counts remain unchanged. No order records changed.
- [x] Five regression tests pass; build OK; new helper reads actual historical YG-302433AD1F through a read-only SQL adapter. Signed-out browser stays on sign-in with no page errors.
- [ ] Verify signed-in historical search through the live Data API — blocked by unavailable authenticated external-browser session; not published yet.

## Orders list refund button
- [x] Add Refund beside Retry in Orders received; full refunds only with Process refund confirmation and existing server protections. Isolated desktop/phone sample check verified correct quote and cancellation; refund tests/build pass. No real refund sent; live signed-in check unavailable on the external backend. Awaiting publish.

## Global maintenance
- [x] Add atomic on/off in-app notices and editable return wording; merge into main/agent bells and store news; store/sub-agent notice resolves its own identity. Thirteen maintenance tests pass; simulated master save preserves plan fields, sub-agent notice/news browser check passes; preview build OK. These updates await publishing.
- [x] Automatically email maintenance transitions through existing Resend via deduplicated outbox sender (deployed). Real master send not yet exercised.
- [x] Add editable master-admin notice and root full-page arrival/reload notice on main/store routes; verified admins bypass and customers dismiss for read-only browsing.
- [x] Verify browser notice, dismissal, reload, direct prices arrival, tracking and blocked purchases on desktop/phone; simulate master save/preview while preserving plan fields. Fifteen targeted tests pass; preview build OK. Active database maintenance is absent/off; no live settings changed.
- [ ] Deploy purchase guards and complete direct-RPC server enforcement — blocked by external deployment access; browser safeguards alone are not bypass-proof. Source guards prepared for five purchase/payment functions; deployment checklist in docs/maintenance-readiness.md.
- [ ] Verify real authenticated master saving/admin exemption and deployed end-to-end purchase protection — blocked by unavailable external authenticated browser/deployment access. Frontend not published; keep maintenance off until owner activates it.

## Paystack Telecel payout routing
- [ ] Create and verify the requested Telecel Cash subaccount with zero main-account share — blocked: Paystack returned 401 on the authenticated subaccount lookup; no creation was attempted.
- [ ] Activate routing for all future Paystack checkouts on the active external service and verify it — blocked by Paystack authorization and missing external deployment access; existing collected funds are not rerouted by a subaccount change.

## Kora readiness (Paystack remains active)
- [x] Audit checkout, verification, refunds, wallet/agent payments and Finance against official Kora documentation; remaining refund/settlement/ledger parity is explicitly blocked before live activation (docs/kora-readiness.md).
- [x] Prepare isolated Kora API helpers, safe payment checks, read-only balance reporting and regression tests without changing the current provider or profit calculation. Source preparation only; no real provider checkout verified.
- [ ] Deploy and configure rotated credentials on the active external service — blocked by missing external function deployment access.
- [ ] Validate test checkout/webhook, refunds and complete settlement reconciliation before owner-approved live activation — blocked by deployment/access and KYC approval.

## Unavailable network bundle clicks
- [x] Apply network pauses to public bundle availability and prevent opening recipient entry. Five availability tests pass; browser verifies all 10 Telecel and 14 AirtelTigo cards disabled, all 14 MTN cards enabled; unavailable labels visible and build OK. Awaiting publish.

## DataSika routing readiness
- [x] Finish DataSika purchase/recheck wiring and retry safety: ten DataSika tests and thirty Finance regression tests pass. Paid failure receipts are retained; ambiguous responses cannot trigger fallback. Deployment instructions and activation SQL prepared.
- [ ] Deploy affected sending functions and enable MTN mappings — blocked by missing external function deployment access; database credentials alone cannot deploy. Compare live entrypoints before replacing them to preserve deployed-only payment/admin changes.
- [x] Verify existing external status checker returns 200 with no queued orders, DataSika balance is GHS 0, all fourteen mappings remain inactive, and existing routes unchanged (MTN DBH; other networks InstantData). No orders bought or routing changed.
- [ ] Verify signed-in controls and a real through-app DataSika order — blocked by external deployment, unavailable external authenticated browser session and empty supplier wallet.

## Cheap-data buying guide
- [x] Add practical cheap-data buying advice to the existing guide and reciprocal comparison-page links; URLs, title/description and purchase rules unchanged. Browser verified new section, canonical and both links with no runtime errors; build OK. Awaiting publish.

## Supplier credit confirmations
- [x] Compare screenshots: only AG-9BE935AE0E (0542117427) remains in review with explicit completed credit; two other credited matches already customer-refunded. GHS 15.80 has no identifiable order. Findings in docs/supplier-credit-confirmations.md.
- [x] Prepare administrator-only supplier-credit controls, evidence/readback in order lookup/details and review queue, and narrow SQL RPC; never issue a refund or change order/finance status.
- [x] Activate RPC on the active external phase1 database (anon denied, non-admin/AAL1 rejected).
- [ ] Save AG-9BE935AE0E confirmation — waiting on the owner to tick it in Admin (needs their own admin sign-in with two-factor; four admins exist, so it is not saved on their behalf).
- [x] Seven marker-rule tests and ten refund tests pass; preview build OK. Signed-out browser redirects to /auth and shows no private evidence. No live order, refund or financial records changed.
- [ ] Verify saved confirmation/permissions on the active database and authenticated admin readback; blocked by external RPC activation and unavailable external authenticated browser access.

## Refund policy planning
- [x] Prepare a plan for full supplier-failure refunds and fee-excluding Paystack refunds on MTN verification holds, with wallet refunds unchanged.
- [x] Recover authoritative refund source and inspect live phase1 accounting; add shared admin refund preview, exact Paystack fee calculation, supplier credit confirmation and draft checkout/refund notices. Protected refund-policy deployed externally; signed-out/invalid sessions return 401. Ten refund rule tests plus fifteen Finance tests pass; preview build OK.
- [x] Fee-deducted MTN verification refunds live (25 Oct): order lock against double refund/send, actual Paystack fee re-verified, retained fee booked (dry-run on a real order balanced 4.26 → 4.17 refund, 0.09 kept).
- [ ] First real fee-deducted refund by an admin with two-factor — not tested end-to-end yet (needs owner's admin sign-in).

## Pending-fee profit estimate
- [x] Add a small 2%-of-unscheduled-money estimate inside the existing profit card, preserve main profit/refund rules, and correct payout wording; all 15 calculation tests pass and preview build is OK.
- [x] Publish confirmed from the live site's own files (datayego.com): the Finance page chunk carries the "Estimated profit after pending fees" line and its 2%-of-unscheduled maths, and the Paystack page chunk carries "Paystack Refund" / "Refund not yet deducted". A signed-in visual look at the rendered card is still blocked by external-backend auth, so figures were checked from records and Paystack's API rather than a rendered page.

## Deliver-all profit estimate
- [x] Correct delivery-ahead profit to simulate delivery/fee liability release and agent/parent debts for healthy supplier-accepted queues, without deducting supplier charges already reflected in reported assets; preserve main profit and pending-fee estimate. All 27 calculation tests pass, including GH₵500 convergence and partial delivery; build OK. Read-only live input check counted 4 healthy queues with GH₵27.08 delivery increase. Signed-in visual verification remains unavailable for the external backend; no orders or money records changed.
- [x] Show what profit becomes if every healthy in-progress order delivers, inside the same profit card, with the number of orders it is based on. Verification holds, supplier rejections under review and wrong-network orders are left out and named as not counted; orders with no recorded supplier cost add nothing. 24 calculation tests pass, preview build OK, live records show 1 healthy order (GHS 9.00) of 74 open paid orders (66 verification, 4 review, 3 wrong network). Signed-in visual readback remains blocked by external-backend auth.

## Roxy’s store complaint
- [x] Disabled Roxy’s pre-renewal visitor forwarding only; transaction assertions verified all 37 prices and other settings unchanged. Public browser readback shows the original store name, design and saved bundle prices; renewal is active through 24 November.

## Rebuilt Finance page
- [x] Finance (rebuilt) page + Paystack details page with approved profit rules; 10 rule tests passed. Old pages kept for comparison.
- [x] Live Paystack reading (15:36 UTC) parsed through the page's own code: held GHS 2,466.04, profit GHS 315.36. Signed-in browser render still blocked — the preview mints a session for the managed backend while the app is pinned to the external one.

## New Finance Page
- [x] Add Paystack comparison cards, refresh/error states and currency-safe readings; fifteen calculation tests passed, preview build OK. Keep separate readings out of profit until overlap is proven.
- [x] paystack-holdings on the active external service now accepts a signed-in administrator (live probe: 401 "Authentication required" with no token, 401 "Invalid session" with a bad one) and its answer parses through the page's own schema; signed-in browser readback remains blocked above.
- [ ] Confirm the pending Oct 24 payout books bank +1,485.18 and Paystack -1,485.18 with profit unchanged once Paystack marks it paid; the 38.27 in that record is Paystack "deductions" (refunds already booked), not a new fee.
- [ ] Use Paystack's verified all-held-money figure as the primary asset and retain our ledger for comparison; blocked because documented /balance returns integration available balance, not a verified total of unsettled collections plus scheduled subaccount payouts. Needs Paystack confirmation of a supported all-held-money source before changing profit.
- [x] Remove the unused manual Paystack deduction section and retain recorded pending payouts; eleven finance tests passed. Payout/withdrawal explanations are source-based, not a live accounting audit.
- [x] Match the old Finance balance cards and make the current profit arithmetic visible; signed-in live balance verification remains blocked below.
- [x] Add separate current-assets-minus-liabilities-and-capital profit page with existing finance left intact; include every liability and opening/net partner funding account, with supplier timestamps and provisional Paystack adjustments.
- [x] Verify nine calculation rules and recorded bank-spend path; keep historical expenses without re-deducting them and compare since-start totals.
- [ ] Verify signed-in live page and real expense readback; external authenticated/MFA browser session is unavailable. Public access protection passed; no live money was changed.

## First-purchase promotions
- [x] Promotion link opens the main shop with promo prices shown as normal prices (no banner); old /promo links redirect. Guests and accounts allowed; one use per device, number and account, server-checked; ineligible shoppers get normal prices. Rollback DB tests pass; guest flow verified up to the payment button.
- [ ] Confirm one real guest promo payment is charged GH₵4.11 (needs a real payment; the live guest checkout function was not redeployed).
- [x] Split Promotions into its own admin dropdown with separate overview, pricing, settings, traffic, daily results, bundle results and ad-link pages; seven promotion tests passed. Signed-in visual verification remains blocked by unavailable external authenticated browser access.
- [x] Add visit → signup → purchase reporting, source/campaign links, date filters, daily/source/bundle breakdowns and CSV export; real TikTok visit/signup click ingestion verified, actual account/payment/refund attribution passed external rollback tests.
- [x] Add /promo and Admin → Promotions with per-bundle prices, activation, editable message, copied link and paid/pending/sales/discount totals. MTN 1GB initialized at GHS 3.95.
- [x] Apply account-only first-purchase reservations, permanent paid/refunded history, immutable price snapshots and late-repeat-payment reconciliation to the external database; reuse deployed prepared-order payments without new functions.
- [x] Pass seven unit tests and rolled-back external database tests; public offer, signup return link and mobile layout verified; latest build OK.
- [ ] Verify signed-in admin reporting/saving and customer checkout end to end, including parallel requests; external authenticated browser access is unavailable. Frontend remains unpublished; do not launch the ad until that final check and publishing.

## Unpaid orders
- [x] Add admin unpaid-only cancellation by order ID or recipient search; apply row-locked cancellation and late-payment safeguards to the external database.
- [x] Build storefront unpaid-order details, continue-payment and cancel controls, and clear duplicate-order handling.
- [x] Pass unit and external rollback tests for ownership, paid-order protection, cancellation release and late payments; public tracking opens without runtime errors.
- [ ] Deploy unpaid-order-action and updated create-guest-data-payment, track-order and order-payment-action to the external project; external function deployment credential is unavailable.
- [ ] Verify an authenticated admin cancellation and real storefront customer flow after deployment; external authenticated browser session is unavailable. Frontend remains unpublished.

## Sub-agent controls
- [x] Add confirmed deactivate/reactivate actions for parent-owned sub-agents; frontend awaits publishing.
- [x] Apply ownership checks and preserve administrator suspensions; rollback tests validate status changes, record preservation and store blocking.
- [ ] Verify the buttons in a signed-in parent session; authenticated browser checks are unavailable for the external backend.

## SMS (Vynfy)
- [x] Add purchase/delivery order IDs and agent store links to all four variants; test and deploy.
- [x] Wire only four order SMS notifications: paid purchase, delivered, MTN verified/delivered, MTN verified/on its way.
- [x] Use real bundle, purchase date/time and recipient records; secure the queue and prevent duplicates.
- [x] Deploy and validate wiring without sending customer SMS while sender approval is pending.
- [x] Switch sender to approved Datayego and send one sample to +233557375894 (provider accepted).
- [ ] Deploy updated sender/test allowlist to the external functions; external deployment credential is unavailable.
- [ ] Enable customer sending only after the owner confirms test receipt and explicitly requests activation.

## Accra Life money in Finance
- [x] Read-only live check found three Accra Life payouts (GH₵58.80, GH₵29.39 and GH₵274.34; GH₵362.53 total) booked to DataYego's bank, in addition to its pending receipts already excluded.
- [x] Exclude Accra Life's pending receipts, scheduled payouts and successful bank payouts; the three approved entries were reversed once with history preserved, bank fell by exactly GH₵362.53 and no foreign payout remains booked.
- [x] All 35 focused calculation tests and the preview build pass; rolled-back and committed live checks refused foreign payouts while preserving own/main payouts. Final reconciliation: three reversals, zero unreversed foreign payouts, zero foreign scheduled payouts, and Accra Life pending net GH₵901.59 still excluded.
- [x] Applied after the owner's approval; publishing the Finance screen update was requested for https://datayego.com.

## Paystack payment complaint — 3 December
- [x] Traced Ida's Data Store payment failures read-only: 11 wallet top-ups (GH₵79.70) and five order attempts (GH₵22.46) since 2 December all remain pending with no success webhook, verified timestamp or payment time. The two GH₵3.95 AirtelTigo orders were cancelled unpaid; AG-7C50FDD5B7 (0560760130) and AG-C1928F1E79 (0273659192) remain awaiting payment at GH₵5.20, and no bundle was sent. Seventeen other customers' wallet top-ups and numerous main/store orders succeeded in the same period, so this is payer-specific rather than a general Paystack/store/network outage. Paystack's exact internal rejection reason was unavailable; no records or payments were changed.

## Filter by a single day — 4 December
- [x] "Pick a day" added beside the existing start/end filter on the Orders card, the Orders drill-down list, promotion performance and SMS messages. One day is written as the same from/to pair with both ends equal, so every query and drill-down link is unchanged; the list keeps an explicit one-day/range choice in the address so a picked range doesn't snap back. 476 tests pass.

## DataSika MTN verification — 12 December
- [x] Separate automatic DataSika checks from manual DBH selection/send; update customer checker for v2 and no-submit responses.
- [x] All 559 tests pass; production build and all 35 prerendered pages pass. Public checker tested with simulated DataSika replies at desktop and phone widths; no submit UI, supplier messages, overflow, or page errors. No backend operations performed.
- [ ] Signed-in admin browser check unavailable: no matching preview session. Admin actions and DBH-only selection/send exercised through component tests without live requests.
- [ ] Migration-history copy blocked by repository safeguards; needs a supported repo-only import, never reapplication.
- [ ] Requested AGENTS.md line blocked by its existing size limit; needs space freed by the owner without removing their rules.

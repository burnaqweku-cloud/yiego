import { createClient } from "https://esm.sh/@supabase/supabase-js@2.45.4";
import { serviceTexts } from "./texts.ts";
import { deliveryOf, jobIdOf, reasonOf, withoutText } from "./delivery.ts";
import { moolreCheck, moolreLink, moolreOn } from "./moolre.ts";

/* DY Services: paying for a service order with Paystack, and sending what was bought.
   The database owns every rule (stock, prices, who gets which PIN, and that a payment delivers once).
     { action: "start", productCode, quantity, phone, email?, deviceId?, details?, store? }   open a Paystack checkout (guest or signed in; details = the AFA form; store = an agent's store slug)
     { action: "confirm", token }                                           on return from Paystack: check the payment, give back the order
     { action: "run" } + internal secret                                    send SMS/email for delivered orders; re-check unpaid ones; send queued texts (and one bulk group)
     { action: "refund", orderId, reason } + admin sign-in                  send the money back through Paystack
     (no action)                                                            OtessData's webhook: re-check open AFA registrations
   This function is self-contained on purpose: it shares no code with the data checkout, so changing one can never break the other.
   (The one exception is the Moolre protocol, ../_shared/moolreCore.ts, pure and tested.) Since 5 Dec 2026 Moolre takes the payment
   instead of Paystack whenever the Moolre switch is on for the buyer (moolre.ts; payment_method 'moolre'); Paystack stays the
   fallback when Moolre gives no link. Moolre has no refunds: those go to the wallet or are sent by hand and recorded.
   (texts.ts beside it holds only the wording of the texts; delivery.ts reads the SMS provider's delivery reports.) */

const cors = { "Access-Control-Allow-Origin": "*", "Access-Control-Allow-Headers": "authorization, x-client-info, apikey, content-type, x-yiego-internal-secret", "Access-Control-Allow-Methods": "POST, OPTIONS" };
const json = (body: unknown, status = 200) => new Response(JSON.stringify(body), { status, headers: { ...cors, "Content-Type": "application/json" } });
const SITE = "https://datayego.com";
const PAYSTACK = "https://api.paystack.co";

const FRIENDLY: Record<string, string> = {
  service_unavailable: "This isn't available right now.",
  quantity_invalid: "Choose between 1 and 1,000.",
  phone_invalid: "That phone number doesn't look right. Use a 10-digit Ghana number.",
  email_invalid: "That email doesn't look right. Fix it, or leave it empty.",
  afa_already_registered: "This number already has an AFA registration with us. You don't need to pay again.",
  afa_name_invalid: "Enter the full name exactly as it is on the Ghana Card (first name and surname).",
  afa_phone_invalid: "That doesn't look like an MTN number. AFA is for MTN only: 024, 025, 053, 054, 055 or 059.",
  afa_card_invalid: "That Ghana Card number doesn't look right. It looks like GHA-123456789-0.",
  afa_dob_invalid: "Check the date of birth. The person must be 16 or older.",
  afa_job_invalid: "Enter the person's occupation.",
  afa_region_invalid: "Choose a region.",
  afa_address_invalid: "Enter the town or area.",
};
const friendly = (message: string | undefined, fallback: string) => { for (const key of Object.keys(FRIENDLY)) if (message?.includes(key)) return FRIENDLY[key]; return fallback; };

function admin() {
  return createClient(Deno.env.get("SUPABASE_URL")!, Deno.env.get("SUPABASE_SERVICE_ROLE_KEY")!, { auth: { autoRefreshToken: false, persistSession: false }, db: { schema: "phase1" } });
}
async function paystack(path: string, init?: RequestInit) {
  const key = Deno.env.get("PAYSTACK_SECRET_KEY");
  if (!key) throw new Error("PAYSTACK_SECRET_KEY is not configured");
  const res = await fetch(`${PAYSTACK}${path}`, { ...init, headers: { Authorization: `Bearer ${key}`, "Content-Type": "application/json" }, signal: AbortSignal.timeout(20000) });
  return { ok: res.ok, status: res.status, payload: await res.json().catch(() => null) };
}
/** Ask Paystack about one of our references and, if it was paid in full in cedis, tell the database. */
// deno-lint-ignore no-explicit-any
async function checkPayment(db: any, reference: string): Promise<string> {
  const v = await paystack(`/transaction/verify/${encodeURIComponent(reference)}`);
  const tx = v.payload?.data;
  if (!v.ok || tx?.status !== "success" || tx?.currency !== "GHS" || tx?.reference !== reference) return "not_paid";
  const { data, error } = await db.rpc("service_payment_received", { p_reference: reference, p_paid: Number(tx.amount) / 100 });
  return error ? "error" : String(data);
}

interface Delivered { id: string; reference: string; kind?: string; name: string; quantity: number; phone: string; email: string | null; token: string; pins: { serial: string; pin: string }[]; afa?: { name?: string; phone?: string } | null; store?: { name?: string; site?: string } | null; use_at?: string | null }
const esc = (t: string) => t.replace(/&/g, "&amp;").replace(/</g, "&lt;").replace(/>/g, "&gt;");

/** result: "sent" (the provider took it), "failed" (it refused or could not be reached) or "skipped" (nothing to send with). */
interface Sent { result: string; jobId?: string | null; why?: string | null; remaining?: number; unclear?: boolean }
const msisdnOf = (to: string): string | null => {
  const digits = to.replace(/\D/g, "");
  return /^0\d{9}$/.test(digits) ? "233" + digits.slice(1) : /^233\d{9}$/.test(digits) ? digits : null;
};
/** One request to Vynfy: one number, or a bulk group (Vynfy takes a list of numbers, queues them and reports each one). */
async function sendSms(to: string | string[], message: string, sender: string): Promise<Sent> {
  const key = Deno.env.get("VYNFY_API_KEY");
  const recipients = (Array.isArray(to) ? to : [to]).map(msisdnOf).filter((x): x is string => Boolean(x));
  if (!key || !recipients.length) return { result: "skipped" };
  try {
    const res = await fetch("https://sms.vynfy.com/api/v1/send", { method: "POST", headers: { "X-API-Key": key, "Content-Type": "application/json" }, signal: AbortSignal.timeout(30000),
      body: JSON.stringify({ sender: sender.slice(0, 11), recipients, message }) });
    const body = await res.json().catch(() => ({}));
    // Vynfy's reply says how many credits are left (balance.remaining); kept so Admin -> SMS shows today's figure.
    const left = Number(body?.balance?.remaining);
    if (res.ok && body?.success !== false) return { result: "sent", jobId: jobIdOf(body), ...(body?.balance?.remaining != null && Number.isFinite(left) ? { remaining: left } : {}) };
    // Why the provider said no is kept with the text's record and in this function's log (its reason only, never the text or the number).
    const said = body?.message ?? body?.error ?? body?.errors ?? null;
    const why = `${res.status} ${typeof said === "string" ? said : JSON.stringify(said) ?? ""}`.trim().slice(0, 200);
    console.log("sms not accepted", why);
    // A server error may still have queued the texts: a group is never sent again after one (see sendGroup).
    return { result: "failed", why, ...(res.status >= 500 ? { unclear: true } : {}) };
  } catch (e) { const why = (e instanceof Error ? e.message : String(e)).slice(0, 200); console.log("sms not sent", why); return { result: "failed", why, unclear: true }; }
}
/* Several texts to one phone in the same second lose some on the way: tested 13 Nov 2026, 0.4 seconds apart, one to three
   of every five never arrived, and the same texts sent alone did. So texts to the same phone are spaced out. */
const TEXT_GAP_MS = 5000;
const lastText = new Map<string, number>();
async function sendSpaced(to: string, message: string, sender: string): Promise<Sent> {
  const phone = to.replace(/\D/g, "").slice(-9);
  const wait = (lastText.get(phone) ?? 0) + TEXT_GAP_MS - Date.now();
  if (wait > 0) await new Promise((r) => setTimeout(r, wait));
  const result = await sendSms(to, message, sender);
  lastText.set(phone, Date.now());
  return result;
}
/* A record of every text: who it went to, whether the provider took it, and its id for asking later whether the phone
   got it. Never the text itself (it can carry a PIN). Admin -> DY Services -> Text messages shows these. */
// deno-lint-ignore no-explicit-any
async function logText(db: any, row: { order_id?: string; queue_id?: number; part: number; parts: number; phone: string; sender: string; chars: number }, s: Sent): Promise<void> {
  if (s.result === "skipped") return;
  const ok = s.result === "sent";
  // The record must never stop a send: a failed insert is only logged.
  const { error } = await db.from("service_sms").insert({ ...row, accepted: ok, job_id: ok ? s.jobId ?? null : null, refusal: ok ? null : s.why ?? "not accepted", delivery: ok ? "pending" : "failed" });
  if (error) console.log("sms record not kept", String(error.message ?? error).slice(0, 200));
  // The same credits figure the order texts keep up to date (sms_settings.credits_remaining): bulk texts read it.
  if (ok && typeof s.remaining === "number") await db.from("sms_settings").update({ credits_remaining: Math.round(s.remaining), credits_updated_at: new Date().toISOString() }).eq("id", true);
}
/* Bulk texts in groups (6 Dec 2026): a group is one request with every number in it. Each number keeps its own record
   (the group's job id on each), so sent and delivered stay per number. One insert and one update for the whole group. */
interface QueuedText { id: number; phone: string; message: string; sender: string }
// deno-lint-ignore no-explicit-any
async function sendGroup(db: any, rows: QueuedText[]): Promise<number> {
  const bad = rows.filter((r) => !msisdnOf(r.phone));
  if (bad.length) await db.rpc("bulk_sms_group_done", { p_ids: bad.map((r) => r.id), p_result: "skipped" });
  // A group is one text from one sender; anything else is split so nobody gets the wrong text.
  const parts = new Map<string, QueuedText[]>();
  for (const r of rows.filter((x) => msisdnOf(x.phone))) { const k = `${r.sender}\n${r.message}`; parts.set(k, [...(parts.get(k) ?? []), r]); }
  let sent = 0;
  for (const part of parts.values()) {
    const s = await sendSms(part.map((r) => r.phone), part[0].message, part[0].sender);
    if (s.result !== "skipped") {
      const ok = s.result === "sent";
      const { error } = await db.from("service_sms").insert(part.map((r) => ({ queue_id: r.id, part: 1, parts: 1, phone: r.phone, sender: r.sender, chars: r.message.length,
        accepted: ok, job_id: ok ? s.jobId ?? null : null, refusal: ok ? null : s.unclear ? `no clear answer, not sent again: ${s.why ?? ""}`.slice(0, 200) : s.why ?? "not accepted", delivery: ok ? "pending" : "failed" })));
      if (error) console.log("sms records not kept", String(error.message ?? error).slice(0, 200));
      if (ok && typeof s.remaining === "number") await db.from("sms_settings").update({ credits_remaining: Math.round(s.remaining), credits_updated_at: new Date().toISOString() }).eq("id", true);
    }
    // No clear answer (timeout, server error): the provider may have taken the group, so it is never sent again by itself.
    await db.rpc("bulk_sms_group_done", { p_ids: part.map((r) => r.id), p_result: s.result === "failed" && s.unclear ? "unclear" : s.result });
    if (s.result === "sent") sent += part.length;
  }
  return sent;
}
const last9 = (v: unknown) => String(v ?? "").replace(/\D/g, "").slice(-9);

/* MTN AFA registration through OtessData. One request per order; the order reference is the Idempotency-Key, so a repeat can't be charged twice.
   The reply decides what happens: registered (with what was charged), refused (nothing charged), wallet short, or unclear (a person checks). */
interface Registration { id: string; reference: string; key: string; details: Record<string, string> }
// deno-lint-ignore no-explicit-any
async function registerAfa(db: any, r: Registration, key: string): Promise<string> {
  const d = r.details ?? {};
  // deno-lint-ignore no-explicit-any
  let status = 0; let payload: any = null;
  try {
    const res = await fetch(`${(Deno.env.get("OTESSDATA_BASE_URL") ?? "https://www.otessdata.app/api/v1").replace(/\/$/, "")}/afa/register`, { method: "POST", signal: AbortSignal.timeout(50000),
      headers: { Authorization: `Bearer ${key}`, "Content-Type": "application/json", "Idempotency-Key": r.key },
      body: JSON.stringify({ name: d.full_name, phoneNumber: d.afa_phone, idNumber: d.ghana_card, occupation: d.occupation, location: d.address, region: d.region, dateOfBirth: d.dob, reference: r.key }) });
    status = res.status; payload = await res.json().catch(() => null);
  } catch (e) { payload = { error: e instanceof Error ? e.message : String(e) }; }
  const data = payload?.data ?? {};
  const said = String(payload?.message ?? payload?.error?.message ?? (typeof payload?.error === "string" ? payload.error : "") ?? "").slice(0, 200);
  const state = String(data?.status ?? "").toLowerCase();
  const num = (v: unknown) => { const n = Number(v); return v != null && v !== "" && Number.isFinite(n) ? n : null; };
  let outcome = "unclear"; let note: string | null = status === 0 ? null : said || null;
  if (status >= 200 && status < 300 && payload?.success === true) {
    outcome = ["completed", "success", "successful", "registered", "delivered"].includes(state) ? "done" : ["failed", "refunded", "rejected"].includes(state) ? "rejected" : "submitted";
  } else if (status === 402 || /insufficient|low balance|not enough/i.test(said)) { outcome = "no_funds"; note = null; }
  else if (status === 401 || status === 403) { outcome = "no_funds"; note = "OtessData did not accept our API key. Check the key; these go by themselves once it works."; }
  else if (status === 429) { outcome = "no_funds"; note = "OtessData asked us to slow down. These are tried again shortly."; }
  else if (status === 400 || status === 404 || status === 422) outcome = "rejected";
  else if (status === 502 && payload?.success === false) { outcome = "rejected"; note = said || "OtessData's supplier had an error and OtessData refunded the charge."; }
  const { data: result } = await db.rpc("service_registration_result", { p_order: r.id, p_outcome: outcome, p_cost: num(data?.amount), p_supplier_reference: data?.orderId ? String(data.orderId) : null,
    p_note: note, p_reply: { http: status, body: payload }, p_balance: outcome === "done" && !isTestKey(key) ? num(data?.balance) : null });
  return String(result ?? outcome);
}
/** A sandbox key reports a pretend wallet; that must never reach Finance. */
const isTestKey = (key: string) => /^otess_test_/i.test(key);
/* A registration OtessData accepted but had not finished: ask how it ended (GET /orders/:id). Their order ID is tried first, then our own
   reference; what they answered is kept on the registration so an admin can see why one is still waiting. */
// deno-lint-ignore no-explicit-any
async function checkAfa(db: any, orderId: string, lookups: string[], key: string): Promise<void> {
  const seen: Record<string, unknown>[] = [];
  for (const lookup of lookups.filter(Boolean)) {
    try {
      const res = await fetch(`${(Deno.env.get("OTESSDATA_BASE_URL") ?? "https://www.otessdata.app/api/v1").replace(/\/$/, "")}/orders/${encodeURIComponent(lookup)}`, { headers: { Authorization: `Bearer ${key}` }, signal: AbortSignal.timeout(20000) });
      const payload = await res.json().catch(() => null);
      const state = String(payload?.data?.status ?? "").toLowerCase();
      seen.push({ lookup, http: res.status, status: state || null, message: payload?.message ?? payload?.error ?? null });
      if (!res.ok || payload?.success !== true) continue;
      if (!["delivered", "completed", "failed"].includes(state)) break;
      const cost = Number(payload.data.amountCharged ?? payload.data.amount);
      await db.rpc("service_registration_result", { p_order: orderId, p_outcome: state === "failed" ? "rejected" : "done", p_cost: Number.isFinite(cost) ? cost : null, p_supplier_reference: payload.data.orderId ? String(payload.data.orderId) : null,
        p_note: state === "failed" ? "OtessData says this registration failed." : null, p_reply: { http: res.status, body: payload }, p_balance: null });
      return;
    } catch (e) { seen.push({ lookup, error: e instanceof Error ? e.message : String(e) }); }
  }
  await db.from("service_registrations").update({ updated_at: new Date().toISOString(), note: `Sent. Waiting for OtessData to finish it (can take 24 hours). Last check: ${seen.map((x) => `${x.lookup} -> ${x.http ?? "no answer"}${x.status ? ` ${x.status}` : ""}`).join("; ")}`.slice(0, 300) }).eq("order_id", orderId).eq("status", "submitted");
}

/** Checks registrations still open at OtessData that were not checked in the last `minutes` minutes. */
// deno-lint-ignore no-explicit-any
async function checkOpenAfa(db: any, key: string, minutes: number): Promise<void> {
  const { data: open } = await db.from("service_registrations").select("order_id, supplier_reference, service_orders(reference)").eq("status", "submitted")
    .lt("updated_at", new Date(Date.now() - minutes * 60000).toISOString()).order("updated_at").limit(10);
  // deno-lint-ignore no-explicit-any
  for (const s of (open ?? []) as any[]) await checkAfa(db, s.order_id, [s.supplier_reference, s.service_orders?.reference], key);
}

async function sendEmail(o: Delivered): Promise<string> {
  const key = Deno.env.get("RESEND_API_KEY");
  if (!key || !o.email || /@guest\.datayego\.com$/i.test(o.email)) return "skipped";
  const isAfa = o.kind === "afa";
  // Bought in an agent's store: the email carries that store's name and links back to that store, not to DataYego.
  const brand = o.store?.name?.trim() || "DataYego";
  const site = /^https:\/\/[a-z0-9.-]+$/i.test(o.store?.site ?? "") ? String(o.store?.site) : SITE;
  // Where this checker is used (the exam body's results website), shown as plain words, not a link.
  const useAt = /^[a-z0-9-]+(\.[a-z0-9-]+)+$/i.test(o.use_at ?? "") ? String(o.use_at) : "";
  const rows = o.pins.map((p, i) => `<tr><td style="padding:10px 12px;border-top:1px solid #e3ebe6;font-size:13px;color:#5a6a64;">${o.pins.length > 1 ? `#${i + 1}` : "Your checker"}</td><td style="padding:10px 12px;border-top:1px solid #e3ebe6;font-size:14px;"><b>Serial:</b> ${esc(p.serial)}<br /><b>PIN:</b> ${esc(p.pin)}</td></tr>`).join("");
  const html = `<!doctype html><html><body style="margin:0;background:#f2f7f4;padding:24px;font-family:-apple-system,Segoe UI,Roboto,Helvetica,Arial,sans-serif;color:#101e1c;"><table role="presentation" width="100%" cellpadding="0" cellspacing="0"><tr><td align="center"><table role="presentation" width="100%" style="max-width:480px;background:#ffffff;border-radius:18px;overflow:hidden;"><tr><td style="background:#0b1512;padding:18px 28px;"><span style="color:#7cf0b4;font-size:20px;font-weight:700;">${esc(brand)}</span></td></tr><tr><td style="padding:28px;"><h1 style="margin:0 0 8px;font-size:21px;">${esc(o.name)}</h1>${isAfa ? `<p style="margin:0 0 4px;font-size:14px;line-height:1.6;color:#3c4a46;">Thank you. ${esc(o.afa?.phone ?? o.phone)} is now registered on MTN AFA${o.afa?.name ? `, in the name of ${esc(o.afa.name)}` : ""}. Order ${esc(o.reference)}.</p>` : `<p style="margin:0 0 16px;font-size:14px;line-height:1.6;color:#3c4a46;">Thank you. Here ${o.pins.length > 1 ? "are your checkers" : "is your checker"} for order ${esc(o.reference)}. Keep this email safe: anyone with the serial and PIN can use it.</p><table role="presentation" width="100%" cellpadding="0" cellspacing="0" style="border:1px solid #e3ebe6;border-radius:12px;">${rows}</table>${useAt ? `<p style="margin:14px 0 0;font-size:14px;line-height:1.6;color:#3c4a46;">Check your results at <b>${esc(useAt)}</b>.</p>` : ""}`}<a href="${site}/services/order/${o.token}" style="display:block;margin:20px 0 0;background:#22c387;color:#04120c;text-decoration:none;text-align:center;font-weight:700;font-size:15px;padding:14px;border-radius:12px;">View your order</a></td></tr></table></td></tr></table></body></html>`;
  try {
    const res = await fetch("https://api.resend.com/emails", { method: "POST", headers: { Authorization: `Bearer ${key}`, "Content-Type": "application/json", "Idempotency-Key": `service-${o.id}` },
      body: JSON.stringify({ from: o.store?.name ? `${brand.replace(/[<>"\r\n]/g, "").slice(0, 60)} <noreply@datayego.com>` : Deno.env.get("EMAIL_FROM") ?? "DataYego <noreply@datayego.com>", to: [o.email], reply_to: "support@yiego.shop", subject: isAfa ? `Your AFA registration is done: order ${o.reference}` : `Your ${o.name}: order ${o.reference}`, html }) });
    return res.ok ? "sent" : "failed";
  } catch { return "failed"; }
}

Deno.serve(async (req) => {
  if (req.method === "OPTIONS") return new Response("ok", { headers: cors });
  if (req.method !== "POST") return json({ error: "Method not allowed" }, 405);
  try {
    const db = admin();
    const body = await req.json().catch(() => ({})) as Record<string, unknown>;
    const action = String(body.action ?? "");

    if (action === "run") {
      const given = req.headers.get("x-yiego-internal-secret") ?? "";
      const { data: secret } = await db.from("internal_secrets").select("value").eq("key", "cron").maybeSingle();
      if (!secret?.value || given !== secret.value) return json({ error: "Forbidden" }, 403);
      const { data: work, error } = await db.rpc("service_outbox_claim");
      if (error) return json({ error: error.message }, 500);
      let confirmed = 0, sent = 0;
      const toCheck = ((work?.check ?? []) as string[]).slice(0, 25);
      const { data: methods } = toCheck.length ? await db.from("service_orders").select("pay_reference, payment_method").in("pay_reference", toCheck) : { data: [] };
      const viaMoolre = new Set(((methods ?? []) as { pay_reference: string; payment_method: string }[]).filter((m) => m.payment_method === "moolre").map((m) => m.pay_reference));
      for (const reference of toCheck) { if ((await (viaMoolre.has(reference) ? moolreCheck(db, reference) : checkPayment(db, reference))) === "delivered") confirmed += 1; }
      // Anything the checks above just delivered is picked up on the next run (two minutes at most); the buyer already sees it on screen.
      for (const o of (work?.deliver ?? []) as Delivered[]) {
        // Every PIN goes in the text, five to a text; a very large order gets one text saying where they are. The wording
        // avoids the words the network drops (see texts.ts). SMS for services has its own switch and sender ID
        // (Admin → DY Services → Text messages); off means on screen and by email only.
        let sms = "off";
        // An order from an agent's store gets no text: our sender ID and "DY Services" would show the buyer our name.
        // They have every PIN on screen and in the email, which carries the store's name (16 Nov 2026).
        if (work?.sms?.enabled && !o.store?.name) {
          let accepted = 0; let last = "skipped";
          const texts = serviceTexts(o); const sender = String(work.sms.sender ?? "Dyservice");
          for (let i = 0; i < texts.length; i++) {
            const s = await sendSpaced(o.phone, texts[i], sender);
            await logText(db, { order_id: o.id, part: i + 1, parts: texts.length, phone: o.phone, sender, chars: texts[i].length }, s);
            last = s.result; if (last !== "sent") break; accepted += 1;
          }
          // One accepted text counts as sent: the buyer has every PIN on screen and by email, and sending the lot again would repeat PINs.
          sms = accepted > 0 ? "sent" : last;
        }
        const email = await sendEmail(o);
        await db.rpc("service_outbox_done", { p_order: o.id, p_sms: sms, p_email: email });
        sent += 1;
      }
      // One-off texts queued by the database (an agent being approved, for example), each with its own sender ID.
      let texts = 0;
      for (const q of (work?.queue ?? []) as { id: number; phone: string; message: string; sender: string }[]) {
        const s = await sendSpaced(q.phone, q.message, q.sender);
        await logText(db, { queue_id: q.id, part: 1, parts: 1, phone: q.phone, sender: q.sender, chars: q.message.length }, s);
        await db.rpc("sms_queue_done", { p_id: q.id, p_result: s.result });
        texts += 1;
      }
      // Bulk texts in groups: one group per run (the drip wakes this function for each group).
      const { data: group } = await db.rpc("bulk_sms_claim_group");
      const grouped = (group?.rows ?? []).length ? await sendGroup(db, group.rows as QueuedText[]) : 0;
      // AFA forms waiting to be registered. Without the API key nothing is sent: the admins are told and register by hand.
      const afaKey = Deno.env.get("OTESSDATA_API_KEY")?.trim() ?? "";
      const { data: forms } = await db.rpc("service_registration_claim", { p_auto: Boolean(afaKey) });
      let registered = 0;
      for (const f of (forms ?? []) as Registration[]) { if ((await registerAfa(db, f, afaKey)) === "delivered") registered += 1; }
      // A registration can take up to a day. OtessData's webhook wakes us when one ends; this slow re-check is the safety net.
      if (afaKey) await checkOpenAfa(db, afaKey, 15);
      // What the network did with texts sent earlier: delivered, or sent and not delivered. The database decides which are due.
      let reports = 0;
      const smsKey = Deno.env.get("VYNFY_API_KEY");
      const { data: due } = smsKey ? await db.rpc("service_sms_due") : { data: [] };
      // One question per job: a bulk group is one job with every number in it.
      const jobs = new Map<string, number[]>();
      for (const d of (due ?? []) as { id: number; job_id: string }[]) jobs.set(d.job_id, [...(jobs.get(d.job_id) ?? []), d.id]);
      for (const [job, ids] of jobs) {
        let http = 0; let body: unknown = null; let ok = false;
        try {
          const res = await fetch(`https://sms.vynfy.com/api/v1/status/${encodeURIComponent(job)}`, { headers: { "X-API-Key": smsKey! }, signal: AbortSignal.timeout(15000) });
          http = res.status; ok = res.ok; body = await res.json().catch(() => null);
        } catch { /* asked again on a later run */ }
        const reply = ok ? body : null;
        // deno-lint-ignore no-explicit-any
        const r = reply as any;
        const messages: unknown[] = Array.isArray(r?.messages) ? r.messages : Array.isArray(r?.data?.messages) ? r.data.messages : [];
        if (messages.length > 1) {
          // A group: each number's own line of the reply, for every record of the job still waiting for an answer.
          const { data: recs } = await db.from("service_sms").select("id, phone").eq("job_id", job).in("delivery", ["pending", "sent", "unknown"]);
          const rows = ((recs ?? []) as { id: number; phone: string }[]).map((rec) => {
            const mine = messages.find((m) => last9((m as { recipient?: unknown })?.recipient) === last9(rec.phone));
            return { id: rec.id, delivery: mine ? deliveryOf(mine) : "unknown", reason: mine ? reasonOf(mine) : null, raw: { http, reply: mine ? withoutText(mine) : { summary: r?.summary ?? null } } };
          });
          if (rows.length) await db.rpc("service_sms_report_many", { p_rows: rows });
          reports += rows.length;
        } else {
          const delivery = reply ? deliveryOf(reply) : "unknown"; const reason = reply ? reasonOf(reply) : null;
          const raw = http ? { http, reply: withoutText(body) } : null;
          for (const id of ids) { await db.rpc("service_sms_report", { p_id: id, p_delivery: delivery, p_reason: reason, p_raw: raw }); reports += 1; }
        }
      }
      return json({ confirmed, sent, texts, grouped, registered, reports });
    }

    // OtessData's webhook (it sends no "action"). What it says is not trusted: it only makes us ask OtessData, with our key, how the open registrations ended.
    if (!action) {
      const afaKey = Deno.env.get("OTESSDATA_API_KEY")?.trim() ?? "";
      if (afaKey) await checkOpenAfa(db, afaKey, 0);
      return json({ received: true });
    }

    // Who is calling (optional for start/confirm; required for refund).
    let userId: string | null = null; let userEmail: string | null = null;
    const bearer = (req.headers.get("Authorization") ?? "").replace(/^Bearer\s+/i, "");
    if (bearer && bearer.split(".").length === 3) { const { data } = await db.auth.getUser(bearer); userId = data?.user?.id ?? null; userEmail = data?.user?.email ?? null; }

    if (action === "start") {
      const phone = String(body.phone ?? ""); const email = String(body.email ?? "").trim();
      const { data: o, error } = await db.rpc("service_checkout_start", { p_user: userId, p_product: String(body.productCode ?? ""), p_qty: Number(body.quantity ?? 1), p_phone: phone, p_email: email || null, p_device: typeof body.deviceId === "string" ? body.deviceId : null,
        ...(body.details && typeof body.details === "object" ? { p_details: body.details } : {}), ...(typeof body.store === "string" && body.store ? { p_store: body.store.slice(0, 80) } : {}) });
      if (error || !o) return json({ error: friendly(error?.message, "We couldn't start this order. Please try again.") }, 400);
      const back = `${/^https:\/\/[a-z0-9.-]+$/i.test(String(o.site ?? "")) ? o.site : SITE}/services/order/${o.token}`;
      // Moolre first when its switch is on for this buyer; the order is marked 'moolre' before the link exists, so the payment is booked to Moolre.
      if (await moolreOn(db, userId, Number(o.total))) {
        const { error: marked } = await db.from("service_orders").update({ payment_method: "moolre" }).eq("id", o.id).is("paid_at", null);
        const link = marked ? null : await moolreLink(db, { amount: Number(o.total), reference: o.pay_reference, email: userEmail ?? (o.email || "stores@datayego.com"), redirect: back });
        if (link) return json({ status: "success", data: { authorizationUrl: link, token: o.token, reference: o.reference, total: o.total } });
        if (!marked) await db.from("service_orders").update({ payment_method: "paystack" }).eq("id", o.id).is("paid_at", null);
      }
      const sub = Deno.env.get("PAYSTACK_SUBACCOUNT")?.trim();
      const init = await paystack("/transaction/initialize", { method: "POST", body: JSON.stringify({
        email: userEmail ?? (o.email || `${o.phone}@guest.datayego.com`), amount: Math.round(Number(o.total) * 100), reference: o.pay_reference, currency: "GHS", channels: ["card", "mobile_money"],
        callback_url: back, metadata: { purpose: "service_purchase", orderReference: o.reference, product: o.name },
        ...(sub ? { subaccount: sub, bearer: "subaccount" } : {}) }) });
      if (!init.ok || !init.payload?.status || !init.payload?.data?.authorization_url) {
        await db.rpc("service_checkout_abort", { p_order: o.id });
        return json({ error: "We couldn't open the payment page. Please try again." }, 502);
      }
      return json({ status: "success", data: { authorizationUrl: init.payload.data.authorization_url, token: o.token, reference: o.reference, total: o.total } });
    }

    if (action === "confirm") {
      const token = String(body.token ?? "");
      if (!/^[0-9a-f-]{36}$/i.test(token)) return json({ error: "Order not found" }, 404);
      const { data: row } = await db.from("service_orders").select("pay_reference, paid_at, payment_method").eq("token", token).maybeSingle();
      if (!row) return json({ error: "Order not found" }, 404);
      if (!row.paid_at && row.pay_reference) await (row.payment_method === "moolre" ? moolreCheck(db, row.pay_reference) : checkPayment(db, row.pay_reference));
      const { data: view } = await db.rpc("service_order_view", { p_token: token });
      return json({ status: "success", data: view });
    }

    if (action === "refund") {
      if (!userId) return json({ error: "Sign in first" }, 401);
      const { data: role } = await db.from("admin_users").select("role").eq("user_id", userId).eq("is_active", true).maybeSingle();
      if (role?.role !== "master") return json({ error: "Only the owner can refund" }, 403);
      const { data: o } = await db.from("service_orders").select("id, reference, pay_reference, payment_method, status, paid_at").eq("id", String(body.orderId ?? "")).maybeSingle();
      if (!o || !o.paid_at || o.status === "refunded") return json({ error: "This order can't be refunded" }, 409);
      if (o.payment_method === "moolre") return json({ error: "This order was paid through Moolre, which has no refunds. Refund it to their wallet, or send the money by MoMo and record it below." }, 409);
      if (o.payment_method !== "paystack" || !o.pay_reference) return json({ error: "This order was paid from the wallet. Refund it to the wallet instead." }, 409);
      const reason = String(body.reason ?? "Refund").slice(0, 200);
      const refund = await paystack("/refund", { method: "POST", body: JSON.stringify({ transaction: o.pay_reference, merchant_note: reason }) });
      if (!refund.ok || refund.payload?.status !== true) return json({ error: `Paystack declined the refund: ${refund.payload?.message ?? refund.status}. No money moved.` }, 502);
      // The database records it as done by the owner; this call runs with the server key, which the refund function accepts.
      const { error } = await db.rpc("admin_service_refund", { p_order: o.id, p_method: "paystack", p_reference: String(refund.payload?.data?.id ?? o.pay_reference), p_reason: reason });
      if (error) return json({ error: `Paystack accepted the refund but we couldn't record it: ${error.message}. Tell support before retrying.` }, 500);
      return json({ status: "success" });
    }
    return json({ error: "Unknown action" }, 400);
  } catch (error) {
    return json({ error: error instanceof Error ? error.message : "Unknown error" }, 500);
  }
});

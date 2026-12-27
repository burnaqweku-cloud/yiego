import { handleOptions, jsonResponse } from "../_shared/cors.ts";
import { createSupabaseAdmin } from "../_shared/supabaseAdmin.ts";
import { requireCronSecret } from "../_shared/internal.ts";
import { getPaystackSecretKey } from "../_shared/paystack.ts";
import { sendEmail } from "../_shared/email.ts";
import { autoHoldReason, failureText, feeFrom, momoBank, namesMatch, NETWORK_NAME, normalMomo, PAYOUT_CHARGE, pesewas, sendProblem, transferState, type PayoutNetwork } from "./rules.ts";

/* Agent withdrawals sent by Paystack Transfers (17 Dec 2026, owner: "I'm tired of these sending money one by one").
   Money comes from the Paystack balance the owner tops up. The database holds every lock and decision
   (supabase/migrations/20261217c_agent_payout_paystack.sql):
     agent_payout_paystack_claim   fixes the attempt's reference before anything is sent (one per attempt, never reused)
     agent_payout_paystack_result  records what Paystack said; marks paid and books it only on Paystack's "success"
   Callers:
     master admin (two-step sign-in): status, preview {payoutId}, send {payoutId, confirmName}, check {payoutId},
                                      send_preview / send_money ("Send money": any MoMo number, references dysend_…),
                                      otp_finalize {payoutId, otp}, otp_resend {payoutId}, otp_off_start, otp_off_finish {otp}
     the database (internal secret):  auto {payoutId} (new request, auto-pay on), verify {reference} (Paystack's
                                      transfer webhook), sweep (every 5 minutes)
   A transfer that gets no clear answer stays "sending" and is only ever asked about by its reference, never sent again. */

const PS = "https://api.paystack.co";
// deno-lint-ignore no-explicit-any
type Rec = Record<string, any>; // eslint-disable-line @typescript-eslint/no-explicit-any
// deno-lint-ignore no-explicit-any
type Db = any; // eslint-disable-line @typescript-eslint/no-explicit-any

const sessionHasMfa = (token: string) => { try { return JSON.parse(atob(token.split(".")[1].replace(/-/g, "+").replace(/_/g, "/")))?.aal === "aal2"; } catch { return false; } };
const money = (n: number) => `GH₵${(Math.round(n * 100) / 100).toFixed(2)}`;

async function ps(path: string, init: RequestInit = {}) {
  const r = await fetch(`${PS}${path}`, { ...init, headers: { Authorization: `Bearer ${getPaystackSecretKey()}`, "Content-Type": "application/json" }, signal: AbortSignal.timeout(25000) });
  const b = await r.json().catch(() => null) as Rec | null;
  return { http: r.status, ok: r.ok && b?.status === true, message: (b?.message as string | undefined) ?? null, data: (b?.data ?? null) as Rec | null };
}

async function balance(): Promise<number | null> {
  try {
    const r = await ps("/balance");
    if (!r.ok || !Array.isArray(r.data)) return null;
    const ghs = (r.data as Rec[]).find((x) => x.currency === "GHS");
    return ghs ? Math.round(Number(ghs.balance ?? 0)) / 100 : 0;
  } catch { return null; }
}

async function settings(db: Db) {
  const { data } = await db.from("site_settings").select("value").eq("key", "agent_payout_paystack").maybeSingle();
  const v = (data?.value ?? {}) as Rec;
  return { auto: v.auto === true, autoSince: typeof v.auto_since === "string" ? v.auto_since : null, maxAuto: Number(v.max_auto ?? 200), lowBalance: Number(v.low_balance ?? 100), otpOffAt: typeof v.otp_off_at === "string" ? v.otp_off_at : null };
}

async function resolveName(number: string, bank: string) {
  try {
    const r = await ps(`/bank/resolve?account_number=${encodeURIComponent(number)}&bank_code=${encodeURIComponent(bank)}`);
    return r.ok ? String(r.data?.account_name ?? "").trim() || null : null;
  } catch { return null; }
}

async function loadPayout(db: Db, id: string) {
  const { data } = await db.from("agent_payouts").select("id, agent_id, amount, fee, net, momo_number, momo_name, momo_network, status, ps_state, ps_message, created_at, agents(store_name, slug, user_id)").eq("id", id).maybeSingle();
  return data as Rec | null;
}

const who = (po: Rec) => String(po.agents?.store_name || po.agents?.slug || "An agent");

async function alert(db: Db, key: string, title: string, body: string) {
  await db.rpc("payout_owner_alert", { p_dedupe: key, p_title: title, p_body: body });
}

async function numberChangedRecently(db: Db, agentId: string) {
  const since = new Date(Date.now() - 24 * 3600e3).toISOString();
  const { data } = await db.from("agent_payout_number_changes").select("id").eq("agent_id", agentId).gte("created_at", since).limit(1);
  return (data ?? []).length > 0;
}

async function lastPaidNumber(db: Db, po: Rec) {
  const { data } = await db.from("agent_payouts").select("momo_number").eq("agent_id", po.agent_id).eq("status", "paid").neq("id", po.id).order("created_at", { ascending: false }).limit(1);
  return (data?.[0]?.momo_number as string | undefined) ?? null;
}

async function paidEmail(db: Db, payoutId: string) {
  try {
    const { data: po } = await db.from("agent_payouts").select("amount, fee, net, momo_number, paid_reference, agents(store_name, user_id)").eq("id", payoutId).maybeSingle();
    const uid = po?.agents?.user_id as string | undefined;
    const { data: profile } = uid ? await db.from("profiles").select("email, full_name").eq("id", uid).maybeSingle() : { data: null };
    if (!po || !profile?.email) return;
    const site = (Deno.env.get("SITE_URL") ?? "https://datayego.com").replace(/\/$/, "");
    const row = (a: string, b: string, bold = false) => `<tr><td style="padding:10px 14px;border-top:1px solid #eef3f0;${bold ? "font-weight:700;" : ""}">${a}</td><td style="padding:10px 14px;text-align:right;border-top:1px solid #eef3f0;${bold ? "font-weight:700;" : ""}">${b}</td></tr>`;
    const html = `<!doctype html><html><body style="margin:0;background:#f2f7f4;padding:24px;font-family:-apple-system,Segoe UI,Roboto,Helvetica,Arial,sans-serif;color:#101e1c;"><table role="presentation" width="100%" cellpadding="0" cellspacing="0"><tr><td align="center"><table role="presentation" width="100%" style="max-width:480px;background:#fff;border-radius:18px;overflow:hidden;"><tr><td style="background:#0b1512;padding:18px 28px;color:#7cf0b4;font-size:20px;font-weight:700;">DataYego</td></tr><tr><td style="padding:28px;font-size:14px;line-height:1.6;color:#3c4a46;"><h1 style="margin:0 0 14px;font-size:20px;color:#101e1c;">Payment sent 🎉</h1><p>Hi ${profile.full_name ?? ""},</p><p>We've sent <b>GH₵ ${Number(po.net).toFixed(2)}</b> to your MoMo number <b>${po.momo_number}</b> for ${po.agents?.store_name ?? "your store"}.</p><table style="width:100%;font-size:13px;color:#3c4a46;border:1px solid #e2ebe7;border-radius:12px;margin:14px 0;"><tr><td style="padding:10px 14px;">Requested</td><td style="padding:10px 14px;text-align:right;">GH₵ ${Number(po.amount).toFixed(2)}</td></tr>${row("Fee", `− GH₵ ${Number(po.fee).toFixed(2)}`)}${row("Sent", `GH₵ ${Number(po.net).toFixed(2)}`, true)}${po.paid_reference ? row("Reference", String(po.paid_reference)) : ""}</table><p>It usually lands within a few minutes. If you don't see it in an hour, reply to this email with your MoMo number and we'll check.</p><p>Keep selling — thank you for being a DataYego agent.</p><a href="${site}/agent/earnings" style="display:block;margin:22px 0 6px;background:#22c387;color:#04120c;text-decoration:none;text-align:center;font-weight:700;font-size:15px;padding:14px;border-radius:12px;">Open my earnings</a></td></tr></table></td></tr></table></body></html>`;
    await sendEmail({ to: profile.email, subject: `GH₵ ${Number(po.net).toFixed(2)} sent to your MoMo`, replyTo: "support@yiego.shop", html, idempotencyKey: `payout-paid-${payoutId}` });
  } catch { /* email is best-effort */ }
}

async function recordPayout(db: Db, reference: string, state: string, extra: { transferCode?: string | null; recipientCode?: string | null; fee?: number | null; message?: string | null } = {}) {
  const { data, error } = await db.rpc("agent_payout_paystack_result", { p_reference: reference, p_state: state, p_transfer_code: extra.transferCode ?? null, p_recipient_code: extra.recipientCode ?? null, p_fee: extra.fee ?? null, p_message: extra.message ?? null });
  if (error) throw new Error(error.message);
  const r = (data ?? {}) as Rec;
  if (r.settled && r.payout_id) await paidEmail(db, String(r.payout_id));
  return r;
}

async function lowBalanceCheck(db: Db) {
  const s = await settings(db);
  const b = await balance();
  if (b != null && b < s.lowBalance) {
    const bucket = new Date().toISOString().slice(0, 13); // at most once an hour
    await alert(db, `paystack_low:${bucket}`, "Top up Paystack", `The Paystack balance for agent payouts is ${money(b)}.`);
  }
}

const isSend = (reference: string) => reference.startsWith("dysend_");

async function recordSend(db: Db, reference: string, state: string, extra: { transferCode?: string | null; recipientCode?: string | null; fee?: number | null; message?: string | null } = {}) {
  const { data, error } = await db.rpc("paystack_send_result", { p_reference: reference, p_state: state, p_transfer_code: extra.transferCode ?? null, p_recipient_code: extra.recipientCode ?? null, p_fee: extra.fee ?? null, p_message: extra.message ?? null });
  if (error) throw new Error(error.message);
  return (data ?? {}) as Rec;
}

/** Ask Paystack about one attempt by its reference and record the answer. */
async function verifyReference(db: Db, reference: string, staleMinutes = 10) {
  const { data: t } = await db.from(isSend(reference) ? "paystack_sends" : "agent_payout_transfers").select("reference, state, created_at").eq("reference", reference).maybeSingle();
  if (!t) return { ok: false, error: "unknown_reference" };
  const record = isSend(reference) ? recordSend : recordPayout;
  const v = await ps(`/transfer/verify/${encodeURIComponent(reference)}`);
  if (v.ok && v.data) {
    const st = transferState(v.data.status);
    const r = await record(db, reference, st, { transferCode: v.data.transfer_code ?? null, recipientCode: v.data.recipient?.recipient_code ?? null, fee: feeFrom(v.data), message: st === "failed" || st === "reversed" ? failureText(v.data) ?? `Paystack says ${v.data.status}` : null });
    return { ok: true, state: st, paystack: v.data.status, ...r };
  }
  // Paystack has no transfer with this reference: it never reached Paystack, so nothing left the balance.
  if (v.http === 404 || /not found/i.test(v.message ?? "")) {
    if (t.state === "sending" && Date.now() - Date.parse(t.created_at) > staleMinutes * 60e3) {
      const r = await record(db, reference, "failed", { message: "Paystack never received this transfer. Nothing was sent." });
      return { ok: true, state: "failed", ...r };
    }
    return { ok: true, state: t.state, note: "Paystack has no transfer with this reference yet." };
  }
  return { ok: false, state: t.state, error: v.message ?? `Paystack answered ${v.http}` };
}

/** Send one withdrawal. Admin: after the preview, with the name the admin saw. Auto: only when every check passes. */
async function sendPayout(db: Db, id: string, opts: { by: string | null; auto: boolean; confirmName?: string | null }) {
  const po = await loadPayout(db, id);
  if (!po) return { ok: false, error: "Withdrawal not found." };
  if (!["requested", "approved"].includes(po.status)) return { ok: false, error: `This withdrawal is ${po.status}.` };
  if (["sending", "pending", "otp", "success"].includes(po.ps_state)) return { ok: false, error: "Paystack already has this withdrawal." };
  if (opts.auto && po.ps_state) return { ok: false, error: "Auto-pay tries a withdrawal only once." };
  const net = Number(po.net);
  const hold = async (reason: string) => {
    if (opts.auto) {
      const { data: held } = await db.rpc("agent_payout_paystack_hold", { p_payout: id, p_reason: reason });
      if (held) await alert(db, `payout_paystack_held:${id}`, "Withdrawal waiting for you", `${who(po)} · ${money(net)} to ${po.momo_number}. Not sent by Paystack: ${reason}`);
    }
    return { ok: false, held: opts.auto, error: reason };
  };
  const bank = momoBank(po.momo_network);
  if (!bank) return hold("No MoMo network chosen.");

  // A new attempt only after Paystack itself says the last one failed or was reversed.
  const { data: prev } = await db.from("agent_payout_transfers").select("reference, state").eq("payout_id", id).order("attempt", { ascending: false }).limit(1);
  const last = prev?.[0] as Rec | undefined;
  if (last) {
    if (!["failed", "reversed"].includes(last.state)) return { ok: false, error: "An earlier Paystack try is still open. Tap Check now." };
    const v = await ps(`/transfer/verify/${encodeURIComponent(last.reference)}`);
    if (v.ok && v.data && !["failed", "reversed"].includes(transferState(v.data.status))) return { ok: false, error: `Paystack says the earlier try is ${v.data.status}. Not sending again.` };
    if (!v.ok && v.http !== 404 && !/not found/i.test(v.message ?? "")) return { ok: false, error: "Could not check the earlier try with Paystack. Try again in a minute." };
  }

  const resolved = await resolveName(po.momo_number, bank);
  const networkName = NETWORK_NAME[po.momo_network as PayoutNetwork];
  if (!resolved) return hold(`Paystack could not find ${po.momo_number} on ${networkName}. Check the number and network.`);
  const bal = await balance();
  if (opts.auto) {
    const s = await settings(db);
    if (!s.auto) return { ok: false, error: "Auto-pay is off." };
    const reason = autoHoldReason({ network: po.momo_network, net, maxAuto: s.maxAuto, numberChangedRecently: await numberChangedRecently(db, po.agent_id), resolvedName: resolved, givenName: po.momo_name, balance: bal });
    if (reason) return hold(reason);
  } else {
    if (opts.confirmName !== resolved) return { ok: false, error: `Paystack now gives the name ${resolved}. Open it again and check.`, resolvedName: resolved };
    if (bal == null) return { ok: false, error: "Could not read the Paystack balance. Try again." };
    if (bal < net + PAYOUT_CHARGE) return { ok: false, error: `Paystack balance is ${money(bal)}. Top up first.` };
  }

  // The lock: the reference is fixed and the withdrawal can no longer be cancelled, marked paid or moved.
  const { data: claim, error: claimError } = await db.rpc("agent_payout_paystack_claim", { p_payout: id, p_by: opts.by, p_auto: opts.auto, p_resolved_name: resolved });
  if (claimError) return { ok: false, error: claimError.message };
  const reference = String((claim as Rec).reference);

  let recipient: string | null = null;
  try {
    const rc = await ps("/transferrecipient", { method: "POST", body: JSON.stringify({ type: "mobile_money", name: resolved, account_number: po.momo_number, bank_code: bank, currency: "GHS" }) });
    recipient = rc.ok ? String(rc.data?.recipient_code ?? "") || null : null;
    if (!recipient) {
      await recordPayout(db, reference, "failed", { message: `Paystack refused the MoMo number: ${rc.message ?? rc.http}` });
      return { ok: false, error: `Paystack refused the MoMo number: ${rc.message ?? rc.http}. Nothing was sent.` };
    }
  } catch {
    await recordPayout(db, reference, "failed", { message: "No answer from Paystack before sending. Nothing was sent." });
    return { ok: false, error: "No answer from Paystack. Nothing was sent. Try again." };
  }

  // The approval link (paystack-transfer-approval) checks this recipient code, so it is saved before the transfer.
  await db.rpc("agent_payout_paystack_recipient", { p_reference: reference, p_recipient: recipient });

  let t: Awaited<ReturnType<typeof ps>>;
  try {
    t = await ps("/transfer", { method: "POST", body: JSON.stringify({ source: "balance", amount: pesewas(net), recipient, reference, reason: "DataYego agent earnings", currency: "GHS" }) });
  } catch {
    // No clear answer: it may or may not be at Paystack. Left as "sending"; the sweep asks Paystack by this reference.
    return { ok: true, state: "sending", reference, note: "Sent to Paystack. Its answer did not arrive yet; this is checked again in a few minutes." };
  }
  if (t.http >= 500) return { ok: true, state: "sending", reference, note: "Paystack did not answer clearly. This is checked again in a few minutes." };
  if (!t.ok) {
    // Refused: make sure no transfer exists under this reference before calling it failed.
    const v = await ps(`/transfer/verify/${encodeURIComponent(reference)}`);
    if (v.ok && v.data) {
      const st = transferState(v.data.status);
      await recordPayout(db, reference, st, { transferCode: v.data.transfer_code ?? null, recipientCode: recipient, fee: feeFrom(v.data), message: st === "failed" ? failureText(v.data) ?? t.message : null });
      return { ok: st !== "failed", state: st, reference };
    }
    if (v.http === 404 || /not found/i.test(v.message ?? "")) {
      await recordPayout(db, reference, "failed", { recipientCode: recipient, message: t.message ?? `Paystack answered ${t.http}` });
      return { ok: false, state: "failed", error: `Paystack refused it: ${t.message ?? t.http}. Nothing was sent.` };
    }
    return { ok: true, state: "sending", reference, note: "Paystack's answer was unclear. This is checked again in a few minutes." };
  }
  const st = transferState(t.data?.status);
  const r = await recordPayout(db, reference, st, { transferCode: t.data?.transfer_code ?? null, recipientCode: recipient, fee: feeFrom(t.data), message: st === "otp" ? "Paystack is waiting for an OTP." : st === "failed" ? failureText(t.data) ?? t.message : null });
  await lowBalanceCheck(db);
  return { ok: st !== "failed", state: st, reference, settled: Boolean(r.settled), resolvedName: resolved };
}

async function preview(db: Db, id: string) {
  const po = await loadPayout(db, id);
  if (!po) return { ok: false, error: "Withdrawal not found." };
  const bank = momoBank(po.momo_network);
  const net = Number(po.net);
  const [resolved, bal, changed, lastNumber] = await Promise.all([bank ? resolveName(po.momo_number, bank) : Promise.resolve(null), balance(), numberChangedRecently(db, po.agent_id), lastPaidNumber(db, po)]);
  const warnings: string[] = [];
  if (!bank) warnings.push("The agent has not chosen the MoMo network.");
  if (bank && !resolved) warnings.push(`Paystack could not find ${po.momo_number} on ${NETWORK_NAME[po.momo_network as PayoutNetwork]}.`);
  const match = resolved ? namesMatch(resolved, po.momo_name) : null;
  if (resolved && match === false) warnings.push("The name on the MoMo is not the name the agent gave.");
  if (changed) warnings.push("The agent changed the payout number in the last 24 hours.");
  if (lastNumber && lastNumber !== po.momo_number) warnings.push(`New number: last paid to ${lastNumber}.`);
  let problem: string | null = null;
  if (!["requested", "approved"].includes(po.status)) problem = `This withdrawal is ${po.status}.`;
  else if (["sending", "pending", "otp", "success"].includes(po.ps_state)) problem = "Paystack already has this withdrawal.";
  else if (!bank) problem = "Ask the agent to choose the network of their MoMo number.";
  else if (!resolved) problem = "Paystack can't pay this number on that network.";
  else if (bal == null) problem = "Could not read the Paystack balance.";
  else if (bal < net + PAYOUT_CHARGE) problem = `Paystack balance is ${money(bal)}. Top up first.`;
  return { ok: true, payout: { id: po.id, who: who(po), net, number: po.momo_number, network: po.momo_network, givenName: po.momo_name }, resolvedName: resolved, nameMatches: match, balance: bal, charge: PAYOUT_CHARGE, warnings, problem, canSend: !problem };
}

/* "Send money" (17 Dec 2026): any MoMo number, by the master admin, booked by what it is for. */
async function sendPreview(db: Db, body: Rec) {
  const number = normalMomo(body.number);
  const bank = momoBank(String(body.network ?? ""));
  const amount = Number(body.amount);
  if (!number) return { ok: false, error: "Type a 10-digit MoMo number." };
  if (!bank) return { ok: false, error: "Choose the network of the MoMo number." };
  const [resolved, bal] = await Promise.all([resolveName(number, bank), balance()]);
  let problem: string | null = null;
  if (!resolved) problem = `Paystack could not find ${number} on ${NETWORK_NAME[body.network as PayoutNetwork]}. Check the number and network.`;
  else if (bal == null) problem = "Could not read the Paystack balance.";
  else if (bal < amount + PAYOUT_CHARGE) problem = `Paystack balance is ${money(bal)}. Top up first.`;
  return { ok: true, resolvedName: resolved, balance: bal, charge: PAYOUT_CHARGE, problem };
}

async function sendMoney(db: Db, body: Rec, by: string) {
  const number = normalMomo(body.number);
  const problem = sendProblem({ number, network: body.network, amount: body.amount, purpose: body.purpose, supplier: body.supplier, note: body.note });
  if (problem) return { ok: false, error: problem };
  const bank = momoBank(String(body.network))!;
  const amount = Math.round(Number(body.amount) * 100) / 100;
  const resolved = await resolveName(number!, bank);
  if (!resolved) return { ok: false, error: `Paystack could not find ${number} on that network.` };
  if (String(body.confirmName ?? "") !== resolved) return { ok: false, error: `Paystack now gives the name ${resolved}. Check it again.` };
  const bal = await balance();
  if (bal == null) return { ok: false, error: "Could not read the Paystack balance. Try again." };
  if (bal < amount + PAYOUT_CHARGE) return { ok: false, error: `Paystack balance is ${money(bal)}. Top up first.` };
  const { data: made, error: madeError } = await db.rpc("paystack_send_create", { p_number: number, p_network: body.network, p_amount: amount, p_purpose: body.purpose, p_supplier: body.supplier ?? null, p_note: body.note ?? null, p_resolved_name: resolved, p_by: by });
  if (madeError) return { ok: false, error: madeError.message.replace(/^just_sent: /, "") };
  const reference = String((made as Rec).reference);
  let recipient: string | null = null;
  try {
    const rc = await ps("/transferrecipient", { method: "POST", body: JSON.stringify({ type: "mobile_money", name: resolved, account_number: number, bank_code: bank, currency: "GHS" }) });
    recipient = rc.ok ? String(rc.data?.recipient_code ?? "") || null : null;
    if (!recipient) { await recordSend(db, reference, "failed", { message: `Paystack refused the MoMo number: ${rc.message ?? rc.http}` }); return { ok: false, error: `Paystack refused the MoMo number: ${rc.message ?? rc.http}. Nothing was sent.` }; }
  } catch {
    await recordSend(db, reference, "failed", { message: "No answer from Paystack before sending. Nothing was sent." });
    return { ok: false, error: "No answer from Paystack. Nothing was sent. Try again." };
  }
  await db.rpc("paystack_send_recipient", { p_reference: reference, p_recipient: recipient });
  let t: Awaited<ReturnType<typeof ps>>;
  try {
    t = await ps("/transfer", { method: "POST", body: JSON.stringify({ source: "balance", amount: pesewas(amount), recipient, reference, reason: String(body.note ?? "DataYego").slice(0, 100) || "DataYego", currency: "GHS" }) });
  } catch {
    return { ok: true, state: "sending", reference, note: "Sent to Paystack. Its answer did not arrive yet; this is checked again in a few minutes." };
  }
  if (t.http >= 500) return { ok: true, state: "sending", reference, note: "Paystack did not answer clearly. This is checked again in a few minutes." };
  if (!t.ok) {
    const v = await ps(`/transfer/verify/${encodeURIComponent(reference)}`);
    if (v.ok && v.data) {
      const st = transferState(v.data.status);
      await recordSend(db, reference, st, { transferCode: v.data.transfer_code ?? null, recipientCode: recipient, fee: feeFrom(v.data), message: st === "failed" ? failureText(v.data) ?? t.message : null });
      return { ok: st !== "failed", state: st, reference };
    }
    if (v.http === 404 || /not found/i.test(v.message ?? "")) {
      await recordSend(db, reference, "failed", { recipientCode: recipient, message: t.message ?? `Paystack answered ${t.http}` });
      return { ok: false, state: "failed", error: `Paystack refused it: ${t.message ?? t.http}. Nothing was sent.` };
    }
    return { ok: true, state: "sending", reference, note: "Paystack's answer was unclear. This is checked again in a few minutes." };
  }
  const st = transferState(t.data?.status);
  await recordSend(db, reference, st, { transferCode: t.data?.transfer_code ?? null, recipientCode: recipient, fee: feeFrom(t.data), message: st === "otp" ? "Paystack is waiting for an OTP." : st === "failed" ? failureText(t.data) ?? t.message : null });
  await lowBalanceCheck(db);
  return { ok: st !== "failed", state: st, reference, resolvedName: resolved };
}

async function sweep(db: Db) {
  const out: Rec = { checked: [], auto: [] };
  const twoMin = new Date(Date.now() - 2 * 60e3).toISOString();
  const { data: open } = await db.from("agent_payout_transfers").select("reference").in("state", ["sending", "pending", "otp"]).lt("updated_at", twoMin).order("created_at").limit(20);
  const { data: openSends } = await db.from("paystack_sends").select("reference").in("state", ["sending", "pending", "otp"]).lt("updated_at", twoMin).order("created_at").limit(20);
  for (const t of [...(open ?? []), ...(openSends ?? [])] as Rec[]) {
    try { out.checked.push({ reference: t.reference, ...(await verifyReference(db, t.reference)) }); } catch (e) { out.checked.push({ reference: t.reference, error: e instanceof Error ? e.message : String(e) }); }
  }
  const s = await settings(db);
  if (s.auto && s.autoSince) {
    // Requests a wake-up missed: only those made since auto-pay was switched on, at least a minute old.
    const { data: waiting } = await db.from("agent_payouts").select("id").eq("status", "requested").is("ps_state", null).gte("created_at", s.autoSince).lt("created_at", new Date(Date.now() - 60e3).toISOString()).order("created_at").limit(10);
    for (const p of (waiting ?? []) as Rec[]) {
      try { out.auto.push({ id: p.id, ...(await sendPayout(db, p.id, { by: null, auto: true })) }); } catch (e) { out.auto.push({ id: p.id, error: e instanceof Error ? e.message : String(e) }); }
    }
  }
  return out;
}

Deno.serve(async (req) => {
  const options = handleOptions(req);
  if (options) return options;
  if (req.method !== "POST") return jsonResponse({ error: "Method not allowed" }, { status: 405 });
  try {
    const db = createSupabaseAdmin();
    const body = await req.json().catch(() => ({})) as Rec;
    const action = String(body.action ?? "");
    if (req.headers.has("x-yiego-internal-secret")) {
      const denied = await requireCronSecret(req, db); if (denied) return denied;
      if (action === "auto" && body.payoutId) return jsonResponse(await sendPayout(db, String(body.payoutId), { by: null, auto: true }));
      if (action === "verify" && body.reference) return jsonResponse(await verifyReference(db, String(body.reference)));
      if (action === "sweep") return jsonResponse(await sweep(db));
      // A withdrawal paid from the Moolre wallet (phase1.moolre_send_finish, 27 Dec 2026): the same "Payment sent" email.
      if (action === "paid_email" && body.payoutId) {
        const { data: paid } = await db.from("agent_payouts").select("status, paid_from").eq("id", String(body.payoutId)).maybeSingle();
        if (paid?.status !== "paid" || paid?.paid_from !== "moolre") return jsonResponse({ ok: false, error: "not_paid_by_moolre" });
        await paidEmail(db, String(body.payoutId));
        return jsonResponse({ ok: true });
      }
      if (action === "status") return jsonResponse({ ok: true, balance: await balance(), settings: await settings(db) });
      if (action === "transfers") {
        // Read-only: Paystack's latest transfers on the whole account (ours start dypo_), to see who else sends money.
        const r = await ps(`/transfer?perPage=${Math.min(100, Number(body.perPage ?? 50))}&page=1`);
        const list = ((r.data ?? []) as Rec[]).map((x) => ({ reference: x.reference, ours: String(x.reference ?? "").startsWith("dypo_"), amount: Math.round(Number(x.amount ?? 0)) / 100, currency: x.currency, status: x.status, source: x.source, created: x.createdAt ?? x.created_at ?? null, reason: x.reason ?? null }));
        return jsonResponse({ ok: r.ok, message: r.message, count: list.length, others: list.filter((x) => !x.ours).length, list });
      }
      return jsonResponse({ error: "Unknown action" }, { status: 400 });
    }
    // Money goes out from here: master admin with the two-step sign-in only.
    const token = req.headers.get("Authorization")?.replace(/^Bearer\s+/i, "");
    if (!token) return jsonResponse({ error: "Authentication required" }, { status: 401 });
    const { data: auth } = await db.auth.getUser(token);
    if (!auth?.user) return jsonResponse({ error: "Invalid session" }, { status: 401 });
    if (!sessionHasMfa(token)) return jsonResponse({ error: "Two-factor verification required. Sign in to the admin panel again." }, { status: 403 });
    const { data: master } = await db.from("admin_users").select("user_id").eq("user_id", auth.user.id).eq("is_active", true).eq("role", "master").maybeSingle();
    if (!master) return jsonResponse({ error: "Master admin only" }, { status: 403 });
    if (action === "status") return jsonResponse({ ok: true, balance: await balance(), settings: await settings(db) });
    if (action === "preview" && body.payoutId) return jsonResponse(await preview(db, String(body.payoutId)));
    if (action === "send_preview") return jsonResponse(await sendPreview(db, body));
    if (action === "send_money") return jsonResponse(await sendMoney(db, body, auth.user.id));
    if (action === "send" && body.payoutId) return jsonResponse(await sendPayout(db, String(body.payoutId), { by: auth.user.id, auto: false, confirmName: body.confirmName == null ? null : String(body.confirmName) }));
    // Paystack's OTP (17 Dec 2026: the account still asked for one). The code is typed by the owner on the admin page,
    // sent straight to Paystack, and never stored or logged.
    const otp = String(body.otp ?? "").replace(/\s/g, "");
    if (action === "otp_finalize" || action === "otp_resend") {
      const { data: t } = await db.from("agent_payout_transfers").select("reference, state, transfer_code").eq("payout_id", String(body.payoutId ?? "")).order("attempt", { ascending: false }).limit(1);
      const last = t?.[0] as Rec | undefined;
      if (!last || last.state !== "otp" || !last.transfer_code) return jsonResponse({ ok: false, error: "This withdrawal is not waiting for an OTP." });
      if (action === "otp_resend") {
        const r = await ps("/transfer/resend_otp", { method: "POST", body: JSON.stringify({ transfer_code: last.transfer_code, reason: "transfer" }) });
        return jsonResponse(r.ok ? { ok: true, note: r.message ?? "Paystack sent a new OTP." } : { ok: false, error: r.message ?? `Paystack answered ${r.http}` });
      }
      if (!/^\d{4,8}$/.test(otp)) return jsonResponse({ ok: false, error: "Type the OTP Paystack sent you (numbers only)." });
      const r = await ps("/transfer/finalize_transfer", { method: "POST", body: JSON.stringify({ transfer_code: last.transfer_code, otp }) });
      if (!r.ok) return jsonResponse({ ok: false, error: r.message ?? `Paystack answered ${r.http}` });
      return jsonResponse(await verifyReference(db, String(last.reference)));
    }
    if (action === "otp_off_start") {
      const r = await ps("/transfer/disable_otp", { method: "POST", body: "{}" });
      return jsonResponse(r.ok ? { ok: true, note: r.message ?? "Paystack sent you an OTP." } : { ok: false, error: r.message ?? `Paystack answered ${r.http}` });
    }
    if (action === "otp_off_finish") {
      if (!/^\d{4,8}$/.test(otp)) return jsonResponse({ ok: false, error: "Type the OTP Paystack sent you (numbers only)." });
      const r = await ps("/transfer/disable_otp_finalize", { method: "POST", body: JSON.stringify({ otp }) });
      if (!r.ok) return jsonResponse({ ok: false, error: r.message ?? `Paystack answered ${r.http}` });
      const { data: cur } = await db.from("site_settings").select("value").eq("key", "agent_payout_paystack").maybeSingle();
      await db.from("site_settings").update({ value: { ...((cur?.value ?? {}) as Rec), otp_off_at: new Date().toISOString() }, updated_at: new Date().toISOString(), updated_by: auth.user.id }).eq("key", "agent_payout_paystack");
      await db.from("audit_logs").insert({ actor_user_id: auth.user.id, action: "paystack_transfer_otp_disabled", target_type: "paystack", before_value: null, after_value: { message: r.message ?? null } });
      return jsonResponse({ ok: true, note: r.message ?? "Paystack's OTP for transfers is off." });
    }
    if (action === "check" && body.payoutId) {
      const { data: t } = await db.from("agent_payout_transfers").select("reference").eq("payout_id", String(body.payoutId)).order("attempt", { ascending: false }).limit(1);
      if (!t?.[0]) return jsonResponse({ ok: false, error: "Paystack has not been asked to pay this one." });
      return jsonResponse(await verifyReference(db, String(t[0].reference)));
    }
    return jsonResponse({ error: "Unknown action" }, { status: 400 });
  } catch (e) {
    return jsonResponse({ ok: false, error: (e instanceof Error ? e.message : String(e)).slice(0, 200) }, { status: 500 });
  }
});

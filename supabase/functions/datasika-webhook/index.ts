/* DataSika webhooks (12 Dec 2026). Register in DataSika's developer portal → Webhooks → Add webhook:
     URL     https://nhxgebulvqhtiiotetoo.supabase.co/functions/v1/datasika-webhook
     Events  order.delivered, order.failed, order.refunded, number.ready, number.not_eligible, number.check_expired
   and store the whsec_ signing secret as the edge function secret DATASIKA_WEBHOOK_SECRET.

   Every delivery: X-DataSika-Signature = hex HMAC-SHA256 of the raw body keyed with the whole secret (checked before
   anything is read). Each event is kept once in phase1.datasika_webhook_events (event + order_id/check_id), so a
   repeat does nothing. Reply 2xx within 8 s; a 5xx makes DataSika retry (about once a minute for an hour).
     number.ready         (can_order_now) record it and release the number's DataSika orders held for MTN verification
                          (phase1.datasika_release_number: back to the DataSika sender, which buys them).
     number.not_eligible / number.check_expired   record only; the held orders stay held.
     order.*              wake the DataSika status sync, which asks /api-order-status (order events mask the recipient,
                          so nothing is matched on them here). */
import { createSupabaseAdmin } from "../_shared/supabaseAdmin.ts";
import { hmacHex, localPhone, sameText } from "../_shared/datasikaNumbers.ts";

const json = (body: unknown, status = 200) => new Response(JSON.stringify(body), { status, headers: { "Content-Type": "application/json" } });

Deno.serve(async (req) => {
  if (req.method !== "POST") return json({ error: "Method not allowed" }, 405);
  const secret = Deno.env.get("DATASIKA_WEBHOOK_SECRET")?.trim();
  if (!secret) return json({ error: "not_configured" }, 503);
  const raw = await req.text();
  const given = (req.headers.get("x-datasika-signature") ?? "").trim().toLowerCase();
  if (!given || !sameText(await hmacHex(secret, raw), given)) return json({ error: "bad_signature" }, 401);

  // deno-lint-ignore no-explicit-any
  let body: any;
  try { body = JSON.parse(raw); } catch { return json({ error: "bad_json" }, 400); }
  const event = String(body?.event ?? req.headers.get("x-datasika-event") ?? "").slice(0, 60);
  const data = body?.data && typeof body.data === "object" ? body.data : {};
  const id = String(data.order_id ?? data.check_id ?? "").slice(0, 120);
  const dedupe = `${event}:${id || await hmacHex("dedupe", raw)}`;

  const db = createSupabaseAdmin();
  const { data: row, error } = await db.from("datasika_webhook_events").insert({ dedupe_key: dedupe, event, payload: body }).select("id").maybeSingle();
  if (error) {
    if ((error as { code?: string }).code === "23505") return json({ ok: true, duplicate: true });
    return json({ error: "store_failed" }, 500);
  }

  let outcome: Record<string, unknown> = { ignored: true };
  try {
    if (event === "number.ready" || event === "number.not_eligible" || event === "number.check_expired") {
      const phone = localPhone(data.phone);
      if (/^0\d{9}$/.test(phone)) {
        const ready = event === "number.ready" && data.can_order_now === true;
        await db.from("datasika_number_checks").upsert({
          msisdn: phone,
          status: event === "number.ready" ? "eligible" : event === "number.not_eligible" ? "not_eligible" : "check_expired",
          can_order_now: ready, eligible: event === "number.ready" ? true : event === "number.not_eligible" ? false : null,
          enforced: true, check_state: "finished", message: typeof data.message === "string" ? data.message.slice(0, 500) : null,
          retry_after_sec: null, source: "webhook", checked_at: new Date().toISOString(),
        });
        if (ready) {
          const { data: n, error: relErr } = await db.rpc("datasika_release_number", { p_phone: phone, p_source: "webhook" });
          outcome = relErr ? { error: relErr.message } : { released: Number(n ?? 0) };
        } else outcome = { recorded: event };
      } else outcome = { error: "no_phone" };
    } else if (event.startsWith("order.")) {
      const { data: ds } = await db.from("suppliers").select("id").eq("code", "datasika").maybeSingle();
      if (ds) await db.rpc("api_wake_sender", { p_supplier: ds.id, p_function: "sync-datasika-order-status" });
      outcome = { woke: "sync-datasika-order-status" };
    }
  } catch (e) {
    outcome = { error: e instanceof Error ? e.message : String(e) };
  }
  await db.from("datasika_webhook_events").update({ outcome }).eq("id", row?.id);
  return json({ ok: true });
});

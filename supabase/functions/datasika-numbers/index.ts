/* Admin → MTN verification, DataSika part (12 Dec 2026, owner: "all the verification numbers that we have, all the new
   verification numbers that are just coming in").

   { action: "sweep" }                 ask DataSika (POST /api-eligibility, no product_id) about every number whose
                                       DataSika order is held for MTN verification, and release each number that
                                       DataSika says can be ordered now (can_order_now) to the DataSika sender.
                                       Runs every 3 minutes, 25 numbers a run (cron 'datasika-number-sweep', internal secret) and from the
                                       admin page's "Check all with DataSika" button (signed-in admin, two-step).
   { action: "check", phones: [...] }  the same for the given numbers only (admin, up to 100).

   Releasing (phase1.datasika_release_number) only touches DataSika orders DataSika never accepted, so nothing can be
   bought twice; if DataSika refuses again on the resend, nothing is charged and the order goes back on hold.
   Numbers asked about in the last 2 minutes are skipped. DBH-held orders are never touched here. */
import { handleOptions, jsonResponse } from "../_shared/cors.ts";
import { createSupabaseAdmin } from "../_shared/supabaseAdmin.ts";
import { checkEligibility, eachLimited, localPhone, saveEligibility } from "../_shared/datasikaNumbers.ts";

/* DataSika's API is itself hosted on Supabase Edge Functions, so every ask counts toward Supabase's per-run budget for
   function-to-function calls: 30 per 60 s per trace (since 6 Mar 2026). Asks past it fail at once with RateLimitError
   and never reach DataSika (12 Dec: exactly 30 of every run got through). So one run asks at most 25 numbers, and the
   schedule runs every 3 minutes instead; each run is its own trace with its own budget. */
const MAX_NUMBERS = 25;
const FRESH_MS = 2 * 60_000;
/* DataSika's live check can take a while when a provider is slow (it keeps checking in the background and answers the
   next ask from its record). Each ask waits up to 25 s, 8 at a time, and no new ask starts after 95 s, so a run always
   finishes well inside the function's time limit; numbers not reached wait for the next run. */
const ASK_TIMEOUT_MS = 25_000;
const PARALLEL = 8;
const RUN_BUDGET_MS = 95_000;
const sessionHasMfa = (token: string) => { try { return JSON.parse(atob(token.split(".")[1].replace(/-/g, "+").replace(/_/g, "/")))?.aal === "aal2"; } catch { return false; } };

// deno-lint-ignore no-explicit-any
type Db = any;

async function authorize(req: Request, db: Db): Promise<{ by: string } | Response> {
  const given = req.headers.get("x-yiego-internal-secret");
  if (given) {
    const { data } = await db.from("internal_secrets").select("value").eq("key", "cron").maybeSingle();
    if (data?.value && given.length === data.value.length && given === data.value) return { by: "schedule" };
    return jsonResponse({ error: "Forbidden" }, { status: 403 });
  }
  const token = req.headers.get("Authorization")?.replace(/^Bearer\s+/i, "");
  if (!token) return jsonResponse({ error: "Authentication required" }, { status: 401 });
  const { data: auth, error } = await db.auth.getUser(token);
  if (error || !auth?.user) return jsonResponse({ error: "Invalid session" }, { status: 401 });
  const { data: admin } = await db.from("admin_users").select("user_id").eq("user_id", auth.user.id).eq("is_active", true).maybeSingle();
  if (!admin) return jsonResponse({ error: "Admin access required" }, { status: 403 });
  if (!sessionHasMfa(token)) return jsonResponse({ error: "Two-factor verification required. Sign in to the admin panel again." }, { status: 403 });
  return { by: auth.user.id };
}

Deno.serve(async (req) => {
  const options = handleOptions(req); if (options) return options;
  if (req.method !== "POST") return jsonResponse({ error: "Method not allowed" }, { status: 405 });
  try {
    const db = createSupabaseAdmin();
    const who = await authorize(req, db);
    if (who instanceof Response) return who;
    const body = await req.json().catch(() => ({}));
    const action = String(body?.action ?? "sweep");
    if (action !== "sweep" && action !== "check") return jsonResponse({ error: "Unsupported action" }, { status: 400 });
    if (action === "check" && who.by === "schedule") return jsonResponse({ error: "Unsupported action" }, { status: 400 });

    const { data: ds } = await db.from("suppliers").select("id").eq("code", "datasika").maybeSingle();
    if (!ds) return jsonResponse({ error: "DataSika is not set up" }, { status: 500 });

    let numbers: string[];
    let held = 0;
    if (action === "check") {
      const raw: unknown[] = Array.isArray(body?.phones) ? body.phones.slice(0, 100) : [];
      numbers = [...new Set(raw.map(localPhone))].filter((n) => /^0\d{9}$/.test(n));
      if (!numbers.length) return jsonResponse({ error: "No valid numbers" }, { status: 400 });
    } else {
      const { data: rows, error } = await db.from("orders").select("recipient_phone_normalized")
        .eq("supplier_id", ds.id).eq("status", "processing").eq("payment_status", "succeeded")
        .eq("admin_resolution_status", "awaiting_verification").is("supplier_purchase_id", null).is("supplier_order_reference", null).limit(2000);
      if (error) throw new Error(error.message);
      held = rows?.length ?? 0;
      numbers = [...new Set((rows ?? []).map((r: { recipient_phone_normalized: string }) => r.recipient_phone_normalized))].filter((n) => /^0\d{9}$/.test(n));
    }

    // Least recently asked first (answered or not); skip numbers asked about in the last 2 minutes.
    const { data: known } = numbers.length ? await db.from("datasika_number_checks").select("msisdn, checked_at").in("msisdn", numbers) : { data: [] };
    const { data: asks } = numbers.length ? await db.from("datasika_number_asks").select("msisdn, asked_at").in("msisdn", numbers) : { data: [] };
    const lastAsked = new Map<string, number>((known ?? []).map((k: { msisdn: string; checked_at: string }) => [k.msisdn, new Date(k.checked_at).getTime()]));
    for (const a of (asks ?? []) as Array<{ msisdn: string; asked_at: string }>) lastAsked.set(a.msisdn, Math.max(lastAsked.get(a.msisdn) ?? 0, new Date(a.asked_at).getTime()));
    const now = Date.now();
    const skipped = numbers.filter((n) => (lastAsked.get(n) ?? 0) > now - FRESH_MS);
    const todo = numbers.filter((n) => !skipped.includes(n)).sort((a, b) => (lastAsked.get(a) ?? 0) - (lastAsked.get(b) ?? 0)).slice(0, MAX_NUMBERS);

    const counts = { asked: todo.length, skipped_recent: skipped.length, left_for_next_run: Math.max(0, numbers.length - skipped.length - todo.length),
      ready: 0, released_orders: 0, still_checking: 0, not_eligible: 0, unable_to_verify: 0, not_enforced: 0, errors: 0 };
    const results: Array<{ phone: string; status: string; can_order_now: boolean; check_state: string | null; released: number; detail?: string | null }> = [];
    const errorKinds: Record<string, number> = {};
    let retryAfter = 0;
    const source = who.by === "schedule" ? "sweep" : action === "check" ? "admin_check" : "admin_sweep";

    const started = Date.now();
    let notReached = 0;
    await eachLimited(todo, PARALLEL, async (n) => {
      if (Date.now() - started > RUN_BUDGET_MS) { notReached += 1; return; }
      const e = await checkEligibility(n, ASK_TIMEOUT_MS);
      await saveEligibility(db, n, e, source);
      await db.from("datasika_number_asks").upsert({ msisdn: n, asked_at: new Date().toISOString(), last_error: e.ok ? null : (e.detail ?? `${e.httpStatus}:${e.status}`).slice(0, 160) });
      let released = 0;
      if (!e.ok) {
        counts.errors += 1;
        const kind = e.httpStatus ? `${e.httpStatus}:${e.status}` : `no_answer:${(e.detail ?? "unknown").slice(0, 80)}`;
        errorKinds[kind] = (errorKinds[kind] ?? 0) + 1;
        retryAfter = Math.max(retryAfter, e.retryAfterSec ?? 0);
      } else {
        if (e.enforced === false) counts.not_enforced += 1;
        if (e.canOrderNow) {
          counts.ready += 1;
          const { data: r } = await db.rpc("datasika_release_number", { p_phone: n, p_source: source });
          released = Number(r ?? 0); counts.released_orders += released;
        } else if (e.checkState === "still_checking") counts.still_checking += 1;
        else if (e.status === "unable_to_verify") counts.unable_to_verify += 1;
        else counts.not_eligible += 1;
      }
      results.push({ phone: `${n.slice(0, 3)}•••${n.slice(7)}`, status: e.ok ? e.status : `error_${e.httpStatus || "no_answer"}`, can_order_now: e.canOrderNow, check_state: e.checkState, released, ...(e.ok ? {} : { detail: e.detail ?? null }) });
    });
    counts.asked -= notReached;
    counts.left_for_next_run += notReached;

    await db.from("supplier_api_logs").insert({ supplier_id: ds.id, action: "eligibility_sweep", endpoint: "/api-eligibility",
      request_payload: { action, by: who.by, numbers: todo.length }, response_payload: { ...counts, error_kinds: errorKinds, retry_after_sec: retryAfter || null }, http_status: 200,
      call_status: counts.errors && counts.errors === todo.length ? "error" : "success" });

    return jsonResponse({ status: "success", held_orders: held, ...counts, error_kinds: errorKinds, retry_after_sec: retryAfter || null, results: action === "check" ? results : undefined });
  } catch (error) {
    return jsonResponse({ error: error instanceof Error ? error.message : "Unknown error" }, { status: 500 });
  }
});

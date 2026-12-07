import { createClient } from "https://esm.sh/@supabase/supabase-js@2.45.4";

/* Read-only look at DataSika's live catalogue (networks, bundle sizes, prices), for the owner (7 Dec 2026: "check if they
   have AirtelTigo and Telecel, and their price"). Internal cron secret only; it buys nothing and changes nothing. Returns
   only the data bundle items (network, size, price, currency, product id) and whether data bundles are on. */

Deno.serve(async (req) => {
  const json = (b: unknown, status = 200) => new Response(JSON.stringify(b), { status, headers: { "Content-Type": "application/json" } });
  if (req.method !== "POST") return json({ error: "Method not allowed" }, 405);
  const db = createClient(Deno.env.get("SUPABASE_URL")!, Deno.env.get("SUPABASE_SERVICE_ROLE_KEY")!, { auth: { persistSession: false }, db: { schema: "phase1" } });
  const given = req.headers.get("x-yiego-internal-secret") ?? "";
  const { data: secret } = await db.from("internal_secrets").select("value").eq("key", "cron").maybeSingle();
  if (!secret?.value || given !== secret.value) return json({ error: "Forbidden" }, 403);
  const key = Deno.env.get("DATASIKA_API_KEY");
  if (!key) return json({ error: "DATASIKA_API_KEY is not configured" }, 500);
  const base = (Deno.env.get("DATASIKA_BASE_URL") ?? "https://nrsfvhztpzwkadwciizp.supabase.co/functions/v1").replace(/\/$/, "");
  try {
    const res = await fetch(`${base}/api-catalog`, { headers: { Authorization: `Bearer ${key}`, Accept: "application/json" }, signal: AbortSignal.timeout(15000) });
    const body = await res.json().catch(() => null) as Record<string, any> | null;
    const bundles = body?.services?.data_bundles ?? null;
    const items = ((bundles?.items ?? []) as Record<string, unknown>[]).map((i) => ({ network: i.network, gb: i.bundle_gb, price: i.price, currency: i.currency ?? null, product_id: i.product_id, available: i.available ?? null, name: i.name ?? null }));
    return json({ http: res.status, data_bundles_available: bundles?.available ?? null, count: items.length, items, services: body?.services ? Object.keys(body.services) : null });
  } catch (e) {
    return json({ error: (e instanceof Error ? e.message : String(e)).slice(0, 200) }, 502);
  }
});

import { adminDatabase } from "@/lib/admin-data";
import { invalidate } from "@/lib/requestCache";

/* Admin → Operations → Status. Team-wide switches stored in site_settings 'ops_status'. */
export const PROCESSING_DELAY_NOTE = "We apologise for the delay. Data deliveries are currently slower than usual across the networks, so this is not only on our side. Your money and your data are safe, and your bundle will be delivered as soon as processing is complete.";

export interface OpsStatus { processing_delay: boolean; updated_at: string | null; updated_by: string | null }

// eslint-disable-next-line @typescript-eslint/no-explicit-any
const rpc = (f: string, a: Record<string, unknown> = {}) => (adminDatabase() as unknown as { rpc: (f: string, a: Record<string, unknown>) => Promise<{ data: any; error: { message: string } | null }> }).rpc(f, a);

export async function loadOpsStatus(): Promise<OpsStatus> {
  const { data } = await rpc("admin_ops_status");
  return { processing_delay: Boolean(data?.value?.processing_delay), updated_at: data?.updated_at ?? null, updated_by: data?.updated_by ?? null };
}

export async function setProcessingDelay(on: boolean): Promise<string | null> {
  const { error } = await rpc("admin_set_ops_status", { p_processing_delay: on });
  return error ? error.message : null;
}

/* The latest-delivery card on the buy data page and the home page (lib/latestDelivery.ts). Off ("only when fast"):
   it shows only an order that took 30 minutes or less while the network is not slow. On ("always"): the latest real
   order whatever it took. Stored in site_settings 'latest_delivery'; only the master admin can change it. */
export interface LatestDeliveryRule { always: boolean; updated_at: string | null; updated_by: string | null }
export async function loadLatestDeliveryRule(): Promise<LatestDeliveryRule | null> {
  const { data, error } = await rpc("admin_latest_delivery_rule");
  if (error || !data) return null;
  return { always: data.always === true, updated_at: data.updated_at ?? null, updated_by: data.updated_by ?? null };
}
export async function setLatestDeliveryRule(always: boolean): Promise<string | null> {
  const { error } = await rpc("admin_set_latest_delivery_rule", { p_always: always });
  return error ? error.message : null;
}

/* The delivery speed shown across the site and stores: the speed pill and line in the bundle lists, the "right now"
   line, the slow range board, the delivery-times page and agents' order notes (hooks/useLatestDelivery.ts). Off hides
   all of it at once; the latest-delivery card steps aside too, since its figures are speed claims. Stored in
   site_settings 'delivery_speed' as {"enabled": true|false}; only the master admin can change it. */
export interface DeliverySpeedRule { enabled: boolean; updated_at: string | null; updated_by: string | null }
export async function loadDeliverySpeedRule(): Promise<DeliverySpeedRule | null> {
  const { data, error } = await rpc("admin_delivery_speed_rule");
  if (error || !data) return null;
  return { enabled: data.enabled !== false, updated_at: data.updated_at ?? null, updated_by: data.updated_by ?? null };
}
export async function setDeliverySpeedRule(enabled: boolean): Promise<string | null> {
  const { error } = await rpc("admin_set_delivery_speed_rule", { p_enabled: enabled });
  return error ? error.message : null;
}

/* The special MTN portal-maintenance banner, WhatsApp invitation and shop panels. This never changes whether MTN
   can be bought: the ordinary network pause still controls that. Only the master admin can change the notice. */
export interface MtnMaintenanceRule { enabled: boolean; updated_at: string | null; updated_by: string | null }
export async function loadMtnMaintenanceRule(): Promise<MtnMaintenanceRule | null> {
  const { data, error } = await rpc("admin_mtn_maintenance_rule");
  if (error || !data) return null;
  return { enabled: data.enabled !== false, updated_at: data.updated_at ?? null, updated_by: data.updated_by ?? null };
}
export async function setMtnMaintenanceRule(enabled: boolean): Promise<string | null> {
  const { error } = await rpc("admin_set_mtn_maintenance_rule", { p_enabled: enabled });
  if (!error) invalidate("public:mtn-maintenance");
  return error ? error.message : null;
}

/* Front-end failures reported by phase1.log_client_error (see src/lib/client-errors.ts). */
export interface ClientError { id: number; at: string; page: string; source: string; message: string; email: string | null; context: Record<string, unknown> }
export async function loadClientErrors(hours = 48): Promise<ClientError[]> {
  const { data } = await rpc("admin_client_errors", { p_hours: hours });
  return Array.isArray(data) ? (data as ClientError[]) : [];
}

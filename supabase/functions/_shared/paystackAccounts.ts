import { paystackSubaccount } from "./paystack.ts";

/** Every Paystack account our money settles to: the main account (null), the subaccount new charges use
 *  (PAYSTACK_SUBACCOUNT) and our other subaccounts (site_settings paystack_finance.subaccounts). When the payout
 *  subaccount changes (7 Dec 2026), the old one still pays out what it already holds, so Finance keeps reading and
 *  booking it. Only subaccounts listed there are ours: other businesses on the Paystack account are never read. */
type SettingsReader = { from: (table: string) => { select: (cols: string) => { eq: (col: string, v: string) => { maybeSingle: () => PromiseLike<{ data: { value?: { subaccounts?: unknown } } | null }> } } } };

export async function paystackSettlementAccounts(db: SettingsReader): Promise<(string | null)[]> {
  const list: (string | null)[] = [null];
  const sub = paystackSubaccount();
  if (sub) list.push(sub);
  const { data } = await db.from("site_settings").select("value").eq("key", "paystack_finance").maybeSingle();
  const listed = data?.value?.subaccounts;
  if (Array.isArray(listed)) for (const s of listed) if (typeof s === "string" && /^ACCT_[A-Za-z0-9]+$/.test(s.trim())) list.push(s.trim());
  return list.filter((x, i, a) => a.indexOf(x) === i);
}

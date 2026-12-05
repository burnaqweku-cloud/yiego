-- Moolre, step 1 (5 Dec 2026, owner: "I want to add a new payment gateway").
-- Keys live in Supabase Vault (vault.secrets), never in the repo, the front end or a table:
--   MOOLRE_API_USER        Moolre username (X-API-USER)
--   MOOLRE_PUBKEY          public key (X-API-PUBKEY): payment links and payment status only
--   MOOLRE_CALLBACK_SECRET wallet callback secret: signs X-Moolre-Signature
--   MOOLRE_PRIVATE_KEY     private key (X-API-KEY): can move money out. Stored for safekeeping; nothing reads it.
-- The values were put in the vault by hand (vault.create_secret / update_secret), not by this file.
-- Wallet: YIEGO - DataYego 11079206077372, API service "Yiego" (5 Dec 2026; Moolre support: use this wallet, the first
-- one, Dateyego 11079206079136, was never activated for payments and its keys were overwritten).

alter type phase1.payment_provider add value if not exists 'moolre';

-- What the edge functions need to take a payment through Moolre. Service role only; never returns the private key.
create or replace function phase1.moolre_credentials()
returns jsonb language plpgsql security definer set search_path to '' as $fn$
declare u text; k text; s text;
begin
  select decrypted_secret into u from vault.decrypted_secrets where name = 'MOOLRE_API_USER' limit 1;
  select decrypted_secret into k from vault.decrypted_secrets where name = 'MOOLRE_PUBKEY' limit 1;
  select decrypted_secret into s from vault.decrypted_secrets where name = 'MOOLRE_CALLBACK_SECRET' limit 1;
  if coalesce(u, '') = '' or coalesce(k, '') = '' or coalesce(s, '') = '' then return null; end if;
  return jsonb_build_object('user', u, 'pubkey', k, 'callback_secret', s, 'account', '11079206077372');
end $fn$;
revoke all on function phase1.moolre_credentials() from public, anon, authenticated;
grant execute on function phase1.moolre_credentials() to service_role;

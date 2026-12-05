// The edge functions import supabase-js by URL (Deno). Tests that reach a module importing it (gateway.ts → moolre.ts →
// supabaseAdmin.ts) type-check it as the npm package of the same version.
declare module "https://esm.sh/@supabase/supabase-js@2.45.4" {
  export * from "@supabase/supabase-js";
}

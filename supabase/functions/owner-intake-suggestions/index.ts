import { supabase } from "../_shared/db.ts";
import { json, preflight } from "../_shared/http.ts";
import { requireMember, markedPreview } from "../_shared/tenant.ts";
import { ownerIntakeSuggestions } from "../_shared/ownerIntakeSuggestions.js";

Deno.serve((req) => ownerIntakeSuggestions(req, {
  env: (key: string) => Deno.env.get(key), db: supabase,
  requireMember, markedPreview, json, preflight,
}));

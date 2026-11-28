import { ownerDraft } from "./ownerDraftAccess.js";
import { generateOwnerSuggestions } from "./ownerSuggestions.js";

import { samplePreviewOrigin } from "./ownerSuggestionFields.js";

const liveOrigin = "https://detailingplatform.com";
const projects = new Set([
  "https://kguqylyzgyzfktkfnhjb.supabase.co",
  "https://txskfjumploppqajbmxx.supabase.co",
]);

// A sample uses the same selected-notes path, with a server-fixed input and one audit claim.
const sampleNote = "We serve Mesa. Our tagline is Care by hand.";
function sampleWindow(value, projectUrl, actor, revision) {
  try {
    const w = JSON.parse(value);
    return /^[\da-f]{8}-[\da-f]{4}-4[\da-f]{3}-[89ab][\da-f]{3}-[\da-f]{12}$/i.test(w.id) &&
      (w.origin === liveOrigin || w.origin === samplePreviewOrigin) &&
      w.project === projectUrl && w.actor === actor && w.revision === revision &&
      Number.isSafeInteger(w.opensAt) && w.opensAt <= Date.now() && Date.now() < w.opensAt + 300000 ? w : null;
  } catch { return null; }
}

// Reuse the owner form's admission check. This function has no apply, settings,
// import or website-fetch operation.
export async function ownerIntakeSuggestions(req, {
  env, db, requireMember, markedPreview, json, preflight, send,
}) {
  const reply = (body, status = 200) => {
    const r = json(body, status);
    r.headers.set("Cache-Control", "private, no-store");
    return r;
  };
  if (req.method === "OPTIONS") return preflight();
  const projectUrl = env("SUPABASE_URL");
  const mode = env("OWNER_INTAKE_NOTES_MODE");
  const approved = env("OWNER_INTAKE_NOTES_REVISION");
  const windowValue = env("OWNER_INTAKE_SAMPLE_WINDOW");
  const currentWindow = () => sampleWindow(windowValue, projectUrl, env("OWNER_DRAFT_USER_ID"), Number(approved));
  const sample = mode === "sample" && currentWindow();
  const modeAllowed = mode === "review" ? !windowValue : !!sample;
  if (!projects.has(projectUrl) || new URL(req.url).search ||
    env("BACK_OFFICE_SHOP_AI_MODE") !== "configure" ||
    !modeAllowed || !/^(0|[1-9]\d{0,9})$/.test(approved ?? "") || env("BACK_OFFICE_INTAKE_CHECK_WINDOW")) return reply({ error: "not_found" }, 404);
  const flags = {
    enabled: env("OWNER_DRAFT_ENABLED"), owner: env("OWNER_DRAFT_USER_ID"),
    business: env("OWNER_DRAFT_BUSINESS_ID"), suggestions: "review",
    origin: sample ? sample.origin : liveOrigin,
  };
  return ownerDraft(req, {
    flags, requireMember, markedPreview, preflight,
    async json(body, status) {
      if (body.suggestions === true) {
        if (sample) {
          const admin = await db.from("platform_admins").select("user_id").eq("user_id", body.owner).maybeSingle();
          if (admin.error || admin.data?.user_id !== body.owner) return reply({ error: "not_found" }, 404);
        }
        // After owner admission, disclose availability only for the reviewed Gemini configuration.
        const { data, error } = await db.from("shop_ai_config").select("revision,preferred_provider")
          .eq("singleton", true).single();
        if (error || data?.revision !== Number(approved) || data.preferred_provider !== "gemini")
          return reply({ error: "not_found" }, 404);
      }
      return reply(sample && body.suggestions === true ? { ...body, sampleNote } : body, status);
    },
    async generate(body, member) {
      if (body.confirmed !== true ||
          Object.keys(body).some(k => !["action","business_id","confirmed","answers","language","requestId"].includes(k)))
        throw Error("invalid_request");
      if (sample && (Object.keys(body.answers || {}).length !== 1 || body.answers.menu_notes !== sampleNote))
        throw Error("invalid_request");
      return generateOwnerSuggestions(body, member, {
        ...(sample ? {
          maxTokens: 2200,
          async beforeProvider(model) {
            if (model !== "gemini-3.5-flash-lite" || !currentWindow()) throw Error("denied");
            const admin = await db.from("platform_admins").select("user_id").eq("user_id", member.userId).maybeSingle();
            if (admin.error || admin.data?.user_id !== member.userId) throw Error("denied");
            const { error } = await db.from("platform_admin_events").insert({
              id: sample.id, admin_id: member.userId, action: "owner_intake_sample_attempt",
            });
            if (error) throw Error(error.code === "23505" ? "rate_limited" : "unavailable");
            if (!currentWindow()) throw Error("denied");
          },
        } : {}),
        db, approvedRevision: Number(approved), secret: env("BACK_OFFICE_SHOP_AI_WRAPPING_KEY"), providerFetch: send,
      });
    },
  });
}

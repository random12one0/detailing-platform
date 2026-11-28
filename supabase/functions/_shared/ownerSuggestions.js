import { cleanAnswers, fields } from "./setupQuestions.js";
import { sourceFields } from "./ownerSuggestionFields.js";
import {
  scheduleEvidence,
  outstandingSchedule,
  bookingModeEvidence,
  uncheckedMenuLines,
} from "./ownerScheduleEvidence.js";
import { inferSetup } from "./setupInference.js";
import { validModel } from "./setupProviders.js";
import { unlock } from "./shopAISecrets.js";

function supportedSuggestion(key, value, sources, notes) {
  if (key === "hours" || key === "buffer_minutes")
    return scheduleEvidence(key, value, notes.schedule_notes, sources);
  if (key === "booking_mode" && notes.booking_notes)
    return bookingModeEvidence(value, notes.booking_notes, sources);
  const quotes = sources.map((s) => s.quote.toLowerCase());
  const literal = (v) =>
    typeof v === "string" && quotes.some((q) => q.includes(v.toLowerCase()));
  const field = fields[key];
  if (
    [
      "text",
      "long",
      "color",
      "url",
      "tel",
      "email",
      "timezone",
      "date",
    ].includes(field.type)
  )
    return literal(value);
  if (key === "size_mode" || key === "cancellation_window_hours") return true; // separately checked in setupDraftEvidence
  if (field.type === "choice") {
    const label = field.options.find(([k]) => k === value)?.[1];
    return label?.length > 5 && literal(label);
  }
  if (key === "faqs") return value.every((r) => literal(r.q) && literal(r.a));
  if (key === "credentials")
    return value.every((r) => Object.keys(r).every((f) => literal(r[f])));
  if (key === "vehicle_sizes")
    return value.every((row) =>
      Object.entries(row).every(
        ([f, v]) =>
          ["label", "fee", "extra_minutes"].includes(f) ||
          (f === "examples" && literal(v)) ||
          (f === "bodyTypes" &&
            v.every((body) => literal(body.replaceAll("_", " ")))),
      ),
    );
  if (key === "services" || key === "addons")
    return value.every((row) =>
      Object.entries(row).every(
        ([f, v]) =>
          ["name", "price", "minutes"].includes(f) ||
          (["description", "group"].includes(f) && literal(v)) ||
          (f === "features" && v.every(literal)),
      ),
    );
  return false;
}

export async function generateOwnerSuggestions(body, member, deps) {
  const { db, secret, providerFetch } = deps;
  if (
    body.confirmed !== true ||
    !/^[\da-f]{8}(?:-[\da-f]{4}){3}-[\da-f]{12}$/i.test(body.requestId) ||
    !body.answers ||
    Array.isArray(body.answers) ||
    typeof body.answers !== "object" ||
    Object.keys(body.answers).some(
      (k) => !sourceFields.includes(k) || typeof body.answers[k] !== "string",
    )
  )
    throw Error("invalid_request");
  let notes;
  try {
    notes = cleanAnswers(body.answers);
  } catch {
    throw Error("invalid_request");
  }
  // Contacts belong in the separate import workflow. Do not forward identifiable contact lists,
  // even when a CSV or a contact was pasted into a free-text business answer.
  if (
    Object.values(notes).some((text) =>
      /[^\s@]+@[^\s@]+\.[^\s@]+|(?:\+?1[ .-]?)?\(?\d{3}\)?[ .-]?\d{3}[ .-]?\d{4}\b|(?:^|\n)[^\n]{0,80}(?:customer|client|name|nombre)[,;\t][^\n]{0,80}(?:email|phone|tel[eé]fono)/i.test(
        text,
      ),
    )
  )
    throw Error("contact_data");
  if (body.website !== undefined || !Object.keys(notes).length) throw Error("invalid_request");
  // Counters are server-only, atomic, and contain no answers or credential material.
  for (const [bucket, key, seconds, limit] of [
    ["owner-suggestions-daily", member.userId, 86400, 12],
    [
      "owner-suggestions-request",
      member.userId + "/" + body.requestId,
      86400,
      1,
    ],
  ]) {
    const { data, error } = await db.rpc("rate_take", {
      p_bucket: bucket,
      p_key: key,
      p_window_seconds: seconds,
      p_limit: limit,
    });
    if (error) throw Error("unavailable");
    if (data !== true) throw Error("rate_limited");
  }
  const { data, error } = await db
    .from("shop_ai_config")
    .select("revision,preferred_provider,connections")
    .eq("singleton", true)
    .single();
  const provider = data?.preferred_provider,
    connection = data?.connections?.[provider],
    model = connection?.preferredModel;
  if (
    error || data?.revision !== deps.approvedRevision ||
    provider !== "gemini" ||
    !validModel(model) ||
    !connection.models?.some((m) => m.id === model)
  )
    throw Error("unavailable");
  if (deps.beforeProvider) await deps.beforeProvider(model);
  const apiKey = await unlock(
    "back-office/shop-onboarding/" + provider,
    connection,
    secret,
  );
  const result = await inferSetup(notes, {
    provider,
    model,
    apiKey,
    grounding: false,
    disableGeminiRequestStorage: true,
    maxTokens: deps.maxTokens,
    strictPilotEvidence: true,
    send: providerFetch,
    language: body.language === "es" ? "es" : "en",
  });
  // Only offer values the owner can check against the returned excerpt. Structured fees and
  // services have additional amount, duration and scope checks in setupDraftEvidence.
  const suggestions = {};
  const unresolved = new Set(
    (result.suggestions.follow_up || "").split("\n").filter(Boolean),
  );
  for (const [k, v] of Object.entries(result.suggestions)) {
    const proof = result.evidence[k];
    if (!proof) continue;
    const sources = [proof, ...(proof.more || [])];
    if (supportedSuggestion(k, v, sources, notes)) {
      suggestions[k] = {
        value: v,
        sources: [proof, ...(proof.more || [])].map(({ quote, url }) => ({
          quote,
          url,
        })),
      };
    } else
      for (const s of sources)
        unresolved.add(
          (["hours", "buffer_minutes"].includes(k) && notes.schedule_notes) ||
            (k === "booking_mode" && notes.booking_notes) ||
            s.quote,
        );
  }
  if (!unresolved.has(notes.schedule_notes)) {
    for (const line of outstandingSchedule(notes.schedule_notes, suggestions)) unresolved.add(line);
  }
  if (notes.booking_notes && !suggestions.booking_mode) unresolved.add(notes.booking_notes);
  const menuReview = uncheckedMenuLines(
    notes.menu_notes,
    suggestions,
    unresolved,
  );
  return {
    suggestions,
    ...(menuReview.length ? { menuReview } : {}),
    unresolved: [...unresolved].join("\n").slice(0, 4000),
  };
}

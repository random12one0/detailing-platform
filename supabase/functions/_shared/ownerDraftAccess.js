const uuid = /^[a-f\d]{8}-[a-f\d]{4}-[a-f\d]{4}-[a-f\d]{4}-[a-f\d]{12}$/i;
export async function ownerDraft(
  req,
  {
    flags,
    requireMember,
    markedPreview,
    json,
    preflight,
    generate,
  },
) {
  if (req.method === "OPTIONS") return preflight();
  if (req.method !== "POST") return json({ error: "method" }, 405);
  const deny = () => json({ error: "not_found" }, 404);
  try {
    if (
      req.headers.get("Origin") !==
        (flags.origin || "https://detailingplatform.com") ||
      flags.enabled !== "1" ||
      !uuid.test(flags.owner) ||
      !uuid.test(flags.business)
    )
      return deny();
    const raw = await req.text();
    if (raw.length > 64000) return json({ error: "too_large" }, 413);
    let b;
    try {
      b = JSON.parse(raw);
    } catch {
      return json({ error: "invalid_request" }, 400);
    }
    const suggestionsEnabled =
      flags.suggestions === "review" && typeof generate === "function";
    if (b?.business_id !== flags.business ||
        (b.action !== "access" && !(suggestionsEnabled && b.action === "suggest"))) return deny();
    const m = await requireMember(req, flags.business, { allowUnpaid: true });
    if (
      m?.role !== "owner" ||
      m.userId !== flags.owner ||
      m.businessId !== flags.business
    )
      return deny();
    if (
      await markedPreview(
        (req.headers.get("authorization") || "").replace(/^Bearer\s+/i, ""),
      )
    )
      return deny();
    if (b.action === "access")
      return json({
        owner: m.userId,
        business: m.businessId,
        mode: suggestionsEnabled ? "review" : "off",
        ...(suggestionsEnabled ? { suggestions: true } : {}),
      });
    try {
      return json(await generate(b, m));
    } catch (err) {
      const statuses = {
        denied: 404,
        invalid_request: 400,
        contact_data: 400,
        rate_limited: 429,
      };
      const code = Object.hasOwn(statuses, err?.message)
        ? err.message
        : "unavailable";
      return json({ error: code }, statuses[code] || 503);
    }
  } catch {
    return deny();
  }
}

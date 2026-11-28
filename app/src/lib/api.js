// Edge-function callers. ALL booking writes go through these — the dashboard
// never writes the bookings table directly, so every change passes the same
// server-side validation as a customer booking (hours, blockouts, buffer,
// price recalculation, the DB overlap constraint).
//
// Settings-style writes (services, hours, promo codes, gallery, branding)
// go straight to the database through RLS — deliberately not over-engineered.

import { samplePreviewOrigin } from "../../../supabase/functions/_shared/ownerSuggestionFields.js";
import { supabase } from "./supabase.js";
import { guardWrite } from "./preview.js";
import { downloadBlob } from "./platform.js";
import { createBookingTransport, postFunction, slotsForType as coreSlotsForType } from "../book/core.js";

const SUPABASE_URL = import.meta.env.VITE_SUPABASE_URL;
const ANON_KEY = import.meta.env.VITE_SUPABASE_ANON_KEY;

// ROADMAP 3.2 — THE FOUR PUBLIC BOOKING CALLS COME FROM THE HEADLESS CORE
// NOW, and that is what stops the core being a second, untested copy of
// itself. Every tenant site drives `book/core.js`; so does this dashboard and
// so does `/book/:slug`, so every e2e run and every width sweep exercises the
// exact module a client's site will ship. A core nothing here calls is a core
// that rots.
//
// It sends no JWT and needs none: all four functions are deployed
// `verify_jwt=false` and not one of them reads an Authorization header — they
// authorise by slug and recompute everything server-side.
export const bookingTransport = createBookingTransport({ supabaseUrl: SUPABASE_URL, anonKey: ANON_KEY });

// Everything else in this file is a detailer acting on their own business, so
// it carries the session. The HTTP shape itself is the core's — one
// implementation of "call an edge function", used by both.
// THE SECOND OF THE TWO PLACES A WRITE CAN LEAVE THIS APP (the first is the
// Supabase client itself, lib/supabase.js). In a preview tab still on
// Looking, everything here is refused except the handful that only READ —
// finalising a payment, sending a campaign and answering a request are
// exactly the accidents the owner asked not to be able to have.
const PREVIEW_READS = new Set(["get-booking-receipt"]);
// ROADMAP 4.3c (a): the preview bar's own switch has to work while Looking -
// it is how Looking ends. The server honours it only for a preview it opened.
const PREVIEW_SWITCH = new Set(["support_unlock", "support_lock"]);

async function callFn(name, body) {
  if (!PREVIEW_READS.has(name)
    && !(name === "platform-billing" && body?.action === "summary")
    && !(name === "platform-admin" && PREVIEW_SWITCH.has(body?.action))
    && !(name === "photo-door" && body?.action === "urls")) guardWrite();
  const { data: sessionData } = await supabase.auth.getSession();
  const jwt = sessionData?.session?.access_token;
  return postFunction(SUPABASE_URL, ANON_KEY, name, body, jwt);
}

// THE CUSTOMER'S .ics IS A PLAIN LINK and stays one: the person clicking it
// came from an email, has no account, and the booking's own unguessable uuid
// is the credential. The default is `customer` now — ROADMAP 14.2 — so a
// caller who forgets the argument asks for the safe copy rather than the
// private one.
export const icsUrl = (bookingId, audience = "customer") =>
  `${SUPABASE_URL}/functions/v1/booking-ics?id=${bookingId}&audience=${audience}&apikey=${ANON_KEY}`;

// ROADMAP 97.53 - THE SUBSCRIBABLE FEED IS A PLAIN LINK, like the customer's
// .ics: the caller is Google's or Apple's fetcher, which holds no session, so
// the unguessable token in business_settings is the credential and the apikey
// is the gateway's. Resetting the token (Notifications) kills every copy of
// this URL out in the world.
export const calendarFeedUrl = (slug, token) =>
  `${SUPABASE_URL}/functions/v1/calendar-feed?business=${encodeURIComponent(slug || "")}&token=${encodeURIComponent(token || "")}&apikey=${ANON_KEY}`;

// ROADMAP 14.2 — THE OWNER'S COPY CANNOT BE A LINK ANY MORE. It carries the
// customer's name, phone and note, so the server now requires the owner's
// session for it, and an `<a href>` cannot send an Authorization header —
// which is precisely why `&audience=owner` used to work for anybody who typed
// it. So it is fetched, and the file is handed to the browser the same way
// `saveContact` hands over a vCard.
//
// The server decides, not this function: with no valid session it answers 200
// with the CUSTOMER's copy. That is deliberate — a stale session downloads a
// calendar entry missing the phone number rather than an error page.
export async function downloadOwnerIcs(bookingId) {
  const { data } = await supabase.auth.getSession();
  const jwt = data?.session?.access_token;
  const res = await fetch(`${SUPABASE_URL}/functions/v1/booking-ics?id=${bookingId}&audience=owner`, {
    headers: { apikey: ANON_KEY, ...(jwt ? { Authorization: `Bearer ${jwt}` } : {}) },
  });
  if (!res.ok) throw new Error(`Calendar file failed (${res.status})`);
  const named = /filename="([^"]+)"/.exec(res.headers.get("content-disposition") || "")?.[1];
  downloadBlob(await res.blob(), named || "booking.ics");
}

export const api = {
  ownerIntakeSuggestions: (business_id, action, body = {}) => callFn("owner-intake-suggestions", { ...body, business_id, action }),
  ownerDraft: async (business_id, action, body = {}) => {
    if (action === "access" && location.origin === samplePreviewOrigin) {
      const access = await callFn("owner-intake-suggestions", { business_id, action });
      if (!access.sampleNote || !access.suggestions) throw Error("not_found");
      return access;
    }
    return callFn("owner-draft", { ...body, business_id, action });
  },
  // Booking writes — the one write path. Through the core's transport, like
  // every tenant site.
  createBooking: (businessSlug, payload) => bookingTransport.createBooking(businessSlug, payload),
  // ROADMAP 97.74 — THE DASHBOARD'S NEW BOOKING CARRIES THE SESSION. Through the
  // public transport the owner arrived as a stranger, so create-booking refused
  // a phone booking with no email and dropped the private note. The public page
  // and tenant sites keep `createBooking` above, with no session.
  createMemberBooking: (businessSlug, payload) =>
    callFn("create-booking", { business_slug: businessSlug, ...payload }),
  updateBooking: (businessId, payload) => callFn("update-booking", { business_id: businessId, ...payload }),
  softDeleteBooking: (businessId, bookingId) =>
    callFn("update-booking", { business_id: businessId, booking_id: bookingId, soft_delete: true }),
  // ROADMAP 2.12 — answering a request. Its own function rather than three
  // more allowlisted fields on update-booking: each of these three is a
  // status change AND a customer email, and which email is not a decision the
  // browser gets to make.
  respondToBooking: (businessId, bookingId, action, extra = {}) =>
    callFn("respond-to-booking", { business_id: businessId, booking_id: bookingId, action, ...extra }),
  // ROADMAP 4.3c (a) - "Let me make changes" / "Back to looking" in a preview
  // tab. The server lifts or restores its own read-only lock for this session.
  // A legacy server that does not know these actions answers 404 (or 400 with
  // "Unknown action"): the bar then still switches locally, exactly as the
  // button always did, so a half-published release never turns the working
  // control into a refusal. The current server never answers these actions
  // 404 - every one of its refusals is 403 or 500 - so a 404 always means
  // legacy here, and a current-server refusal is never mistaken for one.
  setPreviewUnlocked: async (on) => {
    try {
      return await callFn("platform-admin", { action: on ? "support_unlock" : "support_lock" });
    } catch (e) {
      if (e?.status === 404 || (e?.status === 400 && /unknown action/i.test(e?.body?.error || ""))) return { legacy: true };
      throw e;
    }
  },
  // Reads / utilities.
  availableSlots: (businessSlug, payload) => bookingTransport.availableSlots(businessSlug, payload),
  // ROADMAP 4.2 — a printed link, and whether it brought anybody. Public and
  // best-effort: the booking page calls it before the customer has chosen
  // anything, so nothing may depend on the answer.
  trackVisit: (businessSlug, payload) => bookingTransport.trackVisit(businessSlug, payload),
  calculateBooking: (businessSlug, payload) => bookingTransport.calculateBooking(businessSlug, payload),
  // ROADMAP 6 — the address lookup. Public, and the one call in this file that
  // is purely an accelerator: the box beside it is an ordinary text input that
  // works with the network off, so nothing may ever depend on this answering.
  addressSuggest: (businessSlug, q) => bookingTransport.addressSuggest(businessSlug, q),
  createBusiness: (payload) => callFn("create-business", payload),
  // ROADMAP 6.4 — THE ONE CALL HERE THAT A RETRY CANNOT BE TOLD FROM A SECOND
  // SEND. It writes no row, so the server has no natural key to match on the way
  // a booking does: two presses are two invoices and two thank-yous in a
  // customer's inbox. The key is the caller's, because the caller is the only
  // one that knows whether this press is a repeat of the last one — one key per
  // intent to send, the same key on every retry of it, a new one after it
  // succeeds (`BookingDetail.jsx`, and ROADMAP 6.4 for the whole contract).
  // **OMITTED WHEN ABSENT, NOT SENT AS NULL**: the server reads a present but
  // malformed key as a caller bug and answers 400, while no key at all is the
  // old send-every-time behaviour, so the two must not be confused here.
  sendInvoice: (businessId, bookingId, idempotencyKey) =>
    callFn("send-invoice", {
      business_id: businessId, booking_id: bookingId,
      ...(idempotencyKey ? { idempotency_key: idempotencyKey } : {}),
    }),
  sendReminder: (businessId, bookingId, target) =>
    callFn("send-owner-reminders", { business_id: businessId, booking_id: bookingId, target }),
  inviteUser: (businessId, email, role, label, permissions) =>
    callFn("invite-user", { business_id: businessId, email, role, label, permissions }),

  // ROADMAP 3.3 — does this hostname actually reach us? The row itself is
  // written straight through RLS from the settings screen; only `verified_at`
  // comes from here, because the proof is a FETCH of a marker file from the
  // address and a client cannot perform its own proof.
  verifyDomain: (businessId, domainId) =>
    callFn("verify-domain", { business_id: businessId, domain_id: domainId }),
  // ROADMAP 97.13 — the only way a row is added: INSERT is revoked from the browser.
  addDomain: (businessId, domain) =>
    callFn("verify-domain", { business_id: businessId, action: "add", domain }),

  // ROADMAP 4.2 — "what does my customer actually get?", answered without
  // making a real booking and deleting it. The server picks the recipients
  // (this business's own alert addresses) and prices the sample from the real
  // catalog, so there is nothing to pass but the business.
  previewEmails: (businessId) => callFn("preview-emails", { business_id: businessId }),

  // ROADMAP 2.19 — the detailer emailing customers they picked themselves.
  // The browser sends the ids it chose and the words it typed; WHO ACTUALLY
  // GETS AN EMAIL is decided on the server, because two of the three rules
  // (an address, and not having opted out) are promises to the customer rather
  // than to the detailer, and a promise honoured only by the UI is not
  // honoured. The counts come back so the screen can say what happened.
  // ROADMAP 97.19: `pressId` is made once per compose, so a double press sends once.
  sendCampaign: (businessId, customerIds, subject, message, pressId) =>
    callFn("send-campaign", { business_id: businessId, customer_ids: customerIds, subject, message, press_id: pressId }),

  // PUSH, THE BROWSER HALF (roadmap 2.11 step 6 stage 6). All three of these
  // functions already existed and nothing in `app/` had ever called one.
  // `pushPublicKey` is a probe rather than a build-time VITE_ variable so the
  // VAPID key has ONE home, beside its private half as a function secret.
  pushPublicKey: (businessId) => callFn("owner-push-subscribe", { business_id: businessId, probe: true }),
  pushSubscribe: (businessId, subscription) => callFn("owner-push-subscribe", { business_id: businessId, subscription }),
  pushUnsubscribe: (businessId, endpoint) => callFn("owner-push-unsubscribe", { business_id: businessId, endpoint }),

  // WHAT THE SKY IS GOING TO DO. `supabase/functions/forecast` proxies the US
  // National Weather Service; the point comes from the browser, because nothing
  // in this product stores a latitude. It is READ-ONLY by Andrew's own refusal —
  // it blocks no slot, moves no job and messages nobody — and every caller must
  // treat a failure as silence rather than as an error worth showing.
  forecast: (businessId, lat, lon) =>
    callFn("forecast", { business_id: businessId, lat, lon }),

  // ROADMAP 8.11 — a customer asks to be forgotten. OWNER ONLY, and the server
  // is what enforces that; the screen hides the control as a courtesy. It
  // forgets the PERSON and keeps the MONEY: the bookings stay, anonymised in
  // place, so every figure on every money screen is unchanged to the cent.
  deleteCustomer: (businessId, customerId) =>
    callFn("delete-customer", { business_id: businessId, customer_id: customerId }),
  // ROADMAP 97.40 - the customer CSV import, the mirror of the export. Writes
  // go through the edge function so duplicate matching and the imported flag
  // are enforced server-side, not just in the preview.
  // The preview is the server's too: it checks EVERY existing customer, where
  // the screen holds only its first 200, so no duplicate is called new.
  previewImport: (businessId, rows) =>
    callFn("import-customers", { action: "preview", business_id: businessId, rows }),
  importCustomers: (businessId, rows) =>
    callFn("import-customers", { action: "commit", business_id: businessId, rows }),
  undoImport: (businessId, batchId) =>
    callFn("import-customers", { action: "undo", business_id: businessId, batch_id: batchId }),

  // A DETAILER TELLS US SOMETHING IS WRONG. Everything except the words is
  // read on the server — who, which business, which role — so this carries
  // only what the screen actually knows and the browser cannot lie about the
  // rest. A failure here is a real failure and the screen says so, which is
  // the opposite of every other email in this product: here the email IS the
  // feature.
  reportProblem: (businessId, message, screen) =>
    callFn("report-problem", { business_id: businessId, message, screen }),

  // A DETAILER TELLS US SOMETHING IS WRONG. Everything except the words is
  // read on the server — who, which business, which role — so this carries
  // only what the screen actually knows and the browser cannot lie about the
  // rest. A failure here is a real failure and the screen says so, which is
  // the opposite of every other email in this product: here the email IS the
  // feature.
  reportProblem: (businessId, message, screen) =>
    callFn("report-problem", { business_id: businessId, message, screen }),

  // --- Public, customer-facing. No session; the unguessable booking UUID is
  // the credential, the same access model the receipt endpoint already used.
  validatePromo: (businessSlug, code, customerEmail, customerPhone) =>
    bookingTransport.validatePromo(businessSlug, code, customerEmail, customerPhone),
  bookingReceipt: (bookingId) => callFn("get-booking-receipt", { id: bookingId }),

  // The founding offer's cap and how many spots are actually left, counted
  // from the accounts themselves (see the 20260828001000/001100 migrations).
  // Returns two integers and nothing else — safe to call from the public
  // marketing page, which has no session.
  foundingOffer: async () => {
    const { data, error } = await supabase.rpc("founding_offer");
    if (error) throw error;
    return { total: Number(data?.total ?? 0), left: Number(data?.left ?? 0) };
  },
  // ROADMAP 4.4 STAGE 4 — the owner's own prices, if he has overridden the
  // built-in table. Null is the ordinary answer and means the files decide;
  // `livePricing` in `landing/pricing.js` turns whatever comes back into a
  // usable table or falls back whole. A failure resolves to null rather than
  // throwing, because a marketing page that cannot reach the server must still
  // print a price.
  platformPrices: async () => {
    const { data, error } = await supabase.rpc("platform_prices");
    if (error) return null;
    return data ?? null;
  },
  cancelBooking: (bookingId) => callFn("cancel-booking", { booking_id: bookingId }),
  // Roadmap 2.12. Saying NO to a quote is cancelBooking above — a customer who
  // won't pay the price is cancelling, and the slot has to go back either way.
  // ROADMAP 97.16 — the quote the page SHOWED goes with the press, so a quote
  // the detailer replaced after the page loaded is refused, not accepted.
  acceptQuote: (bookingId, quotedAt) => callFn("accept-quote", { booking_id: bookingId, quoted_at: quotedAt }),
  rescheduleBooking: (bookingId, bookingDate, startTime) =>
    callFn("reschedule-booking", { booking_id: bookingId, booking_date: bookingDate, start_time: startTime }),

  // ROADMAP 2.14 STEP 3 — the customer's own plan, reached by the membership
  // UUID exactly the way `/booking/:id` is reached by the booking UUID. There
  // is no account and no password; the owner's account idea was answered with
  // a link (round 3 of the plans research).
  planMember: (memberId) => callFn("plan-link", { action: "get", member_id: memberId }),
  cancelPlanMember: (memberId) => callFn("plan-link", { action: "cancel", member_id: memberId }),
  // EMAIL IN, LINK OUT. It answers the same way whether or not the address
  // belongs to a member — the version the owner first described ("type your
  // email and it shows you") is address enumeration.
  // ROADMAP 8.17 STAGE 2A — the language goes with the ask. This email is
  // triggered by somebody typing their address into the plans page, so there
  // is no booking to read it off and the browser that asked is the only thing
  // that knows.
  emailPlanLink: (businessSlug, email, lang) =>
    callFn("plan-link", { action: "email", business_slug: businessSlug, email, lang }),

  // ROADMAP 2.19 — the opt-out at the bottom of a marketing email. The
  // customer's own UUID is the credential, the fourth caller of the pattern
  // /booking/:id started. TWO CALLS RATHER THAN ONE LINK: mail scanners and
  // prefetchers follow links, so the link only READS, and a person presses the
  // button that writes.
  unsubscribeLookup: (customerId) => callFn("unsubscribe", { action: "get", customer_id: customerId }),
  unsubscribeConfirm: (customerId) => callFn("unsubscribe", { action: "set", customer_id: customerId }),

  // ROADMAP 2.20 STAGE 2 — what the DETAILER pays US. Every other call in this
  // file is about a detailer's own customers; these five are the other
  // direction, and they are owner-only on the server rather than in the UI.
  //
  // `billingSummary` returns everything the screen prints — the prices, the
  // exact consent sentence, what cancelling costs today — because the words a
  // detailer reads and the words stored against their subscription have to be
  // produced by the same function. There is no arithmetic about money on the
  // client side of this feature at all.
  billingSummary: (businessId) => callFn("platform-billing", { business_id: businessId, action: "summary" }),
  // OUR OWN FORM SINCE 2026-09-05, so this returns a client secret to confirm
  // rather than a URL to leave for. The owner picked Stripe's Elements option
  // over their hosted page — *"so it can look like the rest of the website"* —
  // and the card fields are still Stripe's iframe, so nothing about where a
  // card number goes has changed.
  // ROADMAP 8.14 — WHAT A TYPED CODE WOULD DO, ASKED BEFORE ANYBODY IS
  // CHARGED. It redeems nothing: a code counted on every keystroke would be
  // exhausted by three people thinking about it. Like `billingSummary`, it
  // returns finished figures AND the finished consent sentence, because the
  // screen does no arithmetic about money anywhere in this feature.
  billingPromo: (businessId, code, plan, term) =>
    callFn("platform-billing", { business_id: businessId, action: "promo", code, plan, term }),
  billingSubscribe: (businessId, plan, term, promoCode = null) =>
    callFn("platform-billing", {
      business_id: businessId,
      action: "subscribe",
      plan,
      term,
      consented: true,
      promo_code: promoCode || undefined,
    }),
  // ROADMAP 0.11, SLICE 1 — THE ONE DOOR TO PHOTO STORAGE. Every shape it
  // takes and gives is written down in `photo-door.js`; `photos.js` is its only
  // caller. Only `urls` is a read, which is why only `urls` works in a preview
  // tab that is still on Looking.
  photoDoor: (businessId, body) => callFn("photo-door", { business_id: businessId, ...body }),
  billingPortal: (businessId) => callFn("platform-billing", { business_id: businessId, action: "portal" }),
  billingCancel: (businessId) => callFn("platform-billing", { business_id: businessId, action: "cancel" }),
  billingResume: (businessId) => callFn("platform-billing", { business_id: businessId, action: "resume" }),

  // ROADMAP 2.20 STAGE 3 — the DETAILER's own Stripe account, so THEIR
  // customers can pay THEM by card. One call for all six actions, because
  // the endpoint answers every one of them with the same status object and a
  // screen that draws one shape wants one function.
  //
  // OWNER-ONLY ON THE SERVER, and it answers 404 rather than 403 to anybody
  // else — the screen hiding the block is a courtesy, not the enforcement.
  connect: (businessId, action, extra = {}) =>
    callFn("connect-account", { business_id: businessId, action, ...extra }),

  // ROADMAP 99.1 — the detailer's Google Business link. Owner-only on the
  // server, 404 for anybody else; every action answers with one status object.
  googleBusiness: (businessId, action, extra = {}) =>
    callFn("google-business", { business_id: businessId, action, ...extra }),

  // ROADMAP 2.20 STAGE 3 — the CUSTOMER's end. Public: the booking's own
  // unguessable uuid is the credential, like the receipt it is pressed from.
  // Returns a `checkout.stripe.com` url to leave for; the server decides
  // whether a card can be taken at all at the moment of the press, because a
  // link in an inbox outlives every switch on the settings screen.
  payBooking: (bookingId) => callFn("pay-booking", { booking_id: bookingId }),
  // ROADMAP 97.55 - the customer ticking the Vehicle check-in box on their
  // receipt link. Public like the other receipt calls: the booking UUID is
  // the credential and no session is needed.
  acknowledgeCheckin: (bookingId) => callFn("acknowledge-checkin", { booking_id: bookingId }),
};

// The times on a day that THIS service type can actually have.
//
// available-slots returns every time the business has open, plus the subsets
// that are drop-off-only and mobile-only for that day (roadmap 2.7, W4 — a
// detailer can close either way, for a day or a stretch of days). Three
// screens ask the same question of that payload — the customer's step 4, the
// dashboard's new-booking modal and the customer's reschedule — so it is one
// function rather than the same three lines copied around.
//
// `validateSlot` on the server is the gate either way; this is so the UI does
// not OFFER a time it is going to refuse. Pass the day object from
// `days[date]`, or the single-day response, which has the same shape.
//
// ROADMAP 3.2 — IT LIVES IN `book/core.js` NOW and this is only the name the
// three dashboard callers already import. A tenant site's own form asks the
// same question of the same payload, so the answer cannot live in the
// dashboard's API module.
export const slotsForType = coreSlotsForType;

// Validate structured proposals against the entire selected owner answer as well as
// its displayed citation. Unrecognized exceptions stay in the original notes.
const weekdays = [
  "sunday",
  "monday",
  "tuesday",
  "wednesday",
  "thursday",
  "friday",
  "saturday",
];
const dayPattern = "(" + weekdays.join("|") + ")s?";
const hoursLine = new RegExp(
  "^" +
    dayPattern +
    "(?: only)?(?:,|:)?\\s+(?:(?:i work|we work|open|from)\\s+)?(.+?)\\s+(?:to|until)\\s+(.+)$",
  "i",
);
const closedLine = new RegExp(
  "^" + dayPattern + "(?:,|:)?\\s+(?:closed|we are closed)$",
  "i",
);
const gapLine =
  /^(?:(?:i|we) (?:need|leave|allow) )?(\d{1,3}) (?:min|minutes?) (?:of (?:buffer|cleanup) time )?between (?:cars|jobs|appointments)$/i;
const clauses = (text) =>
  (text || "")
    .split(/[\n;!?]+|\.(?!\d)/)
    .map((s) => s.trim())
    .filter(Boolean);

function clock(text) {
  if (/^noon$/i.test(text)) return "12:00";
  if (/^(?:[01]\d|2[0-3]):[0-5]\d$/.test(text)) return text;
  const m = /^(1[0-2]|[1-9])(?::([0-5]\d))?\s*(am|pm)$/i.exec(text);
  if (!m) return null;
  const hour = (Number(m[1]) % 12) + (m[3].toLowerCase() === "pm" ? 12 : 0);
  return String(hour).padStart(2, "0") + ":" + (m[2] || "00");
}
function schedule(text) {
  if (text?.includes("?")) return null;
  const hours = [];
  let buffer;
  for (const clause of clauses(text)) {
    const gap = clause.match(gapLine);
    if (gap) {
      if (buffer && buffer.value !== Number(gap[1])) return null;
      buffer = { value: Number(gap[1]), clause };
      continue;
    }
    const open = clause.match(hoursLine),
      closed = clause.match(closedLine);
    if (!open && !closed) return null;
    const weekday = weekdays.indexOf((open || closed)[1].toLowerCase());
    if (hours.some((r) => r.weekday === weekday)) return null;
    if (closed) hours.push({ weekday, closed: true, clause });
    else {
      const start = clock(open[2]),
        end = clock(open[3]);
      if (!start || !end || start >= end) return null;
      hours.push({ weekday, closed: false, open: start, close: end, clause });
    }
  }
  return { hours, buffer };
}
export function scheduleEvidence(key, value, notes, sources) {
  const parsed = schedule(notes);
  // Only admit new schedule facts from the owner’s schedule field, with
  // each complete clause visible in an owner citation.
  const cited = (clause) =>
    sources.some(
      (s) =>
        !s.url &&
        notes.toLowerCase().includes(s.quote.toLowerCase()) &&
        s.quote.toLowerCase().includes(clause.toLowerCase()),
    );
  if (!parsed || sources.some((s) => s.url)) return false;
  if (key === "buffer_minutes")
    return parsed.buffer?.value === value && cited(parsed.buffer.clause);
  return (
    value.length === parsed.hours.length &&
    value.every((r) =>
      parsed.hours.some(
        (h) =>
          h.weekday === r.weekday &&
          h.closed === r.closed &&
          h.open === r.open &&
          h.close === r.close &&
          cited(h.clause),
      ),
    )
  );
}
export function outstandingSchedule(notes, suggestions) {
  if (!notes) return [];
  const parsed = schedule(notes);
  if (!parsed) return [notes];
  return [
    ...(!suggestions.hours ? parsed.hours.map((day) => day.clause) : []),
    ...(!suggestions.buffer_minutes && parsed.buffer
      ? [parsed.buffer.clause]
      : []),
  ];
}

export function bookingModeEvidence(value, note, sources) {
  const normalize = (text) =>
    text
      .trim()
      .toLowerCase()
      .replaceAll("\u2019", "'")
      .replace(/[.!]$/, "")
      .trim();
  const reserve =
    /^(?:(?:(?:i|we) )?confirm automatically(?: when (?:(?:somebody|someone) picks an open time|clients book))?|when (?:someone|somebody|a customer) picks a time,? (?:it's|it is) theirs right away|(?:online )?bookings are confirmed (?:automatically|instantly))$/;
  const request =
    /^i approve each request(?: before anybody gets on my calendar)?$/;
  const matches = value === "reserve" ? reserve : request;
  return (
    matches.test(normalize(note)) &&
    sources.some(
      (s) =>
        !s.url &&
        normalize(note).includes(normalize(s.quote)) &&
        matches.test(normalize(s.quote)),
    )
  );
}

export function uncheckedMenuLines(notes, suggestions, unresolved) {
  const groups = [suggestions.services, suggestions.addons].filter(Boolean);
  return [...new Set(clauses(notes))].filter((line) => {
    const prices = line.match(
      /\$\s*\d+(?:\.\d+)?|\b\d+(?:\.\d+)?\s*(?:dollars?|USD)\b/gi,
    );
    if (!prices || [...unresolved].some((s) => s.includes(line))) return false;
    // Suppress a reminder only when the owner's own sentence was cited.
    // Multi-price sentences can describe several options and stay in review.
    const lower = line.toLowerCase();
    return (
      prices.length !== 1 ||
      !groups.some(
        (group) =>
          group.sources.some(
            (s) => !s.url && s.quote.toLowerCase().includes(lower),
          ) &&
          group.value.some(
            (r) =>
              lower.includes(r.name.toLowerCase()) &&
              r.price === Number(prices[0].match(/\d+(?:\.\d+)?/)[0]),
          ),
      )
    );
  });
}

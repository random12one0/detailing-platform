import { useRef, useState } from "react";
import { fields } from "../../../supabase/functions/_shared/setupQuestions.js";
import {
  sourceFields,
} from "../../../supabase/functions/_shared/ownerSuggestionFields.js";
import { t } from "../lib/appI18n.js";

function Pick({ checked, onChange, children, disabled = false }) {
  return (
    <label className="draft-pick">
      <input
        type="checkbox"
        checked={checked}
        disabled={disabled}
        onChange={onChange}
      />
      <span>{children}</span>
    </label>
  );
}
function toggle(set, key) {
  set((previous) => ({ ...previous, [key]: !previous[key] }));
}

export default function Suggestions({
  answers: shopAnswers,
  sampleNote,
  locked,
  call,
  apply,
  display,
}) {
  const answers = sampleNote ? { menu_notes: sampleNote } : shopAnswers;
  const [selected, setSelected] = useState({}),
    [result, setResult] = useState(null),
    [wanted, setWanted] = useState({}),
    [busy, setBusy] = useState(false),
    [message, setMessage] = useState("");
  const running = useRef(false);
  const notes = sourceFields.filter(
    (k) => typeof answers[k] === "string" && answers[k].trim(),
  );
  const inputs = Object.fromEntries(
    notes.filter((k) => selected[k]).map((k) => [k, answers[k]]),
  );
  async function act(fn) {
    if (running.current) return;
    running.current = true;
    setBusy(true);
    setMessage("");
    try {
      await fn();
    } catch (error) {
      const reasons = {
        contact_data:
          "Remove email addresses, phone numbers, and customer lists from the selected notes.",
        rate_limited:
          "The request limit was reached. You can still fill out the form manually.",
        changed: "This draft changed in another tab. Reopen it before saving.",
      };
      setMessage(
        reasons[error.message] ||
          "Could not complete this step. Review your answers or continue manually.",
      );
    } finally {
      running.current = false;
      setBusy(false);
    }
  }
  return (
    <section className="sq-summary draft-suggestions">
      <h2>{t("Setup suggestions")}</h2>
      <p>
        {t(
          "Gemini will receive only the notes you check below. Leave out customer information.",
        )}
      </p>
      {sampleNote && <p>{t("Sample check. Only the fictional note below can be sent.")}</p>}
      <p>{t("Google may use notes sent on its free tier to improve its products.")}</p>
      <a href="https://ai.google.dev/gemini-api/terms" target="_blank" rel="noreferrer">{t("How Google uses these notes")}</a>
      {notes.map((k) => (
        <Pick
          key={k}
          disabled={busy}
          checked={!!selected[k]}
          onChange={() => { toggle(setSelected, k); setResult(null); setWanted({}); setMessage(""); }}
        >
          <strong>{t(fields[k].label)}</strong>
          <small>{answers[k]}</small>
        </Pick>
      ))}
      <button
        type="button"
        className="btn"
        disabled={busy || !Object.keys(inputs).length}
        onClick={() =>
          act(async () => {
            setResult(null);
            const next = await call("suggest", {
                confirmed: true,
                requestId: crypto.randomUUID(),
                answers: inputs,
                language: document.documentElement.lang,
            });
            setResult(next);
            setWanted({});
          })
        }
      >
        {t("Send selected notes to Gemini")}
      </button>
      {result && (
        <section aria-label={t("Suggested settings")}>
          <h3>{t("Suggested settings")}</h3>
          {Object.entries(result.suggestions).map(([k, row]) => (
            <div key={k}>
              <Pick
                checked={!sampleNote && !!wanted[k] && !locked(k)}
                disabled={!!sampleNote || locked(k)}
                onChange={() => toggle(setWanted, k)}
              >
                <strong>{t(fields[k].label)}</strong>
                <small>{display(fields[k], row.value)}</small>
                {locked(k) && (
                  <small>
                    {t("Keeping your answer.")}{" "}
                    {answers[k] != null &&
                      answers[k] !== "" &&
                      display(fields[k], answers[k])}
                  </small>
                )}
              </Pick>
              {row.sources.map((s, i) => (
                <blockquote key={i}>
                  {s.quote}
                  <cite>{s.url || t(sampleNote ? "Sample note" : "Your answer")}</cite>
                </blockquote>
              ))}
            </div>
          ))}
          {!Object.keys(result.suggestions).length && (
            <p>{t("No supported settings were found.")}</p>
          )}
          {!!result.menuReview?.length && (
            <div>
              <strong>{t("Check these menu items in Catalog")}</strong>
              {result.menuReview.map((line) => (
                <blockquote key={line}>{line}</blockquote>
              ))}
            </div>
          )}
          {result.unresolved && (
            <p>
              <strong>{t("Needs clarification")}</strong>
              <small>{result.unresolved}</small>
            </p>
          )}
          <button
            type="button"
            className="btn"
            disabled={
              busy || !!sampleNote || !Object.keys(wanted).some((k) => wanted[k] && !locked(k))
            }
            onClick={() =>
              act(async () => {
                const picked = Object.fromEntries(
                  Object.entries(result.suggestions)
                    .filter(([k]) => wanted[k] && !locked(k))
                    .map(([k, r]) => [k, r.value]),
                );
                await apply(picked);
                setWanted({});
                setMessage(
                  "Selected answers added. Save your draft to keep them.",
                );
              })
            }
          >
            {t("Use selected answers")}
          </button>
        </section>
      )}
      {busy && <p role="status">{t("Working…")}</p>}
      {message && <p role="status">{t(message)}</p>}
    </section>
  );
}

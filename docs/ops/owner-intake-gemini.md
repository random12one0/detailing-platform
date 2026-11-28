# Gemini suggestions in the owner's intake

Open `/app` as the admitted shop owner, then choose **Review setup**. In **Setup suggestions**, the owner sees the full text of each eligible note. Nothing is checked initially. **Send selected notes to Gemini** submits just those notes. The response shows proposed values and their sources. **Use selected answers** changes the working form. **Save draft on this device** keeps those changes. Existing answers and deliberate edits take priority. The website draft can reuse saved fields through its existing editor.

The browser uses its normal signed-in session. `owner-intake-suggestions` verifies the JWT, membership, exact owner and shop, original site origin and absence of a support-preview session. It reads the existing Back Office provider and preferred model at the approved configuration revision. The sealed key is opened only inside the backend for this request. There is one provider request, with grounding disabled. Customer imports, website fetching and dashboard or booking writes are outside the endpoint. The consent notice links to Google's terms. Free text can contain identifying information that automated checks cannot detect. Select business notes only.

## Local proof

From this checkout, use the locked app dependencies, Chrome, Docker Desktop in Linux-container mode and the cached images identified in `scripts/verify-reviewed-owner-intake.mjs`. Set `GEMINI_FIXTURE_SDK` to the cached Supabase JS 2.58.0 UMD file. The runner verifies its SHA-256. Use a fresh shell with the following fictional build settings.

```powershell
$env:VITE_SUPABASE_URL = 'https://stand-in.supabase.invalid'
$env:VITE_SUPABASE_ANON_KEY = 'fictional-public-key'
npm run build --prefix app
node scripts/verify-reviewed-owner-intake.mjs
node --test tests/owner-intake-upload.test.mjs tests/integrated-owner-draft.test.mjs
```

The browser uses the built app. Its requests are intercepted and routed to a disposable internal network. Login, owner membership, Edge, PostgREST, rate limits, sealed configuration and audit claims run locally. Provisioning the fixture and reading its dashboard identity use fictional rows. A stub checks the exact Gemini request and returns two proposals. The sample, normal review and provider-error states are exercised separately. The upload test compiles the exact multipart artifact with its network transport replaced. Neither test uses a real provider.

## Coordinated release

1. Recheck main and the Netlify release, previously `5f3b01173cc79740f86cc026eee5dc13ea66f311`. Verify the target is `kguqylyzgyzfktkfnhjb`, the pinned owner and shop remain admitted, the sealed Gemini selection is current, and the existing audit primary key and rate-limit function are available. Check only configuration metadata. Confirm Google project identity, plan eligibility and data use before any provider execution.
2. Keep `OWNER_INTAKE_NOTES_MODE`, `OWNER_INTAKE_NOTES_REVISION`, `OWNER_INTAKE_SAMPLE_WINDOW` and the separate `BACK_OFFICE_INTAKE_CHECK_WINDOW` absent. With approval, deploy only `node scripts/deploy-functions.mjs owner-intake-suggestions`. Server JWT verification stays on. Run `node scripts/deployed-inventory.mjs --only=owner-intake-suggestions` and normal release checks. No SQL migration, role grant, platform-admin update or owner-draft deployment is needed for the feature. Respect any release-inventory failure and review drift before a merge.
3. Release the reviewed intake frontend through the regular product PR after checks. Manual setup works with the optional function absent or disarmed. A Netlify preview or localhost can exercise the fictional build, but its browser origin is ineligible for the hosted owner endpoint. Keep the existing origin check.
4. For a single approved **fictional** run, set the approved revision and a new sample window on the server, then set mode to `sample` last. The window JSON contains `id` (fresh UUIDv4), `opensAt` (current UTC epoch milliseconds), `actor` (admitted owner ID), `project` (exact https Supabase project URL), and `revision` (integer matching the saved configuration). The sample checks the current saved model is exactly `gemini-3.5-flash-lite`. Only its fixed menu note, “We serve Mesa. Our tagline is Care by hand.”, can pass the server check. It requires both existing shop ownership and platform admin membership. Its five-minute lifetime, single database claim and 2,200 output-token limit are enforced server-side. Results are read-only. The sample can be selected without editing the owner's answers. Use **Send selected notes to Gemini** once. A timeout or error can consume the attempt.
5. Disarm mode immediately, then remove the sample window and revision. Reopen Review setup. Verify suggestion access is denied and manual answers remain available. Retain the one `owner_intake_sample_attempt` audit row. Report the actual provider verdict separately from the fictional transport proof.
6. Ordinary selected-note review is a separate activation. Only after review and approval of actual business-note processing, set the reviewed revision and set mode to `review`. No sample or diagnostic window may be set. A change to the Back Office revision closes the gate. A request ID is admitted once per rate window. The owner can make at most 12 review attempts per rate window of one day.
7. To roll back, disarm first and verify refusal for a fresh request. An already dispatched call may finish. Restore the prior frontend through the normal release mechanism and remove only the optional function if needed. Keep the saved Back Office connection, audit rows and browser drafts. Do not switch booking traffic.

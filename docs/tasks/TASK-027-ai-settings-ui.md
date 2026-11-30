# TASK-027 — AI settings and usage UI
Depends on: TASK-026 (`/api/v1/ai/*`), TASK-022 (Settings dialog)
Read first: ADR-014, ADR-059, ADR-060, `docs/technical/ai.md` §User-facing copy

## Goal
A section "AI pomočnik" / "AI assistant" in the Settings dialog (below Notifications). AI is off by default. The UI only
stores the user's choice; no AI feature yet (TASK-028).

## Scope
- Switch "Vklopi AI pomočnika" with neutral copy (ADR-060): "AI pomočnik obdela sporočila, ki jih izberete, npr. za povzetek
  ali osnutek odgovora." + link "Politika zasebnosti" (`NEXT_PUBLIC_DT_PRIVACY_URL`, default `/privacy`: the page is the
  Owner's). Mail is never said to go to a named provider.
- Turning on: if exactly one mode works now (managed allowed + available, or a stored key) it is selected with one PUT; if
  none or both, the screen asks / explains what is missing ("Vnesite svoj API ključ…", "Izberite način…").
- Modes, only when they apply: "Paket DT Mail" (needs `managedAllowed && managedAvailable`; progress bar + "Porabljeno 12 %
  mesečne kvote" + tokens + reset date; no provider name anywhere) and "Lasten ključ" (field "Anthropic API ključ", the only
  place the provider is named; stored key shown as `key.label` "Anthropic ••••1234" with Preizkusi / Zamenjaj / Odstrani;
  an organisation's key is shown but cannot be replaced or removed here).
- Save = one `PUT /ai/settings {apiKey, mode:"byok"}`; invalid key → "Ključ ni veljaven…", valid → "Ključ je veljaven" status.
  Preizkusi = `POST /ai/test {}` (stored key, no tokens). Odstrani = `{removeKey:true}`.
- Errors (sl + en): `ai_key_invalid`, `ai_quota_exceeded`, `ai_provider_error`, 429 `rate_limited`, 503 `unavailable`,
  `mode` issues `no_key` / `managed_not_allowed`, anything else generic (`app/_lib/ai-settings.ts`).
- Shared `Switch` (exported from `NotificationsSection`), `Tooltip` (usage bar, Preizkusi), `SettingsSection`.

## Security
- The key lives in the password input (`autocomplete=off`, never prefilled) until the request is sent. It is passed to
  `api.updateAiSettings` directly, **not** through `useMutation` (the mutation cache would keep it), and cleared from state
  after a successful save, Cancel, or closing the dialog (the section unmounts). A failed save keeps it in the field so it can
  be sent again.
- Not in a URL, localStorage/sessionStorage, logs, the DOM or any response; the network shows it only in the PUT body.

## Out of scope
AI features (TASK-028), tenant-level settings, billing, the privacy page itself.

## Tests
- Unit `app/_lib/ai-settings.test.ts` (modes, usage %, missing text, error mapping).
- e2e `ai-settings.spec.ts` (desktop + phone, mocked api): off by default and no provider name; invalid then valid key; key
  absent from localStorage, sessionStorage, DOM, inputs and URL after save, present only in one PUT body with CSRF; test,
  replace (bad then good), remove; stored key re-enables with one PUT; rate-limit and provider errors; managed with usage bar
  (12 %, width checked), own key still choosable; English copy and phone layout (no sideways scroll, touch targets).
- Screenshots `docs/tasks/TASK-027/` (light/dark, desktop/phone: off, managed, key field, saved).

## Acceptance
Off by default; a user can enable the managed plan (when allowed) or an own key, see usage, replace/remove the key, and every
failure has a clear message in both locales. No migration, no ADR.

## Design review
One independent review round (separate reviewer on the screenshots): FAIL on dark-mode contrast of the unselected radio and
the quota track, the quota block not separated from the radios, and a duplicate hint under the key field. Fixed (outlined
radios, bordered track, divider above the usage block, one hint). Not changed: the reviewer's 41 px touch-target estimate
(buttons are `min-h-11` = 44 px on phone; the e2e measures every section button) and the gap/tint remarks, which are the
shared Switch and section styles of Notifications.

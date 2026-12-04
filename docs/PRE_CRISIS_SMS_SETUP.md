# Grid Sentinel AI — pre-crisis alerts

## Operating mode and model limits

- Genuine risk checks run automatically every 15 minutes only while an authorized operator keeps the Pre-crisis Alerts page open and only when `PRECRISIS_EMAIL_ENABLED=true` with a valid server email configuration. The first check runs after operator authorization. No cron, scheduler, or background monitor is configured; the existing manual check remains available.
- Each check evaluates the next **24 hours** and uses a **20%** projected shortfall-risk threshold.
- The estimate combines Open-Meteo hourly forecast hazards with a seeded Monte Carlo baseline. It is a heuristic, not a calibrated operational probability.
- Open-Meteo requests for state capitals run on the server in batches of up to seven locations and are cached in the server process for 15 minutes. When an upstream request fails or is rate-limited, observations up to 6 hours old may be used and are marked stale in the UI. A 429 response is not retried automatically; its `Retry-After` value is respected as a server-side cooldown.
- Forecast threshold state and a newly crossed alert/email outbox row are saved atomically by the reviewed `202610240001_pre_crisis_email_monitor.sql` RPC functions. That migration is not applied by this change. Until an owner applies and verifies it, this new alert-monitor path fails closed and cannot persist or send.
- SMS transport is separated behind a server-side provider interface. Real SMS is submitted only for a newly persisted threshold-crossing event and only when `PRECRISIS_SMS_SEND_ENABLED=true` plus all Fast2SMS configuration is valid. Real sending is disabled by default.
- Optional local simulation is selected with `PRECRISIS_SMS_MODE=simulate`. It returns a visibly simulated acceptance for a newly persisted alert without calling `fetch`, contacting a provider, or writing a provider outcome to alert history. This setting takes precedence over the real-send opt-in.
- A duplicate event is never submitted again automatically. Provider acceptance is not handset delivery; outcome-unknown requests are not retried automatically.

## Supabase alert-history setup

Alert history, schema verification, and forecast checks require an authenticated, explicitly authorized operator. Other demo routes remain public. If Supabase or operator authorization is not configured, the page reports the issue and does not call privileged operations.

### 1. Configure Supabase Auth and operator access

In Supabase **Authentication → Providers → Email**, enable email/password sign-in and disable public sign-ups. Create or invite each operator account through the Supabase dashboard. Copy each authorized user's immutable Auth user UUID; authorization is based on a server-side Supabase Auth `getUser` verification followed by an exact match against the server allowlist. Browser-supplied email, role, and authorization flags are not used.

Configure these variables:

- `VITE_SUPABASE_URL` — Supabase project URL, exposed to the browser for the official Supabase Auth client.
- `VITE_SUPABASE_ANON_KEY` — publishable/anon key for browser sign-in. This key is not a service-role credential.
- `SUPABASE_URL` — same project URL for server-side requests.
- `SUPABASE_ANON_KEY` — anon key used by the server to verify the access token with Supabase Auth.
- `SUPABASE_SERVICE_ROLE_KEY` — server-only key for the alert-table REST API; never prefix it with `VITE_`.
- `PRECRISIS_OPERATOR_USER_IDS` — comma-separated allowlist of operator Auth UUIDs, configured only in the server environment.

The browser SDK persists the Supabase Auth session in browser storage and sends its access token in the body of protected TanStack server-function requests. The server verifies each token with Supabase Auth and checks the returned user ID against `PRECRISIS_OPERATOR_USER_IDS` on every operation. This app-level allowlist does not depend on user-editable `user_metadata`.

Use HTTPS for all non-loopback access. The page disables sign-in on insecure non-loopback origins because its session token is passed to the app server. HTTP is permitted only on localhost/loopback for local development.

For local PowerShell development:

```powershell
$env:VITE_SUPABASE_URL = "https://<project-ref>.supabase.co"
$env:VITE_SUPABASE_ANON_KEY = "<your-publishable-or-anon-key>"
$env:SUPABASE_URL = "https://<project-ref>.supabase.co"
$env:SUPABASE_ANON_KEY = "<your-publishable-or-anon-key>"
$env:SUPABASE_SERVICE_ROLE_KEY = "<your-server-only-service-role-key>"
$env:PRECRISIS_OPERATOR_USER_IDS = "<operator-auth-user-uuid>"
npm run dev
```

Set browser-prefixed variables in the build/dev environment and server-only variables in the server process. Never commit actual keys or paste them into chat. `VITE_*` values are public; only the anon key belongs there.

### 2. Configure server-only database access

Create a Supabase project and copy its project URL and **service-role** key from the Supabase project settings. The service-role key is used only by server-side alert-store code:

- `SUPABASE_URL` — project URL, for example `https://<project-ref>.supabase.co`
- `SUPABASE_SERVICE_ROLE_KEY` — the server-only service-role key

### 3. Apply the database migration

Run [`supabase/migrations/202610190001_pre_crisis_alerts.sql`](../supabase/migrations/202610190001_pre_crisis_alerts.sql) and then [`supabase/migrations/202610200001_pre_crisis_sms_status.sql`](../supabase/migrations/202610200001_pre_crisis_sms_status.sql) in order through the Supabase SQL editor or migration workflow. The first creates `public.pre_crisis_alerts`; the additive second migration enables accepted/failed/unknown SMS outcomes and adds update/error metadata. The app verifies these SMS columns read-only before reporting the SMS feature as configured.

The application uses the Supabase REST API table endpoint:

```text
/rest/v1/pre_crisis_alerts
```

The service-role key is used only by server-side request code. RLS is enabled by the migration; never expose the service-role key or access this table directly from the browser.

### 4. Verify configuration and schema safely

Sign in as an authorized operator, then open **Pre-crisis Alerts → Alert history → Verify Supabase (read only)**. This makes a read for at most one `id` from `public.pre_crisis_alerts`; it does not insert, update, or delete records. A successful result verifies the configured REST endpoint and that the table is readable. An empty table is valid.

The history list also performs a read. A signed-in account that is not on the server allowlist is denied. Configuration errors identify missing variable names without printing their values. A missing table points to the migration; authentication errors ask you to verify the server key and project URL. No live Supabase verification is implied until this check succeeds against your own configured project.

## Manual workflow

1. Sign in using an invited Supabase operator account and confirm its UUID is in the server allowlist.
2. Open Pre-crisis Alerts and review the 20% threshold and 24-hour horizon.
3. Select **Run early-warning check**.
4. Review the estimate, model notice, weather-data timestamp, and whether cached weather is marked stale.
5. If Supabase and the email-monitor migration are configured, a server-computed risk estimate `>= 20%` creates one incident when the durable state was previously below threshold (or has no prior observation). Repeated above-threshold polls reuse that incident. A successfully stored below-threshold observation resets the episode; a later crossing may create a new incident.
6. If SMS is enabled and fully configured on the server, only a newly inserted event submits one provider request. The page reports disabled, unconfigured, accepted, failed, or unknown status. An accepted request is not confirmed delivery.

## Development email presentation demo

The development-only **Run Pre-Crisis Email Demo** action is separate from the genuine forecast check. It requires the same signed-in server-authorized operator, persists one `DEMO`-marked event through the existing idempotent alert store, then invokes the selected server-side email provider. The deterministic scenario uses synthetic storm parameters and the existing risk calculation; the numbers are scenario inputs, not measurements or live weather. A unique demo event key permits one send per UTC day. Failed and unknown provider results are not automatically retried. The UI and email distinguish provider acceptance from confirmed inbox delivery. There is no canonical public dashboard URL configured, so the message does not invent a link.

For a local presentation using Gmail SMTP, configure the provider in the server process before starting Vite. Keep automatic notifications disabled:

```powershell
$env:PRECRISIS_EMAIL_PROVIDER = "gmail"
$env:PRECRISIS_EMAIL_ENABLED = "false"
$env:GMAIL_SMTP_USER = "<your-sender@gmail.com>"
$secureAppPassword = Read-Host "Gmail app password" -AsSecureString
$env:GMAIL_SMTP_APP_PASSWORD = [System.Net.NetworkCredential]::new("", $secureAppPassword).Password
$secureAppPassword = $null
$env:PRECRISIS_EMAIL_FROM = "<same-sender@gmail.com>"
$env:PRECRISIS_EMAIL_TO = "<your-recipient@example.com>"
npm run dev
```

Use the existing Supabase browser/server configuration and authorized operator allowlist described above. Sign in, open **Pre-crisis Alerts**, then select **Run Pre-Crisis Email Demo** once. A provider `accepted` result means SMTP/API acceptance only; check the configured inbox and its spam folder on the phone to verify receipt. No email is sent by the app merely by loading this page when automatic email is disabled. The development-only action deliberately sends through the configured provider when clicked, even though automatic alerts remain disabled.

Provider selection is explicit: set `PRECRISIS_EMAIL_PROVIDER` to `gmail` or `resend`. Resend is implemented as a server-side HTTP API for automatic alerts and the explicit demo path, with an idempotency key per event. Resend account/domain verification and sender eligibility are still provider-side requirements; the project has no configured sending domain, and no arbitrary-recipient delivery is claimed. Gmail SMTP uses Nodemailer on a Node-compatible local development server. Do not use Gmail SMTP on the Cloudflare Workers preset. Neither provider's live delivery is verified by the automated tests.

### Automatic presentation demonstration

Automatic real email remains opt-in: only `PRECRISIS_EMAIL_ENABLED=true` plus a valid server-selected provider and configured fixed recipient permits real submissions. Authenticated operators must keep the Pre-crisis Alerts page open; it evaluates immediately and then every 15 minutes. This is not an always-on background worker or scheduler. It uses the server-computed 24-hour forecast result, not sliders or client metrics. The risk estimate is heuristic and not a calibrated operational probability.

The crossing rule is inclusive (`risk >= 20%`). The first observed high result after the state is empty/below counts as a crossing. Repeated high polls do not create new alerts. A persisted below-threshold check resets the episode, allowing a later crossing to alert again. The monitor state and alert/outbox insert are serialized in PostgreSQL; provider sends use a row-locked claim. Definite provider rejection may be retried up to three attempts with at least five minutes between attempts. Unknown outcomes (including sender-process lease expiry) are terminal for automatic retry. This reduces duplicates but cannot guarantee exactly-once delivery across a provider and database; an accepted provider request is not proof of inbox delivery.

To exercise the real forecast-to-alert orchestration without sending email, set server-only `PRECRISIS_EMAIL_MODE=simulate` and keep `PRECRISIS_EMAIL_ENABLED=false`. The transport simulator makes no network call, while risk evaluation still retrieves/caches Open-Meteo forecast inputs on the server. Only a forecast result meeting the same threshold creates an alert. The simulation indicator is returned as a boolean to the authorized UI; secrets and provider settings remain server-side. Unset simulation mode after the demonstration.

The new migration uses the existing server-side Supabase REST/RPC path and the existing `SUPABASE_SERVICE_ROLE_KEY`. The service-role key bypasses RLS; the migration additionally revokes direct access to the new state/outbox tables and exposes only narrow functions to the standard Supabase `service_role`. Verify the role, function owner, function grants, exposed schemas, and API reachability with the database owner before applying it. The migration has not been run or tested against a database here.

## Local and LAN access

- The development Vite configuration supplied by the installed project wrapper listens on a network host (`::`) on its configured default port; Vite's CLI `--host` and `--port` options can be used to select a specific LAN test port.
- The production `start` script sets `NITRO_HOST=0.0.0.0`. Nitro's Node preset reads `NITRO_PORT`, then `PORT`, and defaults to 3000.
- Browser calls to TanStack server functions use the current page origin. No separate localhost API base URL is configured. Supabase Auth and weather data are direct/server-side integrations, not the app server's API base URL.
- Password sign-in persists a Supabase browser session and verifies it server-side on each protected operation. `detectSessionInUrl` is off; the app uses email/password sign-in and no OAuth/redirect callback route. HTTP is allowed only on loopback; LAN sign-in is intentionally disabled unless the LAN site is served over HTTPS in a secure browser context. Do not relax this check.
- Configure any exact HTTPS LAN origin needed by Supabase Auth redirect flows in the Supabase dashboard's Authentication URL configuration. The current password-only path does not set a browser-provided redirect URL. Supabase project/CORS behavior and dashboard allowlists still require owner verification.
- The Python verification backend intentionally binds only to loopback and its CORS allowlist accepts loopback origins only. The Polar Station page uses it only in loopback development and falls back to its local simulation elsewhere. Do not expose that backend to the LAN; it is not needed for the main site's same-origin server functions.
- Windows Defender Firewall may need a narrow inbound allow rule for the chosen Node/Vite port on the private network profile. Do not open all ports or expose the loopback-only Python service.

## Fast2SMS DLT configuration

Fast2SMS was selected over the existing MSG91 adapter because its official [DLT SMS API reference](https://docs.fast2sms.com/reference/dlt-sms-single) documents a POST request, request fields, and response `return`/`request_id` values. The existing MSG91 adapter used a Flow API payload whose current dedicated API contract could not be verified from the currently published MSG91 API page. MSG91's official setup material confirms that India requires DLT entity registration, approved header, and approved template mapping.

### Local provider simulation

To exercise the alert notification branch without a provider account, real SMS credits, or a network request, set this server-only variable before starting the app:

```powershell
$env:PRECRISIS_SMS_MODE = "simulate"
$env:PRECRISIS_SMS_SEND_ENABLED = "false"
npm run dev
```

The page identifies this as local simulation. A simulated result is not stored as provider acceptance or delivery in alert history. Unset `PRECRISIS_SMS_MODE` when done; real delivery still requires the explicit `PRECRISIS_SMS_SEND_ENABLED=true` gate and all approved provider configuration. The simulator does not require API credentials.

Fast2SMS sends only through the documented DLT route; the app does not use its generic Quick SMS route. The server requires:

- `PRECRISIS_SMS_MODE` — optional transport mode, either `simulate` or `fast2sms`. `simulate` always prevents real sending; unknown values fail closed. If unset, the existing Fast2SMS path requires the explicit send-enable flag below.
- `PRECRISIS_SMS_SEND_ENABLED` — explicit server-side opt-in; unset or anything other than `true` disables sending.
- `FAST2SMS_API_KEY` — Fast2SMS API Authorization key; server-only.
- `FAST2SMS_SENDER_ID` — approved DLT sender/header (3–6 uppercase letters).
- `FAST2SMS_DLT_TEMPLATE_ID` — numeric approved DLT content-template ID.
- `PRECRISIS_SMS_RECIPIENTS` — comma-separated, server-owned Indian mobile numbers (10-digit or `+91` format). Recipients are not accepted from the browser.

Example local server configuration (leave sending disabled; placeholders are not credentials):

```powershell
$env:PRECRISIS_SMS_SEND_ENABLED = "false"
$env:FAST2SMS_API_KEY = "<Fast2SMS-server-key>"
$env:FAST2SMS_SENDER_ID = "<approved-header>"
$env:FAST2SMS_DLT_TEMPLATE_ID = "<approved-numeric-template-id>"
$env:PRECRISIS_SMS_RECIPIENTS = "<approved-test-handset-number>"
```

Do not use `VITE_` prefixes for any of these values. The server reports missing variable names only; it never returns or logs their values.

Before configuring these values, the account owner must:

1. Confirm Fast2SMS account eligibility and complete applicable Indian Principal Entity/telemarketer DLT registration.
2. Register and obtain approval for the sender/header and the exact message content with three template variables, in this order: state, risk estimate, and horizon hours.
   A candidate template to submit for provider/DLT review is: `Grid Sentinel advisory: heuristic shortfall-risk estimate for {#var#} is {#var#}% over {#var#}h. Not a validated probability. Verify with operator telemetry.` Use only the exact content approved for the account; do not assume this candidate is approved.
3. Add/map the approved DLT entity, header and content-template ID in Fast2SMS. Its official [DLT SMS API](https://docs.fast2sms.com/reference/dlt-sms-single) requires `sender_id`, numeric `message` template ID, `variables_values` separated by `|`, `route: "dlt"`, and `numbers`, with the API key in the `Authorization` header.
4. Keep the approved template wording and variable placeholders aligned exactly with the DLT record and provider dashboard. Do not treat modelled risk as a validated probability in approved content.
5. Configure the recipient allowlist on the server only. Never place provider credentials in source control, `VITE_*` variables, browser code, or logs.
6. Confirm with Fast2SMS which DLT message category/consent basis applies to these operator alerts, and ensure every configured recipient is authorized to receive them.

Fast2SMS documents `{ "return": true, "request_id": "…" }` as a successful API response. The app records this as **accepted by provider**, never as delivered. Fast2SMS documents delivery reports separately through its [DLR API](https://docs.fast2sms.com/reference/fetch-delivery-reports); that endpoint/webhook is not integrated, so delivery confirmation is not available in this app. Provider/network timeouts and ambiguous 5xx responses are stored as unknown and are not retried to avoid duplicate messages.

For safe local validation, keep `PRECRISIS_SMS_SEND_ENABLED` unset and use mocked tests only. No real message has been sent. A future live verification requires account-owner approval to enable paid messaging and send to an explicitly approved test handset, plus approved DLT configuration and a review of provider delivery logs. Do not enable sending just to check configuration.

## Validation limitations

The current grid model does not include live SCADA/PMU telemetry or a production-grade power-flow solver. Treat results as research/demo estimates, not as sole inputs to dispatch or emergency decisions.

## Provider documentation checked

- Fast2SMS [Authorization](https://docs.fast2sms.com/reference/authorization) and [DLT SMS (Single)](https://docs.fast2sms.com/reference/dlt-sms-single): API key header, DLT POST payload, sender/template requirements, and accepted-request response shape.
- Fast2SMS [delivery-report API](https://docs.fast2sms.com/reference/fetch-delivery-reports): delivery reports are a separate request keyed by provider request ID; not integrated here.
- MSG91 [SMS setup](https://msg91.com/help/text-sms/step-by-step-process-to-configure-sms), [DLT setup](https://msg91.com/help/dlt-registration-in-india/step-by-step-guide-to-implement-dlt-in-sms), and [template configuration](https://msg91.com/help/template/how-to-create-flow-id-to-send-sms-via-api): confirms DLT entity/header/template setup, but the current MSG91 API reference page did not expose a verifiable request/response schema during this implementation.
- **Verified from Textbelt's official documentation:** India appears in its [supported-country list](https://docs.textbelt.com/supported-countries.md), and its [FAQ](https://docs.textbelt.com/faq/sending-and-receiving-messages.md) names India among destinations in common use and recommends E.164 formatting for international numbers. The [API documentation](https://docs.textbelt.com/) and [homepage](https://www.textbelt.com/) describe one free message per day with the shared `textbelt` key; this is a shared daily allowance, not a project-specific entitlement or a usable production volume guarantee. The [purchase page](https://textbelt.com/purchase/) describes paid SMS quota.
- **Unknown and not verified:** Textbelt does not document India-specific availability of that free daily message, a delivery/reliability commitment for Indian carriers, or whether its routing meets India's applicable DLT requirements for this project's alerts. Textbelt's [compliance guidance](https://docs.textbelt.com/compliance.md) covers sender identification and opt-out behavior, but does not establish that it fulfills Indian registration, header, content-template, or consent obligations. TRAI's [sender guidance](https://trai.gov.in/advice-to-senders) lists Principal Entity registration, header assignment, content-template registration, and applicable consent steps for bulk communications; the legal classification and exact obligations for these operator alerts require confirmation with the relevant access provider/legal owner. Therefore Textbelt does not meet the project's verified no-cost/compliance/delivery criteria and is not integrated. No Textbelt API call was made.

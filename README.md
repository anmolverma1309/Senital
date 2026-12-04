# Grid Sentinel AI N1
### A crisis operating-picture prototype with a power-grid preparedness pilot

Grid Sentinel AI N1 explores how a crisis team could bring **weather context, modelled grid-risk estimates, scenario analysis, evidence provenance, and coordinated response actions** into one operator-facing workspace.

The project is designed around a shared operating picture: help people understand what the system is estimating, which inputs support that estimate, what remains uncertain, and which actions may warrant human review. The current implementation uses power-grid preparedness as its pilot domain.

## Project ownership and authority

**Project owner and final decision-maker: Anmol Verma.** Project-level direction, priorities, and approvals are assigned to Anmol Verma. This documents project ownership only; it does not change GitHub repository, application, database, or hosting permissions.

> [!IMPORTANT]
> **Prototype, not an operational grid-control system.** This repository does not receive verified live SCADA/PMU telemetry, issue dispatch commands, provide calibrated blackout probabilities, cryptographically verify evidence with blockchain, or connect to real government-agency systems. Weather data may be provider-derived, while many grid metrics and scenarios are model estimates or synthetic fixtures. Treat every result according to its source label and limitations.

## Contents

- [Project ownership and authority](#project-ownership-and-authority)
- [What it does](#what-it-does)
- [System architecture](#system-architecture)
- [Data and trust boundaries](#data-and-trust-boundaries)
- [Main workflows](#main-workflows)
- [Application routes](#application-routes)
- [Technology stack](#technology-stack)
- [Quick start](#quick-start)
- [Configuration](#configuration)
- [Supabase and persistence setup](#supabase-and-persistence-setup)
- [Testing and quality checks](#testing-and-quality-checks)
- [Deployment notes](#deployment-notes)
- [Known limitations and responsible demo claims](#known-limitations-and-responsible-demo-claims)
- [Repository map](#repository-map)
- [Further reading](#further-reading)

## What it does

The prototype brings together the following capabilities:

| Capability | Purpose | Evidence boundary |
| --- | --- | --- |
| **Command Center** | Provides a geographic overview, weather status, model stress indicators, and entry points to alerts and evidence. | The map may use a labelled synthetic fallback if a weather snapshot is unavailable. |
| **Weather-informed grid model** | Uses server-side Open-Meteo weather inputs with deterministic model logic to estimate demand, generation, reserve and stress indicators. | Weather is not grid telemetry; calculated grid values are not measurements from a system operator. |
| **Digital Twin / N-1 views** | Presents modelled grid context and scenario outputs, with a separate dated Central Electricity Authority (CEA) report fixture panel. | The CEA panel is local fixture data, not a live CEA feed. Automated workbook parsing and NPP retrieval are not implemented. |
| **Crisis Lab** | Lets a presenter explore a guided scenario and compare modelled demand, supply, unmet demand and battery constraints. | This is a simulation, not a real-time forecast or dispatch interface. |
| **Pre-crisis alerts and response actions** | Provides authenticated forecast-risk checks, alert history, and a workflow for response actions when the required services and database schema are configured. | A working UI does not prove that a hosted database, operator permissions, email, or SMS are configured. |
| **Evidence Room** | Displays available provider, model, recommendation and synthetic benchmark records with provenance context. | This is not a durable, tamper-proof evidence ledger and does not implement cryptographic or blockchain verification. |
| **AI-assisted analysis** | Offers deterministic evidence-grounded interpretation and an optional Gemini-backed mode. | Gemini requires server-side configuration; deterministic fallback may be used when AI is unavailable. |
| **Historical / illustrative scenarios** | Includes a Texas 2021 replay and a polar-station scenario. | Historical fields depend on local files; missing optional source fields may be derived. The polar-station scenario is synthetic. |

For a metric-by-metric explanation, evidence labels, coverage gaps and demo guidance, read the [Crisis Operating Picture Audit](docs/CRISIS_OPERATING_PICTURE_AUDIT.md). For a step-by-step presentation, see the [Judge Runbook](docs/JUDGE_RUNBOOK.md).

## System architecture

The architecture below describes the current codebase and its intended data boundaries. It does not imply that every optional external integration is configured in a deployed environment.

```mermaid
flowchart TB
    OP["Operator / Demo Presenter"]
    subgraph UI["React + TypeScript UI"]
        ROUTES["TanStack routes and app shell"]
        DASH["Command Center · Digital Twin · Crisis Lab"]
        EVID["Evidence Room · Control Room"]
        ALERTS["Pre-crisis Alerts · Response Actions"]
    end

    subgraph APP["Application services"]
        WEATHER["Weather service"]
        MODEL["Grid / demand / forecast-risk models"]
        MC["Monte Carlo scenario analysis"]
        OPT["Constrained recommendation / optimizer logic"]
        INTERP["Evidence-grounded interpretation"]
        AUTH["Operator authorization flows"]
        STORE["Alert and response-action stores"]
        EMAIL["Optional email / SMS providers"]
    end

    OPEN["Open-Meteo forecast API"]
    GEMINI["Optional Gemini API"]
    SUPA["Optional Supabase Auth + Postgres"]
    PROVIDERS["Optional Resend / Gmail SMTP / Fast2SMS"]
    PY["Local Python verification backend\nloopback only · port 8010"]

    OP --> ROUTES
    ROUTES --> DASH
    ROUTES --> EVID
    ROUTES --> ALERTS
    DASH --> WEATHER
    WEATHER --> OPEN
    DASH --> MODEL
    MODEL --> MC
    MODEL --> OPT
    EVID --> INTERP
    INTERP -. "when configured" .-> GEMINI
    ALERTS --> AUTH
    AUTH --> SUPA
    ALERTS --> STORE
    STORE --> SUPA
    ALERTS -. "explicitly configured" .-> EMAIL
    EMAIL --> PROVIDERS
    MODEL -. "optional local checks" .-> PY
```

### Architectural layers

1. **Presentation layer** — route-based React screens for situational awareness, simulation, evidence inspection, and operator workflows.
2. **Model and interpretation layer** — deterministic services produce estimates and recommendations from the inputs available to the application. Monte Carlo outputs depend on assumed distributions and should not be read as calibrated real-world outage probabilities.
3. **Integration layer** — Open-Meteo provides weather forecasts; Gemini, Supabase, and notification providers are optional and depend on configuration and access.
4. **Persistence and authorization layer** — Supabase-backed alert history and response actions require valid Auth configuration, the reviewed SQL migrations, operator authorization, and active agency memberships.
5. **Local verification helper** — the Python backend is deliberately restricted to loopback binding. It is not intended to be exposed as a public API.

### Technology choices

- **React + TypeScript** for the UI and service contracts.
- **TanStack Start / TanStack Router + Vite** for routing and development/build workflows.
- **Supabase Auth + Postgres** for optional authentication and persisted operational records.
- **Open-Meteo** for weather forecast inputs.
- **Gemini** as an optional server-side analysis provider, with deterministic fallback behavior.
- **Python** for the separate local verification backend and its unit tests.
- **Mermaid** diagrams in this README to keep architecture documentation version-controlled and reviewable.

## Data and trust boundaries

A crisis operating picture is only useful when people can distinguish measurements from estimates and examples. This project intentionally uses evidence categories rather than treating all displayed values as equally authoritative.

```mermaid
flowchart LR
    A["External provider input\nExample: weather forecast"]
    B["Local source fixture\nExample: dated CEA report panel"]
    C["Historical source files\nExample: Texas replay"]
    D["Synthetic scenario inputs"]
    A --> E["Application services"]
    B --> E
    C --> E
    D --> E
    E --> F["Model outputs and recommendations"]
    F --> G["UI labels, provenance and human review"]
    G --> H["Operator decision support"]
    H -. "no automated dispatch" .-> I["Real-world grid operations"]
    style I stroke-dasharray: 5 5
```

### How to interpret the data

| Category | What it means here | What it does **not** mean |
| --- | --- | --- |
| Provider-derived weather | A forecast requested from Open-Meteo, when the request succeeds. | It is not a grid operator's SCADA/PMU feed or proof of a grid event. |
| Model estimate | A value calculated from deterministic rules, scenario assumptions or the model snapshot. | It is not a verified measurement or guaranteed prediction. |
| Monte Carlo output | A distribution-based estimate produced under the configured assumptions. | It is not a calibrated probability of a blackout unless independently calibrated and validated; this prototype does not claim that calibration. |
| Historical replay | Values read from local benchmark files when present. | It is not a live incident. Some values may be derived when optional source files are absent. |
| Fixture / synthetic data | A bundled example used to explain a workflow or demonstrate a screen. | It is not a current official report, real agency acknowledgement or live observation. |
| AI-generated interpretation | An optional Gemini response or deterministic fallback interpretation. | It is not an independent source of truth; check the evidence references and current provider status. |
| Evidence Room record | A view of records currently available to the UI. | It is not a persistent, cryptographically signed or blockchain-verified audit ledger. |

### Source-to-decision flow

```mermaid
sequenceDiagram
    participant UI as Operator UI
    participant S as Application services
    participant W as Weather provider
    participant M as Grid models
    participant I as Interpretation
    UI->>S: Request current view / scenario
    S->>W: Request forecast (when needed)
    W-->>S: Forecast or unavailable response
    S->>M: Supply available inputs and scenario assumptions
    M-->>S: Model estimates with known limitations
    S->>I: Prepare evidence-grounded explanation
    I-->>S: Explanation or deterministic fallback
    S-->>UI: Values, source context and status
    UI-->>UI: Human reviews evidence and uncertainty
```

The application can fall back to local or synthetic values when a source is unavailable. Check the page's status, timestamp and provenance before describing a result. A missing or empty result must not be presented as evidence that a service or database is healthy.

## Main workflows

### 1. Explore the shared operating picture

1. Open the Command Center.
2. Review weather-provider status, modelled grid context and source labels.
3. Open the Digital Twin to inspect state-level estimates and scenario views.
4. Open the Evidence Room to see what provenance is available for the current view.
5. Explain any synthetic fallback explicitly if a provider snapshot is unavailable.

### 2. Run a guided crisis scenario

1. Open **Crisis Lab** at `/simulation`.
2. Select **Run guided simulated scenario**.
3. Compare modelled demand, supply, unmet demand and battery power limits.
4. Change a control to see the scenario recalculate; use Reset to return to the defaults.
5. Describe the output as a simulation, not a real dispatch recommendation.

### 3. Review pre-crisis alerts and response actions

```mermaid
flowchart TD
    A["Operator signs in"] --> B["Authorization checks"]
    B --> C{"Required config and access available?"}
    C -- No --> D["Show unavailable / denied state"]
    C -- Yes --> E["Evaluate forecast risk"]
    E --> F["Review risk, threshold and provenance"]
    F --> G{"Operator chooses to create or update action"}
    G -- No --> H["Continue monitoring / review"]
    G -- Yes --> I["Persist action when store is configured"]
    I --> J["Review agency membership and action status"]
    J --> K["Human coordination; no automated grid control"]
```

The workflow depends on Supabase Auth, the relevant migrations, an authorized operator, and active agency memberships. Email and SMS sending are separately gated and disabled by default unless explicitly configured. Do not treat a simulated notification, an alert preview, or a UI success state as proof of external delivery.

## Application routes

| Route | Screen | Use |
| --- | --- | --- |
| `/` | Command Center | Geographic context, model stress, weather status, alert/action entry points and source summary. |
| `/digital-twin` | Digital Twin · N-1 | Weather-informed model view, seeded scenario outputs, optimizer views and a dated CEA fixture panel. |
| `/grid-overview` | Grid Overview | Alias to the Digital Twin dashboard. |
| `/simulation` | Crisis Lab | Guided scenario controls and demand/supply/battery comparison. |
| `/pre-crisis-alerts` | Alerts & Actions | Authenticated forecast-risk evaluation, alert history, response actions and configuration status. |
| `/evidence-room` | Evidence Room | Available provenance, provider, model and synthetic benchmark records. |
| `/control-room` | AI Analysis | Evidence-grounded interpretation with optional Gemini assistance and deterministic fallback. |
| `/texas-2021` | Texas 2021 replay | Historical event replay using local benchmark files where available. |
| `/polar-station` | Polar Station | Illustrative remote-station scenario using synthetic inputs. |

Route availability does not imply that all backing providers, databases, or external actions are configured.

## Quick start

### Requirements

- **Node.js `>=22.12.0`**
- npm
- Python 3 only if you want to run the optional verification backend or its tests

### Install and run the UI

PowerShell:

```powershell
npm install
npm run dev
```

Open the local URL printed by Vite. The configured development port is defined by the project configuration; do not assume a hosted deployment is available.

Public demo routes can be explored without signing in. Supabase sign-in and persisted operator workflows will remain unavailable until the required browser/server variables and database setup are configured.

### Build and run the production server locally

```powershell
npm run build
npm run start
```

The configured start script runs the Nitro Node server and binds it to `0.0.0.0` for a hosting environment. The runtime reads the hosting platform's `PORT` (or `NITRO_PORT`) where provided. A successful local build is not evidence that external integrations or hosted infrastructure are ready.

### Optional local Python verification backend

The backend is separate from the web application and is intended for local verification only:

```powershell
npm run backend:server
npm run backend:test
```

The backend defaults to loopback on port `8010` and rejects non-loopback bind addresses and non-loopback CORS origins. **Do not expose this service to a public network.** The current backend has no authentication.

## Configuration

Configure variables in the environment of the process that starts the application. Never commit actual credentials or put server-only secrets in browser code.

> [!CAUTION]
> Variables prefixed with `VITE_` are exposed to client-side code. Only the Supabase project URL and publishable/anon key belong there. Never place `SUPABASE_SERVICE_ROLE_KEY`, SMTP passwords, provider API keys or other privileged secrets in a `VITE_*` variable.

### Supabase Auth and pre-crisis operations

| Variable | Purpose |
| --- | --- |
| `VITE_SUPABASE_URL` | Supabase project URL used by the browser client. |
| `VITE_SUPABASE_ANON_KEY` | Supabase publishable/anon key used by the browser client. |
| `SUPABASE_URL` | Server-side Supabase project URL. |
| `SUPABASE_ANON_KEY` | Server-side anon key where required by the server client. |
| `PRECRISIS_OPERATOR_USER_IDS` | Comma-separated allowlist of Supabase Auth user UUIDs permitted to act as pre-crisis operators. |
| `SUPABASE_SERVICE_ROLE_KEY` | Server-only privileged key used by the alert-history store. It can bypass Row Level Security (RLS); never expose it to the browser. |

### Optional email delivery

| Variable | Purpose |
| --- | --- |
| `PRECRISIS_EMAIL_ENABLED` | Automatic email alerts are disabled unless the value is exactly `true`. |
| `PRECRISIS_EMAIL_TEST_ENABLED` | Enables the manual email-test path; defaults to disabled. |
| `PRECRISIS_EMAIL_PROVIDER` | Provider selection: `gmail` or `resend`. |
| `PRECRISIS_EMAIL_FROM` | Sender address configured on the server. |
| `PRECRISIS_EMAIL_TO` | Server-configured recipient address. |
| `GMAIL_SMTP_USER` | Gmail SMTP account. |
| `GMAIL_SMTP_APP_PASSWORD` | Server-only Gmail app password. |
| `RESEND_API_KEY` | Server-only Resend API key. |

Provider acceptance has not been verified against a real inbox by the existence of these code paths or tests. Obtain explicit owner approval and verify provider configuration before enabling automatic delivery.

### Optional SMS delivery

| Variable | Purpose |
| --- | --- |
| `PRECRISIS_SMS_SEND_ENABLED` | Real sending is disabled unless the value is exactly `true`. |
| `PRECRISIS_SMS_MODE` | Use `simulate` to prevent provider requests. |
| `PRECRISIS_SMS_RECIPIENTS` | Server-configured recipient list. |
| `FAST2SMS_API_KEY` | Server-only Fast2SMS API key. |
| `FAST2SMS_SENDER_ID` | Provider sender ID, where required. |
| `FAST2SMS_DLT_TEMPLATE_ID` | Registered DLT template identifier, where required. |

Automated tests use fake values and do not send real SMS. Confirm provider account permissions, recipient consent, Indian delivery eligibility and applicable DLT requirements with the provider and compliance owner before live use.

### Optional AI and runtime settings

| Variable | Purpose |
| --- | --- |
| `GEMINI_API_KEY` | Server-side key for optional Gemini-backed interpretation. Deterministic fallback is available if the provider is absent or fails. |
| `NITRO_HOST` | Optional server host override. The npm start script sets `0.0.0.0` for hosting. |
| `PORT` | Hosting platform port; the Node server runtime also supports `NITRO_PORT`. |
| `GRID_BACKEND_HOST` | Optional Python backend bind setting; only `127.0.0.1` or `localhost` is allowed. |
| `GRID_BACKEND_ALLOWED_ORIGINS` | Optional comma-separated exact HTTP(S) loopback origins for the Python backend. |

Do not paste real secrets into issue reports, screenshots, public logs or chat. If a real credential has ever been committed, removing it from the latest file is not enough: revoke or rotate it and assess the reachable Git history.

## Supabase and persistence setup

Review [Pre-crisis SMS and alert setup](docs/PRE_CRISIS_SMS_SETUP.md) before configuring the operational workflows.

The repository contains these migration files:

- `202610200001_pre_crisis_sms_status.sql`
- `202610230001_interagency_response_actions.sql`
- `202610240001_pre_crisis_email_monitor.sql`

They are **review artifacts until an administrator applies and verifies them** in the intended Supabase project. Before applying them:

1. Confirm the target Supabase project and environment.
2. Review every schema change, grant, policy, function and privilege implication.
3. Confirm Row Level Security and least-privilege grants for every exposed table.
4. Test allowed and denied access paths with the intended user roles.
5. Configure the operator UUID allowlist and required active agency memberships.
6. Verify alert history and response-action behavior in a non-production environment first.
7. Enable email or SMS only after provider setup and an explicitly approved delivery test.

The presence of migration files in Git does not prove that any hosted database has the schema, grants, policies or memberships. See the [official Supabase Row Level Security guide](https://supabase.com/docs/guides/database/postgres/row-level-security) for the security model and recommended policy testing.

## Testing and quality checks

Run checks from the repository root:

```powershell
# TypeScript service tests (requires a compatible Node version)
node --experimental-transform-types --test src/services/*.test.ts

# Python backend tests
npm run backend:test

# Type check
npx.cmd tsc --noEmit

# Lint application source
npx.cmd eslint src

# Production build
npm run build

# Check local Git diff for whitespace errors
git diff --check
```

A passing test suite verifies only the behaviors exercised by those tests. It does not establish live provider delivery, deployed Supabase policy correctness, real-world model calibration, grid reliability, or successful deployment. The local Python tests require a working Python installation.

## Deployment notes

The Vite/Nitro configuration selects the `node-server` preset. The application can be built with `npm run build` and started with `npm run start`, but **this repository does not currently include a Render Blueprint or a dedicated application health route**. To deploy, create a separate Web Service for this repository and explicitly configure the build/start commands, runtime variables and health-check strategy supported by the chosen platform.

Before describing the system as deployed, independently verify:

- [ ] The intended GitHub repository and branch contain the reviewed commit.
- [ ] The hosting service is created from this repository, not a different project.
- [ ] Build and runtime logs are healthy.
- [ ] Server-side secrets are configured only in the hosting environment.
- [ ] Supabase migrations, grants, RLS policies, operator allowlist and agency memberships are applied and tested.
- [ ] Email/SMS remain disabled unless provider setup and delivery tests have been explicitly approved.
- [ ] The UI clearly distinguishes provider data, model estimates, historical files and synthetic fixtures.
- [ ] No unsupported claim is made about blockchain verification, real agency integrations or autonomous dispatch.

## Known limitations and responsible demo claims

- **No live grid telemetry:** the app does not consume verified SCADA/PMU measurements.
- **No autonomous dispatch:** recommendations are for human review and do not control equipment.
- **No calibrated blackout probability claim:** Monte Carlo results depend on assumptions and are not independently calibrated outage probabilities.
- **No blockchain verification:** the Evidence Room is not a cryptographically verified or immutable evidence ledger.
- **No real government-agency integrations:** agency names are prototype labels, not evidence of connected systems.
- **CEA panel is a fixture:** it is dated local data, not a live official feed; automated workbook parsing and NPP retrieval are not implemented.
- **External delivery is conditional:** email/SMS require explicit configuration, provider setup and approval; automated tests use fake credentials and do not send real messages.
- **Supabase readiness is environment-specific:** migrations and code do not prove that a hosted database has been configured.
- **Historical replay may be partial:** the Texas replay reads local benchmark files where available and can derive some values when optional files are absent.
- **The local Python backend is not production-hardened:** it has no authentication and must remain loopback-only.

For a demo, say **“provider input”** for weather, **“model estimate”** for calculated grid metrics, **“synthetic scenario”** for guided controls and illustrative content, and **“historical replay”** for Texas event playback. Do not describe any of these as a live operational signal unless the source and integration actually establish that.

## Repository map

```text
.
├── backend/                 # Local Python verification backend and tests
├── docs/
│   ├── CRISIS_OPERATING_PICTURE_AUDIT.md
│   ├── JUDGE_RUNBOOK.md
│   └── PRE_CRISIS_SMS_SETUP.md
├── src/
│   ├── components/grid/     # Command-center and domain UI components
│   ├── hooks/               # UI integration hooks
│   ├── lib/                 # Shared helpers and grid data
│   ├── routes/              # TanStack route screens
│   ├── services/            # Models, providers, alert/action flows and tests
│   └── server.ts            # Server entry/integration
├── supabase/
│   └── migrations/          # SQL review artifacts; not proof of applied schema
├── package.json
├── package-lock.json
└── vite.config.ts
```

Some optional data fixtures are local development assets and may not be present in every checkout. Follow the source labels in the UI and audit document when evaluating data coverage.

## Further reading

### Project documentation
- [Project Guide](docs/PROJECT_GUIDE.md) — feature tour, routes, architecture, data boundaries, and local workflows.
- [Crisis Operating Picture Audit](docs/CRISIS_OPERATING_PICTURE_AUDIT.md) — metric glossary, evidence categories, source boundaries and coverage audit.
- [Judge Runbook](docs/JUDGE_RUNBOOK.md) — recommended demonstration sequence and claim checklist.
- [Pre-crisis SMS and alert setup](docs/PRE_CRISIS_SMS_SETUP.md) — Auth, operator allowlist, alert history, response actions and provider setup.

### Official technical references
- [TanStack Start documentation](https://tanstack.com/start/latest/docs/framework/react/overview) — routing, server/client builds and deployment model.
- [Supabase Row Level Security](https://supabase.com/docs/guides/database/postgres/row-level-security) — grants, policies and database access testing.
- [Open-Meteo API documentation](https://open-meteo.com/en/docs) — weather API parameters and response fields.

---

**Project status:** research and demonstration prototype. Use the code, audit document, current environment status and data provenance—not the presence of a screen or integration stub—as evidence for any operational claim.

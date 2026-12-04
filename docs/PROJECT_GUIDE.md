# Grid Sentinel AI N1 — Project Guide

## What this project is

Grid Sentinel AI N1 is a crisis operating-picture prototype focused on power-grid preparedness. It brings weather context, modelled grid estimates, scenario exploration, evidence provenance, and operator response workflows into one web application.

The goal is to help a user explore a shared picture of a possible grid crisis: what the available inputs say, what the model estimates, where uncertainty remains, and which actions may need human review.

> [!IMPORTANT]
> This is a research and demonstration prototype, not an operational grid-control system. It does not ingest verified live SCADA/PMU telemetry, issue dispatch commands, provide calibrated outage probabilities, connect to real government-agency systems, or create a blockchain-backed evidence ledger. Treat weather, model estimates, historical files, and synthetic examples as different evidence types.

## Feature tour

### Command Center — `/`

The landing page provides a geographic overview and a starting point for the other workflows. It brings together:

- Weather-provider status and relevant timestamps.
- Modelled grid stress and supply-demand context.
- Links to alerts, response actions, and supporting evidence.
- Source and trust context to help distinguish inputs from estimates.

The map is geographic context, not a live view of grid topology or asset state. If a weather snapshot is unavailable, the application may show a labelled synthetic fallback.

### Digital Twin and N-1 views — `/digital-twin`

The Digital Twin page presents a weather-informed grid model, state-level geographic context, seeded scenario outputs, optimizer views, and N-1 analysis. `/grid-overview` is an alias for this dashboard.

The page also includes an Odisha generation-report panel based on a dated, manually normalized CEA fixture. The fixture is not a live CEA feed; the original binary workbook is not automatically parsed and NPP data is not fetched by the application.

### Crisis Lab — `/simulation`

Crisis Lab lets a presenter change scenario controls and inspect how the modelled balance changes. It includes a guided scenario, demand and supply estimates, unmet demand, battery response constraints, and resettable controls.

The main balance uses a one-hour interval. Battery response is constrained by an assumed four-hour discharge duration and available modelled energy. These are scenario calculations, not a power-flow simulation, real asset ratings, or dispatch instructions. Some additional stress and response-mix figures are illustrative heuristics.

### Pre-crisis Alerts and response actions — `/pre-crisis-alerts`

This workflow provides an authenticated operator view for forecast-risk checks, alert history, and response actions. The risk evaluation looks at the next 24 hours and uses a 20% projected shortfall-risk threshold. The estimate combines weather forecast inputs with a seeded model baseline; it is not a calibrated operational probability.

Persistence and operator actions depend on a configured Supabase project, reviewed and applied database migrations, an authorized operator, and any required agency memberships. A visible screen or successful UI interaction does not by itself prove that hosted persistence is configured.

Optional email and SMS integrations are separately gated. Automatic email monitoring runs only while an authorized operator keeps the page open, with the required configuration enabled; there is no always-on scheduler. Real SMS is disabled by default and requires explicit server-side configuration. Provider acceptance does not prove that a message reached a recipient.

See [Pre-crisis SMS and alert setup](PRE_CRISIS_SMS_SETUP.md) for setup and operating details.

### AI Control Room — `/control-room`

The Control Room answers grid-related questions using local, evidence-grounded interpretation. Gemini can be used as an optional server-side provider when configured. If it is unavailable, the application can use deterministic interpretation instead.

An AI response is an explanation of the available evidence, not an independent source of truth. Check the source context, model status, and limitations before relying on an answer.

### Evidence Room — `/evidence-room`

The Evidence Room presents available provider, model, recommendation, and synthetic benchmark records with provenance context. It helps users inspect what records are currently available to the application.

It is not a durable incident ledger, cryptographically signed evidence store, or blockchain verification system.

### Texas 2021 replay — `/texas-2021`

The replay explores the February 2021 ERCOT event using local benchmark files under `src/data/texas-uri/`. Available fields depend on which files are present. Some outage, load-shed, frequency, or weather values may be derived when optional source files are missing, so check the replay's source notes before describing a value as historical.

### Polar Station — `/polar-station`

This page demonstrates an illustrative remote-station energy scenario. Its inputs are synthetic and are not station telemetry. A separate local Python verification backend can be used in loopback development; the page falls back to local simulation outside that environment.

The Python backend is unauthenticated and is intended to remain bound to loopback. Do not expose it to a public or LAN network.

## How information moves through the application

1. A route requests a weather snapshot, model result, scenario, or evidence view.
2. Application services retrieve the available provider input or local fixture.
3. Deterministic models calculate grid estimates, risk indicators, or recommendations from those inputs and assumptions.
4. Optional interpretation may use Gemini; otherwise, local deterministic interpretation is available.
5. The UI presents results with available source, timestamp, status, and limitation context for human review.

```mermaid
flowchart LR
    W["Open-Meteo weather"] --> S["Application services"]
    H["Historical local files"] --> S
    F["Fixtures and synthetic scenarios"] --> S
    S --> M["Grid, demand and risk models"]
    M --> R["Recommendations and scenario outputs"]
    R --> U["Routes and evidence views"]
    U --> O["Human review"]
    O -. "No automated dispatch" .-> G["Real grid operations"]
    U -. "Optional when configured" .-> AI["Gemini"]
    U -. "Optional when configured" .-> DB["Supabase"]
```

## How to interpret common results

| Result | What it represents | What it does not establish |
| --- | --- | --- |
| Weather conditions or forecast | Provider-derived weather information, with provider and retrieval timing where available. | Grid telemetry, equipment state, or proof of a grid event. |
| Demand, generation, supply gap, or reserve | Deterministic model estimates based on the inputs and assumptions in the application. | Measurements from a system operator or guaranteed future conditions. |
| Grid stress or demand confidence score | Heuristic indicators composed from model context. | A calibrated probability of outage or a statistical confidence interval. |
| Monte Carlo loss-of-load estimate | The share of seeded model cases that meet the code's loss-of-load rule. | A validated real-world blackout probability. |
| Optimizer output | A model-generated suggestion such as battery, reserve, demand-response, curtailment, or monitoring actions. | A control command, verified resource availability, or observed action outcome. |
| CEA report panel | A dated, manually normalized local fixture. | A live official feed or automated extraction from the source workbook. |
| Texas replay | Historical fields available in local files, plus any explicitly derived fallback fields. | A complete or live incident feed. |
| Evidence Room entry | A record currently available to the application with its available provenance. | Immutable, tamper-proof, or independently verified evidence. |

For the metric formulas, source coverage, and known gaps, see the [Crisis Operating Picture Audit](CRISIS_OPERATING_PICTURE_AUDIT.md).

## Routes at a glance

| URL | Page | Primary purpose |
| --- | --- | --- |
| `/` | Command Center | Geographic and model overview. |
| `/digital-twin` | Digital Twin · N-1 | State-level model context, scenario views, optimizer, and report fixture. |
| `/grid-overview` | Grid Overview | Alias for the Digital Twin dashboard. |
| `/simulation` | Crisis Lab | Guided scenario controls and balance comparison. |
| `/pre-crisis-alerts` | Alerts & Actions | Operator checks, alert history, and response actions. |
| `/control-room` | AI Analysis | Evidence-grounded interpretation with optional Gemini. |
| `/evidence-room` | Evidence Room | Available records and provenance context. |
| `/texas-2021` | Texas replay | Local-file historical replay. |
| `/polar-station` | Polar Station | Synthetic remote-station scenario. |

## Technology and code layout

- **Frontend:** React, TypeScript, Tailwind CSS, and reusable UI components.
- **Routing and server rendering:** TanStack Start and TanStack Router, built with Vite and Nitro.
- **Maps and charts:** D3 geographic utilities and Recharts.
- **Weather:** Open-Meteo requests from application services.
- **Optional AI:** Gemini server-side integration with deterministic fallback.
- **Optional persistence and authentication:** Supabase Auth and Postgres-backed workflows.
- **Optional notifications:** Resend or Gmail SMTP for email, and Fast2SMS for SMS; provider credentials are server-side only.
- **Local verification helper:** Python backend and unit tests, restricted to loopback.

```text
backend/                 Local Python verification backend and tests
docs/                    Project audit, demo guide, setup instructions
public/                  Static public assets
screenshots/             Project/demo screenshots
src/components/grid/     Grid-specific screens and visual components
src/components/ui/       Shared UI primitives
src/data/                Local replay inputs and related data
src/hooks/               React hooks
src/lib/                 Shared helpers and geographic data
src/routes/              TanStack route screens
src/services/            Models, providers, interpretation and workflows
supabase/migrations/     SQL migration files for optional persistence
```

## Run and test locally

Requirements and full environment configuration are documented in the root [README](../README.md). The basic frontend workflow is:

```powershell
npm install
npm run dev
```

Useful repository checks include:

```powershell
npm run build
npx.cmd tsc --noEmit
npx.cmd eslint src
node --experimental-transform-types --test src/services/*.test.ts
npm run backend:test
```

The Python backend is optional and separate from the web app:

```powershell
npm run backend:server
```

Keep it on loopback; it has no authentication and is not a public API.

## Responsible-use checklist

- Describe weather as weather-provider input, not grid telemetry.
- Describe calculated values as model estimates and guided controls as synthetic scenarios.
- Treat Monte Carlo results as uncalibrated model outputs.
- Do not describe the Digital Twin as a live synchronized grid twin.
- Do not claim real agency connectivity, autonomous dispatch, or blockchain verification.
- Confirm Supabase, operator access, migrations, and provider delivery in the target environment before claiming those integrations are operational.
- Never put service-role keys, email credentials, provider keys, or other server secrets in `VITE_*` variables or committed files.

## Further reading

- [Root README](../README.md) — installation, environment variables, testing, and deployment notes.
- [Crisis Operating Picture Audit](CRISIS_OPERATING_PICTURE_AUDIT.md) — metric glossary, provenance, coverage, and implementation gaps.
- [Judge Runbook](JUDGE_RUNBOOK.md) — recommended demo sequence and claim checklist.
- [Pre-crisis SMS and alert setup](PRE_CRISIS_SMS_SETUP.md) — authentication, persistence, alerting, and delivery configuration.

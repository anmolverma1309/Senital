# Crisis operating-picture metric glossary and coverage

## Scope and evidence labels

The application is a prototype for a shared crisis operating picture, with power-grid preparedness as its pilot. Labels below distinguish provider inputs, official-report fixtures, historical source files, local model outputs, and synthetic demonstrations. “Implemented” describes code presence; it does not imply operational validation.

## Routes and user-facing tabs

| Route / navigation label | Purpose | Current evidence class |
| --- | --- | --- |
| `/` — Command Center | Geographic context, model stress, weather status, alert/action entry point, source/trust summary | Open-Meteo-derived estimates when the server snapshot succeeds; static synthetic map fallback otherwise |
| `/digital-twin` — Digital Twin · N-1 | State map, weather-derived grid model, seeded scenario outputs, optimizer, N-1 views, Odisha report panel | Mixture of provider weather inputs, model outputs, seeded simulation, and a dated CEA fixture; no live grid telemetry |
| `/grid-overview` — Grid Overview | Alias to the Digital Twin dashboard | Same as `/digital-twin` |
| `/pre-crisis-alerts` — Alerts & Actions | Authenticated forecast-risk evaluation, persisted pre-crisis alert history, response actions and demo/status controls | Depends on Supabase configuration, migration, authenticated operator, and membership setup; live persistence is not established by the UI alone |
| `/simulation` — Crisis Lab | Guided deterministic controls, one-hour balance, battery response, older stress heuristic/map/recommendations, explicit assessment save/history | Synthetic controls over a weather-informed model snapshot; no dispatch execution |
| `/texas-2021` — Texas replay | Local-file replay of the February 2021 ERCOT event | Historical only for fields present in local source files; some fields are deterministically derived when files are missing |
| `/control-room` — AI analysis | Grid interpretation and optional Gemini-assisted analysis | Local rule/model interpretation; Gemini response requires server configuration and is not guaranteed |
| `/evidence-room` — Evidence & provenance | Selectable timeline of currently available provider, model, recommendation, and synthetic benchmark records | In-memory view of query results; not a persisted incident ledger or cryptographic verification |
| `/polar-station` | Optional remote-station energy scenario | Local synthetic scenario; not connected to station telemetry or operational dispatch |

## Metric glossary

| Metric | Unit / meaning | Source and calculation evidence | Limits |
| --- | --- | --- | --- |
| Estimated demand/load | MW; state load estimate | `src/services/demand-model.ts`, `calculateDemandState`; derives load from `EnergyState` and fixed model context | Not a system operator measurement |
| Estimated generation / renewable output | MW | `src/services/energy-model.ts`, `calculateEnergyState`; weather-informed deterministic component estimates | No SCADA/PMU or verified generator feed |
| Supply-demand gap | MW | Energy model combines estimated generation and demand | Model balance only; inspect model inputs and assumptions |
| Reserve margin | % | `src/services/energy-model.ts`, `calculateReserveMarginPercent`, based on gap and demand | Not a published control-area reserve report |
| Battery available | MWh | Energy-model capacity/availability estimate | No live asset state-of-charge or dispatch feedback |
| Battery power cap | MW | Crisis Lab uses available energy divided by `BATTERY_DISCHARGE_DURATION_HOURS` (4 h); its comparison interval is 1 h | Prototype assumption; no real plant ratings or efficiency validation |
| Grid stress index | 0–100 index | `src/services/energy-model.ts`, `calculateGridStressIndex`; composed heuristic from model gap/reserve/weather context | Heuristic index, not blackout probability |
| Demand confidence score | 0–100 score | `src/services/demand-model.ts` | Heuristic score, not a statistical confidence interval |
| Monte Carlo loss-of-load estimate | % of seeded model cases crossing the code's loss-of-load event rule | `src/services/monte-carlo.ts`, `runMonteCarloSimulation`; seeded variations and one-hour energy accumulation | Not calibrated against a representative event set; not a real-world outage probability |
| Expected unserved energy (EUE) | MWh | Mean positive simulated deficit multiplied by the one-hour simulation interval in `src/services/monte-carlo.ts` | Model estimate under fixed distributions and assumptions |
| Optimizer action target | MW | `src/services/grid-optimizer.ts`; heuristic battery, reserve, demand-response, curtailment, and monitoring suggestions | Recommendation only; no control command or observed outcome |
| Crisis Lab demand, supply and unmet demand | MW; scenario comparison | `src/services/crisis-decision-balance.ts`; scales demand/renewables, subtracts gas outage from dispatchable capacity, and caps battery response by energy/4 h and shortfall | Guided scenario is synthetic. The battery recommendation is a calculation, not operational dispatch |
| Crisis Lab advanced stress score, reserve estimate, and deficit | Index /100, %, and illustrative GW | Legacy slider heuristic in `src/routes/simulation.tsx`, composed from fixed slider weights and model snapshot stress | A separate illustrative heuristic, not a power-flow solution. It is clearly labelled; unsupported cost, emissions, reliability, and pseudo-dispatch figures are omitted |
| Crisis Lab modelled response-mix percentages | % of an illustrative mix | Slider-derived arithmetic in `src/routes/simulation.tsx` and `AIRecommendationPanel` | Not generation forecasts, fuel availability, an optimization result, or a dispatch schedule |
| CEA generation report values | MW or MU as labelled per metric | `src/services/cea-report-parser.fixture.ts` and `src/components/grid/official-generation-report.tsx` | Manually confirmed normalized fixture dated 20 Oct 2026. Binary XLS is not parsed, NPP is not fetched, and reuse/access permission remains unconfirmed |
| Texas demand/generation/weather/outages | MW, °C, or source-native fields | `src/services/texas-replay-data.ts`, `getTexasReplayInput`, local `src/data/texas-uri/` files | Source coverage varies. Fallback outage/load-shed/frequency values can be derived, not historical measurements |
| Synthetic benchmark accuracy/lead time | % / hours | `src/services/model-benchmark.ts`, `runModelBenchmark` | Deterministic synthetic comparison only; not field accuracy or a validated forecast |
| Weather observation/forecast | Provider units (°C, km/h, %, etc.) with observation and retrieval timestamps | `src/services/weather-service.ts`; server fetch to Open-Meteo and cache metadata | Provider conditions/forecasts are not grid observations. Cached locations can be stale; freshness and network availability vary |

### Provenance and timestamps

- Open-Meteo request: `src/services/weather-service.ts`; national snapshot construction: `src/services/grid-engine.ts` and `src/services/grid-snapshot.ts`. UI exposes retrieval time and stale-location count where loaded. The provider observation timestamp is distinct from retrieval time.
- Official report fixture: source page is the NPP published-reports listing. The report date is not the retrieval date. Cell provenance was manually confirmed from screenshots; it does not prove automated XLS extraction.
- Model snapshot, optimizer and forecast-risk calculations have application-generated times, not source observation times.
- Monte Carlo and the synthetic benchmark use deterministic seeds/data; their results do not represent a live event stream.
- Texas source filename availability is exposed in replay metadata. FERC PDF presence does not mean the PDF was parsed into telemetry.

## Problem-statement coverage

| Requirement | Status | Evidence / boundary |
| --- | --- | --- |
| Common operating picture | Partial | `/` combines map, weather/model status, alert/action entry, and trust notes; data remain a prototype view with different sources and no verified live-grid integration |
| Disparate sources identified | Partial | Command Center and Evidence Room label weather, fixture, model, synthetic and historical sources; per-field completeness and independent source authenticity are limited |
| AI forecasts and predicted developments | Partial | Open-Meteo forecasts feed local risk/model calculations; Gemini is optional. Forecasts are not calibrated grid-outage predictions |
| Live digital twin of affected area | Missing | Maps are geographic context with weather-informed model estimates and illustrative corridors; no continuously synchronized grid assets, network state, or incident geography |
| Multi-agency coordination | Partial | Response-action workflow, agency labels, ownership/status/acknowledgement code and alert history exist; database migration/manual membership provisioning and cross-operator RLS behavior require owner setup and database verification. No real agency integrations are asserted |
| Trusted evidence | Partial | Input parsing, source labels, timestamps, local persistence and application validation exist in places; the Evidence Room is not a cryptographic ledger |
| Blockchain verification | Missing | No chain, wallet, transaction, smart contract, or blockchain-backed proof implementation exists. Ordinary database records/checksums are not substitutes |
| Verified live grid telemetry | Missing | No live SCADA, PMU, control-area frequency, transmission-flow, or verified asset-status feed is integrated |

## Important gaps a reviewer may notice

1. There is no blockchain or independent tamper-proof evidence mechanism.
2. No live grid/SCADA/PMU/asset-status data is available; the weather feed is not grid telemetry.
3. The Digital Twin is not a live synchronized grid twin; asset corridors and fallback geography are illustrative.
4. Model and Monte Carlo outputs are not calibrated against representative crisis outcomes.
5. Shared actions depend on Supabase setup and manually provisioned operator memberships; successful cross-agency database authorization needs isolated RLS verification.

## Demonstration script

1. Open `/` and explain that the map is a shared geographic context, not live topology. Identify provider weather versus model estimates and point out unavailable live telemetry and blockchain verification.
2. Open `/digital-twin`. Compare the model map and seeded outputs with the separate Odisha report fixture; read its date aloud and say it is not live or automatically refreshed.
3. Open `/simulation`, run the guided simulated scenario, then change a control. Explain demand, non-storage supply, shortfall, one-hour interval, and the four-hour battery energy constraint. Reset the controls. Do not call the score an outage probability.
4. Open `/pre-crisis-alerts`. Show only actual loaded alert/action state. If unavailable or empty, describe the dependency on database migration and operator provisioning instead of implying persistence succeeded.
5. Open `/texas-2021`, inspect loaded/missing source files, and identify derived replay fields as estimates.
6. Open `/control-room` and `/evidence-room`; distinguish configured AI from local fallback and inspect each evidence record's source, available time, and verification limitation.

## Implementation references

- Route shell/navigation: `src/components/grid/app-shell.tsx`
- Command Center: `src/routes/index.tsx`
- Digital Twin and report fixture panel: `src/routes/digital-twin.tsx`, `src/components/grid/official-generation-report.tsx`
- Crisis Lab: `src/routes/simulation.tsx`, `src/components/grid/crisis-decision-center.tsx`, `src/services/crisis-decision-balance.ts`
- Alerts/actions: `src/routes/pre-crisis-alerts.tsx`, `src/services/alert-store.ts`, `src/services/response-action-flow.ts`, `src/services/response-action-store.ts`
- Evidence timeline: `src/components/grid/grid-evidence-room.tsx`
- Weather, model, Monte Carlo, optimizer: `src/services/weather-service.ts`, `src/services/grid-snapshot.ts`, `src/services/grid-engine.ts`, `src/services/energy-model.ts`, `src/services/monte-carlo.ts`, `src/services/grid-optimizer.ts`
- Historical replay: `src/services/texas-replay-data.ts`, `src/services/texas-replay.ts`

# Grid Sentinel AI — Demonstration Guide

## Product boundary

Grid Sentinel AI is a crisis operating-picture prototype with a power-grid preparedness pilot. It combines a weather-provider input, local model estimates, scenario tools, a historical replay, and an operator workflow. It does not provide verified live grid telemetry, calibrated outage probabilities, autonomous control, blockchain verification, or real government-agency integrations.

## Demo sequence

1. **Command Center (`/`)** — explain the shared view, then point out the live-telemetry and verification limitations. The map has a clearly labelled synthetic reference fallback when a weather snapshot is unavailable.
2. **Digital Twin (`/digital-twin`)** — show the weather-informed map and model outputs. The CEA panel is dated fixture data, not live telemetry or an automatically refreshed report.
3. **Crisis Lab (`/simulation`)** — select **Run guided simulated scenario**. Show the one-hour demand/supply comparison, unmet demand, battery power cap, and the simulated-input label. Move a control to show recalculation; use Reset to return to defaults. This is a deterministic prototype scenario, not an operational forecast or dispatch command.
4. **Alerts & Actions (`/pre-crisis-alerts`)** — show only records and actions the configured authenticated service actually returns. An empty/unavailable state is not evidence of successful database setup. No alert or notification should be described as real unless its source proves that.
5. **Texas replay (`/texas-2021`)** — explain that it reads local bundled files when present. Some outage, load-shed, frequency, or weather values may be derived when the corresponding optional source file is absent; inspect the source notes shown by the app.
6. **AI analysis (`/control-room`)** — demonstrate local interpretation or configured AI only as indicated by its current status. Do not promise a Gemini response when the integration is unavailable.
7. **Evidence & provenance (`/evidence-room`)** — select records in the evidence timeline and review each source, available timestamp, modeled inputs, and the explicit verification boundary.

## Preparation

- Start the frontend using the documented local setup in `README.md`.
- Do not enable email/SMS merely for a demonstration. Do not enter provider credentials in the browser.
- If weather is unavailable, proceed with the UI's synthetic scenario controls and call that fallback synthetic.
- Do not make claims about dispatch, a real incident, verified agency acknowledgement, or a measured reliability improvement.

## Claims checklist

- [ ] Say “weather-provider input” for Open-Meteo, not grid telemetry.
- [ ] Say “model estimate” for calculated demand, generation, reserve, stress, battery and optimizer outputs.
- [ ] Say “seeded model estimate, not calibrated” for the Monte Carlo loss-of-load output.
- [ ] Say “synthetic scenario” for Crisis Lab and seeded demo content.
- [ ] Say “historical replay” only for Texas records with source provenance; call derived fields derived.
- [ ] Say the CEA values are a manually confirmed fixture, not automated extraction or a live report.
- [ ] State that blockchain verification is not implemented.
- [ ] Treat action persistence and provider delivery as configured only after the UI reports a confirmed result.

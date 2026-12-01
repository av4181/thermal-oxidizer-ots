# Laag 3 – Scenario's

- `toWorld.ts`: bouwt de wereld (procesmodel + DCS + SEQ-101), koud of warm.
- `engine.ts`: scenario-engine (tijdlijn, verwachte acties, strafpunten, nabespreking) – zelfde als de HDPE-OTS.
- `library.ts`: S1 koude opstart, S2 normale shutdown, S3 verstoring afgastoevoer.
- `tools/autopilot.ts`: modeloperator per scenario (tests en `npm run scenario -- <id> --auto`).

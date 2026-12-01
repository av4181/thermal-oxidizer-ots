# Laag 2 – DCS

- `ai.ts`, `pid.ts`, `discrete.ts`, `em.ts`, `alarms.ts`, `limits.ts`, `journal.ts`, `historian.ts`, `plant.ts`, `ce.ts`:
  overgenomen uit de HDPE-OTS (DeltaV-gedrag). Aanpassing: PID heeft uitgangsvolging (`track`, modus LO) voor de BMS-forcering.
- `burnerSequence.ts`: SEQ-101 brandersturing met geïntegreerde BMS (zie README in de root voor de stappen en trips).
- De koppeling met het procesmodel en de configuratie van alle modules (tags, alarmlimieten, regelstrategie) staat in
  `src/scenarios/toWorld.ts`.

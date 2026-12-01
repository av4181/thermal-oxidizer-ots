# Laag 2 – DCS (DeltaV Live)

Volgt in de volgende fase: de blokken uit de bestaande OTS (`ai`, `pid`, `discrete`, `em`, `alarms`, `historian`, `journal`, …)
hergebruiken. Regel- en beveiligingsfilosofie volgens de Zeeco P&ID's 17091-C0101/C0102:

**Regelingen**
- TIC (PV = keuze HS tussen TT-120A/B, REV) → split range:
  - 50–100 % → ×2 → setpoint aardgasdebiet FIC-101 (REV) → FY I/P → FV-101
  - 0–50 % → omgekeerd ×2 (100–0 %) → extra lucht (koellucht bij veel afgaswarmte)
- AIC-123 (O2, alarm L) → hoge keuze (FY >) met de extra lucht van de TIC
- FIC-101 berekent de luchtbehoefte van het aardgas ("calculate air required") → FY Σ met de hoge keuze → SP luchtdebiet
  FIC-110 (REV) → VFD B-101
- BMS "forcing" op FIC-101 (laagvuur bij ontsteking) en FIC-110 (spoeldebiet)

**BMS (PLC van Zeeco, in de OTS te emuleren)**
- Permissives: PT-101 niet L/LL, PT-102 niet H/HH, instrumentlucht (PSL/PALL), B-101 in bedrijf (ZSC), luchtdebiet FSLL,
  blokkleppen dicht (ZSC) en ventielen open, FV-101 in laagvuur (ZSL).
- Voorspoelen met hoog luchtdebiet (FSH "purge") gedurende de spoeltijd.
- Waakvlam: XV-102C dicht, XV-102A/B open, HEI XMR-111; proeftijd; vlam op BE-111A/B (2oo2, L/LL).
- Hoofdvlam: XV-101C dicht, XV-101A/B open, proeftijd; daarna vrijgave naar de regelingen.
- Afgasvrijgave (XV-130/131) via "waste entry permissive" TT-121 (H) ; TT-121 HH = trip.
- Trips: vlamverlies 2oo2, PT-101 LL, PT-102 HH, FSLL lucht, B-101 stop, instrumentlucht, TT-121 HH, FSL afgas (alarm/permissive).

Het procesmodel (`src/model`) verwacht enkel actuatorsignalen (`GasValve.signal`, `Fan.run/speedCmd`, `igniter`) en levert
transmitterwaarden in `ThermalOxidizer.meas` en klepstanden via `GasValve.open/closed` (ZSO/ZSC) en `ngFcv.vsp` (ZSL).

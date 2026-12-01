# Laag 2 – DCS (DeltaV Live)

Volgt in de volgende fase. Plan: de blokken uit deltav-ots (`ai`, `pid`, `discrete`, `em`, `alarms`, `historian`, `journal`, …)
hergebruiken en aanvullen met wat een naverbrander nodig heeft:

- BMS-sequentie (EN 746-2 / NFPA 86): permissives, voorspoelen (≥ 5 volumewisselingen bij ≥ 25 % lucht), waakvlam-proeftijd,
  hoofdvlam-proeftijd, dubbele blokafsluiting + ventiel, vlambewaking (BE-101), trips en post-purge.
- Temperatuurregeling TIC-103 → aardgas (cascade op FIC-102) met lucht/gas-kruisbegrenzing (lead-lag) en O2-trim (AIC-101).
- Kamerdrukregeling PIC-101 → ID-fan, trommelniveau LIC-201 (3-elementen), stoomdruk PIC-201.
- Afgasvrijgave (XV-WG-A/B) pas bij kamer ≥ 760 °C; LEL-trip op AT-WG-A-LEL; omleiding naar atmosfeer/fakkel bij trip.

Het procesmodel (src/model) verwacht enkel actuatorsignalen (`GasValve.signal`, `Fan.run/speedCmd`, `igniter`) en levert
transmitterwaarden in `ThermalOxidizer.meas`.

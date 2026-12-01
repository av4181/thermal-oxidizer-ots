# Laag 3 – Scenario's en instructeur

Volgt zodra de operatortrainingsscenario's vastliggen. Het procesmodel ondersteunt nu al o.a.:

- koude opstart (spoelen, waakvlam, hoofdvlam, opwarmhelling van het vuurvast) en warme start (`initHot`)
- vlamuitval (gasdruk weg, te arm/te rijk, afblazen), herontsteking door een hete kamer
- deflagratie bij ontsteken in een niet-gespoelde kamer (`overpressure`-gebeurtenis)
- wijzigende afgassamenstelling of -druk (`waste[i].line.x`, `.pSupply`) → %LEL, temperatuur, CO/TOC-doorslag
- malfuncties per apparaat (`malfunctionTargets()`): kleppen (lucht weg, vast, doorlaat), fans (trip, VFD vast, lagers,
  vervuiling), brander (ontsteker, scanner uit / vast "vlam aan", waakvlam verstopt, branderkop vervuild), vuurvast (hot spot),
  ketel (vervuiling, pijplek, veiligheidsklep vast), elke transmitter (BAD, bevroren, drift, analyser in kalibratie).

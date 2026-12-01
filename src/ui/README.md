# src/ui – DeltaV Live HMI voor TO-101

Hergebruikt de DeltaV Live-shell van de HDPE-OTS (werkbalk, navigatiebalk met display-set-tabs, alarmbanner,
faceplates, detaildisplays, alarmlijst, Process History View, trendgroepen, Watch Area, instructeursstation,
scenariopaneel) en voegt de TO-101-displays toe in DeltaV Live-stijl
(dunne grijze leidingen, gestippelde gebiedskaders, blauwgrijze connectoren, gecentreerde titel, waardevlakken).

| Display    | Bestand          | Inhoud |
|------------|------------------|--------|
| OVERVIEW   | toDisplays.ts    | L1: verticale TO met temperatuurkleuring per sectie en vlam, B-101, brandstof, afgassen, analyse, SEQ-101-status, kengetallen |
| FUEL       | toDisplays.ts    | P&ID C0101: PCV-101, XV-101A/B + ventiel XV-101C, FV-101 + CSC-omloop, waakvlam XV-102A/B/C, instrumentlucht, VPS-status |
| AIR        | toDisplays.ts    | P&ID C0102: B-101/VFD, FT-110, BR-101, scanners, HEI + regelschema HS-120 → TIC-120 → FY-120 split range → FIC-101 / FY-110 → FIC-110, AIC-123 |
| WASTE      | toDisplays.ts    | waste gas 1/2 (PT, FT, XV met vrijgaven); samenstelling per afgas met schuifregelaars (CH4 … C10H22, aromaten, H2, CO, H2S, HCl; log-schaal 1 ppm–20 %, drager vult aan), brandstofgehalte % LEL, LHV en DRE per component |
| **BMS**    | bmsDisplay.ts    | SEQ-101 visueel: stappenketen (start-, stop- en TRIP-pad, actieve stap + staptijd), START/STOP/RESET/TRIP, HS-100, voorspoelen (volume, tijd, debiet), double block & bleed-mimic met vlam, scanners 2oo2 + TFI, startvoorwaarden, tripoorzaken met first-out, valve proving fasen A–E met PT-104 |
| ANALYZER   | toDisplays.ts    | AT-124 nat, AY-124 droog @ 11 % O2, verbrandingsgegevens, trend |
| TRENDS     | toDisplays.ts    | temperaturen, debieten, O2/emissies |

Klik op een gem → faceplate; rechtermuisklik → menu; SEQ-101 opent het BMS-display.
`draw.ts` bevat de tekenkit (leidingen, kaders, connectoren, panelen, lampen, balken); `to.css` de bijbehorende stijl.

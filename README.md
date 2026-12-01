# Operator Training Simulator – Thermische naverbrander (Thermal Oxidizer)

Webgebaseerde OTS (HTML + TypeScript, Vite) voor de verticale thermische naverbrander TO-101 (Zeeco), opgebouwd zoals
[deltav-ots](https://github.com/av4181/deltav-ots): procesmodel → DCS (DeltaV Live) → scenario's/instructeur → UI.
De verbrandingsberekening bouwt verder op [Combus](https://github.com/av4181/Combus).

```
npm install
npm test                                    # vitest: thermodynamica, kinetiek, reactor, installatie, BMS en scenario's
npm run dev                                 # tijdelijke testbank in de browser (BMS, regelingen, analyser, scenario's)
npm run scenario -- S3-WASTE-UPSET          # scenario headless, zonder ingrepen
npm run scenario -- S3-WASTE-UPSET --auto   # idem met de modeloperator (tools/autopilot.ts)
npm run demo                                # procesmodel zonder DCS (eenvoudige PI-"operator")
```

**Status v0.3:** procesmodel (laag 1), DCS met brandersturing SEQ-101 (laag 2) en drie scenario's (laag 3) zijn klaar.
De DeltaV Live-displays (src/ui) volgen; tot dan is er een eenvoudige testbank. Alle eenheden metrisch (°C, mbarg/barg, Nm³/h, mg/Nm³).

## DCS (src/dcs, src/scenarios/toWorld.ts)

De DeltaV-blokken (AI, PID met modi MAN/AUTO/CAS/LO, discrete devices met permissives/interlocks, alarmen, journaal,
historian) zijn overgenomen uit de HDPE-OTS, zodat de faceplates en displays later rechtstreeks hergebruikt kunnen worden.

| Lus | Functie |
|---|---|
| TIC-120 | kamertemperatuur (HS-120: gemiddelde van de goede TT-120A/B), split range: 50–100 % → FIC-101 aardgas, 0–50 % → koellucht |
| FIC-101 | aardgasdebiet → FV-101; door SEQ-101 gevolgd (LO) tijdens ontsteking (laagvuurstand) en stop |
| AIC-123 | O2 → extra lucht (enkel in RUN) |
| FY-110 / FIC-110 | lucht-SP = aardgas × 9,7 × 1,2 + max(koellucht TIC, AIC) → VFD B-101; door SEQ-101 geforceerd (spoelen, laagvuur, koelen) |
| AT-124 / AY-124 | rookgasanalyse heet-nat: CO2, H2O, O2 (vol-%), CO, NO, NO2, SO2, HCl (mg/Nm³); berekend droog op 11 % O2 (NOx als NO2) |

### SEQ-101 brandersturing (één sequentie, BMS geïntegreerd) – `src/dcs/burnerSequence.ts`

Gebaseerd op EN 746-2, de BMS-narrative PK-2002 (safe-start, spoelen, valve proving A–E, TFI's, onderbroken waakvlam) en de
Bertrams-AWL (opwarmfasen 500/700 °C, afgasvrijgave "op temperatuur").

| Stap | Omschrijving | Overgang |
|---|---|---|
| 000 | MFT – reset vereist | RESET (geen trip-oorzaak meer actief) |
| 001 | MFT – naspoelen | 5 volumewisselingen |
| 010 | gereed (safe-start check) | START + startvoorwaarden |
| 020 | blower start | B-101 loopt, lucht > FSLL |
| 030 | spoelpositie lucht (4500 Nm³/h) | ≥ 90 % spoeldebiet (max 4 min) |
| 040 | voorspoelen ≥ 5 volumewisselingen + valve proving XV-101A/B (PT-104) | beide klaar |
| 050 | laagvuurpositie (lucht 1000 Nm³/h, FV-101 60 %, ZSL) | bevestigd (max 2 min) |
| 060 / 065 | waakvlam-TFI 10 s / stabilisatie 3 s (HEI uit) | vlam op BE-111A of B |
| 070 / 075 | hoofdvlam-TFI 10 s / stabilisatie 3 s, waakvlam dicht | vlam |
| 080 / 085 / 090 | opwarmen naar 500 / 700 / 850 °C (180 °C/h, TIC in CAS, geen koellucht) | temperatuur bereikt |
| 095 | RUN: op temperatuur, afgassen vrijgegeven als TT-121 ≥ 600 °C | STOP |
| 100–150 | stop: afgassen dicht, afbouwen laagvuur, hoofdgas dicht, naspoelen, afkoelen < 250 °C, blower stop | → 010 |

Trips (MFT): noodstop HS-100, instrumentlucht, blower gestopt, lucht FSLL, PT-101 LL, PT-102 HH, vlamverlies 2oo2
(FFRT 3 s; één scanner = discrepantie-alarm), TT-120A/B HH 2oo2, TT-121 HH, valve proving, geen waakvlam/hoofdvlam na TFI,
spoeldebiet niet bereikt/verloren, vlam gezien zonder brandstof. Effect: blok- en waakvlamkleppen dicht, ventielen open,
HEI uit, FV-101 dicht, afgaskleppen dicht, naspoelen als de blower draait; first-out en journaal.

## Scenario's (src/scenarios/library.ts)

| Scenario | Begin | Inhoud |
|---|---|---|
| S1 · Koude opstart | koud, MFT vergrendeld | reset, start SEQ-101, spoelen/VPS/ontsteking volgen, opwarmen, afgassen in de juiste volgorde in dienst |
| S2 · Normale shutdown | warm | afgassen uit dienst, STOP, naspoelen, afkoelen, blower stop (strafpunt: STOP met afgas in dienst) |
| S3 · Verstoring afgastoevoer | warm | koolwaterstofpiek R-701 (TIC verzadigt, koellucht destabiliseert de vlam) → XV-131 dicht en later weer open; ventilator Organoleptic tower valt uit → XV-130 dicht |

Elk scenario heeft een briefing, een instructeursnotitie, een tijdlijn, verwachte acties met tijdvenster en strafpunten,
en een nabespreking (zelfde scenario-engine als de HDPE-OTS).

## Installatie: TO-101 volgens Zeeco P&ID 17091-C0101/C0102 (`src/model/toConfig.ts`)

Verticale thermische naverbrander **zonder warmterecuperatie**, geforceerde trek (blower met VFD) en natuurlijke trek van
de schoorsteen; geen ID-fan, geen kamerdruktransmitter.

```
                 schoorsteen  TT-121 (BMS H/HH, waste entry permissive), TT-122 (H/L)
                     │
               kegel │ AT-123 (O2) → AIC
        ┌────────────┴───────────┐
        │  verbrandingskamer     │ TT-120A/B → HS (keuze) → TIC
        └──┬──────────────────┬──┘
   10" ───►│   afgasinlaat    │◄─── 6"     Organoleptic tower: XV-130 (F.O.), FT-130, PT-130 (FSL)
           │                  │            R-701 dryer:        XV-131 (F.O.), FT-131, PT-131 (FSL)
           │     brander      │◄── aardgas 120 psig: PCV-101, FT-101 (vortex), PT-101 (L/LL),
           └────────┬─────────┘    XV-101A (F.C.) – XV-101C vent (F.O.) – XV-101B (F.C.), FV-101 (F.C., ZSL laagvuur,
                    │              omloop GLV CSC), PT-102 (H/HH)
   B-101 ──HV-110───┘          waakvlam: PCV-102, XV-102A – XV-102C vent – XV-102B + pilotlucht PCV-104 → menger
   VFD (SC-110), FT-110         HEI-ontsteker XMR-111, UV-scanners BE-111A/B (2oo2)
   (thermal mass; FSH purge,    instrumentlucht 120 psig, PSL (PALL) → PT-103
    FSLL)
```

Lusnummers zijn **voorlopig** (de P&ID's tonen enkel instrumentfuncties). Afmetingen, debieten en afgassamenstellingen zijn
**aannames** – te vervangen door de datasheets en de warmtebalans van Zeeco. De code voor een afgassenketel en ID-fan blijft
beschikbaar (`boiler`, `exit.idFan` in de configuratie), maar staat uit.

## Willekeurige gassamenstelling

Elke stroom wordt opgegeven zoals in Combus: componenten met mol-, vol- of massa-%; sleutels mogen een naam, alias of
formule zijn.

```ts
{ basis: 'mol', components: { N2: 77.4, O2: 20.6, toluene: 0.15, 'ethyl acetate': 0.1, '(CH3)2CO': 0.1, C12H26: 0.01 } }
```

| Bron (in volgorde) | Wat | Dekking |
|---|---|---|
| NASA-7 polynomen (Cantera `nasa_gas.yaml`) → `thermo/nasaData.ts` | h(T), cp(T), s(T), ΔHf; LHV volgt exact uit ΔHf | ~65 stoffen: producten, C1–C8 alkanen/alkenen, aromaten, alcoholen, aldehyden, ethers, zuren, H2S/COS/CS2, NH3/HCN, gechloreerd |
| `producten.json` (WOTAN, uit Combus) | LHV → ΔHf terugrekenen | 408 stoffen |
| Dulong (zoals Combus) | LHV uit de brutoformule | alles met C/H/O/N/S/Cl/F/Br |
| Einstein-trillingsmodel | cp(T) voor stoffen zonder polynomen (± 8 % boven 800 K, getest) | alles |
| `registerSpecies()` | eigen data (labo-analyse): LHV of ΔHf, LFL/UFL, kinetiek | – |

Isomeren met dezelfde formule worden via de naam onderscheiden (`n-butane`/`isobutane`, `acetone`/`propylene oxide`).
De energiebalans rekent overal met totale enthalpieën (inclusief vormingsenthalpie), dus reactiewarmte, onvolledige
verbranding en zuurstoftekort sluiten vanzelf voor elk mengsel.
*Let op:* de WOTAN-stookwaarden zijn voor sommige stoffen (aceton, n-hexaan, VCM) op vloeistofbasis of wijken ~1–3 % af;
gebruik `registerSpecies` als het afgas daar gevoelig voor is.

## Architectuur `src/model`

| Module | Inhoud |
|---|---|
| `thermo/species.ts` | stoffenregister, productslate volledige verbranding, LFL/UFL-tabel (Zabetakis/NFPA), Lee-kinetiek |
| `thermo/mixture.ts` | mengsels (`Comp`), basisconversie, enthalpie ↔ T, vochtige lucht, Le Chatelier + Zabetakis, Wobbe, O2-correctie |
| `thermo/steam.ts` | verzadigd water/stoom IAPWS-IF97 (tabel 10–330 °C) |
| `combustion/calc.ts` | stationaire berekening (Combus-equivalent): lucht bij luchtovermaat of O2-doel, rookgas nat/droog, Tad |
| `combustion/kinetics.ts` | VOC-destructie, CO-uitbrand, thermische NO, brandstof-NO, Deacon, zuur- en waterdauwpunt |
| `equipment/gasZone.ts` | CSTR-zone met inventaris per component, impliciete reacties, O2-begrenzing, warmteafgifte |
| `equipment/burner.ts` | waakvlam, ontsteker, hoofdvlam (stabiliteitsvenster, afblazen, rijk/arm), herontsteking, vlam-NO, UV-scanner |
| `equipment/refractory.ts` | cilindrische meerlaagse vuurvaste wand, mantelverliezen, opwarmsnelheid |
| `equipment/boiler.ts` | vlampijpketel: ε-NTU gaszijde, homogeen trommelmodel (M, E → P, niveau, krimp/zwel), droogkoken |
| `equipment/gasValve.ts`, `fan.ts` | ISA-75.01 gasklep met actuator, ventilator met curve/affiniteit/VFD |
| `equipment/instruments.ts` | transmitters/analysers: vertraging, dode tijd (CEMS), ruis, storingen |
| `toConfig.ts` | configuratie TO-101: leidingen, kleppen, blower, brander, secties (brander, afgasinlaat, kamer, schoorsteen) |
| `thermalOxidizer.ts` | de installatie: drukgedreven gasnetwerk, impliciete druk, zones in serie, wand, metingen, malfuncties |

## Theorie → code

| Onderwerp | Model |
|---|---|
| Gasdebieten | ISA-75.01: w = 27,3·Cv·Y·√(x·P1·ρ1), Y = 1 − x/(3Fγ·xT), gesmoorde stroming; kleppen in serie 1/Cv² = Σ1/Cvᵢ²; nozzle Δp ∝ w²/ρ |
| Kamerdruk | P = R·ΣN / Σ(V/T), impliciet per sub-stap met in(P) en uit(P) (FD-fan → klep → registers; ketel → ID-fan → klep → schoorsteen − trek) |
| Verbranding | vlamfront: branderstromen verbranden O2-begrensd bij binnenkomst; in elke zone k = A·e^(−E/RT) (+ k_mix in een vlam), C→CO→CO2 |
| VOC-destructie | Lee et al. (1982) via Cooper & Alley; standaard voor onbekende stoffen ~99 % bij 700 °C/1 s |
| CO | Howard et al. (1973): 1,3·10¹⁴[CO][O2]^½[H2O]^½e^(−15100/T) |
| NOx | thermisch (Zeldovich, [O] uit Kp(½O2⇌O)), vlam-NO bij Tad branderkern, brandstof-N-omzetting afhankelijk van O2 |
| Zwavel / chloor | S→SO2 (+2 % SO3), Cl→HCl/Cl2 met Deacon-evenwicht boven 700 °C (bevroren in de ketel) |
| Ontvlambaarheid | Le Chatelier, Zabetakis-temperatuurcorrectie; vlamvoortplanting naar ontvlambare zones → deflagratie/drukpiek |
| Straling | grijs gas ε = (1 − e^(−1,1·pL))·(1000/T)^0,4 (+0,15 lichtgevende vlam), L = 0,9·D; wand ε = 0,8 |
| Vuurvast | 1D radiale geleiding, 7 knopen + staalmantel; mantel: h = 1,31ΔT^⅓ + straling |
| Ketel | UA ∝ ṁ^0,8, effectieve UA = C(e^(UA/C) − 1) voor één goed gemengde zone; trommel: Åström–Bell-achtig (M, E) |

## Validatie (`tests/`)

- NIST-waarden ΔHf/LHV, Le Chatelier, Zabetakis, vochtige lucht, stoomtabel.
- Methaan stoichiometrisch Tad (zonder dissociatie) 2300–2340 K; elementenbalans en O2-doel voor een afgas met H2/CH4/CO/H2S/NH3/CH2Cl2/tolueen.
- Gesloten reactorzone: volledige verbranding, behoud van elementen en enthalpie; dynamische Tad = stationaire Tad.
- Installatie: koude opstart tot hoofdvlam (voorgemengde waakvlam, beide scanners) met sluitende elementenbalans; spoelen
  (4 volumewisselingen → < 10 %LEL); ontsteken in een niet-gespoelde kamer → deflagratie; gasdruk weg → vlam uit;
  instrumentlucht weg → F.C.-kleppen dicht, F.O.-kleppen open; PCV-101 faalt open → hoge druk PT-102; warm bedrijf met beide
  afgassen 850 °C, τ > 2 s, DRE > 99,99 %, CO laag, natuurlijke trek; gechloreerd afgas → HCl.

## Bekende vereenvoudigingen (bewust, voor een OTS)

- Geen dissociatie in de energiebalans (relevant pas boven ~1700 °C; de vlamkern wordt apart benaderd voor NO).
- Brandstof verbrandt zonder pyrolyse naar H2/roet bij zuurstoftekort (onverbrande brandstof blijft als zodanig achter).
- Eén gemeenschappelijke druk (geen drukval tussen de zones); de trek wordt over de volledige hoogte berekend.
- Deflagratie quasi-statisch (geen drukgolven); de piekdruk is een orde van grootte, geen NFPA 68-berekening.
- Ventilatoren met frequentieregelaar (geen elektrisch motormodel zoals RotorSpeed in deltav-ots).
- Kinetiek en vlamgrenzen zijn literatuurwaarden – kalibreren op bedrijfsdata waar beschikbaar (`cfg.combustion`).

## Hulpmiddelen

`tools/gen_thermo.py` genereert `nasaData.ts` en `steamData.ts` opnieuw (`pip install cantera iapws`), bv. om stoffen toe te voegen.

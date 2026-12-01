# Operator Training Simulator – Thermische naverbrander (Thermal Oxidizer)

Webgebaseerde OTS (HTML + TypeScript, Vite) voor een thermische naverbrander met afgassenketel, opgebouwd zoals
[deltav-ots](https://github.com/av4181/deltav-ots): procesmodel → DCS (DeltaV Live) → scenario's/instructeur → UI.
De verbrandingsberekening bouwt verder op [Combus](https://github.com/av4181/Combus).

```
npm install
npm test           # vitest (thermodynamica, kinetiek, reactor, integrale installatietesten)
npm run demo       # koude opstart → afgassen in dienst, zonder DCS (eenvoudige PI-"operator"), tekstuitvoer
npm run dev        # tijdelijke modeltestbank in de browser (de DeltaV Live HMI volgt)
```

**Status v0.1:** laag 1 (procesmodel) is klaar. DCS, scenario's en HMI volgen (zie `src/dcs`, `src/scenarios`, `src/ui`).

## Installatie (default-configuratie `src/model/toConfig.ts`)

```
 afgas A  (VOC-lucht, 4000 Nm³/h, ~23 %LEL) ──XV/FV──┐
 afgas B  (N2-procesafgas met H2/CH4/CO/H2S/NH3) ─XV/FV─┤
 aardgas ─XV-A─XV-B─FV─┐                                 ▼
 waakvlam ─XV──────────┤→ brander BR-101 → kamer 4 zones (Ø1,8 × 7 m, 850 °C, ≥ 2 s) → afgassenketel B-201 (10 barg)
 lucht ─FD-fan─FV──────┘    UV-scanner BE-101                                         → ID-fan → schoorsteen (25 m)
```

Alle ontwerpwaarden zijn plausibele aannames voor een installatie van ~2 MW aardgas + ~0,8 MW afgassen en
**moeten vervangen worden door de gegevens van de echte installatie** (P&ID, datasheets kleppen/fans, warmtebalans leverancier).
Tags (TT-101, PT-101, AT-101, FT-102, …) zijn voorlopig en worden met de HMI-displays vastgelegd.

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
| `thermalOxidizer.ts` | de installatie: drukgedreven gasnetwerk, impliciete kamerdruk, zones in serie, wand, ketel, metingen |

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
- Installatie: koude opstart tot hoofdvlam met sluitende elementenbalans; spoelen (4 volumewisselingen → < 10 %LEL);
  ontsteken in een niet-gespoelde kamer → overdruk; gasdruk weg → vlam uit; warm bedrijf 850 °C, τ > 2 s, DRE > 99,99 %,
  CO laag, SO2/NOx uit H2S/NH3, stoomproductie, kamerdruk −2 mbarg; gechloreerd afgas → HCl.

## Bekende vereenvoudigingen (bewust, voor een OTS)

- Geen dissociatie in de energiebalans (relevant pas boven ~1700 °C; de vlamkern wordt apart benaderd voor NO).
- Brandstof verbrandt zonder pyrolyse naar H2/roet bij zuurstoftekort (onverbrande brandstof blijft als zodanig achter).
- Eén gemeenschappelijke kamerdruk (geen drukval tussen de zones); kanaal naar de schoorsteen zonder eigen inventaris.
- Ventilatoren met frequentieregelaar (geen elektrisch motormodel zoals RotorSpeed in deltav-ots).
- Kinetiek en vlamgrenzen zijn literatuurwaarden – kalibreren op bedrijfsdata waar beschikbaar (`cfg.combustion`).

## Hulpmiddelen

`tools/gen_thermo.py` genereert `nasaData.ts` en `steamData.ts` opnieuw (`pip install cantera iapws`), bv. om stoffen toe te voegen.

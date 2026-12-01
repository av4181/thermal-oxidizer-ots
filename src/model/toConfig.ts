/**
 * Ontwerpgegevens van de thermische naverbrander – volgens de Zeeco P&ID's 17091-C0101 / -C0102 (TO-101, S&B / INEOS):
 *
 *            ┌─ schoorsteen (TT-121 BMS HH "waste entry permissive", TT-122)
 *            │
 *      ┌─────┴─────┐  kegel – AT-123 (O2)
 *      │  TO-101   │  verbrandingskamer (TT-120A/B → keuze → TIC)
 *      └──┬─────┬──┘
 *  10" ──►│ meng│◄── 6"   afgas "Organoleptic tower" (XV-130, FT-130, PT-130) / afgas "R-701 dryer" (XV-131, FT-131, PT-131)
 *         │brand│◄── aardgas (PCV-101, FT-101, PT-101, XV-101A/C(vent)/B, FV-101, PT-102)
 *         └──┬──┘◄── waakvlam: pilotgas (PCV-102, XV-102A/C/B) + pilotlucht (PCV-104) → menger; HEI-ontsteker XMR-111
 *            ▲        vlamdetectie BE-111A/B (2oo2)
 *     B-101 verbrandingsluchtblower met VFD (SC-110), FT-110 (thermal mass), HV-110 (handklep aanzuig)
 *
 * Geen warmterecuperatie, geen ID-fan: geforceerde trek met natuurlijke trek van de schoorsteen.
 * Tags zijn VOORLOPIG (de P&ID's tonen enkel instrumentfuncties zonder lusnummers).
 * Afmetingen, debieten en afgassamenstellingen zijn AANNAMES – te vervangen door de datasheets / warmtebalans van Zeeco.
 */
import type { CompositionInput } from './thermo/mixture';
import type { FanCfg } from './equipment/fan';
import type { BoilerCfg } from './equipment/boiler';
import type { Layer } from './equipment/refractory';
import type { BurnerCfg } from './equipment/burner';
import { P_ATM, cToK, mbargToPa } from './units';

/** psig → Pa abs */
export const psig = (p: number): number => P_ATM + p * 6894.757;

export interface LineCfg {
  tag: string; // lusnummer (XV-, FT-, PT-<nr>)
  name: string;
  composition: CompositionInput;
  pSupply: number; // Pa abs (voedingsdruk; scenario kan dit wijzigen)
  T: number; // K
  xvCv: number;
  /** stand bij wegvallen instrumentlucht (P&ID: F.O.) */
  xvFailPos?: number;
  /** optionele regelklep in de lijn (niet op de P&ID) */
  fcvCv?: number;
  fcvCharact?: 'EQUAL_PCT' | 'LINEAR' | 'BUTTERFLY';
  /** drukval nozzle + leiding bij ontwerpdebiet (bepaalt mee het debiet bij gegeven voedingsdruk) */
  nozzleDp: number; // Pa
  designNm3h: number;
  /** naar de brander (telt mee in het brandermengsel) of via een nozzle in een kamerzone */
  entry: 'burner' | { zone: number };
  lelAnalyzer?: boolean;
}

export interface SectionCfg {
  name: string;
  rInner: number; // m
  length: number; // m
  zones: number;
  layers: Layer[];
  shellThickness: number;
  /** telt mee voor de verblijftijd in de verbrandingskamer */
  chamber: boolean;
}

export interface ToConfig {
  ambient: { T: number; rh: number; P: number };
  naturalGas: {
    composition: CompositionInput; pSupply: number; pcvSet: number; T: number;
    xvCv: number; fcvCv: number; bypassCv: number; nozzleDp: number; designNm3h: number;
  };
  pilot: { pcvSet: number; orificeCv: number; xvCv: number; minNm3h: number; airPcvSet: number; airOrificeCv: number };
  instrumentAir: { P: number };
  air: { fan: FanCfg; inletDamperCv: number; registerDp: number; designNm3h: number };
  wasteGases: LineCfg[];
  /** secties van onder (brander) naar boven (schoorsteen) */
  sections: SectionCfg[];
  overpressureLimit: number; // Pa boven atmosferisch
  burner: Omit<BurnerCfg, 'designAir' | 'pilotMin'>;
  /** optionele afgassenketel (niet in TO-101) */
  boiler: (BoilerCfg & { gasVolume: number; dpGas: number }) | null;
  exit: { idFan: FanCfg | null; damperCv: number | null; exitK: number };
  combustion: { kMix: number; fNOscale: number; fSO3: number };
  /** volume tussen de blokkleppen XV-101A/B (valve proving, PT-104) [m³] */
  vpsVolume: number;
}

export const NATURAL_GAS_H: CompositionInput = {
  basis: 'mol',
  components: { CH4: 89.5, C2H6: 6.0, C3H8: 1.5, nC4H10: 0.4, CO2: 1.5, N2: 1.1 },
};

const DENSE: Layer = { name: 'dense castable', thickness: 0.1, k: 1.3, rho: 2200, cp: 1000, nodes: 3 };
const INSUL: Layer = { name: 'insulating castable', thickness: 0.15, k: 0.22, rho: 900, cp: 1000, nodes: 3 };

export const DEFAULT_TO: ToConfig = {
  ambient: { T: cToK(25), rh: 0.7, P: P_ATM },
  naturalGas: {
    composition: NATURAL_GAS_H, pSupply: psig(120), pcvSet: psig(20), T: cToK(25),
    xvCv: 100, fcvCv: 10, bypassCv: 25, nozzleDp: 10000, designNm3h: 200,
  },
  pilot: { pcvSet: psig(10), orificeCv: 0.12, xvCv: 8, minNm3h: 1.5, airPcvSet: psig(15), airOrificeCv: 1.17 },
  instrumentAir: { P: psig(120) },
  air: {
    fan: {
      q: [0, 0.6, 1.2, 1.6, 2.0, 2.3], dp: [4500, 4600, 4300, 3800, 3000, 2200], eff: [0.3, 0.62, 0.78, 0.8, 0.74, 0.6],
      rhoDesign: 1.18, accelTime: 15, coastTau: 20, minSpeed: 0.1, ratedPowerKW: 15,
    },
    inletDamperCv: 6000, registerDp: 1500, designNm3h: 6000,
  },
  wasteGases: [
    {
      tag: '130', name: 'Organoleptic tower vent', pSupply: mbargToPa(30), T: cToK(45), xvCv: 4000, xvFailPos: 1,
      nozzleDp: 3000, designNm3h: 3000, entry: { zone: 1 },
      composition: { basis: 'mol', components: { N2: 71.2, O2: 18.9, Ar: 0.85, H2O: 9.0, 'n-hexane': 0.03, isobutane: 0.02, C2H4: 0.01, 'methyl mercaptan': 0.002, 'dimethyl sulfide': 0.001 } },
    },
    {
      tag: '131', name: 'R-701 dryer vent', pSupply: mbargToPa(80), T: cToK(70), xvCv: 1500, xvFailPos: 1,
      nozzleDp: 8000, designNm3h: 700, entry: { zone: 1 },
      composition: { basis: 'mol', components: { N2: 97.2, 'n-hexane': 1.2, isobutane: 0.8, C2H4: 0.3, H2O: 0.5, C2H5Cl: 0.01 } },
    },
  ],
  sections: [
    { name: 'burner', rInner: 0.55, length: 1.5, zones: 1, layers: [DENSE, INSUL], shellThickness: 0.008, chamber: false },
    { name: 'waste inlet', rInner: 0.55, length: 1.5, zones: 1, layers: [DENSE, INSUL], shellThickness: 0.008, chamber: true },
    { name: 'combustion chamber', rInner: 0.9, length: 6, zones: 3, layers: [DENSE, INSUL], shellThickness: 0.01, chamber: true },
    { name: 'stack', rInner: 0.55, length: 10, zones: 2, layers: [{ ...DENSE, thickness: 0.075, nodes: 2 }, { ...INSUL, thickness: 0.05, nodes: 2 }], shellThickness: 0.008, chamber: false },
  ],
  overpressureLimit: 5000,
  burner: { designKW: 2000, minFire: 0.03, phiLeanCold: 0.25, phiLeanHot: 0.06, phiRich: 2.5, blowOff: 1.25, tAutoIgnition: cToK(750) },
  boiler: null,
  exit: { idFan: null, damperCv: null, exitK: 1.5 },
  combustion: { kMix: 40, fNOscale: 1, fSO3: 0.02 },
  vpsVolume: 0.004,
};

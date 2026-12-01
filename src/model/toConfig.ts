/**
 * Ontwerpgegevens van de thermische naverbrander (default-installatie voor de OTS).
 *
 *   afgas A (VOC-lucht, droger)  ─┐
 *   afgas B (N2-procesafgas)     ─┤→ verbrandingskamer (4 zones, 850 °C, ≥ 2 s) → afgassenketel (10 barg stoom) → ID-fan → schoorsteen
 *   aardgas + waakvlam + FD-lucht ─┘   (brander met UV-scanner)
 *
 * Alle waarden zijn plausibele ontwerpwaarden voor een installatie van ~2 MW (aardgas) + ~0,8 MW (afgassen) en moeten
 * vervangen worden door de gegevens van de echte installatie (datasheets, P&ID, warmtebalans van de leverancier).
 */
import type { CompositionInput } from './thermo/mixture';
import type { FanCfg } from './equipment/fan';
import type { BoilerCfg } from './equipment/boiler';
import type { Layer } from './equipment/refractory';
import type { BurnerCfg } from './equipment/burner';
import { P_ATM, cToK, mbargToPa } from './units';

export interface LineCfg {
  tag: string;
  name: string;
  composition: CompositionInput;
  pSupply: number; // Pa abs (voedingsdruk; scenario kan dit wijzigen)
  T: number; // K
  xvCv: number;
  fcvCv: number;
  fcvCharact?: 'EQUAL_PCT' | 'LINEAR' | 'BUTTERFLY';
  /** drukval nozzle/plenum bij ontwerpdebiet */
  nozzleDp: number; // Pa
  designNm3h: number;
  /** naar de brander (telt mee in het brandermengsel) of als lans/plenum in een kamerzone */
  entry: 'burner' | { zone: number };
  /** LEL-analyser op de lijn */
  lelAnalyzer?: boolean;
}

export interface ToConfig {
  ambient: { T: number; rh: number; P: number };
  naturalGas: { composition: CompositionInput; pHeader: number; T: number; xvCv: number; fcvCv: number; nozzleDp: number; designNm3h: number };
  pilot: { pHeader: number; orificeCv: number; xvCv: number; minNm3h: number };
  air: { fan: FanCfg; valveCv: number; registerDp: number; designNm3h: number };
  wasteGases: LineCfg[];
  chamber: { rInner: number; length: number; zones: number; layers: Layer[]; shellThickness: number; overpressureLimit: number };
  burner: Omit<BurnerCfg, 'designAir' | 'pilotMin'>;
  boiler: (BoilerCfg & { gasVolume: number; dpGas: number }) | null;
  exit: { idFan: FanCfg | null; damperCv: number; stackHeight: number; stackDiameter: number; stackK: number };
  /** kalibratie verbrandingsmodel */
  combustion: { kMix: number; fNOscale: number; fSO3: number };
}

export const NATURAL_GAS_H: CompositionInput = {
  basis: 'mol',
  components: { CH4: 89.5, C2H6: 6.0, C3H8: 1.5, nC4H10: 0.4, CO2: 1.5, N2: 1.1 },
};

export const DEFAULT_TO: ToConfig = {
  ambient: { T: cToK(15), rh: 0.6, P: P_ATM },
  naturalGas: { composition: NATURAL_GAS_H, pHeader: mbargToPa(3000), T: cToK(15), xvCv: 40, fcvCv: 5, nozzleDp: 10000, designNm3h: 220 },
  pilot: { pHeader: mbargToPa(500), orificeCv: 0.28, xvCv: 5, minNm3h: 3 },
  air: {
    fan: {
      q: [0, 0.4, 0.8, 1.0, 1.2, 1.4], dp: [5500, 5600, 5200, 4600, 3700, 2400], eff: [0.3, 0.6, 0.78, 0.8, 0.75, 0.6],
      rhoDesign: 1.22, accelTime: 15, coastTau: 20, minSpeed: 0.25, ratedPowerKW: 11,
    },
    valveCv: 2000, registerDp: 2500, designNm3h: 3500,
  },
  wasteGases: [
    {
      tag: 'WG-A', name: 'VOC vent (dryer exhaust)', pSupply: mbargToPa(60), T: cToK(35), xvCv: 8000, fcvCv: 6000, fcvCharact: 'BUTTERFLY',
      nozzleDp: 2000, designNm3h: 4000, entry: { zone: 0 }, lelAnalyzer: true,
      composition: { basis: 'mol', components: { N2: 77.4, O2: 20.6, H2O: 1.25, Ar: 0.4, toluene: 0.15, 'ethyl acetate': 0.1, acetone: 0.1 } },
    },
    {
      tag: 'WG-B', name: 'Process off-gas (N2 based)', pSupply: mbargToPa(300), T: cToK(40), xvCv: 30, fcvCv: 40, fcvCharact: 'EQUAL_PCT',
      nozzleDp: 5000, designNm3h: 250, entry: { zone: 0 }, lelAnalyzer: false,
      composition: { basis: 'mol', components: { N2: 72, H2: 12, CH4: 7, CO: 4, CO2: 3, H2S: 0.4, NH3: 0.3, H2O: 1.3 } },
    },
  ],
  chamber: {
    rInner: 0.9, length: 7, zones: 4, shellThickness: 0.01, overpressureLimit: 5000,
    layers: [
      { name: 'dense castable', thickness: 0.15, k: 1.3, rho: 2200, cp: 1000, nodes: 4 },
      { name: 'insulating castable', thickness: 0.15, k: 0.22, rho: 900, cp: 1000, nodes: 3 },
    ],
  },
  burner: { designKW: 2200, minFire: 0.03, phiLeanCold: 0.25, phiLeanHot: 0.12, phiRich: 2.5, blowOff: 1.25, tAutoIgnition: cToK(750) },
  boiler: {
    shellD: 1.8, shellL: 4.5, tubeTop: 1.15, ltLow: 1.15, ltHigh: 1.55, uaNom: 6.2, gasNom: 1.94, pDesign: mbargToPa(13000),
    fwCv: 3, steamCv: 50, fwPumpP: mbargToPa(19000), fwT: cToK(105), headerP: mbargToPa(8000), gasVolume: 3.5, dpGas: 1000,
  },
  exit: {
    idFan: {
      q: [0, 1.5, 3, 4, 5, 5.5], dp: [3600, 3700, 3500, 3100, 2500, 2000], eff: [0.3, 0.65, 0.8, 0.78, 0.7, 0.6],
      rhoDesign: 0.68, accelTime: 20, coastTau: 30, minSpeed: 0.2, ratedPowerKW: 30,
    },
    damperCv: 20000, stackHeight: 25, stackDiameter: 0.7, stackK: 3,
  },
  combustion: { kMix: 40, fNOscale: 1, fSO3: 0.02 },
};

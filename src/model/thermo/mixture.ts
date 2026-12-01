/**
 * Mengsels: een samenstelling is een `Comp` = { species-id: hoeveelheid }. Dezelfde functies werken voor
 * molhoeveelheden [kmol] en molstromen [kmol/s] (enthalpie dan in kJ resp. kW).
 */
import { AIR_DRY, NM3_PER_KMOL, P_ATM, R, T0, clamp } from '../units';
import { completeCombustion, getSpecies, type Species } from './species';
import { type Atoms } from './formula';

export type Comp = Record<string, number>;
export type Basis = 'mol' | 'vol' | 'mass';

/** invoer zoals in Combus: componenten met een getal in mol-, vol- of massa-% (hoeft niet tot 100 op te tellen) */
export interface CompositionInput {
  basis: Basis;
  components: Record<string, number>; // sleutel = naam, alias of formule (bv. 'CH4', 'toluene', '(CH3)2CO')
}

export const sp = getSpecies;

export function total(c: Comp): number {
  let s = 0;
  for (const k in c) s += c[k];
  return s;
}
export function scale(c: Comp, f: number): Comp {
  const o: Comp = {};
  for (const k in c) o[k] = c[k] * f;
  return o;
}
export function add(a: Comp, b: Comp, fb = 1): Comp {
  const o: Comp = { ...a };
  for (const k in b) o[k] = (o[k] ?? 0) + b[k] * fb;
  return o;
}
export function addInto(a: Comp, b: Comp, fb = 1): void {
  for (const k in b) a[k] = (a[k] ?? 0) + b[k] * fb;
}
export function normalize(c: Comp): Comp {
  const t = total(c);
  return t > 0 ? scale(c, 1 / t) : { ...c };
}
export function clean(c: Comp, eps = 0): Comp {
  const o: Comp = {};
  for (const k in c) if (c[k] > eps) o[k] = c[k];
  return o;
}

/** genormaliseerde molfracties uit invoer in mol/vol/massa-%; sleutels worden species-id's */
export function toMoleFractions(inp: CompositionInput): Comp {
  const o: Comp = {};
  for (const [key, v] of Object.entries(inp.components)) {
    if (!(v > 0)) continue;
    const s = getSpecies(key);
    o[s.id] = (o[s.id] ?? 0) + (inp.basis === 'mass' ? v / s.mw : v);
  }
  return normalize(o);
}
/** massafracties uit molfracties */
export function toMassFractions(x: Comp): Comp {
  const o: Comp = {};
  for (const k in x) o[k] = x[k] * getSpecies(k).mw;
  return normalize(o);
}

export function molarMass(c: Comp): number {
  const t = total(c);
  if (t <= 0) return 28.96;
  let m = 0;
  for (const k in c) m += c[k] * getSpecies(k).mw;
  return m / t;
}
export const massOf = (c: Comp): number => total(c) * molarMass(c);

/** totale enthalpie (incl. vormingsenthalpie) [kJ of kW] */
export function enthalpy(c: Comp, T: number): number {
  let h = 0;
  for (const k in c) if (c[k] !== 0) h += c[k] * getSpecies(k).h(T);
  return h;
}
/** totale warmtecapaciteit [kJ/K of kW/K] */
export function heatCapacity(c: Comp, T: number): number {
  let s = 0;
  for (const k in c) if (c[k] !== 0) s += c[k] * getSpecies(k).cp(T);
  return s;
}
/** temperatuur bij gegeven totale enthalpie (Newton, begrensd 200..4000 K) */
export function temperatureFromH(c: Comp, H: number, Tguess = 1000): number {
  let T = clamp(Tguess, 200, 4000);
  for (let i = 0; i < 50; i++) {
    const cp = heatCapacity(c, T);
    if (cp <= 0) return T;
    const dT = (H - enthalpy(c, T)) / cp;
    T = clamp(T + clamp(dT, -800, 800), 200, 4000);
    if (Math.abs(dT) < 2e-3) break;
  }
  return T;
}

/** elementenbalans [kmol atomen] */
export function elements(c: Comp): Atoms {
  const o: Atoms = {};
  for (const k in c) {
    const a = getSpecies(k).atoms;
    for (const el in a) o[el] = (o[el] ?? 0) + a[el] * c[k];
  }
  return o;
}

/** stoichiometrische O2-behoefte van het mengsel (netto; O2 in het mengsel trekt af) */
export function stoichO2(c: Comp): number {
  let s = 0;
  for (const k in c) {
    const spc = getSpecies(k);
    if (spc.combustible) s += c[k] * completeCombustion(spc.atoms).o2;
  }
  return s - (c.O2 ?? 0);
}
/** brandbare O2-behoefte zonder rekening te houden met de vrije O2 in het mengsel */
export function o2Demand(c: Comp): number {
  return stoichO2(c) + (c.O2 ?? 0);
}

/** LHV-stroom [kW of kJ] */
export function heatRelease(c: Comp): number {
  let s = 0;
  for (const k in c) s += c[k] * getSpecies(k).lhv;
  return s;
}
/** onderste stookwaarde [kJ/kmol en kJ/kg en MJ/Nm³] */
export function lhvOf(x: Comp): { kJkmol: number; kJkg: number; MJNm3: number } {
  const t = total(x);
  const kmol = t > 0 ? heatRelease(x) / t : 0;
  return { kJkmol: kmol, kJkg: kmol / molarMass(x), MJNm3: kmol / NM3_PER_KMOL / 1000 };
}
/** Wobbe-index [MJ/Nm³] op LHV-basis (relatieve dichtheid t.o.v. lucht) */
export function wobbe(x: Comp): number {
  return lhvOf(x).MJNm3 / Math.sqrt(molarMass(x) / 28.9647);
}

/**
 * Vochtige verbrandingslucht. rh = relatieve vochtigheid 0..1 bij T [K], P [Pa].
 * Verzadigingsdruk: Magnus (boven water).
 */
export function humidAir(rh = 0.6, T = 288.15, P = P_ATM): Comp {
  const tc = T - T0;
  const psat = 610.94 * Math.exp((17.625 * tc) / (tc + 243.04));
  const xw = clamp((rh * psat) / P, 0, 0.2);
  const o: Comp = { ...scale(AIR_DRY as Comp, 1 - xw), H2O: xw };
  return normalize(o);
}

export function density(c: Comp, T: number, P: number): number {
  return (P * molarMass(c)) / (R * 1000 * T);
}

/** natte en droge volume-% voor weergave */
export function volPct(c: Comp, dry = false): Comp {
  const x: Comp = { ...c };
  if (dry) delete x.H2O;
  return scale(normalize(x), 100);
}
/** O2-correctie van een emissieconcentratie naar referentie-O2 (droog), bv. 11 % voor verbrandingsinstallaties */
export function correctToO2(conc: number, o2DryPct: number, ref = 11): number {
  return o2DryPct >= 20.9 ? Infinity : (conc * (20.9 - ref)) / (20.9 - o2DryPct);
}

// ─── Explosiegrenzen ─────────────────────────────────────────────────────────────────────────────────────────────────
export interface Flammability {
  /** fractie brandbare stoffen in het mengsel */
  xComb: number;
  /** LFL/UFL van het brandbare deel (Le Chatelier), gecorrigeerd voor temperatuur (Zabetakis) */
  lfl: number;
  ufl: number;
  /** xComb / LFL  (≥ 1 → ontvlambaar indien ook ≤ UFL) */
  lflRatio: number;
  flammable: boolean;
  /** %LEL zoals een explosiemeter het toont (0..100+) */
  pctLEL: number;
}
/**
 * Le Chatelier op de brandbare fractie; temperatuurcorrectie Zabetakis: L_T = L_25·(1 − 7,21e-4·(T−25)), U_T = U_25·(1 + 7,21e-4·(T−25)).
 * Zuurstoftekort wordt niet apart gemodelleerd: alleen de verhouding brandstof/totaal telt (lucht als oxidant verondersteld).
 */
export function flammability(c: Comp, T = 298.15): Flammability {
  const t = total(c);
  let comb = 0, invL = 0, invU = 0;
  for (const k in c) {
    const s: Species = getSpecies(k);
    if (!s.combustible || s.lfl == null || c[k] <= 0) continue;
    comb += c[k];
  }
  if (t <= 0 || comb <= 0) return { xComb: 0, lfl: 1, ufl: 1, lflRatio: 0, flammable: false, pctLEL: 0 };
  for (const k in c) {
    const s = getSpecies(k);
    if (!s.combustible || s.lfl == null || c[k] <= 0) continue;
    invL += c[k] / comb / s.lfl;
    invU += c[k] / comb / (s.ufl ?? 1);
  }
  const dT = T - 298.15;
  const lfl = Math.max(1e-4, (1 / invL) * (1 - 7.21e-4 * dT));
  const ufl = Math.min(1, (1 / invU) * (1 + 7.21e-4 * dT));
  const xComb = comb / t;
  return { xComb, lfl, ufl, lflRatio: xComb / lfl, flammable: xComb >= lfl && xComb <= ufl, pctLEL: (100 * xComb) / lfl };
}

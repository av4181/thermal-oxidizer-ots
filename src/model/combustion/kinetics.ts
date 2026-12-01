/**
 * Kinetiek en evenwichten voor de naverbrander (thermische oxidatie, 600–1300 °C).
 *
 *  - VOC-destructie: globale eerste-orde k = A·exp(−E/RT) per component (Lee et al. 1982, zie species.ts).
 *  - CO-uitbrand: Howard, Williams & Fine (1973): −d[CO]/dt = 1,3·10¹⁴·[CO][O2]^½[H2O]^½·exp(−30 000 cal/mol / RT)  (mol/cm³, s).
 *  - Thermische NO: Zeldovich, eerste stap snelheidsbepalend met O in evenwicht met O2 (Turns, *An Introduction to Combustion*):
 *      d[NO]/dt = 2·k1·[O]eq·[N2],  k1 = 1,8·10¹⁴·exp(−38 370/T) cm³/mol/s,
 *      p_O,eq = Kp·√p_O2 met Kp van ½O2 ⇌ O uit de NASA-polynomen.
 *  - Deacon-evenwicht 4 HCl + O2 ⇌ 2 Cl2 + 2 H2O uit de NASA-polynomen (ΔG°).
 *  - Zuurdauwpunt (H2SO4): Verhoff & Banchero (1974).
 */
import { R } from '../units';
import { getSpecies, type Species } from '../thermo/species';

/** eerste-orde destructieconstante [1/s] */
export function kDestruction(s: Species, T: number): number {
  if (!s.kin) return 0;
  return s.kin.A * Math.exp(-s.kin.E / (R * T));
}

/** temperatuur voor een destructierendement (bv. 0,99) bij verblijftijd tau [s] in propstroom → [K] */
export function tempForDRE(s: Species, dre: number, tau: number): number {
  if (!s.kin) return NaN;
  const k = -Math.log(1 - dre) / tau;
  return s.kin.E / (R * Math.log(s.kin.A / k));
}

/** molconcentratie [mol/cm³] van een component met molfractie x bij T [K], P [Pa] */
const molPerCm3 = (x: number, T: number, P: number): number => (x * P) / (8.314462618 * T) / 1e6;

/** pseudo-eerste-orde snelheidsconstante voor CO-oxidatie [1/s] (Howard 1973) */
export function kCO(T: number, P: number, xO2: number, xH2O: number): number {
  if (xO2 <= 0) return 0;
  const o2 = molPerCm3(xO2, T, P), h2o = molPerCm3(Math.max(xH2O, 1e-4), T, P);
  return 1.3e14 * Math.sqrt(o2) * Math.sqrt(h2o) * Math.exp(-15098 / T);
}

/** thermische NO-vormingssnelheid [kmol/m³/s] (= mol/L/s… zie eenheden: mol/cm³/s × 1000 → kmol/m³/s) */
export function thermalNORate(T: number, P: number, xO2: number, xN2: number): number {
  if (xO2 <= 0 || xN2 <= 0 || T < 1200) return 0;
  const n2 = molPerCm3(xN2, T, P);
  const pAtm = P / 101325;
  const oEq = molPerCm3((kpO(T) * Math.sqrt(xO2 * pAtm)) / pAtm, T, P);
  const k1 = 1.8e14 * Math.exp(-38370 / T);
  return 2 * k1 * oEq * n2 * 1000; // mol/cm³/s → kmol/m³/s
}

/**
 * Omzettingsfractie brandstofstikstof → NO (rest → N2). Empirisch, afhankelijk van de lokale zuurstof:
 * ~0,15 bij 1 % O2, ~0,45 bij 3 %, ~0,6 bij overmaat. Kalibreerbaar via `scale`.
 */
export function fuelNConversion(xO2: number, scale = 1): number {
  return Math.min(1, scale * 0.65 * (xO2 / (xO2 + 0.012)) * (xO2 > 0.001 ? 1 : 0.2));
}

/** ΔG°/RT van een reactie uit de NASA-polynomen (standaardtoestand 1 atm) */
export function dGRT(nu: Record<string, number>, T: number): number {
  let g = 0;
  for (const [k, v] of Object.entries(nu)) {
    const s = getSpecies(k);
    if (!s.s) throw new Error(`geen entropie voor ${k}`);
    g += v * (s.h(T) - T * s.s(T));
  }
  return g / (R * T);
}

/** Kp (atm^½) van ½O2 ⇌ O */
export function kpO(T: number): number {
  return Math.exp(-dGRT({ O: 1, O2: -0.5 }, T));
}

/** Kp (atm^−½) van NO + ½O2 ⇌ NO2 */
export function kpNO2(T: number): number {
  return Math.exp(-dGRT({ NO2: 1, NO: -1, O2: -0.5 }, T));
}

/** evenwichtsconstante Kp (atm-basis) van 4HCl + O2 ⇌ 2Cl2 + 2H2O */
export function kpDeacon(T: number): number {
  return Math.exp(-dGRT({ Cl2: 2, H2O: 2, HCl: -4, O2: -1 }, T));
}

/**
 * Deacon-evenwicht in een gasmengsel (molhoeveelheden). Geeft de verschuiving ξ (mol Cl2 gevormd; negatief = Cl2 → HCl).
 * Opgelost met bisectie op ξ binnen de grenzen van de beschikbare stoffen.
 */
export function deaconShift(n: { HCl: number; O2: number; Cl2: number; H2O: number; total: number }, T: number, Patm = 1): number {
  const Kp = kpDeacon(T);
  const f = (xi: number): number => {
    const hcl = n.HCl - 2 * xi, o2 = n.O2 - 0.5 * xi, cl2 = n.Cl2 + xi, h2o = n.H2O + xi, tot = n.total - 0.5 * xi;
    // ln Q − ln K, Q = (yCl2² yH2O²)/(yHCl⁴ yO2) · P⁻¹
    return 2 * Math.log(cl2) + 2 * Math.log(h2o) - 4 * Math.log(hcl) - Math.log(o2) + Math.log(tot) - Math.log(Patm) - Math.log(Kp);
  };
  let lo = -Math.min(n.Cl2, n.H2O) * (1 - 1e-9);
  let hi = Math.min(n.HCl / 2, 2 * n.O2) * (1 - 1e-9);
  if (!(hi > lo)) return 0;
  if (n.Cl2 + n.HCl <= 0) return 0;
  for (let i = 0; i < 80; i++) {
    const m = (lo + hi) / 2;
    const v = f(m);
    if (!Number.isFinite(v)) { if (m > 0) hi = m; else lo = m; continue; }
    if (v > 0) hi = m; else lo = m;
  }
  return (lo + hi) / 2;
}

/**
 * Zuurdauwpunt H2SO4 [K] – Verhoff & Banchero (1974):
 * 1000/T = 2,276 − 0,0294·ln(pH2O) − 0,0858·ln(pSO3) + 0,0062·ln(pH2O)·ln(pSO3),  p in mmHg.
 */
export function acidDewPoint(xH2O: number, xSO3: number, P = 101325): number {
  if (xSO3 <= 1e-9 || xH2O <= 0) return NaN;
  const mm = P / 133.322;
  const lw = Math.log(xH2O * mm), ls = Math.log(xSO3 * mm);
  return 1000 / (2.276 - 0.0294 * lw - 0.0858 * ls + 0.0062 * lw * ls);
}
/** waterdauwpunt [K] (Magnus) */
export function waterDewPoint(xH2O: number, P = 101325): number {
  const pw = xH2O * P;
  if (pw <= 0) return NaN;
  const a = Math.log(pw / 610.94);
  return (243.04 * a) / (17.625 - a) + 273.15;
}

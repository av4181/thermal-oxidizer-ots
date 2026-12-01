/**
 * Eenheden en constanten.
 * Intern rekent het model in: K, Pa (absoluut), kmol/s, kg/s, kJ/kmol, kW (= kJ/s), m, m², m³, s.
 * Omzettingen naar ingenieurseenheden (°C, mbarg, Nm³/h, kg/h) gebeuren aan de rand (getters, DCS-laag).
 */
export const R = 8.314462618; // kJ/kmol/K  (= J/mol/K)
export const P_ATM = 101325; // Pa
export const T0 = 273.15; // K
/** referentietoestand voor enthalpie (vormingsenthalpie bij 25 °C) */
export const T_REF = 298.15; // K
/** normaal-kubieke meter: 0 °C, 1,01325 bar (DIN 1343) */
export const NM3_PER_KMOL = (R * T0) / P_ATM * 1000; // 22,414 m³/kmol
export const SIGMA = 5.670374419e-8; // W/m²/K⁴
export const G = 9.80665; // m/s²
/** samenstelling droge lucht (mol-fractie) */
export const AIR_DRY: Readonly<Record<string, number>> = { N2: 0.78084, O2: 0.209476, Ar: 0.00934, CO2: 0.000344 };

export const clamp = (v: number, lo: number, hi: number): number => Math.min(hi, Math.max(lo, v));
export const cToK = (c: number): number => c + T0;
export const kToC = (k: number): number => k - T0;
/** Pa absoluut → mbar gauge */
export const paToMbarg = (p: number): number => (p - P_ATM) / 100;
export const mbargToPa = (m: number): number => P_ATM + m * 100;
export const kmolsToNm3h = (n: number): number => n * NM3_PER_KMOL * 3600;
export const nm3hToKmols = (q: number): number => q / NM3_PER_KMOL / 3600;
/** eerste-orde-filter: exacte discretisatie */
export const lag = (y: number, u: number, tau: number, dt: number): number => (tau <= 0 ? u : y + (u - y) * (1 - Math.exp(-dt / tau)));

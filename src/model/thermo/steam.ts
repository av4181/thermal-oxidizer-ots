/**
 * Verzadigd water/stoom voor de afgassenketel (waste heat boiler). Tabel IAPWS-IF97 (steamData.ts, 10–330 °C),
 * kubische spline in ln P. Eenheden: P [Pa abs], T [K], ρ [kg/m³], h/u [kJ/kg].
 */
import { SAT_TABLE } from './steamData';
import { Spline } from '../spline';
import { T0, clamp } from '../units';

const lnP = SAT_TABLE.map((r) => Math.log(r[1]));
const col = (i: number): Spline => new Spline(lnP, SAT_TABLE.map((r) => r[i]));
const S_T = col(0), S_RL = col(2), S_RV = new Spline(lnP, SAT_TABLE.map((r) => Math.log(r[3]))), S_HL = col(4), S_HV = col(5), S_UL = col(6), S_UV = col(7);
const T_SPLINE = new Spline(SAT_TABLE.map((r) => r[0]), lnP);
export const P_MIN = SAT_TABLE[0][1];
export const P_MAX = SAT_TABLE[SAT_TABLE.length - 1][1];

export interface SatProps { P: number; T: number; rhoL: number; rhoV: number; hL: number; hV: number; uL: number; uV: number }
export function satP(P: number): SatProps {
  const x = Math.log(clamp(P, P_MIN, P_MAX));
  return { P, T: S_T.at(x) + T0, rhoL: S_RL.at(x), rhoV: Math.exp(S_RV.at(x)), hL: S_HL.at(x), hV: S_HV.at(x), uL: S_UL.at(x), uV: S_UV.at(x) };
}
export const pSat = (T: number): number => Math.exp(T_SPLINE.at(clamp(T - T0, 10, 330)));
export const tSat = (P: number): number => satP(P).T;
/** enthalpie onderkoeld water (voedingswater) [kJ/kg], benadering cp = 4,19 → 4,5 boven 150 °C */
export const hWater = (T: number): number => { const c = T - T0; return c <= 150 ? 4.19 * c : 628.5 + 4.35 * (c - 150); };

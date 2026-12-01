/**
 * Regel-/afsluitklep voor gassen (ISA-75.01 / IEC 60534-2-1, samendrukbare stroming):
 *
 *   w [kg/h] = N6 · Cv · Y · √(x · P1 · ρ1),   N6 = 27,3 (P1 in bar, ρ1 in kg/m³)
 *   x = ΔP/P1,  Y = 1 − x / (3·Fγ·xT),  x ≤ Fγ·xT (gesmoord),  Fγ = γ/1,4
 *
 * De actuator (ramp / eerste orde, fail-positie, vastzitten, lek) is dezelfde als `Valve` in deltav-ots, zodat
 * DCS-blokken (AO/DO) beide klepsoorten op dezelfde manier aansturen.
 */
import type { Malfunctional, MalfunctionDef } from './malfunction';
import { clamp } from '../units';

export type GasCharact = 'LINEAR' | 'EQUAL_PCT' | 'QUICK_OPEN' | 'BUTTERFLY';

export interface GasValveCfg {
  cv: number; // US gpm/√psi bij volledig open
  charact?: GasCharact;
  rangeability?: number; // equal-% (default 50)
  xT?: number; // drukverhoudingsfactor (globe 0,7; vlinderklep 0,35)
  openTime?: number; // s volle slag
  closeTime?: number;
  failPos?: number; // 0 = fail closed (FC), 1 = fail open (FO)
  /** minimale lekkage-Cv in gesloten stand (fractie van cv), klasse IV ≈ 1e-4 */
  seatLeak?: number;
}

export function gasOpening(ch: GasCharact, x: number, R = 50): number {
  const v = clamp(x, 0, 1);
  switch (ch) {
    case 'LINEAR': return v;
    case 'EQUAL_PCT': return v <= 0 ? 0 : (R ** (v - 1) - 1 / R) / (1 - 1 / R) ; // 0 bij dicht, 1 bij open
    case 'QUICK_OPEN': return Math.sqrt(v);
    case 'BUTTERFLY': return 1 - Math.cos((v * Math.PI) / 2) ** 1.6; // klassieke S-curve van een vlinderklep (0..90°)
  }
}

/** massastroom [kg/s] door een opening met effectieve Cv; P in Pa abs, rho1 in kg/m³ bij P1; negatief bij terugstroming */
export function gasFlowCv(cv: number, p1: number, p2: number, rho1: number, rho2 = rho1, gamma = 1.4, xT = 0.7): number {
  if (cv <= 0 || p1 === p2) return 0;
  if (p2 > p1) return -gasFlowCv(cv, p2, p1, rho2, rho1, gamma, xT);
  const Fg = gamma / 1.4;
  const x = Math.min((p1 - p2) / p1, Fg * xT);
  const Y = 1 - x / (3 * Fg * xT);
  const wKgh = 27.3 * cv * Y * Math.sqrt(x * (p1 / 1e5) * rho1);
  return wKgh / 3600;
}

/** Cv in serie: 1/Cv² = Σ 1/Cv_i² */
export function cvSeries(...cvs: number[]): number {
  let s = 0;
  for (const c of cvs) { if (c <= 0) return 0; s += 1 / (c * c); }
  return 1 / Math.sqrt(s);
}

export class GasValve implements Malfunctional {
  /** stuursignaal 0..1 (DCS) */
  signal = 0;
  /** werkelijke steelstand 0..1 */
  vsp: number;
  airFail = false;
  /** instrumentlucht weg op installatieniveau (gezet door de installatie) */
  iaLoss = false;
  stuck = false;
  leak = 0;
  readonly cfg: Required<GasValveCfg>;
  constructor(readonly tag: string, c: GasValveCfg, vsp0 = 0) {
    this.cfg = { charact: 'EQUAL_PCT', rangeability: 50, xT: 0.7, openTime: 10, closeTime: 10, failPos: 0, seatLeak: 1e-4, ...c };
    this.vsp = vsp0;
    this.signal = vsp0;
  }
  get required(): number { return this.airFail || this.iaLoss ? this.cfg.failPos : clamp(this.signal, 0, 1); }
  get open(): boolean { return this.vsp > 0.98; }
  get closed(): boolean { return this.vsp < 0.02; }
  step(dt: number): void {
    if (this.stuck) return;
    const req = this.required;
    const rate = dt / Math.max(req > this.vsp ? this.cfg.openTime : this.cfg.closeTime, 1e-3);
    this.vsp = clamp(this.vsp + clamp(req - this.vsp, -rate, rate), 0, 1);
  }
  /** effectieve Cv bij de huidige stand */
  get cv(): number {
    const op = gasOpening(this.cfg.charact, this.vsp, this.cfg.rangeability);
    return this.cfg.cv * Math.max(op + this.leak, this.cfg.seatLeak);
  }
  flow(p1: number, p2: number, rho1: number, rho2 = rho1, gamma = 1.4): number {
    return gasFlowCv(this.cv, p1, p2, rho1, rho2, gamma, this.cfg.xT);
  }
  malfunctions(): MalfunctionDef[] {
    return [
      { id: 'airFail', label: 'Loss of instrument air (fail position)', min: 0, max: 1, default: 0 },
      { id: 'stuck', label: 'Stem stuck', min: 0, max: 1, default: 0 },
      { id: 'leak', label: 'Internal leakage / passing (fraction of Cv)', min: 0, max: 0.5, default: 0 },
    ];
  }
  setMalfunction(id: string, v: number): void {
    if (id === 'airFail') this.airFail = v >= 0.5;
    else if (id === 'stuck') this.stuck = v >= 0.5;
    else if (id === 'leak') this.leak = clamp(v, 0, 0.5);
  }
  getMalfunction(id: string): number {
    return id === 'airFail' ? +this.airFail : id === 'stuck' ? +this.stuck : id === 'leak' ? this.leak : 0;
  }
}

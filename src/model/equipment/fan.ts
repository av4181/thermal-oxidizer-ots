/**
 * Centrifugaalventilator (verbrandingsluchtventilator FD of rookgasventilator ID).
 *
 *  - Karakteristiek Δp_tot(Q) bij nominaal toerental als spline; affiniteitswetten: Δp(Q, n) = n²·Δp_nom(Q/n), ρ-correctie Δp ∝ ρ.
 *  - Asvermogen P = Q·Δp/η(Q/n) met η-curve.
 *  - Toerental: frequentieregelaar (VFD) met aanloop-/uitlooptijd; motor uit → uitlopen met tijdconstante.
 *  - Stilstaande waaier = weerstand Δp = −k·Q|Q| (natuurlijke trek kan er nog lucht door trekken).
 *  - Malfuncties: trip, VFD vast, lagerschade (extra wrijving/vermogen), vervuilde waaier (lagere opvoerhoogte).
 */
import { Spline } from '../spline';
import { clamp } from '../units';
import type { Malfunctional, MalfunctionDef } from './malfunction';

export interface FanCfg {
  /** nominaal volumedebiet-punten [m³/s] en totale drukverhoging [Pa] bij nominaal toerental en ontwerpdichtheid */
  q: number[];
  dp: number[];
  eff?: number[]; // rendement per q-punt (default 0,75)
  rhoDesign: number; // kg/m³
  accelTime?: number; // s van 0 naar 100 % (VFD)
  coastTau?: number; // s uitloop
  minSpeed?: number; // fractie, minimaal VFD-toerental
  /** weerstand stilstaande ventilator: Δp = kStop·Q² [Pa/(m³/s)²] */
  kStop?: number;
  ratedPowerKW?: number;
}

export class Fan implements Malfunctional {
  /** commando's (DCS) */
  run = false;
  speedCmd = 1; // 0..1 (VFD-referentie)
  /** toestand */
  speed = 0; // 0..1
  powerKW = 0;
  q = 0; // m³/s (laatste werkpunt)
  dpLast = 0;
  // malfuncties
  trip = false;
  vfdStuck = false;
  bearing = 0; // 0..1
  fouling = 0; // 0..0.5
  private curve: Spline;
  private effC: Spline;
  readonly cfg: Required<FanCfg>;
  constructor(readonly tag: string, c: FanCfg) {
    this.cfg = { eff: c.q.map(() => 0.75), accelTime: 20, coastTau: 25, minSpeed: 0.2, kStop: 0, ratedPowerKW: 0, ...c };
    this.curve = new Spline(c.q, c.dp);
    this.effC = new Spline(c.q, this.cfg.eff);
    if (!this.cfg.kStop) this.cfg.kStop = (c.dp[0] * 0.05) / Math.max(...c.q) ** 2;
  }
  get running(): boolean { return this.speed > 0.1 && this.run && !this.trip; }
  /** totale drukverhoging [Pa] bij volumedebiet Q [m³/s] en dichtheid rho */
  dp(Q: number, rho: number): number {
    const n = this.speed;
    const r = rho / this.cfg.rhoDesign;
    const stop = -this.cfg.kStop * Q * Math.abs(Q) * r;
    if (n < 0.02) return stop;
    const qn = Q / n;
    const qMax = this.cfg.q[this.cfg.q.length - 1];
    const head = qn <= qMax ? this.curve.at(Math.max(qn, 0)) : this.curve.at(qMax) - (this.cfg.dp[0] * 2 * (qn - qMax)) / qMax;
    return Math.max(n * n * head * (1 - this.fouling) * r, stop) ;
  }
  step(dt: number): void {
    const on = this.run && !this.trip;
    if (on) {
      const tgt = this.vfdStuck ? this.speed : clamp(this.speedCmd, this.cfg.minSpeed, 1);
      this.speed += clamp(tgt - this.speed, -dt / this.cfg.accelTime, dt / this.cfg.accelTime);
    } else {
      this.speed *= Math.exp(-dt / (this.cfg.coastTau * (1 - 0.8 * this.bearing)));
      if (this.speed < 1e-3) this.speed = 0;
    }
  }
  /** werkpunt registreren (na het oplossen van het netwerk) → vermogen */
  setOperatingPoint(Q: number, dp: number): void {
    this.q = Q;
    this.dpLast = dp;
    const n = Math.max(this.speed, 1e-3);
    const eta = clamp(this.effC.at(Q / n), 0.2, 0.9);
    this.powerKW = this.speed > 0.02 ? (Math.max(Q * dp, 0) / eta) / 1000 * (1 + 0.3 * this.bearing) + 0.02 * this.cfg.ratedPowerKW * this.bearing : 0;
  }
  malfunctions(): MalfunctionDef[] {
    return [
      { id: 'trip', label: 'Motor trip', min: 0, max: 1, default: 0 },
      { id: 'vfdStuck', label: 'VFD speed frozen', min: 0, max: 1, default: 0 },
      { id: 'bearing', label: 'Bearing damage (extra friction)', min: 0, max: 1, default: 0 },
      { id: 'fouling', label: 'Impeller fouling (head loss)', min: 0, max: 0.5, default: 0 },
    ];
  }
  setMalfunction(id: string, v: number): void {
    if (id === 'trip') this.trip = v >= 0.5;
    else if (id === 'vfdStuck') this.vfdStuck = v >= 0.5;
    else if (id === 'bearing') this.bearing = clamp(v, 0, 1);
    else if (id === 'fouling') this.fouling = clamp(v, 0, 0.5);
  }
  getMalfunction(id: string): number {
    return id === 'trip' ? +this.trip : id === 'vfdStuck' ? +this.vfdStuck : id === 'bearing' ? this.bearing : id === 'fouling' ? this.fouling : 0;
  }
}

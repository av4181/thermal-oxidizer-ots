/**
 * Veldinstrumenten: het enige wat de DCS van het proces te zien krijgt.
 *  - Sensor: eerste-orde vertraging (thermokoppel in beschermbuis, drukopnemer), ruis, en storingen
 *    (draadbreuk → bad/upscale, drift, vastzitten).
 *  - Analyzer: zoals Sensor plus dode tijd (extractieve CEMS: monstername + conditionering), kalibratie-offset en
 *    "in calibration"-status.
 */
import { clamp } from '../units';
import type { Malfunctional, MalfunctionDef } from './malfunction';

export interface SensorCfg {
  lo: number; // meetbereik (ingenieurseenheid)
  hi: number;
  tau?: number; // s
  noise?: number; // fractie van het bereik (1σ-achtig)
  deadTime?: number; // s
  /** gedrag bij draadbreuk: 'up' (thermokoppel upscale burnout) of 'down' */
  burnout?: 'up' | 'down';
}

export class Sensor implements Malfunctional {
  value: number;
  /** false bij draadbreuk / analyzer storing → DCS-status BAD */
  good = true;
  // malfuncties
  fail = false;
  stuck = false;
  drift = 0; // ingenieurseenheden
  calibrating = false;
  private y: number;
  private buf: { t: number; v: number }[] = [];
  private t = 0;
  readonly cfg: Required<SensorCfg>;
  constructor(readonly tag: string, c: SensorCfg, v0 = c.lo) {
    this.cfg = { tau: 2, noise: 0.001, deadTime: 0, burnout: 'up', ...c };
    this.value = v0;
    this.y = v0;
  }
  /** nieuwe proceswaarde (ingenieurseenheid) */
  update(dt: number, pv: number): number {
    this.t += dt;
    let u = pv;
    if (this.cfg.deadTime > 0) {
      this.buf.push({ t: this.t, v: pv });
      while (this.buf.length > 1 && this.buf[1].t <= this.t - this.cfg.deadTime) this.buf.shift();
      u = this.buf[0].t <= this.t - this.cfg.deadTime ? this.buf[0].v : this.buf[0].v;
    }
    this.y += (u - this.y) * (1 - Math.exp(-dt / Math.max(this.cfg.tau, 1e-6)));
    const span = this.cfg.hi - this.cfg.lo;
    if (this.stuck) return this.value;
    if (this.fail) {
      this.good = false;
      this.value = this.cfg.burnout === 'up' ? this.cfg.hi + 0.02 * span : this.cfg.lo - 0.02 * span;
      return this.value;
    }
    this.good = !this.calibrating;
    const n = this.cfg.noise * span * (Math.random() + Math.random() + Math.random() - 1.5);
    this.value = this.calibrating ? this.value : clamp(this.y + this.drift + n, this.cfg.lo - 0.02 * span, this.cfg.hi + 0.02 * span);
    return this.value;
  }
  /** direct op een waarde zetten (initialisatie) */
  reset(v: number): void {
    this.y = v;
    this.value = v;
    this.buf = [];
  }
  malfunctions(): MalfunctionDef[] {
    return [
      { id: 'fail', label: 'Transmitter / wire failure (BAD)', min: 0, max: 1, default: 0 },
      { id: 'stuck', label: 'Frozen value', min: 0, max: 1, default: 0 },
      { id: 'drift', label: 'Calibration drift (offset)', min: -(this.cfg.hi - this.cfg.lo) / 4, max: (this.cfg.hi - this.cfg.lo) / 4, default: 0 },
      { id: 'calibrating', label: 'Analyzer in calibration (hold)', min: 0, max: 1, default: 0 },
    ];
  }
  setMalfunction(id: string, v: number): void {
    if (id === 'fail') this.fail = v >= 0.5;
    else if (id === 'stuck') this.stuck = v >= 0.5;
    else if (id === 'drift') this.drift = v;
    else if (id === 'calibrating') this.calibrating = v >= 0.5;
  }
  getMalfunction(id: string): number {
    return id === 'fail' ? +this.fail : id === 'stuck' ? +this.stuck : id === 'drift' ? this.drift : id === 'calibrating' ? +this.calibrating : 0;
  }
}

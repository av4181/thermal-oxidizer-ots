/**
 * Afgassenketel (waste heat boiler) – horizontale vlampijpketel (shell & tube) achter de verbrandingskamer.
 *
 * Rookgaszijde: één gaszone met warmteafgifte aan verzadigd water. Om een goed gemengde zone dezelfde uitlaattemperatuur te
 * laten geven als de werkelijke propstroom door de pijpen (ε-NTU met Tw = Tsat), wordt een effectieve UA gebruikt:
 *     UA_eff = C·(e^(UA/C) − 1)   met UA = UA_nom·(ṁ/ṁ_nom)^0,8·(1 − vervuiling)·(1 − 0,8·blootgesteld)
 *
 * Waterzijde (homogeen verzadigd evenwicht, de standaard trommelmodel-aanpak van Åström & Bell, vereenvoudigd):
 *     dM/dt = w_fw − w_stoom − w_veiligheid − w_spui − w_lek
 *     dE/dt = w_fw·h_fw − (w_stoom + w_veiligheid)·h_v − (w_spui + w_lek)·h_l + Q − Q_verlies
 *     (M, E, V) → P, T_sat, dampfractie (bisectie op ln P)
 * Niveau = vloeistofvolume + "zwelvolume" van dampbellen onder het oppervlak (∝ Q en ∝ ρv_nom/ρv) → schijnbaar niveau
 * (krimp & zwel bij lastwissels). Te laag niveau legt de bovenste pijpen bloot: metaaltemperatuur loopt op (droogkoken).
 */
import { type SatProps, satP, hWater, P_MIN, P_MAX } from '../thermo/steam';

import { gasFlowCv } from './gasValve';
import { GasValve } from './gasValve';
import { clamp } from '../units';
import type { Malfunctional, MalfunctionDef } from './malfunction';

export interface BoilerCfg {
  shellD: number; // m
  shellL: number; // m
  tubeTop: number; // m hoogte bovenkant pijpenbundel
  tubeFrac?: number; // volumefractie pijpen onder tubeTop (default 0,3)
  ltLow: number; // m nulpunt niveautransmitter
  ltHigh: number; // m 100 %
  uaNom: number; // kW/K bij nominaal rookgasdebiet
  gasNom: number; // kg/s nominaal rookgasdebiet
  swell?: number; // m³ zwelvolume per MW
  pDesign: number; // Pa abs ontwerpdruk (veiligheidsklep)
  fwCv: number; // voedingswaterklep
  steamCv: number;
  bdCv?: number; // spui
  fwPumpP: number; // Pa abs pompdruk
  fwT: number; // K voedingswatertemperatuur
  headerP: number; // Pa abs stoomnet
}

export class WasteHeatBoiler implements Malfunctional {
  M: number; // kg water + stoom in de ketel
  E: number; // kJ inwendige energie
  readonly V: number; // m³ watervolume van de mantel (exclusief pijpen)
  sat: SatProps;
  quality = 0;
  level = 0; // m
  levelPct = 0;
  tubeMetalT = 0; // K
  exposed = 0;
  /** warmte-opname [kW] (door de gaszone gezet) */
  Q = 0;
  // stromen [kg/s]
  wFw = 0;
  wSteam = 0;
  wSafety = 0;
  wBd = 0;
  wLeak = 0;
  fwPumpRun = true;
  headerP: number;
  readonly fwValve: GasValve; // aangestuurd als regelklep; vloeistofformule hieronder
  readonly steamValve: GasValve;
  readonly bdValve: GasValve;
  // malfuncties
  fouling = 0;
  tubeLeak = 0; // kg/s water naar de rookgaszijde
  safetyStuck = false;
  private svOpen = false;
  readonly cfg: Required<BoilerCfg>;
  constructor(readonly tag: string, c: BoilerCfg, P0: number, levelPct0 = 50) {
    this.cfg = { tubeFrac: 0.3, swell: 0.25, bdCv: 0.5, ...c };
    this.fwValve = new GasValve(`${tag}-FV`, { cv: c.fwCv, charact: 'EQUAL_PCT', openTime: 15, closeTime: 15, failPos: 1 });
    this.steamValve = new GasValve(`${tag}-PV`, { cv: c.steamCv, charact: 'EQUAL_PCT', openTime: 20, closeTime: 20, failPos: 0 });
    this.bdValve = new GasValve(`${tag}-BD`, { cv: this.cfg.bdCv, charact: 'LINEAR', openTime: 5, closeTime: 5 });
    this.headerP = c.headerP;
    this.V = this.volumeAt(c.shellD);
    this.sat = satP(P0);
    this.M = 0;
    this.E = 0;
    this.init(P0, levelPct0);
  }
  /** toestand opleggen: verzadigd bij druk P [Pa abs] (of koud: P = pSat(T_omgeving)) en niveau [%] */
  init(P: number, levelPct: number): void {
    const c = this.cfg;
    this.sat = satP(P);
    const h0 = c.ltLow + (levelPct / 100) * (c.ltHigh - c.ltLow);
    const VL = this.volumeAt(h0);
    const mL = VL * this.sat.rhoL, mV = (this.V - VL) * this.sat.rhoV;
    this.M = mL + mV;
    this.E = mL * this.sat.uL + mV * this.sat.uV;
    this.Q = 0;
    this.solve();
  }
  /** watervolume (zonder pijpen) tot hoogte h in de horizontale mantel */
  volumeAt(h: number): number {
    const { shellD: D, shellL: L, tubeTop, tubeFrac } = this.cfg;
    const seg = (y: number): number => {
      const r = D / 2, yy = clamp(y, 0, D);
      return r * r * Math.acos((r - yy) / r) - (r - yy) * Math.sqrt(Math.max(0, 2 * r * yy - yy * yy));
    };
    const below = seg(Math.min(h, tubeTop)) * (1 - tubeFrac);
    const above = h > tubeTop ? seg(h) - seg(tubeTop) : 0;
    return (below + above) * L;
  }
  heightOf(V: number): number {
    let lo = 0, hi = this.cfg.shellD;
    for (let i = 0; i < 50; i++) { const m = (lo + hi) / 2; if (this.volumeAt(m) < V) lo = m; else hi = m; }
    return (lo + hi) / 2;
  }
  get P(): number { return this.sat.P; }
  get Tsat(): number { return this.sat.T; }

  /** (M, E, V) → verzadigingstoestand */
  private solve(): void {
    const v = this.V / this.M, u = this.E / this.M;
    let lo = Math.log(P_MIN), hi = Math.log(P_MAX);
    for (let i = 0; i < 60; i++) {
      const m = (lo + hi) / 2;
      const s = satP(Math.exp(m));
      const x = (v - 1 / s.rhoL) / (1 / s.rhoV - 1 / s.rhoL);
      const um = s.uL + x * (s.uV - s.uL);
      if (um < u) lo = m; else hi = m; // u stijgt met P bij vaste v (in het natte gebied)
    }
    this.sat = satP(Math.exp((lo + hi) / 2));
    const s = this.sat;
    this.quality = clamp((v - 1 / s.rhoL) / (1 / s.rhoV - 1 / s.rhoL), 0, 1);
    const VL = (this.M * (1 - this.quality)) / s.rhoL;
    const ref = satP(this.cfg.headerP + 2e5);
    // zwel alleen bij koken boven atmosferische druk (koude ketel met open ontluchting is onderkoeld water)
    const boiling = clamp((s.P - 1.2e5) / 1e5, 0, 1);
    const Vsw = boiling * this.cfg.swell * (Math.max(this.Q, 0) / 1000) * clamp(ref.rhoV / s.rhoV, 0.3, 3);
    this.level = this.heightOf(Math.min(VL + Vsw, this.V));
    this.levelPct = (100 * (this.level - this.cfg.ltLow)) / (this.cfg.ltHigh - this.cfg.ltLow);
    this.exposed = clamp((this.cfg.tubeTop - this.level) / 0.25, 0, 1);
  }

  /** effectieve UA [kW/K] voor de gaszone bij rookgasdebiet ṁ [kg/s] en warmtecapaciteitsstroom C [kW/K] */
  uaEff(mGas: number, C: number): number {
    if (mGas <= 1e-6 || C <= 1e-9) return 0;
    const ua = this.cfg.uaNom * (mGas / this.cfg.gasNom) ** 0.8 * (1 - this.fouling) * (1 - 0.8 * this.exposed);
    const ntu = Math.min(ua / C, 30);
    return C * (Math.exp(ntu) - 1);
  }

  /** gasT = rookgasinlaattemperatuur (voor de pijpwandtemperatuur bij droogkoken) */
  step(dt: number, gasT: number): void {
    const c = this.cfg;
    for (const v of [this.fwValve, this.steamValve, this.bdValve]) v.step(dt);
    const s = this.sat;
    // voedingswater: vloeistofformule Q[m³/h] = 0,865·Cv·√(ΔP[bar]/SG), terugslagklep
    const pPump = this.fwPumpRun ? c.fwPumpP : 1e5;
    const dpFw = Math.max(0, pPump - s.P) / 1e5;
    this.wFw = (0.865 * this.fwValve.cv * Math.sqrt(dpFw / 0.95) * 950) / 3600;
    // stoom naar het net
    this.wSteam = Math.max(0, this.steamValve.flow(s.P, this.headerP, s.rhoV, s.rhoV, 1.3));
    // veiligheidsklep: opent bij pDesign, volle capaciteit bij +10 %, sluit bij −5 %
    if (!this.safetyStuck) {
      if (s.P >= c.pDesign) this.svOpen = true;
      else if (s.P < c.pDesign * 0.95) this.svOpen = false;
    }
    const lift = this.svOpen ? clamp((s.P - c.pDesign * 0.95) / (c.pDesign * 0.15), 0.1, 1) : 0;
    this.wSafety = lift > 0 ? gasFlowCv(c.steamCv * 2 * lift, s.P, 101325, s.rhoV, s.rhoV, 1.3, 0.7) : 0;
    this.wBd = Math.max(0, this.bdValve.closed ? 0 : (0.865 * this.bdValve.cv * Math.sqrt(Math.max(0, s.P - 101325) / 1e5 / 0.9) * 900) / 3600);
    this.wLeak = this.M > 50 ? this.tubeLeak : 0;
    const hfw = hWater(c.fwT);
    this.M += dt * (this.wFw - this.wSteam - this.wSafety - this.wBd - this.wLeak);
    this.E += dt * (this.wFw * hfw - (this.wSteam + this.wSafety) * s.hV - (this.wBd + this.wLeak) * s.hL + this.Q - 0.005 * this.Q);
    this.M = Math.max(this.M, 10);
    this.solve();
    this.tubeMetalT = this.sat.T + 8 + this.exposed * 0.75 * Math.max(0, gasT - this.sat.T);
  }

  malfunctions(): MalfunctionDef[] {
    return [
      { id: 'fouling', label: 'Gas-side tube fouling (UA loss)', min: 0, max: 0.6, default: 0 },
      { id: 'tubeLeak', label: 'Tube leak (water into flue gas)', min: 0, max: 0.5, default: 0, unit: 'kg/s' },
      { id: 'safetyStuck', label: 'Safety valve stuck closed', min: 0, max: 1, default: 0 },
    ];
  }
  setMalfunction(id: string, v: number): void {
    if (id === 'fouling') this.fouling = clamp(v, 0, 0.6);
    else if (id === 'tubeLeak') this.tubeLeak = clamp(v, 0, 0.5);
    else if (id === 'safetyStuck') { this.safetyStuck = v >= 0.5; if (this.safetyStuck) this.svOpen = false; }
  }
  getMalfunction(id: string): number {
    return id === 'fouling' ? this.fouling : id === 'tubeLeak' ? this.tubeLeak : id === 'safetyStuck' ? +this.safetyStuck : 0;
  }
}

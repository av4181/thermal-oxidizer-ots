/**
 * Vuurvaste bekleding van de verbrandingskamer: cilindrische meerlaagse wand, 1D radiale geleiding.
 *
 *   hot face ← straling + convectie van het gas (opgelegd als warmtestroom qIn [kW])
 *   lagen (dicht gietbeton, isolerend beton, …) in knopen; stalen mantel als laatste knoop
 *   mantel → omgeving: natuurlijke convectie h = 1,31·ΔT^⅓ (verticaal/horizontaal turbulent) + straling ε_shell
 *
 * Expliciete integratie met automatische sub-stappen (stabiliteitscriterium per knoop).
 * Opwarmsnelheid van de hot face is de typische beperking bij opstart (uitdrogen / thermische spanning van het vuurvast).
 */
import { SIGMA, clamp } from '../units';
import type { Malfunctional, MalfunctionDef } from './malfunction';

export interface Layer {
  name: string;
  thickness: number; // m
  k: number; // W/m/K
  rho: number; // kg/m³
  cp: number; // J/kg/K
  nodes?: number; // default 3
}
export interface WallCfg {
  rInner: number; // m (binnenstraal hot face)
  length: number; // m
  layers: Layer[];
  shell: { thickness: number; emissivity?: number };
  T0: number; // K begintemperatuur
}

export class RefractoryWall implements Malfunctional {
  /** knooptemperaturen [K], index 0 = hot face, laatste = mantel */
  T: number[];
  private C: number[]; // J/K
  private G: number[]; // W/K tussen knoop i en i+1
  readonly areaInner: number;
  readonly areaShell: number;
  /** laatste warmtestromen [kW] */
  qIn = 0;
  qLoss = 0;
  /** hot-face opwarmsnelheid [K/h] (gefilterd) */
  rate = 0;
  /** malfunctie: beschadigde isolatie (fractie geleidbaarheidsverhoging van de isolerende laag) */
  damage = 0;
  ambient = 288.15;
  wind = 0; // m/s extra convectie (regen/wind-scenario)
  private G0: number[];
  constructor(readonly tag: string, readonly cfg: WallCfg) {
    const radii: number[] = [];
    const caps: number[] = [];
    const kNode: number[] = [];
    let r = cfg.rInner;
    for (const L of cfg.layers) {
      const n = L.nodes ?? 3;
      const dr = L.thickness / n;
      for (let i = 0; i < n; i++) {
        radii.push(r + dr / 2);
        caps.push(L.rho * L.cp * Math.PI * ((r + dr) ** 2 - r ** 2) * cfg.length);
        kNode.push(L.k);
        r += dr;
      }
    }
    const steel = { rho: 7850, cp: 500, k: 45 };
    radii.push(r + cfg.shell.thickness / 2);
    caps.push(steel.rho * steel.cp * Math.PI * ((r + cfg.shell.thickness) ** 2 - r ** 2) * cfg.length);
    kNode.push(steel.k);
    // geleiding tussen knoopmiddelpunten: twee halve cilinderschillen in serie
    const G: number[] = [];
    let rEdge = cfg.rInner;
    const edges: number[] = [];
    for (const L of cfg.layers) { const n = L.nodes ?? 3; for (let i = 0; i < n; i++) { rEdge += L.thickness / n; edges.push(rEdge); } }
    for (let i = 0; i < radii.length - 1; i++) {
      const re = edges[i];
      const r1 = 1 / ((2 * Math.PI * cfg.length * kNode[i]) / Math.log(re / radii[i]));
      const r2 = 1 / ((2 * Math.PI * cfg.length * kNode[i + 1]) / Math.log(radii[i + 1] / re));
      G.push(1 / (r1 + r2));
    }
    // hot-face knoop: de gaswarmte komt aan het oppervlak binnen; halve knoopweerstand tussen oppervlak en knoopmiddelpunt verwaarloosd
    this.C = caps;
    this.G = G;
    this.G0 = G.slice();
    this.T = caps.map(() => cfg.T0);
    this.areaInner = 2 * Math.PI * cfg.rInner * cfg.length;
    this.areaShell = 2 * Math.PI * (r + cfg.shell.thickness) * cfg.length;
  }
  get hotFace(): number { return this.T[0]; }
  get shellT(): number { return this.T[this.T.length - 1]; }

  /** stationair temperatuurprofiel opleggen voor een gegeven hot-face temperatuur (initialisatie "warm bedrijf") */
  initSteady(Thot: number): void {
    // iteratief: Q = (Thot − Tshell)/ΣR = verlies(Tshell)
    const Rsum = this.G.reduce((s, g) => s + 1 / g, 0);
    let Ts = this.ambient + 50;
    for (let i = 0; i < 60; i++) {
      const q = (Thot - Ts) / Rsum;
      const f = q - this.shellLoss(Ts) * 1000;
      const d = -1 / Rsum - (this.shellLoss(Ts + 0.01) - this.shellLoss(Ts)) * 1e5;
      Ts = clamp(Ts - f / d, this.ambient, Thot);
    }
    const q = (Thot - Ts) / Rsum;
    this.T[0] = Thot;
    for (let i = 1; i < this.T.length; i++) this.T[i] = this.T[i - 1] - q / this.G[i - 1];
  }

  /** mantelverlies [kW] bij manteltemperatuur Ts */
  shellLoss(Ts: number): number {
    const dT = Ts - this.ambient;
    const h = 1.31 * Math.cbrt(Math.max(Math.abs(dT), 0)) + 5.7 * this.wind ** 0.8;
    const eps = this.cfg.shell.emissivity ?? 0.8;
    return (this.areaShell * (h * dT + eps * SIGMA * (Ts ** 4 - this.ambient ** 4))) / 1000;
  }

  /** qIn [kW] naar de hot face gedurende dt [s] */
  step(dt: number, qIn: number): void {
    this.qIn = qIn;
    const n = this.T.length;
    // isolatieschade: alle geleidingen in de buitenste helft omhoog
    for (let i = 0; i < this.G.length; i++) this.G[i] = this.G0[i] * (i >= this.G.length / 2 ? 1 + 4 * this.damage : 1);
    let dtMax = Infinity;
    for (let i = 0; i < n; i++) dtMax = Math.min(dtMax, this.C[i] / ((this.G[i - 1] ?? 0) + (this.G[i] ?? 0) + 1e-9));
    const sub = Math.max(1, Math.ceil(dt / (0.4 * dtMax)));
    const h = dt / sub;
    const T0 = this.T[0];
    for (let s = 0; s < sub; s++) {
      const dq = new Array<number>(n).fill(0);
      dq[0] += qIn * 1000;
      for (let i = 0; i < n - 1; i++) {
        const f = this.G[i] * (this.T[i] - this.T[i + 1]);
        dq[i] -= f;
        dq[i + 1] += f;
      }
      this.qLoss = this.shellLoss(this.T[n - 1]);
      dq[n - 1] -= this.qLoss * 1000;
      for (let i = 0; i < n; i++) this.T[i] += (h * dq[i]) / this.C[i];
    }
    const inst = ((this.T[0] - T0) / Math.max(dt, 1e-9)) * 3600;
    this.rate += (inst - this.rate) * (1 - Math.exp(-dt / 120));
  }
  /** warmtecapaciteit van de hot-face knoop [kJ/K] (voor impliciete koppeling met het gas) */
  get hotFaceCap(): number { return this.C[0] / 1000; }

  malfunctions(): MalfunctionDef[] {
    return [{ id: 'damage', label: 'Refractory damage / hot spot (insulation loss)', min: 0, max: 1, default: 0 }];
  }
  setMalfunction(id: string, v: number): void { if (id === 'damage') this.damage = clamp(v, 0, 1); }
  getMalfunction(id: string): number { return id === 'damage' ? this.damage : 0; }
}

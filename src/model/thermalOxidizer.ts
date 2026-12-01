/**
 * Procesmodel van de volledige thermische naverbrander (laag 1 van de OTS): koppelt de apparaten tot één dynamisch systeem.
 *
 * Gaszijde (drukgedreven, impliciet):
 *   aardgas/waakvlam/afgassen: voedingsdruk → klep(pen) in serie → nozzle → kamerdruk P
 *   verbrandingslucht: atmosfeer → FD-fan (curve × toerental²) → luchtklep → registers → P
 *   uitlaat: P → ketel (Δp) → ID-fan → rookgasklep → schoorsteen (wrijving − trek) → atmosfeer
 *   De kamerdruk volgt uit de gasinventaris van alle zones: P = R·ΣN / Σ(V/T). Per sub-stap wordt P impliciet opgelost
 *   zodat in- en uitstroom bij de nieuwe druk horen (stijf systeem: tijdconstante ~0,1 s).
 * Verbranding: brander (vlamfront: branderstromen verbranden bij binnenkomst als de vlam brandt) + kinetiek in elke zone
 *   (GasZone), vlamvoortplanting naar ontvlambare zones → een ontsteking in een niet gespoelde kamer geeft een drukpiek.
 * Warmte: gas → vuurvaste wand (straling, grijze-gasbenadering) per zone; laatste zone → afgassenketel (Tsat).
 *
 * De DCS stuurt uitsluitend de actuatoren aan (klepsignalen, fan run/speed, ontsteker) en leest `meas` (de transmitters).
 */
import { type Comp, add, addInto, enthalpy, flammability, heatCapacity, humidAir, molarMass, scale, temperatureFromH, toMoleFractions, total } from './thermo/mixture';
import { getSpecies } from './thermo/species';
import { burnComplete } from './combustion/calc';
import { GasValve, cvSeries, gasFlowCv } from './equipment/gasValve';
import { Fan } from './equipment/fan';
import { Burner } from './equipment/burner';
import { GasZone, type ZoneSink } from './equipment/gasZone';
import { RefractoryWall } from './equipment/refractory';
import { WasteHeatBoiler } from './equipment/boiler';
import { Sensor } from './equipment/instruments';
import { pSat } from './thermo/steam';
import type { Malfunctional, MalfunctionDef } from './equipment/malfunction';
import { DEFAULT_TO, type LineCfg, type ToConfig } from './toConfig';
import { solveMonotone } from './solve';
import { G, NM3_PER_KMOL, P_ATM, R, SIGMA, T0, clamp, kToC } from './units';

const RJ = R * 1000; // J/kmol/K
const nm3h = (kmols: number): number => kmols * NM3_PER_KMOL * 3600;

/** gasleiding met klep(pen) in serie en een nozzle (kwadratische weerstand) naar de kamer */
class GasLine {
  flow = 0; // kmol/s
  mw: number;
  kN: number; // Pa·(kg/m³)/(kg/s)²
  pSupply: number;
  constructor(public x: Comp, pSupply: number, public T: number, nozzleDp: number, designNm3h: number) {
    this.mw = molarMass(x);
    this.pSupply = pSupply;
    const wd = (designNm3h / NM3_PER_KMOL / 3600) * this.mw;
    const rhod = ((P_ATM + nozzleDp) * this.mw) / (RJ * T);
    this.kN = nozzleDp > 0 ? (nozzleDp * rhod) / (wd * wd) : 0;
  }
  rho(P: number): number { return (P * this.mw) / (RJ * this.T); }
  /** massastroom [kg/s] bij effectieve Cv en kamerdruk Pf */
  massFlow(cv: number, Pf: number): number {
    const P1 = this.pSupply;
    if (cv <= 0 || P1 <= Pf) return 0;
    const r1 = this.rho(P1);
    if (this.kN <= 0) return gasFlowCv(cv, P1, Pf, r1);
    // tussendruk Pm: klepdebiet(P1→Pm) = nozzledebiet(Pm→Pf)
    let lo = Pf, hi = P1;
    for (let i = 0; i < 40; i++) {
      const Pm = (lo + hi) / 2;
      const wv = gasFlowCv(cv, P1, Pm, r1);
      const wn = Math.sqrt(Math.max(0, Pm - Pf) * this.rho(Pm) / this.kN);
      if (wv > wn) lo = Pm; else hi = Pm;
    }
    const Pm = (lo + hi) / 2;
    return Math.sqrt(Math.max(0, Pm - Pf) * this.rho(Pm) / this.kN);
  }
}

export interface WasteLine {
  cfg: LineCfg;
  line: GasLine;
  xv: GasValve;
  fcv: GasValve;
  lel?: Sensor;
  ft: Sensor;
}

export interface PlantEvent { t: number; msg: string }

export class ThermalOxidizer implements Malfunctional {
  readonly tag = 'TO';
  t = 0;
  readonly cfg: ToConfig;
  readonly airX: Comp;
  // ── actuatoren (DCS schrijft hierin) ─────────────────────────────────────────────────────────────────────────────────
  readonly fdFan: Fan;
  readonly airValve: GasValve;
  readonly ngXvA: GasValve;
  readonly ngXvB: GasValve;
  readonly ngFcv: GasValve;
  readonly pilotXv: GasValve;
  igniter = false;
  readonly waste: WasteLine[];
  readonly idFan: Fan | null;
  readonly damper: GasValve;
  // ── proces ───────────────────────────────────────────────────────────────────────────────────────────────────────────
  readonly burner: Burner;
  readonly zones: GasZone[];
  readonly nChamber: number;
  readonly walls: RefractoryWall[];
  readonly boiler: WasteHeatBoiler | null;
  P: number;
  readonly ng: GasLine;
  readonly pilot: GasLine;
  airFlow = 0; // kmol/s
  exitFlow = 0; // kmol/s
  exitComp: Comp = {}; // kmol/s
  exitT: number;
  stackT: number;
  maxP = P_ATM;
  /** cumulatieve schade door overdruk (0 = geen) */
  overpressure = false;
  readonly events: PlantEvent[] = [];
  /** cumulatieve in- en uitstroom [kmol] (balanscontrole, emissietotalen) */
  cumIn: Comp = {};
  cumOut: Comp = {};
  // ── malfuncties op installatieniveau ────────────────────────────────────────────────────────────────────────────────
  ngPressureLoss = 0; // fractie
  // ── transmitters ─────────────────────────────────────────────────────────────────────────────────────────────────────
  readonly meas: Record<string, Sensor> = {};
  private airLine: { kR: number; rhoA: number };
  private exitK: { whb: number; A: number };
  private qWallAcc: number[];
  private rawStack: Record<string, number> = {};

  constructor(cfg: ToConfig = DEFAULT_TO) {
    this.cfg = cfg;
    const amb = cfg.ambient;
    this.airX = humidAir(amb.rh, amb.T, amb.P);
    this.exitT = amb.T;
    this.stackT = amb.T;
    // brandstof
    const ngX = toMoleFractions(cfg.naturalGas.composition);
    this.ng = new GasLine(ngX, cfg.naturalGas.pHeader, cfg.naturalGas.T, cfg.naturalGas.nozzleDp, cfg.naturalGas.designNm3h);
    this.pilot = new GasLine(ngX, cfg.pilot.pHeader, cfg.naturalGas.T, 0, 1);
    this.ngXvA = new GasValve('XV-NG-A', { cv: cfg.naturalGas.xvCv, charact: 'QUICK_OPEN', openTime: 2, closeTime: 1, seatLeak: 1e-6 });
    this.ngXvB = new GasValve('XV-NG-B', { cv: cfg.naturalGas.xvCv, charact: 'QUICK_OPEN', openTime: 2, closeTime: 1, seatLeak: 1e-6 });
    this.ngFcv = new GasValve('FV-NG', { cv: cfg.naturalGas.fcvCv, charact: 'EQUAL_PCT', openTime: 8, closeTime: 4 });
    this.pilotXv = new GasValve('XV-PILOT', { cv: cfg.pilot.xvCv, charact: 'QUICK_OPEN', openTime: 1, closeTime: 1, seatLeak: 1e-6 });
    // lucht
    this.fdFan = new Fan('K-FD', cfg.air.fan);
    this.airValve = new GasValve('FV-AIR', { cv: cfg.air.valveCv, charact: 'BUTTERFLY', xT: 0.35, openTime: 15, closeTime: 15, failPos: 1, seatLeak: 0.02 });
    const rhoA = (amb.P * molarMass(this.airX)) / (RJ * amb.T);
    const wd = (cfg.air.designNm3h / NM3_PER_KMOL / 3600) * molarMass(this.airX);
    this.airLine = { kR: (cfg.air.registerDp * rhoA) / (wd * wd), rhoA };
    // afgassen
    this.waste = cfg.wasteGases.map((c) => {
      const x = toMoleFractions(c.composition);
      return {
        cfg: c,
        line: new GasLine(x, c.pSupply, c.T, c.nozzleDp, c.designNm3h),
        xv: new GasValve(`XV-${c.tag}`, { cv: c.xvCv, charact: 'BUTTERFLY', xT: 0.4, openTime: 5, closeTime: 3, seatLeak: 1e-4 }),
        fcv: new GasValve(`FV-${c.tag}`, { cv: c.fcvCv, charact: c.fcvCharact ?? 'EQUAL_PCT', xT: c.fcvCharact === 'BUTTERFLY' ? 0.35 : 0.7, openTime: 10, closeTime: 10 }),
        lel: c.lelAnalyzer ? new Sensor(`AT-${c.tag}-LEL`, { lo: 0, hi: 100, tau: 2, deadTime: 3, noise: 0.003 }, 0) : undefined,
        ft: new Sensor(`FT-${c.tag}`, { lo: 0, hi: c.designNm3h * 1.25, tau: 1, noise: 0.003 }, 0),
      };
    });
    // uitlaat
    this.idFan = cfg.exit.idFan ? new Fan('K-ID', cfg.exit.idFan) : null;
    this.damper = new GasValve('HV-DAMPER', { cv: cfg.exit.damperCv, charact: 'BUTTERFLY', xT: 0.35, openTime: 20, closeTime: 20, failPos: 1, seatLeak: 0.02 });
    this.damper.signal = 1;
    this.damper.vsp = 1;
    const bc = cfg.boiler;
    const wdG = bc ? bc.gasNom : 2;
    this.exitK = { whb: bc ? (bc.dpGas * 0.7) / (wdG * wdG) : 0, A: (Math.PI * cfg.exit.stackDiameter ** 2) / 4 };
    // brander
    this.burner = new Burner('BR-101', {
      ...cfg.burner,
      designAir: cfg.air.designNm3h / NM3_PER_KMOL / 3600,
      pilotMin: cfg.pilot.minNm3h / NM3_PER_KMOL / 3600,
    });
    // kamer
    const ch = cfg.chamber;
    const Lz = ch.length / ch.zones;
    this.P = amb.P;
    this.zones = [];
    this.walls = [];
    for (let z = 0; z < ch.zones; z++) {
      this.zones.push(new GasZone(`Z${z + 1}`, Math.PI * ch.rInner ** 2 * Lz, amb.T, amb.P, this.airX, cfg.combustion.kMix));
      this.walls.push(new RefractoryWall(`WALL-${z + 1}`, { rInner: ch.rInner, length: Lz, layers: ch.layers, shell: { thickness: ch.shellThickness }, T0: amb.T }));
    }
    for (const w of this.walls) w.ambient = amb.T;
    this.nChamber = ch.zones;
    this.boiler = bc ? new WasteHeatBoiler('B-201', bc, 1.2e5, 50) : null;
    if (bc) this.zones.push(new GasZone('WHB', bc.gasVolume, amb.T, amb.P, this.airX, cfg.combustion.kMix));
    this.qWallAcc = this.zones.map(() => 0);
    this.defineInstruments();
  }

  private defineInstruments(): void {
    const s = (tag: string, c: ConstructorParameters<typeof Sensor>[1], v0 = c.lo): void => { this.meas[tag] = new Sensor(tag, c, v0); };
    const ta = kToC(this.cfg.ambient.T);
    s('TT-101', { lo: 0, hi: 1400, tau: 15, noise: 0.0005 }, ta); // vlamzone
    s('TT-102', { lo: 0, hi: 1400, tau: 15, noise: 0.0005 }, ta); // midden kamer
    s('TT-103', { lo: 0, hi: 1400, tau: 15, noise: 0.0005 }, ta); // uitlaat kamer (regeltemperatuur)
    s('TT-104', { lo: 0, hi: 1400, tau: 15, noise: 0.0005 }, ta); // uitlaat kamer (tweede TC, 2oo3 / TSHH)
    s('TT-105', { lo: 0, hi: 400, tau: 60, noise: 0.001 }, ta); // manteltemperatuur
    s('PT-101', { lo: -25, hi: 25, tau: 0.3, noise: 0.002 }, 0); // kamerdruk mbarg
    s('AT-101', { lo: 0, hi: 21, tau: 6, deadTime: 2, noise: 0.002 }, 20.9); // O2 nat, zirkonia
    s('FT-101', { lo: 0, hi: 4000, tau: 1, noise: 0.003 }, 0); // verbrandingslucht Nm³/h
    s('FT-102', { lo: 0, hi: 250, tau: 1, noise: 0.003 }, 0); // aardgas Nm³/h
    s('PT-102', { lo: 0, hi: 5000, tau: 0.5, noise: 0.002 }, 3000); // aardgas voedingsdruk mbarg
    s('PT-103', { lo: 0, hi: 80, tau: 0.5, noise: 0.002 }, 0); // luchtdruk windkast mbarg
    s('BE-101', { lo: 0, hi: 100, tau: 0.3, noise: 0 }, 0); // UV-vlamdetector %
    s('SI-101', { lo: 0, hi: 100, tau: 0.5, noise: 0 }, 0); // FD-fan toerental %
    s('JI-101', { lo: 0, hi: 30, tau: 2, noise: 0.002 }, 0); // FD-fan vermogen kW
    s('TT-301', { lo: 0, hi: 600, tau: 20, noise: 0.0008 }, ta); // schoorsteen
    s('SI-301', { lo: 0, hi: 100, tau: 0.5, noise: 0 }, 0); // ID-fan toerental %
    s('JI-301', { lo: 0, hi: 60, tau: 2, noise: 0.002 }, 0);
    // CEMS (droog, extractief)
    const cems = { tau: 20, deadTime: 60, noise: 0.002 };
    s('AT-301-O2', { lo: 0, hi: 25, ...cems }, 20.9);
    s('AT-301-CO', { lo: 0, hi: 500, ...cems }, 0);
    s('AT-301-NOX', { lo: 0, hi: 500, ...cems }, 0);
    s('AT-301-SO2', { lo: 0, hi: 1000, ...cems }, 0);
    s('AT-301-HCL', { lo: 0, hi: 200, ...cems }, 0);
    s('AT-301-TOC', { lo: 0, hi: 100, ...cems }, 0);
    if (this.boiler) {
      s('TT-201', { lo: 0, hi: 600, tau: 15, noise: 0.0008 }, ta); // rookgas na ketel
      s('LT-201', { lo: 0, hi: 100, tau: 2, noise: 0.003 }, 50);
      s('PT-201', { lo: 0, hi: 16, tau: 1, noise: 0.001 }, 0); // barg
      s('FT-201', { lo: 0, hi: 4, tau: 2, noise: 0.004 }, 0); // stoom t/h
      s('FT-202', { lo: 0, hi: 4, tau: 2, noise: 0.004 }, 0); // voedingswater t/h
      s('TT-202', { lo: 0, hi: 600, tau: 30, noise: 0.001 }, ta); // pijpplaat / pijpwand
    }
    for (const w of this.waste) { this.meas[w.ft.tag] = w.ft; if (w.lel) this.meas[w.lel.tag] = w.lel; }
  }

  // ── stromingen ─────────────────────────────────────────────────────────────────────────────────────────────────────────
  private ngCv(): number { return cvSeries(this.ngXvA.cv, this.ngXvB.cv, this.ngFcv.cv); }
  private pilotCv(): number { return cvSeries(this.pilotXv.cv, this.cfg.pilot.orificeCv); }
  private wasteCv(w: WasteLine): number { return cvSeries(w.xv.cv, w.fcv.cv); }

  /** luchtstroom [kg/s] bij kamerdruk Pf */
  private airMass(Pf: number): number {
    const { kR, rhoA } = this.airLine;
    const cv = this.airValve.cv;
    const g = (w: number): number => {
      const dpv = cv > 0 ? 1e5 * ((w * 3600) / (27.3 * cv)) ** 2 / rhoA : Infinity;
      return this.cfg.ambient.P + this.fdFan.dp(w / rhoA, rhoA) - dpv - (kR * w * w) / rhoA - Pf;
    };
    if (g(0) <= 0) return 0;
    let lo = 0, hi = 0.5;
    while (g(hi) > 0 && hi < 50) hi *= 2;
    for (let i = 0; i < 50; i++) { const m = (lo + hi) / 2; if (g(m) > 0) lo = m; else hi = m; }
    return (lo + hi) / 2;
  }

  /** uitlaatstroom [kmol/s] bij kamerdruk P */
  private exitKmol(P: number): number {
    const x = this.zones[this.zones.length - 1].x();
    const mw = molarMass(x);
    const T = this.exitT;
    const rho = (P * mw) / (RJ * T);
    const rhoAmb = (this.cfg.ambient.P * molarMass(this.airX)) / (RJ * this.cfg.ambient.T);
    const ex = this.cfg.exit;
    const draft = G * ex.stackHeight * (rhoAmb - rho);
    const cvD = this.damper.cv;
    const g = (w: number): number => {
      const dpWhb = (this.exitK.whb * w * w) / rho;
      const dpD = cvD > 0 ? 1e5 * ((w * 3600) / (27.3 * cvD)) ** 2 / rho : Infinity;
      const dpS = (ex.stackK * w * w) / (2 * rho * this.exitK.A ** 2);
      const fan = this.idFan ? this.idFan.dp(w / rho, rho) : 0;
      return P - dpWhb + fan - dpD - dpS + draft - this.cfg.ambient.P;
    };
    if (g(0) <= 0) return 0;
    let lo = 0, hi = 1;
    while (g(hi) > 0 && hi < 100) hi *= 2;
    for (let i = 0; i < 50; i++) { const m = (lo + hi) / 2; if (g(m) > 0) lo = m; else hi = m; }
    return (lo + hi) / 2 / mw;
  }

  /** alle instromen [kmol/s] bij kamerdruk Pf */
  private inflows(Pf: number): { ng: number; pilot: number; air: number; waste: number[] } {
    const ngP = this.ng.pSupply;
    this.ng.pSupply = this.cfg.naturalGas.pHeader * (1 - this.ngPressureLoss) + P_ATM * this.ngPressureLoss;
    const ng = this.ng.massFlow(this.ngCv(), Pf) / this.ng.mw;
    this.ng.pSupply = ngP;
    this.pilot.pSupply = this.cfg.pilot.pHeader * (1 - this.ngPressureLoss) + P_ATM * this.ngPressureLoss;
    const pilot = this.pilot.massFlow(this.pilotCv(), Pf) / this.pilot.mw;
    const air = this.airMass(Pf) / molarMass(this.airX);
    const waste = this.waste.map((w) => w.line.massFlow(this.wasteCv(w), Pf) / w.line.mw);
    return { ng, pilot, air, waste };
  }

  // ── tijdstap ───────────────────────────────────────────────────────────────────────────────────────────────────────────
  step(dt: number): void {
    this.t += dt;
    for (const v of [this.airValve, this.ngXvA, this.ngXvB, this.ngFcv, this.pilotXv, this.damper]) v.step(dt);
    for (const w of this.waste) { w.xv.step(dt); w.fcv.step(dt); }
    this.fdFan.step(dt);
    this.idFan?.step(dt);

    // sub-stappen volgens de kortste verblijftijd
    const flowGuess = Math.max(this.exitFlow, this.airFlow, 1e-4);
    const nMin = Math.min(...this.zones.map((z) => z.nTot));
    const nSub = clamp(Math.ceil(dt / Math.max(0.25 * nMin / flowGuess, 0.02)), 1, 40);
    const h = dt / nSub;
    this.qWallAcc = this.zones.map(() => 0);
    let burnerDone = false;
    let qRel = 0;
    for (let s = 0; s < nSub; s++) {
      // 1. brander (vlamtoestand) op basis van de stromen van de vorige sub-stap
      const fl = this.inflows(this.P);
      const ngC = scale(this.ng.x, fl.ng), pilotC = scale(this.pilot.x, fl.pilot), airC = scale(this.airX, fl.air);
      const burnerFuel: Comp = { ...ngC };
      this.waste.forEach((w, i) => { if (w.cfg.entry === 'burner') addInto(burnerFuel, scale(w.line.x, fl.waste[i])); });
      const cF = heatCapacity(burnerFuel, 300), cA = heatCapacity(airC, 300);
      const mixT = cF + cA > 0 ? (cF * this.cfg.naturalGas.T + cA * this.cfg.ambient.T) / (cF + cA) : this.cfg.ambient.T;
      if (!burnerDone) {
        let o2Sec = 0;
        this.waste.forEach((w, i) => { if (w.cfg.entry !== 'burner' && w.cfg.entry.zone === 0) o2Sec += (w.line.x.O2 ?? 0) * fl.waste[i]; });
        this.burner.step(dt, { pilotGas: pilotC, fuel: burnerFuel, air: airC, mixT: Math.min(Math.max(mixT, 250), 400), igniter: this.igniter, zoneT: this.zones[0].T, P: this.P, secondaryO2: o2Sec });
        for (const e of this.burner.events) this.events.push({ t: this.t, msg: e });
        burnerDone = true;
      }
      // 2. vlamvlag per zone + reacties + warmteafgifte
      const lit = this.burner.mainFlame || this.burner.pilotFlame;
      for (let z = 0; z < this.zones.length; z++) {
        const zone = this.zones[z];
        const flam = z < this.nChamber && zone.flammability().flammable;
        const upstreamBurning = z === 0 ? lit : this.zones[z - 1].flame && this.zones[z - 1].qRelease > 50;
        const flame = (z === 0 && this.burner.mainFlame) || (flam && upstreamBurning);
        zone.react(h, {
          P: this.P, flame, sink: this.sinkFor(z), fNOscale: this.cfg.combustion.fNOscale, fSO3: this.cfg.combustion.fSO3,
          flameNO: z === 0 ? this.burner.noRate * h : 0,
        });
        this.qWallAcc[z] += (zone.qWall * h) / dt;
        qRel += (zone.qRelease * h) / dt;
      }
      // 3. impliciete druk: P·S/R = N0 + h·(in(P) − uit(P)), S met de temperaturen na de reacties
      const Tpre = this.zones.map((z) => z.T);
      const S = this.zones.reduce((a, z) => a + z.V / z.T, 0);
      const N0 = this.zones.reduce((a, z) => a + z.nTot, 0);
      const F = (P: number): number => {
        const f = this.inflows(P);
        const inn = f.ng + f.pilot + f.air + f.waste.reduce((a, b) => a + b, 0);
        return (P * S) / RJ - N0 - h * (inn - this.exitKmol(P));
      };
      const Pn = solveMonotone(F, this.P, 100, 2e4, 5e6, 1e-9);
      // 4. instromen bij Pn toevoegen
      const f = this.inflows(Pn);
      this.airFlow = f.air;
      this.ngFlowK = f.ng;
      this.pilotFlowK = f.pilot;
      this.waste.forEach((w, i) => { w.line.flow = f.waste[i]; });
      const ng2 = scale(this.ng.x, f.ng * h), pil2 = scale(this.pilot.x, f.pilot * h), air2 = scale(this.airX, f.air * h);
      const hBurner = enthalpy(ng2, this.cfg.naturalGas.T) + enthalpy(pil2, this.cfg.naturalGas.T) + enthalpy(air2, this.cfg.ambient.T);
      const bf: Comp = { ...ng2 };
      let hBf = 0;
      this.waste.forEach((w, i) => {
        const n = scale(w.line.x, f.waste[i] * h);
        const H = enthalpy(n, w.line.T);
        if (w.cfg.entry === 'burner') { addInto(bf, n); hBf += H; }
        else this.zones[clamp(w.cfg.entry.zone, 0, this.nChamber - 1)].add(n, H);
      });
      // vlamfront: branderstromen verbranden bij binnenkomst (O2-begrensd)
      let burnerIn: Comp = add(add(bf, pil2), air2);
      if (this.burner.mainFlame) burnerIn = preBurn(add(bf, pil2), air2);
      else if (this.burner.pilotFlame) burnerIn = add(bf, preBurn(pil2, air2));
      this.zones[0].add(burnerIn, hBurner + hBf);
      addInto(this.cumIn, ng2); addInto(this.cumIn, pil2); addInto(this.cumIn, air2);
      this.waste.forEach((w, i) => addInto(this.cumIn, scale(w.line.x, f.waste[i] * h)));
      // ketelpijplek
      if (this.boiler && this.boiler.wLeak > 0) {
        const nw = (this.boiler.wLeak * h) / 18.015;
        const zb = this.zones[this.zones.length - 1];
        zb.add({ H2O: nw }, nw * (getSpecies('H2O').h(this.boiler.Tsat) - (this.boiler.sat.hV - this.boiler.sat.hL) * 18.015));
        addInto(this.cumIn, { H2O: nw });
      }
      for (const z of this.zones) z.updateT();
      // 5. herverdelen naar doelinventarissen n* = P·V/(R·T); overschot van de laatste zone = uitlaat
      this.redistribute(Pn, h, Tpre);
      this.P = Pn;
    }
    this.heatReleaseKW = qRel;
    // wanden en ketel
    for (let z = 0; z < this.nChamber; z++) this.walls[z].step(dt, this.qWallAcc[z]);
    if (this.boiler) {
      this.boiler.Q = this.qWallAcc[this.zones.length - 1];
      this.boiler.step(dt, this.zones[this.nChamber - 1].Tr);
    }
    // schoorsteen: lichte afkoeling in kanaal en schoorsteen (5 % van ΔT naar omgeving)
    this.stackT = this.exitT - 0.05 * (this.exitT - this.cfg.ambient.T);
    const pg = this.P - P_ATM;
    if (pg > this.maxP - P_ATM) this.maxP = this.P;
    if (pg > this.cfg.chamber.overpressureLimit && !this.overpressure) {
      this.overpressure = true;
      this.events.push({ t: this.t, msg: `CHAMBER OVERPRESSURE ${(pg / 100).toFixed(0)} mbarg – deflagration (purge!)` });
    }
    this.updateInstruments(dt);
  }
  ngFlowK = 0;
  pilotFlowK = 0;
  heatReleaseKW = 0;

  private sinkFor(z: number): ZoneSink | undefined {
    const zone = this.zones[z];
    if (z < this.nChamber) {
      const w = this.walls[z];
      const Tw = w.hotFace;
      const T = zone.T;
      const x = zone.x();
      const pAtm = this.P / P_ATM;
      const Lm = 1.8 * this.cfg.chamber.rInner;
      const pL = ((x.H2O ?? 0) + (x.CO2 ?? 0)) * pAtm * Lm;
      let eg = (1 - Math.exp(-1.1 * pL)) * (1000 / Math.max(T, 300)) ** 0.4;
      if (zone.flame && z === 0) eg += 0.15; // lichtgevende vlam
      eg = clamp(eg, 0.02, 0.8);
      const ew = 0.8;
      const eff = 1 / (1 / eg + 1 / ew - 1);
      const hc = 3 + 3 * Math.min(1, this.exitFlow / 0.07) ** 0.8;
      const U = (w.areaInner * (hc + eff * SIGMA * (T * T + Tw * Tw) * (T + Tw))) / 1000;
      return { U, Tw };
    }
    if (this.boiler) {
      const flow = Math.max(this.exitFlow, 1e-6);
      const x = zone.x();
      const C = heatCapacity(scale(x, flow), zone.T);
      const m = flow * molarMass(x);
      return { U: this.boiler.uaEff(m, C), Tw: this.boiler.Tsat };
    }
    return undefined;
  }

  /**
   * Doelinventaris per zone n* = Pn·V/(R·T) met de temperaturen van vóór het bijmengen van de instroom (dezelfde als in de
   * drukoplossing) → de uitstroom is exact uit(Pn) en de druk blijft consistent met de stromingsweerstanden.
   */
  private redistribute(Pn: number, h: number, Tpre: number[]): void {
    const zs = this.zones;
    const nz = zs.length;
    let target = zs.map((z, i) => (Pn * z.V) / (RJ * Tpre[i]));
    const N = zs.reduce((a, z) => a + z.nTot, 0);
    const sumT = target.reduce((a, b) => a + b, 0);
    // de druk volgt uit de inventaris: bij een tekort (afkoeling/krimp) geen uitstroom, doelen evenredig verlaagd
    const surplus = N - sumT;
    if (surplus < 0) target = target.map((t) => (t * N) / sumT);
    else if (surplus > 0.5 * N) target = target.map((t) => (t * 0.5 * N) / sumT);
    const snap = zs.map((z) => ({ x: z.x(), hm: z.H / z.nTot }));
    const moves: { from: number; to: number; amt: number }[] = [];
    let cum = 0;
    for (let i = 0; i < nz; i++) {
      cum += zs[i].nTot - target[i];
      if (i < nz - 1) {
        if (cum > 0) moves.push({ from: i, to: i + 1, amt: cum });
        else if (cum < 0) moves.push({ from: i + 1, to: i, amt: -cum });
      } else if (cum > 0) moves.push({ from: i, to: -1, amt: cum });
    }
    const exit: Comp = {};
    let exitH = 0;
    for (const m of moves) {
      const src = snap[m.from];
      const n = scale(src.x, m.amt);
      const H = src.hm * m.amt;
      const z = zs[m.from];
      for (const k in n) z.n[k] = Math.max(0, (z.n[k] ?? 0) - n[k]);
      z.H -= H;
      if (m.to >= 0) zs[m.to].add(n, H);
      else { addInto(exit, n); exitH += H; }
    }
    for (const z of zs) z.updateT();
    addInto(this.cumOut, exit);
    const out = total(exit) / h;
    this.exitFlow = out;
    this.exitComp = scale(exit, 1 / h);
    if (out > 0) this.exitT = temperatureFromH(exit, exitH, this.exitT);
    else this.exitT = zs[nz - 1].Tr;
  }

  // ── metingen ───────────────────────────────────────────────────────────────────────────────────────────────────────────
  /** droge concentratie [mg/Nm³] van een component in het rookgas (bij werkelijk O2) */
  private mgNm3Dry(x: Comp, id: string, mwAs?: number): number {
    const dry = 1 - (x.H2O ?? 0);
    return (((x[id] ?? 0) / dry) * (mwAs ?? getSpecies(id).mw) * 1e6) / NM3_PER_KMOL;
  }
  private updateInstruments(dt: number): void {
    const m = this.meas;
    const zc = this.zones;
    const nC = this.nChamber;
    const xOut = zc[nC - 1].x();
    m['TT-101'].update(dt, kToC(zc[0].Tr));
    m['TT-102'].update(dt, kToC(zc[Math.min(2, nC - 1)].Tr));
    m['TT-103'].update(dt, kToC(zc[nC - 1].Tr));
    m['TT-104'].update(dt, kToC(zc[nC - 1].Tr));
    m['TT-105'].update(dt, kToC(this.walls[1 % nC].shellT));
    m['PT-101'].update(dt, (this.P - P_ATM) / 100);
    m['AT-101'].update(dt, 100 * (xOut.O2 ?? 0));
    m['FT-101'].update(dt, nm3h(this.airFlow));
    m['FT-102'].update(dt, nm3h(this.ngFlowK));
    m['PT-102'].update(dt, (this.cfg.naturalGas.pHeader * (1 - this.ngPressureLoss) + P_ATM * this.ngPressureLoss - P_ATM) / 100);
    const rhoA = this.airLine.rhoA;
    m['PT-103'].update(dt, Math.max(0, this.fdFan.dp(this.airFlow * molarMass(this.airX) / rhoA, rhoA)) / 100);
    this.fdFan.setOperatingPoint((this.airFlow * molarMass(this.airX)) / rhoA, this.fdFan.dp((this.airFlow * molarMass(this.airX)) / rhoA, rhoA));
    m['BE-101'].update(dt, this.burner.scanner);
    m['SI-101'].update(dt, 100 * this.fdFan.speed);
    m['JI-101'].update(dt, this.fdFan.powerKW);
    m['TT-301'].update(dt, kToC(this.stackT));
    if (this.idFan) {
      const x = zc[zc.length - 1].x();
      const rho = (this.P * molarMass(x)) / (RJ * this.exitT);
      const Q = (this.exitFlow * molarMass(x)) / rho;
      this.idFan.setOperatingPoint(Q, this.idFan.dp(Q, rho));
      m['SI-301'].update(dt, 100 * this.idFan.speed);
      m['JI-301'].update(dt, this.idFan.powerKW);
    }
    // CEMS: droog, mg/Nm³ bij werkelijk O2; NOx als NO2, TOC als C
    const xs = total(this.exitComp) > 0 ? scale(this.exitComp, 1 / total(this.exitComp)) : zc[zc.length - 1].x();
    const dry = 1 - (xs.H2O ?? 0);
    let toc = 0;
    for (const k in xs) {
      const s = getSpecies(k);
      if (s.combustible && (s.atoms.C ?? 0) > 0 && k !== 'CO' && k !== 'HCN') toc += (xs[k] / dry) * (s.atoms.C ?? 0);
    }
    this.rawStack = {
      O2: (100 * (xs.O2 ?? 0)) / dry,
      CO: this.mgNm3Dry(xs, 'CO'),
      NOX: this.mgNm3Dry(xs, 'NO', 46.0055) + this.mgNm3Dry(xs, 'NO2'),
      SO2: this.mgNm3Dry(xs, 'SO2'),
      HCL: this.mgNm3Dry(xs, 'HCl'),
      TOC: (toc * 12.011 * 1e6) / NM3_PER_KMOL,
    };
    m['AT-301-O2'].update(dt, this.rawStack.O2);
    m['AT-301-CO'].update(dt, this.rawStack.CO);
    m['AT-301-NOX'].update(dt, this.rawStack.NOX);
    m['AT-301-SO2'].update(dt, this.rawStack.SO2);
    m['AT-301-HCL'].update(dt, this.rawStack.HCL);
    m['AT-301-TOC'].update(dt, this.rawStack.TOC);
    for (const w of this.waste) {
      w.ft.update(dt, nm3h(w.line.flow));
      if (w.lel) w.lel.update(dt, flammability(w.line.x, w.line.T).pctLEL);
    }
    if (this.boiler) {
      const b = this.boiler;
      m['TT-201'].update(dt, kToC(this.exitT));
      m['LT-201'].update(dt, b.levelPct);
      m['PT-201'].update(dt, Math.max(0, b.P - P_ATM) / 1e5);
      m['FT-201'].update(dt, b.wSteam * 3.6);
      m['FT-202'].update(dt, b.wFw * 3.6);
      m['TT-202'].update(dt, kToC(b.tubeMetalT));
    }
  }

  // ── diagnose (instructeur / tests; niet zichtbaar voor de operator) ───────────────────────────────────────────────────
  /** werkelijke (ongefilterde) stackwaarden */
  get stackRaw(): Readonly<Record<string, number>> { return this.rawStack; }
  /** hoogste %LEL in de kamer */
  get chamberLEL(): number { return Math.max(...this.zones.slice(0, this.nChamber).map((z) => z.flammability().pctLEL)); }
  /** gemiddelde verblijftijd in de kamer [s] */
  get residenceTime(): number {
    const n = this.zones.slice(0, this.nChamber).reduce((a, z) => a + z.nTot, 0);
    return this.exitFlow > 1e-9 ? n / this.exitFlow : Infinity;
  }
  /** destructie-efficiëntie (DRE) van een component over de hele installatie */
  dre(id: string): number {
    let inn = 0;
    for (const w of this.waste) inn += (w.line.x[id] ?? 0) * w.line.flow;
    inn += (this.ng.x[id] ?? 0) * (this.ngFlowK + this.pilotFlowK);
    return inn > 0 ? 1 - (this.exitComp[id] ?? 0) / inn : NaN;
  }
  /** totale gasinventaris (elementenbalans-tests) */
  inventory(): Comp {
    const o: Comp = {};
    for (const z of this.zones) addInto(o, z.n);
    return o;
  }

  // ── initialisatie ──────────────────────────────────────────────────────────────────────────────────────────────────────
  /** koude, met lucht gevulde installatie op omgevingstemperatuur (alles uit) */
  initCold(): void {
    const T = this.cfg.ambient.T;
    for (const z of this.zones) z.fill(this.airX, T, P_ATM);
    for (const w of this.walls) w.T.fill(T);
    this.P = P_ATM;
    this.exitT = T;
    this.boiler?.init(pSat(T), 50);
    this.updateInstruments(1e6);
  }

  /**
   * Warme toestand opleggen (instructeur "snapshot" zonder opwarmprocedure): kamer met lucht op temperatuur Tc [K],
   * vuurvast in stationair profiel, ketel op druk. Fans/kleppen blijven zoals ze staan; de regelingen moeten daarna
   * het werkpunt vinden (enkele minuten).
   */
  initHot(Tc = 1123.15, boilerP = 11.01e5, Twhb = 498.15): void {
    for (let z = 0; z < this.nChamber; z++) {
      this.zones[z].fill(this.airX, Tc, P_ATM);
      this.walls[z].initSteady(Tc - 15);
    }
    for (let z = this.nChamber; z < this.zones.length; z++) this.zones[z].fill(this.airX, Twhb, P_ATM);
    this.P = P_ATM;
    this.exitT = Twhb;
    this.boiler?.init(boilerP, 50);
    this.updateInstruments(1e6); // filters en dode tijden direct op de nieuwe toestand
  }

  // ── malfuncties ────────────────────────────────────────────────────────────────────────────────────────────────────────
  malfunctions(): MalfunctionDef[] {
    return [{ id: 'ngPressureLoss', label: 'Natural gas supply pressure loss (fraction)', min: 0, max: 1, default: 0 }];
  }
  setMalfunction(id: string, v: number): void { if (id === 'ngPressureLoss') this.ngPressureLoss = clamp(v, 0, 1); }
  getMalfunction(id: string): number { return id === 'ngPressureLoss' ? this.ngPressureLoss : 0; }
  /** alle storingsbronnen voor het instructeurspaneel */
  malfunctionTargets(): Malfunctional[] {
    const list: Malfunctional[] = [this, this.fdFan, this.airValve, this.ngXvA, this.ngXvB, this.ngFcv, this.pilotXv, this.damper, this.burner, ...this.walls];
    if (this.idFan) list.push(this.idFan);
    if (this.boiler) list.push(this.boiler, this.boiler.fwValve, this.boiler.steamValve);
    for (const w of this.waste) list.push(w.xv, w.fcv);
    list.push(...Object.values(this.meas));
    return list;
  }
}

/** vlamfront: brandstof met lucht verbranden (volledig, O2-begrensd); onverbrande rest gaat ongewijzigd mee */
export function preBurn(fuel: Comp, air: Comp): Comp {
  const comb: Comp = {};
  const out: Comp = { ...air };
  for (const k in fuel) {
    if (getSpecies(k).combustible) comb[k] = fuel[k];
    else out[k] = (out[k] ?? 0) + fuel[k];
  }
  const { products, o2 } = burnComplete(comb);
  if (o2 <= 0) return add(out, comb);
  const f = Math.min(1, Math.max(0, (out.O2 ?? 0) * 0.999) / o2);
  addInto(out, products, f);
  addInto(out, comb, 1 - f);
  out.O2 = Math.max(0, (out.O2 ?? 0) - o2 * f);
  return out;
}


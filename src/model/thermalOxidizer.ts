/**
 * Procesmodel van de volledige thermische naverbrander TO-101 (laag 1 van de OTS): koppelt de apparaten tot één dynamisch
 * systeem volgens de Zeeco P&ID's (zie toConfig.ts).
 *
 * Gaszijde (drukgedreven, impliciet):
 *   aardgas: 120 psig → PCV-101 → XV-101A → XV-101B → FV-101 (+ omloop) → brandernozzle → kamerdruk P
 *   waakvlam: PCV-102 → XV-102A → XV-102B → menger ← pilotlucht (PCV-104, instrumentlucht) → brander
 *   afgassen: voedingsdruk → XV → nozzle → kamerzone
 *   verbrandingslucht: atmosfeer → HV-110 → blower B-101 (curve × toerental², VFD) → registers → P
 *   uitlaat: P → (optioneel ketel / ID-fan / klep) → schoorsteen (uittreeverlies − natuurlijke trek) → atmosfeer
 *   De kamerdruk volgt uit de gasinventaris van alle zones: P = R·ΣN / Σ(V/T). Per sub-stap wordt P impliciet opgelost
 *   zodat in- en uitstroom bij de nieuwe druk horen (stijf systeem: tijdconstante ~0,1 s).
 * Verbranding: brander (vlamfront: branderstromen verbranden bij binnenkomst als de vlam brandt) + kinetiek in elke zone
 *   (GasZone), vlamvoortplanting naar ontvlambare zones → een ontsteking in een niet gespoelde kamer geeft een drukpiek.
 * Warmte: gas → vuurvaste wand (straling, grijze-gasbenadering) per zone, ook in de schoorsteen.
 *
 * De DCS stuurt uitsluitend de actuatoren aan (klepsignalen, blower run/speed, ontsteker) en leest `meas` (de transmitters)
 * en de standmelders van de kleppen (`GasValve.open/closed`).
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
import { DEFAULT_TO, type LineCfg, type SectionCfg, type ToConfig } from './toConfig';
import { solveMonotone } from './solve';
import { G, NM3_PER_KMOL, P_ATM, R, SIGMA, clamp, kToC } from './units';

const RJ = R * 1000; // J/kmol/K
const nm3h = (kmols: number): number => kmols * NM3_PER_KMOL * 3600;
const PSI = 6894.757;

/** gasleiding met klep(pen) in serie en een nozzle (kwadratische weerstand) naar de kamer */
/** dragercomponenten van een afgas: worden herschaald als een vervuilende component wijzigt */
export const CARRIER_SPECIES = ['N2', 'O2', 'Ar', 'H2O', 'CO2'];

/**
 * Zet de molfractie van één component in een afgasleiding; de drager (N2/O2/Ar/H2O/CO2) vult proportioneel aan tot 1.
 * Geeft de werkelijk gezette fractie terug (begrensd zodat er minstens 1 % drager overblijft).
 */
export function setLineComponent(line: { x: Comp; mw: number }, id: string, frac: number): number {
  const x = line.x;
  let others = 0, carrier = 0;
  for (const [k, v] of Object.entries(x)) {
    if (CARRIER_SPECIES.includes(k)) carrier += v;
    else if (k !== id) others += v;
  }
  const f = Math.max(0, Math.min(frac, 0.99 - others));
  const target = 1 - others - f;
  if (carrier > 0) for (const k of CARRIER_SPECIES) { if (x[k]) x[k] = (x[k] * target) / carrier; }
  else x.N2 = target;
  if (f > 0) x[id] = f; else delete x[id];
  line.mw = molarMass(x);
  return f;
}

class GasLine {
  flow = 0; // kmol/s
  /** druk tussen klep(pen) en nozzle bij de laatste berekening [Pa abs] */
  pMid = P_ATM;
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
    if (cv <= 0 || P1 <= Pf) { this.pMid = Math.min(P1, Pf); return 0; }
    const r1 = this.rho(P1);
    if (this.kN <= 0) { this.pMid = Pf; return gasFlowCv(cv, P1, Pf, r1); }
    // tussendruk Pm: klepdebiet(P1→Pm) = nozzledebiet(Pm→Pf)
    let lo = Pf, hi = P1;
    for (let i = 0; i < 40; i++) {
      const Pm = (lo + hi) / 2;
      const wv = gasFlowCv(cv, P1, Pm, r1);
      const wn = Math.sqrt((Math.max(0, Pm - Pf) * this.rho(Pm)) / this.kN);
      if (wv > wn) lo = Pm; else hi = Pm;
    }
    const Pm = (lo + hi) / 2;
    this.pMid = Pm;
    return Math.sqrt((Math.max(0, Pm - Pf) * this.rho(Pm)) / this.kN);
  }
}

export interface WasteLine {
  cfg: LineCfg;
  line: GasLine;
  xv: GasValve;
  fcv: GasValve | null;
  ft: Sensor;
  pt: Sensor;
  lel?: Sensor;
}

export interface PlantEvent { t: number; msg: string }

export class ThermalOxidizer implements Malfunctional {
  readonly tag = 'TO-101';
  t = 0;
  readonly cfg: ToConfig;
  readonly airX: Comp;
  // ── actuatoren (DCS schrijft hierin) ─────────────────────────────────────────────────────────────────────────────────
  /** verbrandingsluchtblower B-101 (run + VFD-referentie) */
  readonly fdFan: Fan;
  /** handklep aanzuig blower (HV-110), normaal open */
  readonly airValve: GasValve;
  readonly ngXvA: GasValve;
  readonly ngXvB: GasValve;
  /** ontluchting tussen de blokkleppen (F.O.) */
  readonly ngVent: GasValve;
  readonly ngFcv: GasValve;
  readonly pilotXv: GasValve; // XV-102A
  readonly pilotXvB: GasValve;
  readonly pilotVent: GasValve;
  /** HEI-ontsteker XMR-111 */
  igniter = false;
  readonly waste: WasteLine[];
  readonly idFan: Fan | null;
  readonly damper: GasValve | null;
  // ── proces ───────────────────────────────────────────────────────────────────────────────────────────────────────────
  readonly burner: Burner;
  readonly zones: GasZone[];
  /** sectie per zone (index in cfg.sections); −1 = ketelzone */
  readonly zoneSection: number[];
  /** aantal zones met vuurvaste wand (alle secties) */
  readonly nChamber: number;
  /** laatste zone die de brandervlam nog bereikt (brander + afgasinlaat) */
  readonly flameZoneLast: number;
  readonly walls: RefractoryWall[];
  readonly boiler: WasteHeatBoiler | null;
  P: number;
  readonly ng: GasLine;
  readonly pilot: GasLine;
  readonly pilotAirX: Comp;
  airFlow = 0; // kmol/s
  pilotAirFlow = 0; // kmol/s
  exitFlow = 0; // kmol/s
  exitComp: Comp = {}; // kmol/s
  exitT: number;
  maxP = P_ATM;
  overpressure = false;
  readonly events: PlantEvent[] = [];
  /** cumulatieve in- en uitstroom [kmol] (balanscontrole, emissietotalen) */
  cumIn: Comp = {};
  cumOut: Comp = {};
  ngFlowK = 0;
  pilotFlowK = 0;
  /** druk tussen XV-101A en XV-101B [Pa abs] (valve proving, PT-104) */
  ngPInter = P_ATM;
  heatReleaseKW = 0;
  // ── malfuncties op installatieniveau ────────────────────────────────────────────────────────────────────────────────
  ngPressureLoss = 0; // fractie verlies voedingsdruk aardgas (vóór PCV)
  ngPcvFailOpen = false;
  ngPcvFailClosed = false;
  ngBypass = 0; // omloopklep (GLV CSC) open 0..1
  iaLoss = false; // instrumentlucht weg
  // ── transmitters ─────────────────────────────────────────────────────────────────────────────────────────────────────
  readonly meas: Record<string, Sensor> = {};
  private airLine: { kR: number; rhoA: number };
  private exitK: { whb: number; A: number; height: number };
  private qWallAcc: number[];
  private rawStack: Record<string, number> = {};
  private zoneMeas = { chamberTop: 0, stackLow: 0, stackHigh: 0 };

  constructor(cfg: ToConfig = DEFAULT_TO) {
    this.cfg = cfg;
    const amb = cfg.ambient;
    this.airX = humidAir(amb.rh, amb.T, amb.P);
    this.pilotAirX = humidAir(0, amb.T, amb.P); // instrumentlucht is droog
    this.exitT = amb.T;
    // aardgas en waakvlam
    const ngX = toMoleFractions(cfg.naturalGas.composition);
    const ngc = cfg.naturalGas;
    this.ng = new GasLine(ngX, ngc.pcvSet, ngc.T, ngc.nozzleDp, ngc.designNm3h);
    this.pilot = new GasLine(ngX, cfg.pilot.pcvSet, ngc.T, 0, 1);
    const xv = (tag: string, cv: number, failPos = 0): GasValve => new GasValve(tag, { cv, charact: 'QUICK_OPEN', openTime: 2, closeTime: 1, seatLeak: 1e-6, failPos });
    this.ngXvA = xv('XV-101A', ngc.xvCv);
    this.ngXvB = xv('XV-101B', ngc.xvCv);
    this.ngVent = xv('XV-101C', ngc.xvCv / 2, 1);
    this.ngFcv = new GasValve('FV-101', { cv: ngc.fcvCv, charact: 'EQUAL_PCT', openTime: 8, closeTime: 4 });
    this.pilotXv = xv('XV-102A', cfg.pilot.xvCv);
    this.pilotXvB = xv('XV-102B', cfg.pilot.xvCv);
    this.pilotVent = xv('XV-102C', cfg.pilot.xvCv / 2, 1);
    for (const v of [this.ngVent, this.pilotVent]) { v.signal = 1; v.vsp = 1; } // ontluchtingen staan normaal open
    // verbrandingslucht
    this.fdFan = new Fan('B-101', cfg.air.fan);
    this.airValve = new GasValve('HV-110', { cv: cfg.air.inletDamperCv, charact: 'BUTTERFLY', xT: 0.35, openTime: 30, closeTime: 30, failPos: 1, seatLeak: 0.02 });
    this.airValve.signal = 1;
    this.airValve.vsp = 1;
    const rhoA = (amb.P * molarMass(this.airX)) / (RJ * amb.T);
    const wd = (cfg.air.designNm3h / NM3_PER_KMOL / 3600) * molarMass(this.airX);
    this.airLine = { kR: (cfg.air.registerDp * rhoA) / (wd * wd), rhoA };
    // afgassen
    this.waste = cfg.wasteGases.map((c) => {
      const x = toMoleFractions(c.composition);
      return {
        cfg: c,
        line: new GasLine(x, c.pSupply, c.T, c.nozzleDp, c.designNm3h),
        xv: new GasValve(`XV-${c.tag}`, { cv: c.xvCv, charact: 'BUTTERFLY', xT: 0.4, openTime: 5, closeTime: 3, seatLeak: 1e-4, failPos: c.xvFailPos ?? 0 }),
        fcv: c.fcvCv ? new GasValve(`FV-${c.tag}`, { cv: c.fcvCv, charact: c.fcvCharact ?? 'EQUAL_PCT', xT: c.fcvCharact === 'BUTTERFLY' ? 0.35 : 0.7, openTime: 10, closeTime: 10 }) : null,
        ft: new Sensor(`FT-${c.tag}`, { lo: 0, hi: Math.round(c.designNm3h * 1.33), tau: 1, noise: 0.003 }, 0),
        pt: new Sensor(`PT-${c.tag}`, { lo: 0, hi: Math.max(100, Math.round(((c.pSupply - P_ATM) / 100) * 2)), tau: 0.5, noise: 0.002 }, 0),
        lel: c.lelAnalyzer ? new Sensor(`AT-${c.tag}`, { lo: 0, hi: 100, tau: 2, deadTime: 3, noise: 0.003 }, 0) : undefined,
      };
    });
    // uitlaat
    this.idFan = cfg.exit.idFan ? new Fan('K-ID', cfg.exit.idFan) : null;
    this.damper = cfg.exit.damperCv ? new GasValve('HV-DAMPER', { cv: cfg.exit.damperCv, charact: 'BUTTERFLY', xT: 0.35, openTime: 20, closeTime: 20, failPos: 1, seatLeak: 0.02 }) : null;
    if (this.damper) { this.damper.signal = 1; this.damper.vsp = 1; }
    const bc = cfg.boiler;
    const last: SectionCfg = cfg.sections[cfg.sections.length - 1];
    this.exitK = {
      whb: bc ? (bc.dpGas * 0.7) / bc.gasNom ** 2 : 0,
      A: Math.PI * last.rInner ** 2,
      height: cfg.sections.reduce((a, s) => a + s.length, 0),
    };
    // brander
    this.burner = new Burner('BR-101', {
      ...cfg.burner,
      designAir: cfg.air.designNm3h / NM3_PER_KMOL / 3600,
      pilotMin: cfg.pilot.minNm3h / NM3_PER_KMOL / 3600,
    });
    // kamer en schoorsteen: zones per sectie, elk met eigen vuurvaste wand
    this.P = amb.P;
    this.zones = [];
    this.walls = [];
    this.zoneSection = [];
    cfg.sections.forEach((sec, si) => {
      const Lz = sec.length / sec.zones;
      for (let k = 0; k < sec.zones; k++) {
        const n = this.zones.length + 1;
        this.zones.push(new GasZone(`Z${n}`, Math.PI * sec.rInner ** 2 * Lz, amb.T, amb.P, this.airX, cfg.combustion.kMix));
        const w = new RefractoryWall(`WALL-${n}`, { rInner: sec.rInner, length: Lz, layers: sec.layers, shell: { thickness: sec.shellThickness }, T0: amb.T });
        w.ambient = amb.T;
        this.walls.push(w);
        this.zoneSection.push(si);
      }
    });
    this.nChamber = this.zones.length;
    this.flameZoneLast = Math.max(0, ...cfg.wasteGases.map((w) => (w.entry === 'burner' ? 0 : w.entry.zone)));
    // meetpunten: bovenkant kamer en twee hoogtes in de schoorsteen
    const lastChamber = this.zoneSection.reduce((a, s, i) => (cfg.sections[s].chamber ? i : a), 0);
    const stackZones = this.zoneSection.map((s, i) => (i > lastChamber ? i : -1)).filter((i) => i >= 0);
    this.zoneMeas = {
      chamberTop: lastChamber,
      stackLow: stackZones[0] ?? lastChamber,
      stackHigh: stackZones[stackZones.length - 1] ?? lastChamber,
    };
    this.boiler = bc ? new WasteHeatBoiler('B-201', bc, 1.2e5, 50) : null;
    if (bc) { this.zones.push(new GasZone('WHB', bc.gasVolume, amb.T, amb.P, this.airX, cfg.combustion.kMix)); this.zoneSection.push(-1); }
    this.qWallAcc = this.zones.map(() => 0);
    this.defineInstruments();
  }

  /** alle kleppen (voor de stap en instrumentlucht) */
  get valves(): GasValve[] {
    const v = [this.airValve, this.ngXvA, this.ngXvB, this.ngVent, this.ngFcv, this.pilotXv, this.pilotXvB, this.pilotVent];
    if (this.damper) v.push(this.damper);
    for (const w of this.waste) { v.push(w.xv); if (w.fcv) v.push(w.fcv); }
    if (this.boiler) v.push(this.boiler.fwValve, this.boiler.steamValve, this.boiler.bdValve);
    return v;
  }

  private defineInstruments(): void {
    const s = (tag: string, c: ConstructorParameters<typeof Sensor>[1], v0 = c.lo): void => { this.meas[tag] = new Sensor(tag, c, v0); };
    const ta = kToC(this.cfg.ambient.T);
    // brandstofskid (C0101)
    s('FT-101', { lo: 0, hi: 250, tau: 1, noise: 0.003 }, 0); // aardgas Nm³/h (vortex)
    s('PT-101', { lo: 0, hi: 3000, tau: 0.5, noise: 0.002 }, 0); // aardgas na PCV, vóór blokkleppen, mbarg (LL/L)
    s('PT-102', { lo: 0, hi: 2000, tau: 0.5, noise: 0.002 }, 0); // aardgas na FV-101 naar brander, mbarg (H/HH)
    s('PT-103', { lo: 0, hi: 10, tau: 0.5, noise: 0.002 }, 0); // instrumentlucht barg (PSL / PALL)
    s('PT-104', { lo: 0, hi: 3000, tau: 0.3, noise: 0.001 }, 0); // tussen XV-101A/B mbarg (valve proving, EN 746-2; niet op de Zeeco-P&ID)
    // verbrandingslucht en brander (C0102)
    s('FT-110', { lo: 0, hi: 8000, tau: 1, noise: 0.004 }, 0); // verbrandingslucht Nm³/h (thermal mass) – FSH purge, FSLL
    s('SC-110', { lo: 0, hi: 100, tau: 0.5, noise: 0 }, 0); // toerental VFD %
    s('BE-111A', { lo: 0, hi: 100, tau: 0.3, noise: 0 }, 0); // UV-vlamdetector A
    s('BE-111B', { lo: 0, hi: 100, tau: 0.3, noise: 0 }, 0); // UV-vlamdetector B
    // TO-101
    s('TT-120A', { lo: 0, hi: 1400, tau: 15, noise: 0.0005 }, ta); // kamer A
    s('TT-120B', { lo: 0, hi: 1400, tau: 15, noise: 0.0005 }, ta); // kamer B
    s('TT-121', { lo: 0, hi: 1400, tau: 20, noise: 0.0005 }, ta); // schoorsteen (BMS H/HH, waste entry permissive)
    s('TT-122', { lo: 0, hi: 1400, tau: 20, noise: 0.0005 }, ta); // schoorsteen (TI H/L)
    s('AT-123', { lo: 0, hi: 25, tau: 6, deadTime: 2, noise: 0.002 }, 20.9); // O2 nat, zirkonia
    // rookgasanalyse schoorsteen AT-124 (heet-nat, extractief, FTIR + ZrO2): vol-% nat en mg/Nm³ nat
    const ft = { tau: 15, deadTime: 40, noise: 0.002 };
    s('AT-124-CO2', { lo: 0, hi: 20, ...ft }, 0.04);
    s('AT-124-H2O', { lo: 0, hi: 30, ...ft }, 1);
    s('AT-124-O2', { lo: 0, hi: 25, ...ft }, 20.9);
    s('AT-124-CO', { lo: 0, hi: 500, ...ft }, 0);
    s('AT-124-NO', { lo: 0, hi: 500, ...ft }, 0);
    s('AT-124-NO2', { lo: 0, hi: 200, ...ft }, 0);
    s('AT-124-SO2', { lo: 0, hi: 500, ...ft }, 0);
    s('AT-124-HCL', { lo: 0, hi: 200, ...ft }, 0);
    for (const w of this.waste) { this.meas[w.ft.tag] = w.ft; this.meas[w.pt.tag] = w.pt; if (w.lel) this.meas[w.lel.tag] = w.lel; }
    if (this.boiler) {
      s('TT-201', { lo: 0, hi: 600, tau: 15, noise: 0.0008 }, ta);
      s('LT-201', { lo: 0, hi: 100, tau: 2, noise: 0.003 }, 50);
      s('PT-201', { lo: 0, hi: 16, tau: 1, noise: 0.001 }, 0);
      s('FT-201', { lo: 0, hi: 4, tau: 2, noise: 0.004 }, 0);
      s('FT-202', { lo: 0, hi: 4, tau: 2, noise: 0.004 }, 0);
    }
  }

  // ── stromingen ─────────────────────────────────────────────────────────────────────────────────────────────────────────
  /** druk na PCV-101 [Pa abs] */
  get ngRegulatedP(): number {
    const sup = this.cfg.naturalGas.pSupply * (1 - this.ngPressureLoss) + P_ATM * this.ngPressureLoss;
    if (this.ngPcvFailClosed) return P_ATM;
    if (this.ngPcvFailOpen) return sup;
    return Math.min(sup, this.cfg.naturalGas.pcvSet);
  }
  get iaPressure(): number { return this.iaLoss ? P_ATM : this.cfg.instrumentAir.P; }
  private ngCv(): number {
    const fv = this.ngFcv.cv + this.ngBypass * this.cfg.naturalGas.bypassCv;
    return cvSeries(this.ngXvA.cv, this.ngXvB.cv, fv);
  }
  private pilotCv(): number { return cvSeries(this.pilotXv.cv, this.pilotXvB.cv, this.cfg.pilot.orificeCv); }
  private wasteCv(w: WasteLine): number { return w.fcv ? cvSeries(w.xv.cv, w.fcv.cv) : w.xv.cv; }
  private pilotAirKmol(Pf: number): number {
    const p1 = this.iaLoss ? P_ATM : Math.min(this.cfg.pilot.airPcvSet, this.iaPressure);
    const mw = molarMass(this.pilotAirX);
    return gasFlowCv(this.cfg.pilot.airOrificeCv, p1, Pf, (p1 * mw) / (RJ * this.cfg.ambient.T)) / mw;
  }

  /** luchtstroom [kg/s] bij kamerdruk Pf */
  private airMass(Pf: number): number {
    const { kR, rhoA } = this.airLine;
    const cv = this.airValve.cv;
    const g = (w: number): number => {
      const dpv = cv > 0 ? (1e5 * ((w * 3600) / (27.3 * cv)) ** 2) / rhoA : Infinity;
      return this.cfg.ambient.P + this.fdFan.dp(w / rhoA, rhoA) - dpv - (kR * w * w) / rhoA - Pf;
    };
    if (g(0) <= 0) return 0;
    let lo = 0, hi = 0.5;
    while (g(hi) > 0 && hi < 50) hi *= 2;
    for (let i = 0; i < 50; i++) { const m = (lo + hi) / 2; if (g(m) > 0) lo = m; else hi = m; }
    return (lo + hi) / 2;
  }

  /** uitlaatstroom [kmol/s] bij kamerdruk P (druk op branderniveau; trek over de volledige hoogte) */
  private exitKmol(P: number): number {
    const x = this.zones[this.zones.length - 1].x();
    const mw = molarMass(x);
    const T = this.exitT;
    const rho = (P * mw) / (RJ * T);
    const rhoAmb = (this.cfg.ambient.P * molarMass(this.airX)) / (RJ * this.cfg.ambient.T);
    // trek met de gemiddelde gasdichtheid in kamer + schoorsteen
    const Tm = this.zones.reduce((a, z) => a + z.T * z.V, 0) / this.zones.reduce((a, z) => a + z.V, 0);
    const draft = G * this.exitK.height * (rhoAmb - (P * mw) / (RJ * Tm));
    const ex = this.cfg.exit;
    const cvD = this.damper?.cv ?? 0;
    const g = (w: number): number => {
      const dpWhb = (this.exitK.whb * w * w) / rho;
      const dpD = this.damper ? (cvD > 0 ? (1e5 * ((w * 3600) / (27.3 * cvD)) ** 2) / rho : Infinity) : 0;
      const dpS = (ex.exitK * w * w) / (2 * rho * this.exitK.A ** 2);
      const fan = this.idFan ? this.idFan.dp(w / rho, rho) : 0;
      return P - dpWhb + fan - dpD - dpS + draft - this.cfg.ambient.P;
    };
    const g0 = g(0);
    if (g0 <= 0) {
      // terugstroming: buitenlucht valt via de schoorsteentop binnen (onderdruk na afkoeling, trek kleiner dan verliezen)
      if (g0 > -1e-9) return 0;
      const mwA = molarMass(this.airX);
      return -(this.exitK.A * Math.sqrt((2 * rhoAmb * -g0) / Math.max(ex.exitK, 0.5))) / mwA;
    }
    let lo = 0, hi = 1;
    while (g(hi) > 0 && hi < 100) hi *= 2;
    for (let i = 0; i < 50; i++) { const m = (lo + hi) / 2; if (g(m) > 0) lo = m; else hi = m; }
    return (lo + hi) / 2 / mw;
  }

  /** alle instromen [kmol/s] bij kamerdruk Pf */
  private inflows(Pf: number): { ng: number; pilot: number; pilotAir: number; air: number; waste: number[] } {
    this.ng.pSupply = this.ngRegulatedP;
    const ng = this.ng.massFlow(this.ngCv(), Pf) / this.ng.mw;
    this.pilot.pSupply = Math.min(this.cfg.pilot.pcvSet, this.ngRegulatedP > P_ATM ? this.cfg.naturalGas.pSupply * (1 - this.ngPressureLoss) + P_ATM * this.ngPressureLoss : P_ATM);
    const pilot = this.pilot.massFlow(this.pilotCv(), Pf) / this.pilot.mw;
    const pilotAir = this.pilotAirKmol(Pf);
    const air = this.airMass(Pf) / molarMass(this.airX);
    const waste = this.waste.map((w) => w.line.massFlow(this.wasteCv(w), Pf) / w.line.mw);
    return { ng, pilot, pilotAir, air, waste };
  }

  // ── tijdstap ───────────────────────────────────────────────────────────────────────────────────────────────────────────
  step(dt: number): void {
    this.t += dt;
    for (const v of this.valves) { v.iaLoss = this.iaLoss; v.step(dt); }
    this.fdFan.step(dt);
    this.idFan?.step(dt);

    // sub-stappen volgens de kortste verblijftijd
    const flowGuess = Math.max(this.exitFlow, this.airFlow, 1e-4);
    const nMin = Math.min(...this.zones.map((z) => z.nTot));
    const nSub = clamp(Math.ceil(dt / Math.max((0.5 * nMin) / flowGuess, 0.02)), 1, 40);
    const hBase = dt / nSub;
    this.qWallAcc = this.zones.map(() => 0);
    let burnerDone = false;
    let qRel = 0;
    let tLeft = dt;
    while (tLeft > 1e-9) {
      // 1. brander (vlamtoestand) op basis van de stromen bij de huidige druk
      if (!burnerDone) {
        const fl = this.inflows(this.P);
        const ngC = scale(this.ng.x, fl.ng), pilotC = scale(this.pilot.x, fl.pilot), airC = scale(this.airX, fl.air);
        const burnerFuel: Comp = { ...ngC };
        this.waste.forEach((w, i) => { if (w.cfg.entry === 'burner') addInto(burnerFuel, scale(w.line.x, fl.waste[i])); });
        const cF = heatCapacity(burnerFuel, 300), cA = heatCapacity(airC, 300);
        const mixT = cF + cA > 0 ? (cF * this.cfg.naturalGas.T + cA * this.cfg.ambient.T) / (cF + cA) : this.cfg.ambient.T;
        let o2Sec = 0;
        this.waste.forEach((w, i) => { if (w.cfg.entry !== 'burner' && w.cfg.entry.zone <= 1) o2Sec += (w.line.x.O2 ?? 0) * fl.waste[i]; });
        this.burner.step(dt, {
          pilotGas: pilotC, pilotAir: scale(this.pilotAirX, fl.pilotAir), fuel: burnerFuel, air: airC,
          mixT: Math.min(Math.max(mixT, 250), 400), igniter: this.igniter,
          // vlamstabilisatie door het gloeiende branderblok/vuurvast: hoogste van gas- en wandtemperatuur in de branderzone
          zoneT: Math.max(this.zones[0].T, this.walls[0]?.hotFace ?? 0), P: this.P, secondaryO2: o2Sec,
        });
        for (const e of this.burner.events) this.events.push({ t: this.t, msg: e });
        burnerDone = true;
      }
      // deflagratie: zolang er een ontvlambaar mengsel in de kamer staat én er een ontstekingsbron/vlam is, kleine stappen
      // zodat de expansie binnen de werkelijke verbrandingstijd via de schoorsteen moet ontsnappen (drukpiek)
      // (alleen in een koude zone: in een hete kamer verbranden brandbare stoffen continu, zonder ophoping)
      const igniting = (this.burner.mainFlame || this.burner.pilotFlame || this.zones.some((z) => z.flame))
        && this.zones.some((z, i) => i < this.nChamber && z.T < 900 && z.flammability().pctLEL > 30);
      let h = Math.min(hBase, tLeft);
      if (igniting) h = Math.min(h, 0.5 / this.cfg.combustion.kMix);
      if (tLeft - h < 1e-6) h = tLeft;
      tLeft -= h;
      // 2. vlamvlag per zone + reacties + warmteafgifte
      const lit = this.burner.mainFlame || this.burner.pilotFlame;
      for (let z = 0; z < this.zones.length; z++) {
        const zone = this.zones[z];
        const upstreamBurning = z === 0 ? lit : this.zones[z - 1].flame && this.zones[z - 1].qRelease > 50;
        // de brandervlam reikt tot in de afgasinlaatzone: afgassen worden in de vlam/hete straal gemengd (mengbegrensd)
        const inFlameZone = z <= this.flameZoneLast && this.burner.mainFlame;
        const flame = inFlameZone || (upstreamBurning && z < this.nChamber && zone.flammability().flammable);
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
        const inn = f.ng + f.pilot + f.pilotAir + f.air + f.waste.reduce((a, b) => a + b, 0);
        return (P * S) / RJ - N0 - h * (inn - this.exitKmol(P));
      };
      const Pn = solveMonotone(F, this.P, 10, 2e4, 5e6, 1e-6 * N0);
      // terugstroming door de schoorsteen
      const back = this.exitKmol(Pn);
      if (back < 0) {
        const na = scale(this.airX, -back * h);
        this.zones[this.zones.length - 1].add(na, enthalpy(na, this.cfg.ambient.T));
        addInto(this.cumIn, na);
      }
      // 4. instromen bij Pn toevoegen
      const f = this.inflows(Pn);
      this.airFlow = f.air;
      this.ngFlowK = f.ng;
      this.pilotFlowK = f.pilot;
      this.pilotAirFlow = f.pilotAir;
      this.waste.forEach((w, i) => { w.line.flow = f.waste[i]; });
      const ng2 = scale(this.ng.x, f.ng * h), pil2 = scale(this.pilot.x, f.pilot * h), air2 = scale(this.airX, f.air * h);
      const pAir2 = scale(this.pilotAirX, f.pilotAir * h);
      const Ta = this.cfg.ambient.T, Tg = this.cfg.naturalGas.T;
      const hBurner = enthalpy(ng2, Tg) + enthalpy(pil2, Tg) + enthalpy(air2, Ta) + enthalpy(pAir2, Ta);
      const bf: Comp = { ...ng2 };
      let hBf = 0;
      this.waste.forEach((w, i) => {
        const n = scale(w.line.x, f.waste[i] * h);
        const H = enthalpy(n, w.line.T);
        if (w.cfg.entry === 'burner') { addInto(bf, n); hBf += H; }
        else this.zones[clamp(w.cfg.entry.zone, 0, this.nChamber - 1)].add(n, H);
      });
      // vlamfront: branderstromen verbranden bij binnenkomst (O2-begrensd); waakvlam brandt met haar eigen pilotlucht
      const pilotBurnt = this.burner.pilotFlame ? preBurn(pil2, pAir2) : add(pil2, pAir2);
      const burnerIn: Comp = this.burner.mainFlame ? add(preBurn(bf, air2), pilotBurnt) : add(add(bf, air2), pilotBurnt);
      this.zones[0].add(burnerIn, hBurner + hBf);
      addInto(this.cumIn, ng2); addInto(this.cumIn, pil2); addInto(this.cumIn, air2); addInto(this.cumIn, pAir2);
      this.waste.forEach((w, i) => addInto(this.cumIn, scale(w.line.x, f.waste[i] * h)));
      if (this.boiler && this.boiler.wLeak > 0) {
        const nw = (this.boiler.wLeak * h) / 18.015;
        const zb = this.zones[this.zones.length - 1];
        zb.add({ H2O: nw }, nw * (getSpecies('H2O').h(this.boiler.Tsat) - (this.boiler.sat.hV - this.boiler.sat.hL) * 18.015));
        addInto(this.cumIn, { H2O: nw });
      }
      // 5. herverdelen naar doelinventarissen n* = P·V/(R·T); overschot van de laatste zone = uitlaat
      this.redistribute(Pn, h, Tpre);
      this.P = Pn;
      if (Pn > this.maxP) this.maxP = Pn;
      if (Pn - P_ATM > this.cfg.overpressureLimit && !this.overpressure) {
        this.overpressure = true;
        this.events.push({ t: this.t - tLeft, msg: `CHAMBER OVERPRESSURE > ${(this.cfg.overpressureLimit / 100).toFixed(0)} mbarg – deflagration (purge!)` });
      }
    }
    this.heatReleaseKW = qRel + this.burner.firingKW;
    this.stepVps(dt);
    for (let z = 0; z < this.nChamber; z++) this.walls[z].step(dt, this.qWallAcc[z]);
    if (this.boiler) {
      this.boiler.Q = this.qWallAcc[this.zones.length - 1];
      this.boiler.step(dt, this.zones[this.nChamber - 1].Tr);
    }
    this.updateInstruments(dt);
  }

  /** drukopbouw tussen de blokkleppen (klein volume): in via XV-101A, uit via XV-101B (naar de brander) en ventiel XV-101C */
  private stepVps(dt: number): void {
    const T = this.cfg.naturalGas.T;
    const mw = this.ng.mw;
    const V = this.cfg.vpsVolume;
    const rho = (p: number): number => (p * mw) / (RJ * T);
    const Pup = this.ngRegulatedP;
    const cvB = cvSeries(this.ngXvB.cv, this.ngFcv.cv + this.ngBypass * this.cfg.naturalGas.bypassCv);
    const net = (Pi: number): number =>
      gasFlowCv(this.ngXvA.cv, Pup, Pi, rho(Pup), rho(Pi)) - gasFlowCv(cvB, Pi, this.P, rho(Pi), rho(this.P)) - gasFlowCv(this.ngVent.cv, Pi, P_ATM, rho(Pi), rho(P_ATM));
    let left = dt;
    for (let i = 0; i < 200 && left > 1e-9; i++) {
      const h = Math.min(left, 0.05);
      left -= h;
      const f0 = net(this.ngPInter);
      const Pn = this.ngPInter + (h * f0 * RJ * T) / (mw * V);
      // stijf (klep open): niet voorbij het evenwicht schieten
      if (Math.sign(net(Pn)) !== Math.sign(f0) && f0 !== 0) {
        let lo = Math.min(this.ngPInter, Pn), hi = Math.max(this.ngPInter, Pn);
        for (let k = 0; k < 40; k++) { const m = (lo + hi) / 2; if (net(m) > 0) lo = m; else hi = m; }
        this.ngPInter = (lo + hi) / 2;
      } else this.ngPInter = Math.max(Pn, 0.5 * P_ATM);
    }
  }

  private sinkFor(z: number): ZoneSink | undefined {
    const zone = this.zones[z];
    if (z < this.nChamber) {
      const w = this.walls[z];
      const sec = this.cfg.sections[this.zoneSection[z]];
      const Tw = w.hotFace;
      const T = zone.T;
      const x = zone.x();
      const pAtm = this.P / P_ATM;
      const Lm = 1.8 * sec.rInner;
      const pL = ((x.H2O ?? 0) + (x.CO2 ?? 0)) * pAtm * Lm;
      let eg = (1 - Math.exp(-1.1 * pL)) * (1000 / Math.max(T, 300)) ** 0.4;
      if (zone.flame && z === 0) eg += 0.15; // lichtgevende vlam
      eg = clamp(eg, 0.02, 0.8);
      const ew = 0.8;
      const eff = 1 / (1 / eg + 1 / ew - 1);
      // convectie: Dittus-Boelter-achtig ∝ (ṁ/A)^0,8 / D^0,2, genormeerd op ~5 W/m²K bij 2 kg/s door Ø1,8 m
      const G_ = (this.exitFlow * 29) / (Math.PI * sec.rInner ** 2);
      const hc = 2 + 5 * (G_ / 0.79) ** 0.8 * (0.9 / sec.rInner) ** 0.2;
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
    this.exitT = out > 0 ? temperatureFromH(exit, exitH, this.exitT) : zs[nz - 1].Tr;
  }

  // ── metingen ───────────────────────────────────────────────────────────────────────────────────────────────────────────
  private mgNm3Dry(x: Comp, id: string, mwAs?: number): number {
    const dry = 1 - (x.H2O ?? 0);
    return (((x[id] ?? 0) / dry) * (mwAs ?? getSpecies(id).mw) * 1e6) / NM3_PER_KMOL;
  }
  private updateInstruments(dt: number): void {
    const m = this.meas;
    const zc = this.zones;
    const zm = this.zoneMeas;
    const mbarg = (p: number): number => (p - P_ATM) / 100;
    // brandstofskid: PT-101 na PCV (statisch, geen debietafhankelijke drukval gemodelleerd), PT-102 tussen FV en brander
    m['FT-101'].update(dt, nm3h(this.ngFlowK));
    m['PT-101'].update(dt, mbarg(this.ngRegulatedP));
    const pDown = this.ngFlowK > 1e-9 ? this.ng.pMid : this.ngXvB.open && this.ngFcv.vsp > 0.02 ? this.ngRegulatedP : this.P;
    m['PT-102'].update(dt, mbarg(pDown));
    m['PT-103'].update(dt, (this.iaPressure - P_ATM) / 1e5);
    m['PT-104'].update(dt, mbarg(this.ngPInter));
    // lucht / brander
    const rhoA = this.airLine.rhoA;
    const qA = (this.airFlow * molarMass(this.airX)) / rhoA;
    this.fdFan.setOperatingPoint(qA, this.fdFan.dp(qA, rhoA));
    m['FT-110'].update(dt, nm3h(this.airFlow));
    m['SC-110'].update(dt, 100 * this.fdFan.speed);
    m['BE-111A'].update(dt, this.burner.scanners[0]);
    m['BE-111B'].update(dt, this.burner.scanners[1]);
    // TO-101
    m['TT-120A'].update(dt, kToC(zc[zm.chamberTop].Tr));
    m['TT-120B'].update(dt, kToC(zc[zm.chamberTop].Tr));
    m['TT-121'].update(dt, kToC(zc[zm.stackHigh].Tr));
    m['TT-122'].update(dt, kToC(zc[zm.stackLow].Tr));
    m['AT-123'].update(dt, 100 * (zc[zm.chamberTop].x().O2 ?? 0));
    for (const w of this.waste) {
      w.ft.update(dt, nm3h(w.line.flow));
      w.pt.update(dt, mbarg(w.line.flow > 1e-9 ? w.line.pSupply : w.xv.closed ? w.line.pSupply : this.P));
      if (w.lel) w.lel.update(dt, flammability(w.line.x, w.line.T).pctLEL);
    }
    // schoorsteenemissies (diagnose/instructeur; geen CEMS op de P&ID): droog, mg/Nm³ bij werkelijk O2
    const xs = total(this.exitComp) > 0 ? scale(this.exitComp, 1 / total(this.exitComp)) : zc[zc.length - 1].x();
    const dry = 1 - (xs.H2O ?? 0);
    let toc = 0;
    for (const k in xs) {
      const sp = getSpecies(k);
      if (sp.combustible && (sp.atoms.C ?? 0) > 0 && k !== 'CO' && k !== 'HCN') toc += (xs[k] / dry) * (sp.atoms.C ?? 0);
    }
    this.rawStack = {
      O2: (100 * (xs.O2 ?? 0)) / dry,
      CO: this.mgNm3Dry(xs, 'CO'),
      NOX: this.mgNm3Dry(xs, 'NO', 46.0055) + this.mgNm3Dry(xs, 'NO2'),
      SO2: this.mgNm3Dry(xs, 'SO2'),
      HCL: this.mgNm3Dry(xs, 'HCl'),
      TOC: (toc * 12.011 * 1e6) / NM3_PER_KMOL,
    };
    // AT-124: natte basis; mg/Nm³ = x·M/22,414·10⁶
    const wet = (id: string, mwAs?: number): number => (((xs[id] ?? 0) * (mwAs ?? getSpecies(id).mw)) * 1e6) / NM3_PER_KMOL;
    m['AT-124-CO2'].update(dt, 100 * (xs.CO2 ?? 0));
    m['AT-124-H2O'].update(dt, 100 * (xs.H2O ?? 0));
    m['AT-124-O2'].update(dt, 100 * (xs.O2 ?? 0));
    m['AT-124-CO'].update(dt, wet('CO'));
    m['AT-124-NO'].update(dt, wet('NO'));
    m['AT-124-NO2'].update(dt, wet('NO2'));
    m['AT-124-SO2'].update(dt, wet('SO2'));
    m['AT-124-HCL'].update(dt, wet('HCl'));
    if (this.boiler) {
      const b = this.boiler;
      m['TT-201'].update(dt, kToC(this.exitT));
      m['LT-201'].update(dt, b.levelPct);
      m['PT-201'].update(dt, Math.max(0, b.P - P_ATM) / 1e5);
      m['FT-201'].update(dt, b.wSteam * 3.6);
      m['FT-202'].update(dt, b.wFw * 3.6);
    }
  }

  /** transmitters direct (zonder filter/dode tijd) op de huidige toestand zetten */
  updateInstrumentsNow(): void { this.updateInstruments(1e6); }

  // ── diagnose (instructeur / tests; niet zichtbaar voor de operator) ───────────────────────────────────────────────────
  get stackRaw(): Readonly<Record<string, number>> { return this.rawStack; }
  /** kamerdruk op branderniveau [mbarg] (geen transmitter op de P&ID) */
  get chamberPressure(): number { return (this.P - P_ATM) / 100; }
  get chamberLEL(): number { return Math.max(...this.zones.slice(0, this.nChamber).map((z) => z.flammability().pctLEL)); }
  /** gemiddelde verblijftijd in de verbrandingskamer (secties met chamber = true) [s] */
  get residenceTime(): number {
    let n = 0;
    this.zones.forEach((z, i) => { const s = this.zoneSection[i]; if (s >= 0 && this.cfg.sections[s].chamber) n += z.nTot; });
    return this.exitFlow > 1e-9 ? n / this.exitFlow : Infinity;
  }
  /** destructie-efficiëntie (DRE) van een component over de hele installatie */
  dre(id: string): number {
    let inn = 0;
    for (const w of this.waste) inn += (w.line.x[id] ?? 0) * w.line.flow;
    inn += (this.ng.x[id] ?? 0) * (this.ngFlowK + this.pilotFlowK);
    return inn > 0 ? 1 - (this.exitComp[id] ?? 0) / inn : NaN;
  }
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
    this.ngPInter = P_ATM;
    this.boiler?.init(pSat(T), 50);
    this.updateInstruments(1e6);
  }
  /**
   * Warme toestand opleggen (instructeur "snapshot" zonder opwarmprocedure): kamer en schoorsteen met lucht op temperatuur
   * Tc [K], vuurvast in stationair profiel. Fans/kleppen blijven zoals ze staan; de regelingen vinden daarna het werkpunt.
   */
  initHot(Tc = 1123.15): void {
    for (let z = 0; z < this.nChamber; z++) {
      this.zones[z].fill(this.airX, Tc, P_ATM);
      this.walls[z].initSteady(Tc - 15);
    }
    for (let z = this.nChamber; z < this.zones.length; z++) this.zones[z].fill(this.airX, 498.15, P_ATM);
    this.P = P_ATM;
    this.exitT = Tc;
    this.boiler?.init(11.01e5, 50);
    this.updateInstruments(1e6);
  }

  // ── malfuncties ────────────────────────────────────────────────────────────────────────────────────────────────────────
  malfunctions(): MalfunctionDef[] {
    return [
      { id: 'ngPressureLoss', label: 'Fuel gas supply pressure loss (fraction)', min: 0, max: 1, default: 0 },
      { id: 'ngPcvFailOpen', label: 'PCV-101 fails open (high fuel gas pressure)', min: 0, max: 1, default: 0 },
      { id: 'ngPcvFailClosed', label: 'PCV-101 fails closed (no fuel gas)', min: 0, max: 1, default: 0 },
      { id: 'ngBypass', label: 'FV-101 bypass globe valve (CSC) opened', min: 0, max: 1, default: 0 },
      { id: 'iaLoss', label: 'Instrument air failure (all valves to fail position)', min: 0, max: 1, default: 0 },
    ];
  }
  setMalfunction(id: string, v: number): void {
    if (id === 'ngPressureLoss') this.ngPressureLoss = clamp(v, 0, 1);
    else if (id === 'ngPcvFailOpen') this.ngPcvFailOpen = v >= 0.5;
    else if (id === 'ngPcvFailClosed') this.ngPcvFailClosed = v >= 0.5;
    else if (id === 'ngBypass') this.ngBypass = clamp(v, 0, 1);
    else if (id === 'iaLoss') this.iaLoss = v >= 0.5;
  }
  getMalfunction(id: string): number {
    const m: Record<string, number> = { ngPressureLoss: this.ngPressureLoss, ngPcvFailOpen: +this.ngPcvFailOpen, ngPcvFailClosed: +this.ngPcvFailClosed, ngBypass: this.ngBypass, iaLoss: +this.iaLoss };
    return m[id] ?? 0;
  }
  /** alle storingsbronnen voor het instructeurspaneel */
  malfunctionTargets(): Malfunctional[] {
    const list: Malfunctional[] = [this, this.fdFan, ...this.valves, this.burner, ...this.walls];
    if (this.idFan) list.push(this.idFan);
    if (this.boiler) list.push(this.boiler);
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

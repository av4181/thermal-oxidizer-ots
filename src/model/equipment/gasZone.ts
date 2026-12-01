/**
 * Gaszone van de verbrandingskamer: goed gemengde reactor (CSTR) met eigen gasinventaris (kmol per component) en enthalpie.
 * Meerdere zones in serie benaderen de propstroom door de kamer (verblijftijdsverdeling + transportvertraging).
 *
 * Reacties per tijdstap h (impliciet in de concentraties, expliciet in T – onvoorwaardelijk begrensd):
 *  1. Elke brandbare component j (behalve CO) verdwijnt met k_j = k_kin,j(T) (+ k_mix als er een vlam in de zone staat):
 *       b_j = n_j·(1 − e^(−k_j·h)).  Productslate: C→CO, H→H2O, S→SO2 (+ fractie SO3), N→N2 (+ fractie NO), X→HX/X2.
 *     Is er te weinig O2, dan worden alle b_j evenredig geschaald (zuurstofbegrensd; brandstof blijft onverbrand achter).
 *  2. CO → CO2 met Howard-kinetiek (+ k_mix in de vlam), begrensd door O2.
 *  3. Thermische NO (Zeldovich) en Deacon-evenwicht HCl/Cl2.
 *  4. Warmteafgifte aan de wand (vuurvast of ketelpijpen) gelineariseerd Q = U·(T − Tw), impliciet in T.
 * De energiebalans gebruikt totale enthalpieën (inclusief vormingsenthalpie): reactiewarmte volgt vanzelf, voor elke samenstelling.
 */
import { getSpecies } from '../thermo/species';
import { type Comp, addInto, enthalpy, flammability, heatCapacity, temperatureFromH, total } from '../thermo/mixture';
import { deaconShift, fuelNConversion, kCO, kDestruction, kpNO2, thermalNORate } from '../combustion/kinetics';
import { R } from '../units';

/** productslate per mol verbrande component bij C→CO, N→N2, S→SO2 */
interface Slate { o2: number; products: Comp; N: number; S: number }
const SLATES = new Map<string, Slate | null>();
function slateOf(id: string): Slate | null {
  if (SLATES.has(id)) return SLATES.get(id)!;
  const s = getSpecies(id);
  let r: Slate | null = null;
  if (s.combustible && id !== 'CO') {
    const a = s.atoms;
    const C = a.C ?? 0, S = a.S ?? 0, N = a.N ?? 0, O = a.O ?? 0;
    let H = a.H ?? 0;
    const p: Comp = {};
    const put = (k: string, v: number): void => { if (v > 0) p[k] = (p[k] ?? 0) + v; };
    put('CO', C);
    put('SO2', S);
    put('N2', N / 2);
    for (const [X, HX, X2] of [['F', 'HF', 'F2'], ['Cl', 'HCl', 'Cl2'], ['Br', 'HBr', 'Br2']] as const) {
      const n = a[X] ?? 0;
      const v = Math.min(n, H);
      put(HX, v);
      H -= v;
      if (n > v) put(X2, (n - v) / 2);
    }
    put('H2O', H / 2);
    r = { o2: C / 2 + S + H / 4 - O / 2, products: p, N, S };
    if (r.o2 <= 0) r = null;
  }
  SLATES.set(id, r);
  return r;
}

export interface ZoneSink {
  /** warmteoverdrachtscoëfficiënt × oppervlak [kW/K] (gelineariseerd) */
  U: number;
  /** wandtemperatuur [K] */
  Tw: number;
}
export interface ZoneReactOpts {
  P: number; // Pa abs
  flame: boolean;
  sink?: ZoneSink;
  /** extra NO uit de vlamzone van de brander [kmol] in deze stap */
  flameNO?: number;
  fNOscale?: number;
  fSO3?: number;
  deacon?: boolean;
}

export class GasZone {
  /** inventaris [kmol] */
  n: Comp = {};
  /** totale enthalpie [kJ] */
  H = 0;
  T: number;
  /** diagnose (laatste stap) */
  qRelease = 0; // kW (verbrandingswarmte)
  qWall = 0; // kW naar de wand
  flame = false;
  /** temperatuur direct na de reactie-/warmte-overdrachtsstap (wat een thermokoppel 'ziet'; T zelf bevat ook net bijgemengde instroom) */
  Tr: number;
  /** snelheid waarmee brandbare stof verdwijnt [kmol/s] per component */
  burn: Comp = {};
  kMix: number;
  constructor(readonly name: string, readonly V: number, T0: number, P: number, comp: Comp, kMix = 40) {
    this.T = T0;
    this.Tr = T0;
    this.kMix = kMix;
    this.fill(comp, T0, P);
  }
  /** zone vullen met een samenstelling (molfracties) bij T, P */
  fill(x: Comp, T: number, P: number): void {
    const nTot = (P * this.V) / (R * 1000 * T);
    const t = total(x);
    this.n = {};
    for (const k in x) this.n[k] = (x[k] / t) * nTot;
    this.T = T;
    this.Tr = T;
    this.H = enthalpy(this.n, T);
  }
  get nTot(): number { return total(this.n); }
  /** molfracties */
  x(): Comp {
    const t = this.nTot;
    const o: Comp = {};
    for (const k in this.n) o[k] = this.n[k] / t;
    return o;
  }
  updateT(): number {
    this.T = temperatureFromH(this.n, this.H, this.T);
    return this.T;
  }
  add(n: Comp, H: number): void {
    addInto(this.n, n);
    this.H += H;
  }
  /** fractie f van de inhoud wegnemen; geeft {n, H} terug */
  take(f: number): { n: Comp; H: number } {
    const out: Comp = {};
    for (const k in this.n) { out[k] = this.n[k] * f; this.n[k] -= out[k]; }
    const H = this.H * f;
    this.H -= H;
    return { n: out, H };
  }
  flammability(): ReturnType<typeof flammability> {
    return flammability(this.n, this.T);
  }

  react(h: number, o: ZoneReactOpts): void {
    const T = this.updateT();
    const n = this.n;
    const nt = this.nTot;
    const xO2 = (n.O2 ?? 0) / nt;
    const fNO = fuelNConversion(xO2, o.fNOscale ?? 1);
    const fSO3 = o.fSO3 ?? 0.02;
    this.flame = o.flame;
    // 1. brandbare componenten
    const want: [string, number, Slate][] = [];
    let o2Need = 0;
    for (const id in n) {
      if (!(n[id] > 1e-15)) continue;
      const sl = slateOf(id);
      if (!sl) continue;
      const k = kDestruction(getSpecies(id), T) + (o.flame ? this.kMix : 0);
      const b = n[id] * (1 - Math.exp(-k * h));
      if (b <= 0) continue;
      want.push([id, b, sl]);
      o2Need += b * (sl.o2 + 0.5 * fNO * sl.N + 0.5 * fSO3 * sl.S);
    }
    const o2Av = Math.max(0, (n.O2 ?? 0) * 0.999);
    const f = o2Need > o2Av ? o2Av / o2Need : 1;
    let lhv = 0;
    this.burn = {};
    for (const [id, b0, sl] of want) {
      const b = b0 * f;
      if (b <= 0) continue;
      n[id] -= b;
      addInto(n, sl.products, b);
      if (sl.N > 0) { n.N2 -= 0.5 * fNO * sl.N * b; n.NO = (n.NO ?? 0) + fNO * sl.N * b; }
      if (sl.S > 0) { n.SO2 -= fSO3 * sl.S * b; n.SO3 = (n.SO3 ?? 0) + fSO3 * sl.S * b; }
      n.O2 -= b * (sl.o2 + 0.5 * fNO * sl.N + 0.5 * fSO3 * sl.S);
      lhv += b * getSpecies(id).lhv;
      this.burn[id] = b / h;
    }
    // 2. CO-uitbrand
    const co = n.CO ?? 0;
    if (co > 1e-15 && (n.O2 ?? 0) > 0) {
      const t2 = this.nTot;
      const k = kCO(T, o.P, (n.O2 ?? 0) / t2, (n.H2O ?? 0) / t2) + (o.flame ? this.kMix : 0);
      const b = Math.min(co * (1 - Math.exp(-k * h)), 2 * (n.O2 ?? 0) * 0.999);
      n.CO -= b;
      n.CO2 = (n.CO2 ?? 0) + b;
      n.O2 -= 0.5 * b;
      lhv += b * getSpecies('CO').lhv;
    }
    // 3. thermische NO + vlam-NO
    const t3 = this.nTot;
    let dNO = thermalNORate(T, o.P, (n.O2 ?? 0) / t3, (n.N2 ?? 0) / t3) * this.V * h + (o.flameNO ?? 0);
    dNO = Math.min(dNO, 0.2 * Math.min(n.O2 ?? 0, n.N2 ?? 0));
    if (dNO > 0) { n.NO = (n.NO ?? 0) + dNO; n.N2 -= dNO / 2; n.O2 -= dNO / 2; }
    // Deacon: evenwicht bij kamertemperatuur; onder ~700 °C is de reactie zonder katalysator bevroren (ketel, kanaal)
    if (o.deacon !== false && T > 973 && ((n.HCl ?? 0) > 1e-12 || (n.Cl2 ?? 0) > 1e-12) && (n.O2 ?? 0) > 1e-12 && (n.H2O ?? 0) > 1e-12) {
      const xi = deaconShift({ HCl: n.HCl ?? 1e-30, O2: n.O2, Cl2: n.Cl2 ?? 1e-30, H2O: n.H2O, total: this.nTot }, T, o.P / 101325);
      n.HCl = (n.HCl ?? 0) - 2 * xi; n.Cl2 = (n.Cl2 ?? 0) + xi; n.H2O += xi; n.O2 -= 0.5 * xi;
    }
    // NO/NO2: snel evenwicht NO + ½O2 ⇌ NO2 boven ~630 °C, daaronder bevroren (bepaalt NO2/NOx aan de schoorsteen)
    const nox = (n.NO ?? 0) + (n.NO2 ?? 0);
    if (nox > 1e-15 && T > 900 && (n.O2 ?? 0) > 0) {
      const r = kpNO2(T) * Math.sqrt(((n.O2 ?? 0) / this.nTot) * (o.P / 101325));
      const no2 = (nox * r) / (1 + r);
      const d = no2 - (n.NO2 ?? 0);
      n.NO2 = no2; n.NO = nox - no2; n.O2 -= 0.5 * d;
    }
    for (const k in n) if (n[k] < 0) n[k] = 0;
    this.qRelease = lhv / h;
    // 4. wand: H_na = H − h·U·(T_na − Tw), impliciet
    if (o.sink && o.sink.U > 0) {
      const { U, Tw } = o.sink;
      let Tn = this.T;
      for (let i = 0; i < 30; i++) {
        const g = enthalpy(n, Tn) + h * U * (Tn - Tw) - this.H;
        const dg = heatCapacity(n, Tn) + h * U;
        const d = g / dg;
        Tn -= d;
        if (Math.abs(d) < 1e-5) break;
      }
      this.qWall = U * (Tn - Tw);
      this.H -= h * this.qWall;
      this.T = Tn;
    } else {
      this.qWall = 0;
      this.updateT();
    }
    this.Tr = this.T;
  }
}

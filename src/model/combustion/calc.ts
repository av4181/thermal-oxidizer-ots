/**
 * Stationaire verbrandingsberekening (zelfde functie als de engine van repo av4181/Combus, maar met exacte
 * vormingsenthalpieën i.p.v. LHV + Shomate): willekeurige brandstof-/afgasstromen + lucht → rookgas, adiabatische temperatuur.
 * Wordt gebruikt voor ontwerp/initialisatie van de simulator en in de tests als referentie voor het dynamische model.
 */
import { completeCombustion, getSpecies } from '../thermo/species';
import {
  type Comp, type CompositionInput, add, addInto, enthalpy, heatRelease, humidAir, molarMass, normalize, scale, stoichO2,
  temperatureFromH, toMoleFractions, total, volPct,
} from '../thermo/mixture';
import { NM3_PER_KMOL, T0 } from '../units';

export type FlowUnit = 'kg/h' | 'Nm3/h' | 'kmol/h';
export interface FeedStream {
  name: string;
  composition: CompositionInput | Comp; // Comp = reeds molfracties met species-id's
  flow: number;
  unit: FlowUnit;
  T?: number; // °C, default 25
}
export interface CalcParams {
  /** luchtovermaat als fractie (0,2 = 20 %); genegeerd als o2DryTarget gegeven is */
  excessAir?: number;
  /** gewenst O2 droog in het rookgas [vol-%] */
  o2DryTarget?: number;
  airT?: number; // °C
  airRH?: number; // 0..1
}
export interface CalcResult {
  feed: Comp; // kmol/h (alle stromen samen, zonder lucht)
  air: Comp; // kmol/h
  flue: Comp; // kmol/h
  heatInput: number; // kW (LHV)
  lambda: number;
  stoichAirNm3h: number;
  airNm3h: number;
  flueNm3h: number;
  flueKgh: number;
  o2Wet: number; // vol-%
  o2Dry: number;
  Tad: number; // °C
  volPctWet: Comp;
  volPctDry: Comp;
  streams: { name: string; kmolh: number; kgh: number; nm3h: number; mw: number; lhvMJkg: number; lhvMJNm3: number }[];
}

const isInput = (c: CompositionInput | Comp): c is CompositionInput => typeof (c as CompositionInput).basis === 'string';

export function streamKmolh(s: FeedStream): { x: Comp; kmolh: number } {
  const x = isInput(s.composition) ? toMoleFractions(s.composition) : normalize(s.composition);
  const mw = molarMass(x);
  const kmolh = s.unit === 'kmol/h' ? s.flow : s.unit === 'Nm3/h' ? s.flow / NM3_PER_KMOL : s.flow / mw;
  return { x, kmolh };
}

/** producten van volledige verbranding van een mengsel (inerte componenten gaan ongewijzigd door) – zonder de O2-balans */
export function burnComplete(feed: Comp): { products: Comp; o2: number } {
  const products: Comp = {};
  let o2 = 0;
  for (const [k, n] of Object.entries(feed)) {
    const s = getSpecies(k);
    if (!s.combustible) { products[k] = (products[k] ?? 0) + n; continue; }
    const cc = completeCombustion(s.atoms);
    o2 += cc.o2 * n;
    addInto(products, cc.products, n);
  }
  return { products, o2 };
}

export function combustionCalc(streams: FeedStream[], p: CalcParams = {}): CalcResult {
  const feed: Comp = {};
  let hIn = 0;
  const info: CalcResult['streams'] = [];
  for (const s of streams) {
    const { x, kmolh } = streamKmolh(s);
    const n = scale(x, kmolh);
    addInto(feed, n);
    hIn += enthalpy(n, (s.T ?? 25) + T0);
    const mw = molarMass(x);
    const lhv = heatRelease(x); // kJ/kmol
    info.push({ name: s.name, kmolh, kgh: kmolh * mw, nm3h: kmolh * NM3_PER_KMOL, mw, lhvMJkg: lhv / mw / 1000, lhvMJNm3: lhv / NM3_PER_KMOL / 1000 });
  }
  const airX = humidAir(p.airRH ?? 0.6, (p.airT ?? 15) + T0);
  const o2Need = Math.max(0, stoichO2(feed)); // netto, rekening houdend met O2 in de voeding
  const stoichAir = o2Need / airX.O2;
  const { products, o2 } = burnComplete(feed);
  const flueFor = (air: number): Comp => {
    const f = add(products, scale(airX, air));
    f.O2 = (f.O2 ?? 0) - o2;
    return f;
  };
  let airKmolh: number;
  if (p.o2DryTarget != null) {
    const o2DryOf = (a: number): number => volPct(flueFor(a), true).O2 ?? 0;
    let lo = stoichAir, hi = Math.max(stoichAir * 20, 1e-6) + 1;
    for (let i = 0; i < 100; i++) {
      const m = (lo + hi) / 2;
      if (o2DryOf(m) < p.o2DryTarget) lo = m; else hi = m;
    }
    airKmolh = (lo + hi) / 2;
  } else airKmolh = stoichAir * (1 + (p.excessAir ?? 0.2));
  const air = scale(airX, airKmolh);
  hIn += enthalpy(air, (p.airT ?? 15) + T0);
  const flue = flueFor(airKmolh);
  if ((flue.O2 ?? 0) < -1e-9) throw new Error('Onvoldoende lucht voor volledige verbranding');
  const Tad = temperatureFromH(flue, hIn, 1500) - T0;
  const wet = volPct(flue), dry = volPct(flue, true);
  return {
    feed, air, flue, heatInput: heatRelease(feed) / 3600, lambda: stoichAir > 0 ? airKmolh / stoichAir : Infinity,
    stoichAirNm3h: stoichAir * NM3_PER_KMOL, airNm3h: airKmolh * NM3_PER_KMOL, flueNm3h: total(flue) * NM3_PER_KMOL,
    flueKgh: total(flue) * molarMass(flue), o2Wet: wet.O2 ?? 0, o2Dry: dry.O2 ?? 0, Tad, volPctWet: wet, volPctDry: dry, streams: info,
  };
}

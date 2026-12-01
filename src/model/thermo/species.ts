/**
 * Stoffenbibliotheek voor willekeurige gassamenstellingen.
 *
 * Elke component krijgt dezelfde interface (Species): molmassa, vormingsenthalpie, h(T), cp(T), stookwaarde (LHV),
 * explosiegrenzen en globale verbrandingskinetiek. De gegevens komen, in volgorde van voorkeur, uit:
 *   1. NASA-7 polynomen (nasaData.ts, ~65 stoffen) → h, cp, s exact; LHV volgt uit de vormingsenthalpieën.
 *   2. Stookwaardedatabase `producten.json` (408 stoffen, WOTAN – overgenomen uit repo av4181/Combus) → LHV;
 *      ΔHf wordt teruggerekend uit de LHV zodat de energiebalans sluit.
 *   3. Dulong-benadering op basis van de brutoformule (zoals Combus) als de stof nergens gevonden wordt.
 * Voor 2 en 3 wordt cp geschat met een Einstein-trillingsmodel (zie `estimatedCp`), nauwkeurig op ~10 %.
 *
 * Gebruik: `getSpecies('toluene')`, `getSpecies('C7H8')`, `getSpecies('(CH3)2CO')`, of `registerSpecies({...})` voor eigen data.
 */
import { NASA_DATA, type NasaRec } from './nasaData';
import productenData from './producten.json';
import { type Atoms, hillFormula, molarMass, parseFormula } from './formula';
import { R, T_REF } from '../units';

export type ThermoSource = 'NASA' | 'LHV-DB' | 'DULONG' | 'USER';

/** globale eerste-orde destructiekinetiek k = A·exp(−E/RT) [1/s] */
export interface Kinetics { A: number; E: number /* kJ/kmol */; src?: string }

export interface Species {
  id: string;
  name: string;
  formula: string; // Hill-notatie
  atoms: Atoms;
  mw: number; // kg/kmol
  hf: number; // kJ/kmol bij 298,15 K (gas)
  /** molaire enthalpie inclusief vormingsenthalpie [kJ/kmol] */
  h(T: number): number;
  /** [kJ/kmol/K] */
  cp(T: number): number;
  /** standaardentropie bij 1 atm [kJ/kmol/K]; alleen voor NASA-stoffen */
  s?(T: number): number;
  /** onderste stookwaarde [kJ/kmol] bij 25 °C, producten gasvormig (0 voor niet-brandbaar) */
  lhv: number;
  combustible: boolean;
  /** explosiegrenzen in lucht bij 25 °C (mol-fractie) – null voor niet-brandbaar */
  lfl: number | null;
  ufl: number | null;
  kin: Kinetics | null;
  source: ThermoSource;
}

// ─── Volledige verbranding: productslate per mol component ────────────────────────────────────────────────────────────
export interface CompleteCombustion { o2: number; products: Record<string, number> }
const SUPPORTED = new Set(['C', 'H', 'O', 'N', 'S', 'Cl', 'F', 'Br', 'Ar', 'He']);

/**
 * Stoichiometrie van volledige verbranding: C→CO2, S→SO2, N→N2, halogeen X→HX (met de beschikbare H, rest als X2), rest H→H2O.
 * Geeft O2-behoefte (negatief bij zuurstofoverschot in het molecuul, bv. O2 zelf) en producten per mol.
 */
export function completeCombustion(atoms: Atoms): CompleteCombustion {
  for (const el of Object.keys(atoms)) if (!SUPPORTED.has(el)) throw new Error(`Element ${el} wordt niet ondersteund in de verbrandingsberekening`);
  const C = atoms.C ?? 0, S = atoms.S ?? 0, N = atoms.N ?? 0, O = atoms.O ?? 0;
  let H = atoms.H ?? 0;
  const p: Record<string, number> = {};
  const add = (k: string, v: number): void => { if (v > 0) p[k] = (p[k] ?? 0) + v; };
  add('CO2', C);
  add('SO2', S);
  add('N2', N / 2);
  for (const [X, HX, X2] of [['F', 'HF', 'F2'], ['Cl', 'HCl', 'Cl2'], ['Br', 'HBr', 'Br2']] as const) {
    const n = atoms[X] ?? 0;
    const viaH = Math.min(n, H);
    add(HX, viaH);
    H -= viaH;
    if (n > viaH) {
      if (X === 'F') throw new Error('Fluor zonder voldoende waterstof wordt niet ondersteund');
      add(X2, (n - viaH) / 2);
    }
  }
  add('H2O', H / 2);
  add('Ar', atoms.Ar ?? 0);
  return { o2: C + S + H / 4 - O / 2, products: p };
}

// ─── Eigenschappentabellen ────────────────────────────────────────────────────────────────────────────────────────────
/**
 * Explosiegrenzen in lucht, vol-% bij 25 °C en 1 atm (Zabetakis, Bull. 627 / NFPA 325 / Coward & Jones). [LFL, UFL]
 */
const FLAMMABILITY: Record<string, [number, number]> = {
  H2: [4.0, 75], CO: [12.5, 74], CH4: [5.0, 15.0], C2H6: [3.0, 12.4], C3H8: [2.1, 9.5], nC4H10: [1.8, 8.4], iC4H10: [1.8, 8.4],
  nC5H12: [1.4, 7.8], iC5H12: [1.4, 7.6], nC7H16: [1.05, 6.7], nC8H18: [1.0, 6.5], iC8H18: [1.1, 6.0], C2H4: [2.7, 36],
  C3H6: [2.0, 11.1], C2H2: [2.5, 100], '1-C4H8': [1.6, 10], iC4H8: [1.8, 9.6], C4H6: [2.0, 12], '1-C6H12': [1.2, 6.9],
  cC6H12: [1.3, 8.0], C6H6: [1.3, 7.9], C7H8: [1.1, 7.1], C8H10: [1.0, 6.7], C8H8: [0.9, 6.8], C10H8: [0.9, 5.9],
  CH3OH: [6.0, 36], C2H5OH: [3.3, 19], '1-C3H7OH': [2.2, 13.7], '2-C3H7OH': [2.0, 12.7], HCHO: [7.0, 73], CH3CHO: [4.0, 60],
  C2H4O: [3.0, 100], 'C3H6O-PO': [2.3, 36], CH3OCH3: [3.4, 27], CH3COOH: [4.0, 19.9], HCOOH: [18, 57], C6H5OH: [1.8, 8.6],
  H2S: [4.0, 44], COS: [12, 29], CS2: [1.3, 50], NH3: [15, 28], HCN: [5.6, 40], CH3CN: [3.0, 16], N2H4: [4.7, 100],
  CH3Cl: [8.1, 17.4], CH2Cl2: [13, 23],
  // stoffen zonder NASA-data (sleutel = Hill-formule)
  C6H14: [1.2, 7.4], C3H6O: [2.5, 12.8], C4H8O: [1.8, 10], C4H8O2: [2.0, 11.5], C2H3Cl: [3.6, 33], C2H4Cl2: [6.2, 16],
  C3H3N: [3.0, 17], CH4S: [3.9, 21.8], C2H6S: [2.2, 19.7], C8H10_X: [1.0, 7.0], C9H12: [0.9, 6.5], C3H5Cl: [2.9, 11.1],
};

/**
 * Globale eerste-orde destructiekinetiek voor thermische naverbranders:
 * Lee, Morgan, Hansen & Whipple (1982), zoals getabelleerd in Cooper & Alley, *Air Pollution Control*, tabel 'thermal incineration'.
 * A in 1/s, E in kcal/mol (wordt omgerekend). Eerst te valideren tegen eigen procesdata.
 */
const LEE_KINETICS: Record<string, [number, number]> = {
  CH4: [1.68e11, 52.1], C2H6: [5.65e14, 63.6], C3H8: [5.25e19, 85.2], C2H4: [1.37e12, 52.8], C3H6: [4.63e8, 34.2],
  '1-C4H8': [3.74e14, 58.2], C6H6: [7.43e21, 95.9], C7H8: [2.28e13, 56.5], cC6H12: [5.13e12, 47.6], C2H5OH: [5.37e11, 48.1],
  // Hill-sleutels voor stoffen buiten de NASA-lijst
  C6H14: [6.02e8, 34.2], C4H8O: [1.45e14, 58.4], C2H3Cl: [3.57e14, 63.3], C2H4Cl2: [4.82e11, 45.6], C3H3N: [2.13e12, 52.1],
  C3H4O: [3.3e10, 35.9], C3H5Cl: [3.89e7, 29.1], // (allylalcohol C3H6O niet: die formule is in de LHV-DB aceton)
  C6H5Cl: [1.34e17, 76.6], C5H8O2: [2.19e12, 46.0], C3H6O2: [4.39e11, 44.7], C2H6S: [5.2e5, 14.7], C6H15N: [8.1e11, 43.2],
  C4H6O2: [2.54e9, 35.9], CH3Cl: [7.34e8, 40.9],
};
/** aardgas als mengsel (Lee et al.) – gebruikt voor stoffen zonder eigen kinetiek */
export const KIN_NATURAL_GAS: Kinetics = { A: 1.65e12, E: 49.3 * 4184, src: 'Lee 1982 (natural gas)' };
/** standaard voor onbekende organische stoffen: ~99 % destructie bij 700 °C en 1 s (conservatief gemiddelde van de Lee-tabel) */
export const KIN_DEFAULT: Kinetics = { A: 1e13, E: 55 * 4184, src: 'default' };
const KIN_SPECIAL: Record<string, Kinetics> = {
  H2: { A: 1e14, E: 40 * 4184, src: 'snel (H2)' },
  // CO wordt apart behandeld met Howard et al. (1973) – zie kinetics.ts; hier alleen als vangnet
  CO: { A: 1.3e9, E: 30 * 4184, src: 'vangnet' },
  NH3: { A: 1e12, E: 55 * 4184, src: 'default (NH3)' },
  H2S: { A: 1e13, E: 45 * 4184, src: 'default (H2S)' },
};

// ─── Thermodynamica ───────────────────────────────────────────────────────────────────────────────────────────────────
function nasaSpecies(rec: NasaRec): Omit<Species, 'lhv' | 'combustible' | 'lfl' | 'ufl' | 'kin'> {
  const co = (T: number): number[] => (T < rec.tmid ? rec.lo : rec.hi);
  const lim = (T: number): number => Math.min(Math.max(T, rec.tmin), rec.tmax);
  const cpR = (T: number): number => { const a = co(T); return a[0] + T * (a[1] + T * (a[2] + T * (a[3] + T * a[4]))); };
  const hRT = (T: number): number => { const a = co(T); return a[0] + T * (a[1] / 2 + T * (a[2] / 3 + T * (a[3] / 4 + T * a[4] / 5))) + a[5] / T; };
  const sR = (T: number): number => { const a = co(T); return a[0] * Math.log(T) + T * (a[1] + T * (a[2] / 2 + T * (a[3] / 3 + T * a[4] / 4))) + a[6]; };
  const h = (T: number): number => {
    const t = lim(T);
    return R * t * hRT(t) + (T - t) * R * cpR(t); // buiten bereik: lineair verder met cp
  };
  return {
    id: rec.id, name: rec.name, atoms: rec.atoms, formula: hillFormula(rec.atoms), mw: rec.mw,
    hf: R * T_REF * hRT(T_REF), h, cp: (T) => R * cpR(lim(T)), s: (T) => R * sR(lim(T)), source: 'NASA',
  };
}

/**
 * cp-schatting voor stoffen zonder polynomen: translatie + rotatie (3,5R lineair / 4R niet-lineair) plus 3N−6 trillingsmodi als
 * Einstein-oscillatoren: per H één strekking (θ = 4300 K) en twee buig-/rockmodi (θ = 2000 en 1300 K); het skelet (inclusief
 * torsies) gelijk verdeeld over θ = 350, 800 en 1500 K.
 * Geeft cp en h(T) − h(298) analytisch.
 */
export function estimatedCp(atoms: Atoms): { cp: (T: number) => number; dh: (T: number) => number } {
  const nAt = Object.values(atoms).reduce((a, b) => a + b, 0);
  if (nAt <= 1) return { cp: () => 2.5 * R, dh: (T) => 2.5 * R * (T - T_REF) };
  const linear = nAt === 2;
  const base = linear ? 3.5 : 4;
  const nModes = linear ? 1 : 3 * nAt - 6;
  const nH = Math.min(atoms.H ?? 0, nModes);
  const nB1 = Math.min(nH, nModes - nH);
  const nB2 = Math.min(nH, nModes - nH - nB1);
  const rest = nModes - nH - nB1 - nB2;
  const modes: [number, number][] = [[4300, nH], [2000, nB1], [1300, nB2], [350, rest / 3], [800, rest / 3], [1500, rest / 3]];
  const einstein = (x: number): number => (x > 50 ? 0 : (x * x * Math.exp(x)) / (Math.exp(x) - 1) ** 2);
  const hv = (th: number, T: number): number => th / (Math.exp(Math.min(th / Math.max(T, 1), 700)) - 1);
  return {
    cp: (T) => R * (base + modes.reduce((s, [th, n]) => s + n * einstein(th / Math.max(T, 1)), 0)),
    dh: (T) => R * (base * (T - T_REF) + modes.reduce((s, [th, n]) => s + n * (hv(th, T) - hv(th, T_REF)), 0)),
  };
}

// ─── Register ─────────────────────────────────────────────────────────────────────────────────────────────────────────
const REGISTRY = new Map<string, Species>();
const ALIAS = new Map<string, string>(); // exacte schrijfwijze → id
const ALIAS_LC = new Map<string, string>(); // namen (kleine letters) → id

const PRODUCTEN_LHV = new Map<string, number>(); // Hill → kJ/kg
for (const [k, v] of Object.entries((productenData as { lhv: Record<string, number> }).lhv)) {
  const key = hillFormula(parseFormula(k));
  if (v > 0 && !PRODUCTEN_LHV.has(key)) PRODUCTEN_LHV.set(key, v);
}

function hfOf(id: string): number {
  const s = REGISTRY.get(id);
  if (!s) throw new Error(`hf: ${id} niet geregistreerd`);
  return s.hf;
}

/** LHV [kJ/kmol] uit de vormingsenthalpie (producten gasvormig, 25 °C) */
function lhvFromHf(atoms: Atoms, hf: number): number {
  const cc = completeCombustion(atoms);
  let hp = 0;
  for (const [k, n] of Object.entries(cc.products)) hp += n * hfOf(k);
  return hf - hp; // O2 heeft hf = 0
}
function hfFromLhv(atoms: Atoms, lhv: number): number {
  const cc = completeCombustion(atoms);
  let hp = 0;
  for (const [k, n] of Object.entries(cc.products)) hp += n * hfOf(k);
  return hp + lhv;
}

function isCombustible(atoms: Atoms, lhv: number): boolean {
  return lhv > 1000 && completeCombustion(atoms).o2 > 0;
}

function flammability(key: string, atoms: Atoms, combustible: boolean): [number | null, number | null] {
  if (!combustible) return [null, null];
  const t = FLAMMABILITY[key];
  // sterk gehalogeneerd (meer halogeen dan waterstof, bv. CHCl3, CCl4) → in de praktijk niet ontvlambaar
  if (!t && (atoms.Cl ?? 0) + (atoms.F ?? 0) + (atoms.Br ?? 0) > (atoms.H ?? 0)) return [null, null];
  if (t) return [t[0] / 100, t[1] / 100];
  // Jones (1938): LFL ≈ 0,55·x_st, UFL ≈ 3,5·x_st (x_st = stoichiometrische fractie in lucht)
  const o2 = completeCombustion(atoms).o2;
  const xst = 1 / (1 + o2 / 0.2095);
  return [0.55 * xst, Math.min(1, 3.5 * xst)];
}

function kinetics(key: string, combustible: boolean): Kinetics | null {
  if (!combustible) return null;
  if (KIN_SPECIAL[key]) return KIN_SPECIAL[key];
  const l = LEE_KINETICS[key];
  if (l) return { A: l[0], E: l[1] * 4184, src: 'Lee et al. 1982' };
  return KIN_DEFAULT;
}

function finish(base: Omit<Species, 'lhv' | 'combustible' | 'lfl' | 'ufl' | 'kin'>, lhv: number, key: string): Species {
  const combustible = isCombustible(base.atoms, lhv);
  const [lfl, ufl] = flammability(key, base.atoms, combustible);
  return { ...base, lhv: combustible ? lhv : 0, combustible, lfl, ufl, kin: kinetics(key, combustible) };
}

function addAlias(alias: string, id: string): void {
  if (!ALIAS.has(alias)) ALIAS.set(alias, id);
  if (/[a-z]{2,}/.test(alias) || alias.includes(' ') || alias.includes('-')) {
    const lc = alias.toLowerCase();
    if (!ALIAS_LC.has(lc)) ALIAS_LC.set(lc, id);
  }
}

// NASA-stoffen registreren: eerst de producten (nodig om LHV uit te rekenen), daarna de rest.
for (const rec of NASA_DATA) {
  const b = nasaSpecies(rec);
  REGISTRY.set(rec.id, { ...b, lhv: 0, combustible: false, lfl: null, ufl: null, kin: null });
}
for (const rec of NASA_DATA) {
  const b = REGISTRY.get(rec.id)!;
  const lhv = ['O2', 'N2', 'Ar', 'CO2', 'H2O', 'SO2', 'HCl', 'HF', 'HBr', 'Cl2', 'Br2'].includes(rec.id) ? 0 : lhvFromHf(b.atoms, b.hf);
  REGISTRY.set(rec.id, finish(b, lhv, rec.id));
  addAlias(rec.id, rec.id);
  addAlias(rec.name, rec.id);
  for (const a of rec.aliases) addAlias(a, rec.id);
}
// Hill-formules die eenduidig naar een NASA-stof verwijzen (zonder isomeer-dubbelzinnigheid) ook als alias
for (const rec of NASA_DATA) {
  const hill = hillFormula(rec.atoms);
  if (hill === rec.id) addAlias(hill, rec.id);
}

/** veelgebruikte namen voor stoffen zonder NASA-data (formule wordt dan via de LHV-database opgelost) */
const NAME_TO_FORMULA: Record<string, string> = {
  'n-hexane': 'C6H14', hexane: 'C6H14', acetone: 'C3H6O', mek: 'C4H8O', 'methyl ethyl ketone': 'C4H8O', 'ethyl acetate': 'C4H8O2',
  'vinyl chloride': 'C2H3Cl', vcm: 'C2H3Cl', 'ethylene dichloride': 'C2H4Cl2', edc: 'C2H4Cl2', '1,2-dichloroethane': 'C2H4Cl2',
  acrylonitrile: 'C3H3N', 'methyl mercaptan': 'CH4S', 'dimethyl sulfide': 'C2H6S', dms: 'C2H6S', xylene: 'C8H10_X', cumene: 'C9H12',
  'allyl chloride': 'C3H5Cl', chlorobenzene: 'C6H5Cl', acrolein: 'C3H4O', 'vinyl acetate': 'C4H6O2', 'ethyl acrylate': 'C5H8O2',
  triethylamine: 'C6H15N', 'methyl acetate': 'C3H6O2',
};

/** Eigen stof registreren (bv. uit een labo-analyse). Geef lhv [kJ/kg] óf hf [kJ/kmol]. */
export interface UserSpecies {
  id: string;
  formula: string;
  name?: string;
  lhvKJkg?: number;
  hf?: number;
  lfl?: number; // fractie
  ufl?: number;
  kin?: Kinetics;
  aliases?: string[];
}
export function registerSpecies(u: UserSpecies): Species {
  const atoms = parseFormula(u.formula);
  const mw = molarMass(atoms);
  if (!mw) throw new Error(`Onbekend element in ${u.formula}`);
  const est = estimatedCp(atoms);
  let hf: number;
  let lhv: number;
  if (u.hf != null) { hf = u.hf; lhv = lhvFromHf(atoms, hf); }
  else if (u.lhvKJkg != null) { lhv = u.lhvKJkg * mw; hf = hfFromLhv(atoms, lhv); }
  else throw new Error('registerSpecies: geef lhvKJkg of hf');
  const base = { id: u.id, name: u.name ?? u.id, atoms, formula: hillFormula(atoms), mw, hf, h: (T: number) => hf + est.dh(T), cp: est.cp, source: 'USER' as const };
  const sp = finish(base, lhv, hillFormula(atoms));
  if (u.lfl != null) sp.lfl = u.lfl;
  if (u.ufl != null) sp.ufl = u.ufl;
  if (u.kin) sp.kin = u.kin;
  REGISTRY.set(u.id, sp);
  addAlias(u.id, u.id);
  for (const a of u.aliases ?? []) addAlias(a, u.id);
  return sp;
}

/** stof uit de brutoformule maken (LHV-database → Dulong) en registreren onder sleutel `key` */
function fromFormula(key: string, formula: string, name?: string): Species {
  const tagged = formula.endsWith('_X') ? formula.slice(0, -2) : formula; // C8H10_X = xyleen (isomeerlabel)
  const atoms = parseFormula(tagged);
  const mw = molarMass(atoms);
  if (!mw || Object.keys(atoms).length === 0) throw new Error(`Onbekende component '${key}'`);
  const hill = hillFormula(atoms);
  let lhv = 0;
  let source: ThermoSource = 'LHV-DB';
  const db = PRODUCTEN_LHV.get(hill);
  if (db != null) lhv = db * mw;
  else {
    // Dulong (zoals Combus): LHV [kJ/kg] = 33900·C + 121400·(H − O/8) + 9420·S (massafracties)
    const f = (el: string, m: number): number => ((atoms[el] ?? 0) * m) / mw;
    lhv = Math.max(0, 33900 * f('C', 12.0107) + 121400 * (f('H', 1.00794) - f('O', 15.9994) / 8) + 9420 * f('S', 32.065)) * mw;
    source = 'DULONG';
  }
  const est = estimatedCp(atoms);
  const hf = hfFromLhv(atoms, lhv);
  const sp = finish({ id: key, name: name ?? key, atoms, formula: hill, mw, hf, h: (T) => hf + est.dh(T), cp: est.cp, source }, lhv, formula.endsWith('_X') ? formula : hill);
  REGISTRY.set(key, sp);
  return sp;
}

/**
 * Component opzoeken op id, naam, alias of brutoformule. Onbekende formules worden automatisch aangemaakt.
 * Gooit een fout bij een onleesbare invoer.
 */
export function getSpecies(key: string): Species {
  const fast = REGISTRY.get(key);
  if (fast) return fast;
  const k = key.trim();
  const direct = REGISTRY.get(k) ?? REGISTRY.get(ALIAS.get(k) ?? '') ?? REGISTRY.get(ALIAS_LC.get(k.toLowerCase()) ?? '');
  if (direct) return direct;
  const named = NAME_TO_FORMULA[k.toLowerCase()];
  if (named) return REGISTRY.get(named) ?? fromFormula(named, named, k);
  const atoms = parseFormula(k);
  if (Object.keys(atoms).length === 0) throw new Error(`Onbekende component '${key}'`);
  const hill = hillFormula(atoms);
  const viaHill = REGISTRY.get(ALIAS.get(hill) ?? '');
  if (viaHill) { ALIAS.set(k, viaHill.id); return viaHill; }
  const existing = REGISTRY.get(hill);
  if (existing) return existing;
  return fromFormula(hill, hill);
}

export const listSpecies = (): Species[] => [...REGISTRY.values()];
/** de vaste productstoffen die het verbrandingsmodel gebruikt */
export const PRODUCT_IDS = ['O2', 'N2', 'Ar', 'CO2', 'H2O', 'CO', 'H2', 'SO2', 'SO3', 'HCl', 'Cl2', 'HF', 'HBr', 'Br2', 'NO', 'NO2'] as const;

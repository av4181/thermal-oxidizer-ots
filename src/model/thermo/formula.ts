/**
 * Brutoformule → atomen. Overgenomen uit repo av4181/Combus (`formulaParser.ts`) en uitgebreid met haakjes en
 * groepsindices, zodat ook schrijfwijzen als (CH3)2CO, CH3(CH2)4CH3 of C6H5Cl werken.
 *
 *   parseFormula('C2H5OH')    → { C: 2, H: 6, O: 1 }
 *   parseFormula('(CH3)2CO')  → { C: 3, H: 6, O: 1 }
 *   parseFormula('CCl4')      → { C: 1, Cl: 4 }
 */
export type Atoms = Record<string, number>;

/** atoommassa's [kg/kmol] (IUPAC 2021, afgerond) */
export const ATOMIC_MASS: Readonly<Record<string, number>> = {
  H: 1.00794, C: 12.0107, N: 14.0067, O: 15.9994, S: 32.065, Cl: 35.453, F: 18.9984, Br: 79.904, I: 126.904,
  Ar: 39.948, He: 4.0026, Si: 28.0855, P: 30.9738, Na: 22.9898, K: 39.0983,
};

export function parseFormula(formula: string): Atoms {
  const s = (formula ?? '').replace(/\s+/g, '');
  let i = 0;
  const num = (): number => {
    let t = '';
    while (i < s.length && s[i] >= '0' && s[i] <= '9') t += s[i++];
    if (i < s.length && s[i] === '.') { t += s[i++]; while (i < s.length && s[i] >= '0' && s[i] <= '9') t += s[i++]; }
    return t === '' ? 1 : parseFloat(t);
  };
  const group = (): Atoms => {
    const out: Atoms = {};
    const add = (a: Atoms, m: number): void => { for (const [k, v] of Object.entries(a)) out[k] = (out[k] ?? 0) + v * m; };
    while (i < s.length) {
      const ch = s[i];
      if (ch === '(' || ch === '[') {
        i++;
        const inner = group();
        add(inner, num());
      } else if (ch === ')' || ch === ']') {
        i++;
        return out;
      } else if (ch >= 'A' && ch <= 'Z') {
        let el = ch;
        i++;
        while (i < s.length && s[i] >= 'a' && s[i] <= 'z') el += s[i++];
        add({ [el]: 1 }, num());
      } else {
        i++; // punt, lading, streepje … overslaan
      }
    }
    return out;
  };
  return group();
}

/** molmassa uit atomen; null bij een onbekend element */
export function molarMass(atoms: Atoms): number | null {
  let m = 0;
  for (const [el, n] of Object.entries(atoms)) {
    const a = ATOMIC_MASS[el];
    if (a == null) return null;
    m += a * n;
  }
  return m;
}

/** Hill-notatie (C, H, dan alfabetisch) – sleutel om formules te vergelijken */
export function hillFormula(atoms: Atoms): string {
  const keys = Object.keys(atoms).filter((k) => atoms[k] > 0);
  const order = keys.includes('C') ? ['C', 'H', ...keys.filter((k) => k !== 'C' && k !== 'H').sort()] : keys.sort();
  return order.filter((k) => keys.includes(k)).map((k) => k + (atoms[k] === 1 ? '' : String(+atoms[k].toFixed(4)))).join('');
}

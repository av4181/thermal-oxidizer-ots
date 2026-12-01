import { describe, expect, it } from 'vitest';
import {
  combustionCalc, correctToO2, elements, estimatedCp, flammability, getSpecies, hillFormula, humidAir, lhvOf, parseFormula,
  registerSpecies, satP, tSat, toMoleFractions, wobbe, NATURAL_GAS_H, P_ATM,
} from '../src/model';
import { acidDewPoint, kpDeacon, kCO, tempForDRE, thermalNORate, waterDewPoint } from '../src/model/combustion/kinetics';

describe('formuleparser (uit Combus, uitgebreid)', () => {
  it('leest eenvoudige en geneste formules', () => {
    expect(parseFormula('C2H5OH')).toEqual({ C: 2, H: 6, O: 1 });
    expect(parseFormula('(CH3)2CO')).toEqual({ C: 3, H: 6, O: 1 });
    expect(parseFormula('CH3(CH2)4CH3')).toEqual({ C: 6, H: 14 });
    expect(parseFormula('CCl4')).toEqual({ C: 1, Cl: 4 });
    expect(hillFormula(parseFormula('H2SO4'))).toBe('H2O4S');
  });
});

describe('stoffenbibliotheek', () => {
  it('NASA-stoffen: vormingsenthalpie en stookwaarde (referentie NIST)', () => {
    expect(getSpecies('CH4').hf / 1000).toBeCloseTo(-74.6, 0);
    expect(getSpecies('CO2').hf / 1000).toBeCloseTo(-393.5, 0);
    expect(getSpecies('H2O').hf / 1000).toBeCloseTo(-241.8, 0);
    const lhv = (k: string): number => getSpecies(k).lhv / getSpecies(k).mw / 1000; // MJ/kg
    expect(lhv('CH4')).toBeCloseTo(50.0, 0);
    expect(lhv('C3H8')).toBeCloseTo(46.35, 0);
    expect(lhv('H2')).toBeCloseTo(120.0, 0);
    expect(lhv('CO')).toBeCloseTo(10.1, 1);
    expect(lhv('H2S')).toBeCloseTo(15.2, 0);
  });
  it('vindt stoffen op naam, alias en formule; isomeren via de naam', () => {
    expect(getSpecies('toluene').id).toBe('C7H8');
    expect(getSpecies('n-butane').id).toBe('nC4H10');
    expect(getSpecies('isobutane').id).toBe('iC4H10');
    expect(getSpecies('propylene oxide').id).toBe('C3H6O-PO');
    expect(getSpecies('acetone').formula).toBe('C3H6O');
    expect(getSpecies('acetone').source).toBe('LHV-DB');
  });
  it('onbekende formule → LHV-database of Dulong, energiebalans sluit via ΔHf', () => {
    const s = getSpecies('C12H26'); // dodecaan
    expect(s.combustible).toBe(true);
    expect(s.lhv / s.mw / 1000).toBeGreaterThan(43);
    expect(s.lhv / s.mw / 1000).toBeLessThan(45.5);
  });
  it('Einstein-cp-schatting: binnen 8 % van de NASA-polynomen boven 800 K, 20 % bij 400 K', () => {
    for (const k of ['C3H8', 'nC7H16', 'C7H8', 'C6H6', 'CH3OH', 'CH3Cl', 'C2H4', 'NH3', 'H2S']) {
      const s = getSpecies(k);
      const est = estimatedCp(s.atoms);
      for (const T of [800, 1200]) expect(Math.abs(est.cp(T) / s.cp(T) - 1)).toBeLessThan(0.08);
      expect(Math.abs(est.cp(400) / s.cp(400) - 1)).toBeLessThan(0.2);
    }
  });
  it('eigen stof registreren met stookwaarde en kinetiek', () => {
    const s = registerSpecies({ id: 'MYSOLV', formula: 'C5H10O2', lhvKJkg: 24000, lfl: 0.015, ufl: 0.09, aliases: ['my solvent'] });
    expect(getSpecies('my solvent').id).toBe('MYSOLV');
    expect(s.lhv / s.mw).toBeCloseTo(24000, 6);
    expect(s.lfl).toBe(0.015);
  });
});

describe('mengsels', () => {
  it('massa-% → mol-% en stookwaarde aardgas', () => {
    const x = toMoleFractions({ basis: 'mass', components: { CH4: 50, C3H8: 50 } });
    expect(x.CH4).toBeCloseTo((50 / 16.043) / (50 / 16.043 + 50 / 44.097), 4);
    const ng = toMoleFractions(NATURAL_GAS_H);
    expect(lhvOf(ng).MJNm3).toBeGreaterThan(35);
    expect(lhvOf(ng).MJNm3).toBeLessThan(38);
    expect(wobbe(ng)).toBeGreaterThan(45);
  });
  it('explosiegrenzen: Le Chatelier en Zabetakis', () => {
    expect(flammability({ CH4: 0.05, N2: 0.95 }).lflRatio).toBeCloseTo(1, 6);
    // 50/50 CH4/C3H8: LFL = 1/(0.5/5 + 0.5/2.1) = 2,96 %
    const f = flammability({ CH4: 0.015, C3H8: 0.015, N2: 0.97 });
    expect(f.lfl).toBeCloseTo(1 / (0.5 / 0.05 + 0.5 / 0.021), 6);
    expect(f.pctLEL).toBeCloseTo((100 * 0.03) / f.lfl, 6);
    expect(flammability({ CH4: 0.05 }, 498.15).lfl).toBeCloseTo(0.05 * (1 - 7.21e-4 * 200), 6);
  });
  it('vochtige lucht en O2-correctie', () => {
    const a = humidAir(1, 293.15);
    expect(a.H2O).toBeCloseTo(2339 / P_ATM, 2);
    expect(correctToO2(100, 15, 11)).toBeCloseTo((100 * 9.9) / 5.9, 6);
  });
});

describe('stationaire verbrandingsberekening', () => {
  it('methaan, stoichiometrisch, droge lucht 25 °C: Tad (zonder dissociatie) ≈ 2325 K', () => {
    const r = combustionCalc([{ name: 'CH4', composition: { CH4: 1 }, flow: 1, unit: 'kmol/h', T: 25 }], { excessAir: 0, airT: 25, airRH: 0 });
    expect(r.Tad + 273.15).toBeGreaterThan(2300);
    expect(r.Tad + 273.15).toBeLessThan(2340);
    expect(r.o2Dry).toBeCloseTo(0, 6);
    expect(r.volPctDry.CO2).toBeCloseTo(11.7, 1);
  });
  it('elementenbalans sluit en O2-doel wordt gehaald voor een willekeurig afgas', () => {
    const feed = { basis: 'mol' as const, components: { H2: 10, CH4: 8, CO: 5, H2S: 1, NH3: 0.5, CH2Cl2: 0.3, toluene: 0.4, N2: 74.8 } };
    const r = combustionCalc([{ name: 'off-gas', composition: feed, flow: 500, unit: 'Nm3/h', T: 40 }], { o2DryTarget: 6 });
    expect(r.o2Dry).toBeCloseTo(6, 3);
    const eIn = elements({ ...r.feed }), eAir = elements(r.air), eOut = elements(r.flue);
    for (const el of ['C', 'H', 'O', 'N', 'S', 'Cl']) expect(eOut[el] ?? 0).toBeCloseTo((eIn[el] ?? 0) + (eAir[el] ?? 0), 8);
    expect(r.flue.HCl).toBeGreaterThan(0);
    expect(r.flue.SO2).toBeGreaterThan(0);
  });
});

describe('kinetiek en evenwichten', () => {
  it('Lee et al.: methaan moeilijker dan benzeen/tolueen; T(99 %, 1 s) in het verwachte gebied', () => {
    const t = (k: string): number => tempForDRE(getSpecies(k), 0.99, 1) - 273.15;
    expect(t('CH4')).toBeGreaterThan(t('C7H8'));
    expect(t('C7H8')).toBeGreaterThan(550);
    expect(t('CH4')).toBeLessThan(900);
  });
  it('CO-uitbrand is snel bij 850 °C en traag bij 600 °C', () => {
    expect(kCO(1123, P_ATM, 0.08, 0.12)).toBeGreaterThan(50);
    expect(kCO(873, P_ATM, 0.08, 0.12)).toBeLessThan(10);
  });
  it('thermische NO verwaarloosbaar onder 1200 K, sterk stijgend erboven', () => {
    expect(thermalNORate(1150, P_ATM, 0.05, 0.75)).toBe(0);
    expect(thermalNORate(2000, P_ATM, 0.03, 0.72)).toBeGreaterThan(50 * thermalNORate(1700, P_ATM, 0.03, 0.72));
  });
  it('Deacon: Cl2 gunstig bij lage T (exotherm)', () => {
    expect(kpDeacon(700)).toBeGreaterThan(kpDeacon(1100));
  });
  it('dauwpunten', () => {
    const adp = acidDewPoint(0.1, 10e-6) - 273.15;
    expect(adp).toBeGreaterThan(120);
    expect(adp).toBeLessThan(160);
    expect(waterDewPoint(0.1) - 273.15).toBeCloseTo(45.8, 0);
  });
});

describe('stoomtabel (IAPWS-IF97)', () => {
  it('verzadigingstemperatuur', () => {
    expect(tSat(P_ATM) - 273.15).toBeCloseTo(100, 0);
    expect(tSat(11.01325e5) - 273.15).toBeCloseTo(184.1, 0);
    expect(satP(11e5).hV).toBeCloseTo(2781, -1);
  });
});

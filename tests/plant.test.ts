import { describe, expect, it } from 'vitest';
import { DEFAULT_TO, GasZone, ThermalOxidizer, combustionCalc, elements, enthalpy, temperatureFromH, total, P_ATM, type Comp, type ToConfig } from '../src/model';

/** eenvoudige PI voor de tests (de echte regelingen zitten later in de DCS-laag) */
class PI {
  constructor(public kp: number, public ti: number, public lo = 0, public hi = 1, public i = 0) {}
  run(sp: number, pv: number, dt: number, reverse = false): number {
    const e = reverse ? pv - sp : sp - pv;
    this.i = Math.min(this.hi, Math.max(this.lo, this.i + (this.kp * e * dt) / this.ti));
    return Math.min(this.hi, Math.max(this.lo, this.i + this.kp * e));
  }
}
const elDiff = (a: Comp, b: Comp): Record<string, number> => {
  const ea = elements(a), eb = elements(b);
  const o: Record<string, number> = {};
  for (const k of new Set([...Object.keys(ea), ...Object.keys(eb)])) o[k] = (ea[k] ?? 0) - (eb[k] ?? 0);
  return o;
};

describe('GasZone (reactor)', () => {
  it('gesloten adiabatische zone: brandstof verbrandt volledig, elementen en enthalpie behouden, T = Tad', () => {
    const x0: Comp = { CH4: 0.06, C7H8: 0.002, CO: 0.01, H2S: 0.001, O2: 0.19, N2: 0.737 };
    const z = new GasZone('test', 1, 1300, P_ATM, x0);
    const n0 = { ...z.n }, H0 = z.H;
    for (let i = 0; i < 400; i++) z.react(0.01, { P: P_ATM, flame: false, deacon: false });
    expect(z.n.CH4).toBeLessThan(1e-6 * n0.CH4);
    expect((z.n.CO ?? 0) / total(z.n)).toBeLessThan(1e-6);
    for (const v of Object.values(elDiff(z.n, n0))) expect(Math.abs(v)).toBeLessThan(1e-12);
    expect(z.H).toBeCloseTo(H0, 6);
    expect(z.T).toBeCloseTo(temperatureFromH(z.n, H0, 2000), 3);
    expect(z.T).toBeGreaterThan(2000);
  });
  it('zuurstoftekort: O2 → 0, brandstof blijft over, geen negatieve hoeveelheden', () => {
    const z = new GasZone('rich', 1, 1400, P_ATM, { CH4: 0.15, O2: 0.18, N2: 0.67 });
    for (let i = 0; i < 300; i++) z.react(0.01, { P: P_ATM, flame: true });
    expect(z.n.O2).toBeLessThan(1e-3 * 0.18 * z.nTot);
    expect(z.n.CH4).toBeGreaterThan(0);
    for (const v of Object.values(z.n)) expect(v).toBeGreaterThanOrEqual(0);
  });
  it('dynamische zone haalt dezelfde adiabatische temperatuur als de stationaire berekening', () => {
    const r = combustionCalc([{ name: 'CH4', composition: { CH4: 1 }, flow: 1, unit: 'kmol/h', T: 25 }], { excessAir: 1.0, airT: 25, airRH: 0 });
    const mix: Comp = { ...r.air, CH4: 1 };
    const z = new GasZone('ad', 1, 298.15, P_ATM, mix);
    z.H = enthalpy(z.n, 298.15);
    for (let i = 0; i < 200; i++) z.react(0.01, { P: P_ATM, flame: true, deacon: false });
    expect(z.T - 273.15).toBeCloseTo(r.Tad, 0);
  });
});

describe('Thermische naverbrander – integrale testen', () => {
  const coldStartToFlame = (to: ThermalOxidizer): void => {
    to.initCold();
    to.idFan!.run = true; to.idFan!.speedCmd = 0.6;
    to.fdFan.run = true; to.fdFan.speedCmd = 0.9; to.airValve.signal = 0.7;
    for (let i = 0; i < 400; i++) to.step(0.5);
    to.airValve.signal = 0.25;
    for (let i = 0; i < 60; i++) to.step(0.5);
    to.igniter = true; to.pilotXv.signal = 1;
    for (let i = 0; i < 20; i++) to.step(0.5);
    to.igniter = false;
    to.ngXvA.signal = 1; to.ngXvB.signal = 1; to.ngFcv.signal = 0.7;
    for (let i = 0; i < 40; i++) to.step(0.5);
  };

  it('koude opstart: spoelen, waakvlam, hoofdvlam; elementenbalans sluit', () => {
    const to = new ThermalOxidizer();
    to.initCold();
    const inv0 = to.inventory();
    coldStartToFlame(to);
    expect(to.burner.pilotFlame).toBe(true);
    expect(to.burner.mainFlame).toBe(true);
    expect(to.meas['BE-101'].value).toBeGreaterThan(50);
    expect(to.meas['TT-101'].value).toBeGreaterThan(200);
    expect(to.overpressure).toBe(false);
    // Σin − Σuit = Δinventaris, per element
    const acc = elDiff(to.inventory(), inv0);
    const net = elDiff(to.cumIn, to.cumOut);
    for (const el of ['C', 'H', 'O', 'N']) expect(Math.abs((net[el] ?? 0) - (acc[el] ?? 0))).toBeLessThan(1e-9 * Math.max(1, Math.abs(elements(to.cumIn)[el] ?? 0)));
  }, 60000);

  it('spoelen verdunt een met gas gevulde kamer (≥ 4 volumewisselingen → < 10 %LEL)', () => {
    const to = new ThermalOxidizer();
    to.initCold();
    for (const z of to.zones) z.fill({ CH4: 0.04, O2: 0.2, N2: 0.76 }, 288.15, P_ATM);
    expect(to.chamberLEL).toBeGreaterThan(75);
    to.idFan!.run = true; to.idFan!.speedCmd = 0.6; to.fdFan.run = true; to.fdFan.speedCmd = 0.9; to.airValve.signal = 0.7;
    const V = to.zones.reduce((a, z) => a + z.V, 0);
    let vol = 0;
    while (vol < 4 * V) { to.step(0.5); vol += (to.airFlow * 8314.46 * 288.15) / P_ATM * 0.5; }
    expect(to.chamberLEL).toBeLessThan(10);
  }, 60000);

  it('ontsteken in een niet-gespoelde kamer geeft een deflagratie (overdrukgebeurtenis)', () => {
    const to = new ThermalOxidizer();
    to.initCold();
    for (const z of to.zones.slice(0, 2)) z.fill({ CH4: 0.07, O2: 0.195, N2: 0.735 }, 288.15, P_ATM);
    to.idFan!.run = true; to.idFan!.speedCmd = 0.5; to.fdFan.run = true; to.fdFan.speedCmd = 0.9; to.airValve.signal = 0.25;
    for (let i = 0; i < 4; i++) to.step(0.5);
    to.igniter = true; to.pilotXv.signal = 1;
    for (let i = 0; i < 20; i++) to.step(0.5);
    expect(to.maxP - P_ATM).toBeGreaterThan(5000);
    expect(to.overpressure).toBe(true);
    expect(to.events.some((e) => e.msg.includes('OVERPRESSURE'))).toBe(true);
  }, 60000);

  it('wegvallen gasdruk → vlam uit, UV-signaal weg', () => {
    const to = new ThermalOxidizer();
    coldStartToFlame(to);
    to.pilotXv.signal = 0;
    for (let i = 0; i < 10; i++) to.step(0.5);
    expect(to.burner.mainFlame).toBe(true);
    to.setMalfunction('ngPressureLoss', 0.97);
    for (let i = 0; i < 20; i++) to.step(0.5);
    expect(to.burner.mainFlame).toBe(false);
    expect(to.meas['BE-101'].value).toBeLessThan(5);
  }, 60000);

  it('warm bedrijf met afgassen: 850 °C, ≥ 2 s, DRE > 99,99 %, CO laag, stoom geproduceerd, druk geregeld', () => {
    const to = new ThermalOxidizer();
    to.initHot();
    const dt = 0.5;
    to.idFan!.run = true; to.idFan!.speed = 0.6; to.idFan!.speedCmd = 0.6;
    to.fdFan.run = true; to.fdFan.speed = 0.9; to.fdFan.speedCmd = 0.9;
    to.airValve.signal = to.airValve.vsp = 0.15;
    to.ngXvA.signal = to.ngXvA.vsp = 1; to.ngXvB.signal = to.ngXvB.vsp = 1; to.ngFcv.signal = to.ngFcv.vsp = 0.8;
    for (const w of to.waste) { w.xv.signal = w.xv.vsp = 1; }
    to.waste[0].fcv.signal = to.waste[0].fcv.vsp = 0.28;
    to.waste[1].fcv.signal = to.waste[1].fcv.vsp = 0.85;
    to.igniter = true; to.pilotXv.signal = 1; // brander aansteken in de hete kamer
    const tPI = new PI(0.004, 60, 0.3, 1, 0.8), pPI = new PI(-0.04, 5, 0.2, 1, 0.6), lPI = new PI(0.03, 120, 0, 1, 0.3), sPI = new PI(0.1, 60, 0, 1, 0.3);
    for (let i = 0; i < 2400; i++) {
      if (i === 20) { to.igniter = false; to.pilotXv.signal = 0; }
      to.ngFcv.signal = tPI.run(850, to.meas['TT-103'].value, dt);
      to.idFan!.speedCmd = pPI.run(-2, to.meas['PT-101'].value, dt);
      to.boiler!.fwValve.signal = lPI.run(50, to.meas['LT-201'].value, dt);
      to.boiler!.steamValve.signal = sPI.run(10, to.meas['PT-201'].value, dt, true);
      to.step(dt);
    }
    expect(to.burner.mainFlame).toBe(true);
    expect(to.meas['TT-103'].value).toBeGreaterThan(830);
    expect(to.meas['TT-103'].value).toBeLessThan(870);
    expect(to.meas['PT-101'].value).toBeGreaterThan(-4);
    expect(to.meas['PT-101'].value).toBeLessThan(0);
    expect(to.residenceTime).toBeGreaterThan(2);
    expect(to.dre('C7H8')).toBeGreaterThan(0.9999);
    expect(to.stackRaw.CO).toBeLessThan(50);
    expect(to.stackRaw.SO2).toBeGreaterThan(100); // H2S uit afgas B → SO2
    expect(to.stackRaw.NOX).toBeGreaterThan(20); // NH3 → brandstof-NOx
    expect(to.boiler!.wSteam).toBeGreaterThan(0.3);
    expect(to.meas['TT-201'].value).toBeLessThan(300);
  }, 120000);

  it('gechloreerd afgas (dichloormethaan): chloor komt als HCl in het rookgas, Cl2 volgens Deacon-evenwicht klein', () => {
    const cfg: ToConfig = structuredClone(DEFAULT_TO);
    cfg.wasteGases[0].composition = { basis: 'mol', components: { N2: 77.4, O2: 20.6, H2O: 1.5, toluene: 0.15, CH2Cl2: 0.1 } };
    const to = new ThermalOxidizer(cfg);
    to.initHot();
    to.idFan!.run = true; to.idFan!.speed = 0.7; to.idFan!.speedCmd = 0.7;
    to.fdFan.run = true; to.fdFan.speed = 0.9; to.fdFan.speedCmd = 0.9;
    to.airValve.signal = to.airValve.vsp = 0.15;
    to.ngXvA.signal = to.ngXvA.vsp = 1; to.ngXvB.signal = to.ngXvB.vsp = 1; to.ngFcv.signal = to.ngFcv.vsp = 0.75;
    to.waste[0].xv.signal = to.waste[0].xv.vsp = 1; to.waste[0].fcv.signal = to.waste[0].fcv.vsp = 0.28;
    to.igniter = true; to.pilotXv.signal = 1;
    for (let i = 0; i < 400; i++) { if (i === 20) { to.igniter = false; to.pilotXv.signal = 0; } to.step(0.5); }
    expect(to.dre('CH2Cl2')).toBeGreaterThan(0.999);
    const hcl = to.exitComp.HCl ?? 0, cl2 = to.exitComp.Cl2 ?? 0;
    expect(hcl).toBeGreaterThan(0);
    expect(cl2 / (hcl + 2 * cl2)).toBeLessThan(0.05);
    expect(to.stackRaw.HCL).toBeGreaterThan(100);
  }, 120000);
});

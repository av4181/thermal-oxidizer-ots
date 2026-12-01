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

describe('Thermische naverbrander TO-101 – integrale testen', () => {
  /** blower aan, spoelen, waakvlam, hoofdvlam laagvuur (zoals de BMS-sequentie het later zal doen) */
  const coldStartToFlame = (to: ThermalOxidizer): void => {
    to.initCold();
    to.fdFan.run = true; to.fdFan.speedCmd = 0.9;
    for (let i = 0; i < 400; i++) to.step(0.5);
    to.fdFan.speedCmd = 0.15;
    for (let i = 0; i < 60; i++) to.step(0.5);
    to.pilotVent.signal = 0; to.pilotXv.signal = 1; to.pilotXvB.signal = 1; to.igniter = true;
    for (let i = 0; i < 20; i++) to.step(0.5);
    to.igniter = false;
    to.ngVent.signal = 0; to.ngXvA.signal = 1; to.ngXvB.signal = 1; to.ngFcv.signal = 0.55;
    for (let i = 0; i < 40; i++) to.step(0.5);
  };

  it('koude opstart: spoelen, waakvlam (voorgemengd), hoofdvlam; beide scanners zien de vlam; elementenbalans sluit', () => {
    const to = new ThermalOxidizer();
    to.initCold();
    const inv0 = to.inventory();
    coldStartToFlame(to);
    expect(to.burner.pilotFlame).toBe(true);
    expect(to.burner.mainFlame).toBe(true);
    expect(to.meas['BE-111A'].value).toBeGreaterThan(50);
    expect(to.meas['BE-111B'].value).toBeGreaterThan(50);
    expect(to.meas['TT-120A'].value).toBeGreaterThan(50);
    expect(to.meas['FT-101'].value).toBeGreaterThan(30);
    expect(to.overpressure).toBe(false);
    const acc = elDiff(to.inventory(), inv0);
    const net = elDiff(to.cumIn, to.cumOut);
    for (const el of ['C', 'H', 'O', 'N']) expect(Math.abs((net[el] ?? 0) - (acc[el] ?? 0))).toBeLessThan(1e-9 * Math.max(1, Math.abs(elements(to.cumIn)[el] ?? 0)));
  }, 60000);

  it('spoelen verdunt een met gas gevulde kamer (≥ 4 volumewisselingen → < 10 %LEL)', () => {
    const to = new ThermalOxidizer();
    to.initCold();
    for (const z of to.zones) z.fill({ CH4: 0.04, O2: 0.2, N2: 0.76 }, 298.15, P_ATM);
    expect(to.chamberLEL).toBeGreaterThan(75);
    to.fdFan.run = true; to.fdFan.speedCmd = 0.9;
    const V = to.zones.reduce((a, z) => a + z.V, 0);
    let vol = 0;
    while (vol < 4 * V) { to.step(0.5); vol += ((to.airFlow * 8314.46 * 298.15) / P_ATM) * 0.5; }
    expect(to.chamberLEL).toBeLessThan(10);
  }, 60000);

  it('ontsteken in een niet-gespoelde kamer geeft een deflagratie (overdrukgebeurtenis)', () => {
    const to = new ThermalOxidizer();
    to.initCold();
    // gaslek in een stilstaande installatie: kamer gevuld met 7 % CH4, blower uit (geen voorspoeling)
    for (const z of to.zones.slice(0, 5)) z.fill({ CH4: 0.07, O2: 0.195, N2: 0.735 }, 298.15, P_ATM);
    to.pilotVent.signal = 0; to.pilotXv.signal = 1; to.pilotXvB.signal = 1; to.igniter = true;
    for (let i = 0; i < 20; i++) to.step(0.5);
    expect(to.maxP - P_ATM).toBeGreaterThan(5000);
    expect(to.overpressure).toBe(true);
    expect(to.events.some((e) => e.msg.includes('OVERPRESSURE'))).toBe(true);
  }, 60000);

  it('wegvallen gasdruk → PT-101 laag, vlam uit, beide scanners zonder signaal', () => {
    const to = new ThermalOxidizer();
    coldStartToFlame(to);
    to.pilotXv.signal = 0; to.pilotXvB.signal = 0;
    for (let i = 0; i < 10; i++) to.step(0.5);
    expect(to.burner.mainFlame).toBe(true);
    to.setMalfunction('ngPressureLoss', 0.99);
    for (let i = 0; i < 20; i++) to.step(0.5);
    expect(to.meas['PT-101'].value).toBeLessThan(200);
    expect(to.burner.mainFlame).toBe(false);
    expect(to.meas['BE-111A'].value).toBeLessThan(5);
    expect(to.meas['BE-111B'].value).toBeLessThan(5);
  }, 60000);

  it('instrumentlucht weg: blokkleppen (F.C.) dicht, ventielen en afgaskleppen (F.O.) open', () => {
    const to = new ThermalOxidizer();
    coldStartToFlame(to);
    to.setMalfunction('iaLoss', 1);
    for (let i = 0; i < 20; i++) to.step(0.5);
    expect(to.ngXvA.closed && to.ngXvB.closed && to.ngFcv.closed).toBe(true);
    expect(to.ngVent.open && to.pilotVent.open).toBe(true);
    for (const w of to.waste) expect(w.xv.open).toBe(true);
    expect(to.meas['PT-103'].value).toBeLessThan(0.5);
    expect(to.burner.mainFlame).toBe(false);
  }, 60000);

  it('PCV-101 faalt open → hoge druk na FV-101 (PT-102)', () => {
    const to = new ThermalOxidizer();
    coldStartToFlame(to);
    const p0 = to.meas['PT-102'].value;
    to.setMalfunction('ngPcvFailOpen', 1);
    for (let i = 0; i < 20; i++) to.step(0.5);
    expect(to.meas['PT-101'].value).toBeGreaterThan(5000 * 0.5);
    expect(to.meas['PT-102'].value).toBeGreaterThan(2 * p0);
  }, 60000);

  const hotRun = (to: ThermalOxidizer, seconds: number): void => {
    to.initHot();
    const dt = 0.5;
    to.fdFan.run = true; to.fdFan.speed = 0.3; to.fdFan.speedCmd = 0.3;
    for (const v of [to.ngVent, to.pilotVent]) { v.signal = 0; v.vsp = 0; }
    to.ngXvA.signal = to.ngXvA.vsp = 1; to.ngXvB.signal = to.ngXvB.vsp = 1; to.ngFcv.signal = to.ngFcv.vsp = 0.75;
    for (const w of to.waste) { w.xv.signal = w.xv.vsp = 1; }
    to.pilotXv.signal = 1; to.pilotXvB.signal = 1; to.igniter = true;
    // TIC → aardgas; lucht in verhouding met O2-trim (vereenvoudigde versie van de Zeeco-regeling)
    const tic = new PI(0.004, 60, 0.3, 1, 0.75), aic = new PI(0.01, 60, 0.1, 1, 0.3);
    for (let i = 0; i < seconds / dt; i++) {
      if (i === 20) { to.igniter = false; to.pilotXv.signal = 0; to.pilotXvB.signal = 0; }
      to.ngFcv.signal = tic.run(850, to.meas['TT-120A'].value, dt);
      to.fdFan.speedCmd = aic.run(6, to.meas['AT-123'].value, dt);
      to.step(dt);
    }
  };

  it('warm bedrijf met beide afgassen: 850 °C, verblijftijd ≥ 2 s, DRE > 99,99 %, CO laag, natuurlijke trek', () => {
    const to = new ThermalOxidizer();
    hotRun(to, 1200);
    expect(to.burner.mainFlame).toBe(true);
    expect(to.meas['TT-120A'].value).toBeGreaterThan(830);
    expect(to.meas['TT-120A'].value).toBeLessThan(870);
    expect(to.meas['AT-123'].value).toBeGreaterThan(4);
    expect(to.residenceTime).toBeGreaterThan(2);
    expect(to.dre('C6H14')).toBeGreaterThan(0.9999);
    expect(to.dre('iC4H10')).toBeGreaterThan(0.9999);
    expect(to.stackRaw.CO).toBeLessThan(50);
    expect(to.meas['FT-130'].value).toBeGreaterThan(2500);
    expect(to.meas['FT-131'].value).toBeGreaterThan(550);
    expect(to.chamberPressure).toBeLessThan(0); // natuurlijke trek van de schoorsteen
    expect(to.meas['TT-121'].value).toBeGreaterThan(600);
  }, 120000);

  it('gechloreerd afgas (dichloormethaan in de drogerlucht): chloor als HCl, weinig Cl2', () => {
    const cfg: ToConfig = structuredClone(DEFAULT_TO);
    cfg.wasteGases[1].composition = { basis: 'mol', components: { N2: 97.4, 'n-hexane': 1.2, CH2Cl2: 0.4, H2O: 1.0 } };
    const to = new ThermalOxidizer(cfg);
    hotRun(to, 300);
    expect(to.dre('CH2Cl2')).toBeGreaterThan(0.999);
    const hcl = to.exitComp.HCl ?? 0, cl2 = to.exitComp.Cl2 ?? 0;
    expect(hcl).toBeGreaterThan(0);
    expect(cl2 / (hcl + 2 * cl2)).toBeLessThan(0.05);
    expect(to.stackRaw.HCL).toBeGreaterThan(100);
  }, 120000);
});

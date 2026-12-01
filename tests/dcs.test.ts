import { describe, expect, it } from 'vitest';
import { buildWorld, type ToWorld } from '../src/scenarios/toWorld';
import { ScenarioEngine } from '../src/scenarios/engine';
import { SCENARIOS } from '../src/scenarios/library';
import { DEFAULT_TO } from '../src/model';
import { AUTOPILOTS } from '../tools/autopilot';

/** snelle opwarmcurve voor de tests (de echte: 500/700/850 °C aan 180 °C/h) */
const FAST = { heat: { t1: 300, t2: 400, sp: 500, rate: 7200 }, wastePermissive: 250 };
const run = (w: ToWorld, s: number, each?: () => void): void => { for (let i = 0; i < s * 2; i++) { each?.(); w.plant.tick(0.5); } };

describe('SEQ-101 brandersturing / BMS', () => {
  it('koude start: alle stappen in volgorde, valve proving geslaagd, vlam op beide scanners, vrijgave afgassen', () => {
    const w = buildWorld('cold', DEFAULT_TO, FAST);
    run(w, 10);
    expect(w.plant.dc('XV-130').setSp(1).ok).toBe(false); // geen vrijgave in koude toestand
    expect(w.seq.start().ok).toBe(true);
    const seen = new Set<number>();
    run(w, 3600, () => seen.add(w.seq.step));
    for (const s of [20, 30, 40, 50, 60, 65, 70, 75, 80, 85, 90, 95]) expect(seen.has(s)).toBe(true);
    expect(w.seq.vpsResult).toBe('PASSED');
    expect(w.seq.tripped).toBe(false);
    expect(w.seq.step).toBe(95);
    expect(w.plant.ai('BE-111A').pv).toBeGreaterThan(50);
    expect(w.plant.ai('BE-111B').pv).toBeGreaterThan(50);
    expect(w.io.out.wasteRelease).toBe(true);
    expect(w.plant.dc('XV-131').setSp(1).ok).toBe(true);
    // waakvlam is na de hoofdvlam weer dicht (onderbroken waakvlam)
    expect(w.to.pilotXv.closed && w.to.pilotXvB.closed && w.to.pilotVent.open).toBe(true);
  }, 120000);

  it('lekkende blokklep XV-101A → valve proving mislukt → MFT met first-out', () => {
    const w = buildWorld('cold', DEFAULT_TO, FAST);
    w.to.ngXvA.setMalfunction('leak', 0.002);
    run(w, 10);
    w.seq.start();
    run(w, 240);
    expect(w.seq.tripped).toBe(true);
    expect(w.seq.firstOut).toMatch(/Valve proving/);
    expect(w.plant.alarms.alarms.get('SEQ-101/MFT')?.active).toBe(true);
    // reset is mogelijk (oorzaak is geen permanente trip-conditie) en brengt de sequentie terug naar 010
    run(w, 300);
    expect(w.seq.reset().ok).toBe(true);
    expect(w.seq.step).toBe(10);
  }, 60000);

  it('ontsteker defect → geen waakvlam na TFI → MFT, gas dicht', () => {
    const w = buildWorld('cold', DEFAULT_TO, FAST);
    w.to.burner.setMalfunction('igniterFail', 1);
    run(w, 10);
    w.seq.start();
    run(w, 300);
    expect(w.seq.firstOut).toMatch(/waakvlam/);
    expect(w.to.pilotXv.closed && w.to.ngXvA.closed).toBe(true);
  }, 60000);

  it('in bedrijf: één scanner weg = discrepantie-alarm (geen trip), beide weg = MFT (2oo2)', () => {
    const w = buildWorld('hot');
    expect(w.seq.step).toBe(95);
    w.to.burner.setMalfunction('scannerAFail', 1);
    run(w, 10);
    expect(w.seq.tripped).toBe(false);
    expect(w.plant.alarms.alarms.get('SEQ-101/FLAME_DISC')?.active).toBe(true);
    w.to.burner.setMalfunction('scannerBFail', 1);
    run(w, 10);
    expect(w.seq.tripped).toBe(true);
    expect(w.seq.firstOut).toMatch(/Vlamverlies/);
    expect(w.to.waste.every((x) => x.xv.closed)).toBe(true); // afgassen dicht na MFT
  }, 60000);

  it('noodstop HS-100 → MFT; reset pas mogelijk als de noodstop gelost is', () => {
    const w = buildWorld('hot');
    w.esd.hs100 = true;
    run(w, 5);
    expect(w.seq.tripped).toBe(true);
    run(w, 300);
    expect(w.seq.reset().ok).toBe(false);
    w.esd.hs100 = false;
    run(w, 2);
    expect(w.seq.reset().ok).toBe(true);
  }, 60000);

  it('rookgasanalyse AT-124: CO2/H2O/O2 in vol-%, polluenten in mg/Nm³, berekend op 11 % O2 droog', () => {
    const w = buildWorld('hot');
    const pv = (t: string): number => w.plant.ai(t).pv;
    expect(pv('AT-124-CO2')).toBeGreaterThan(3);
    expect(pv('AT-124-H2O')).toBeGreaterThan(8);
    expect(pv('AT-124-O2')).toBeGreaterThan(5);
    expect(pv('AT-124-NO')).toBeGreaterThan(pv('AT-124-NO2'));
    expect(pv('AT-124-SO2')).toBeGreaterThan(10); // mercaptanen in de Organoleptic tower-lucht
    expect(pv('AT-124-HCL')).toBeGreaterThan(5); // ethylchloride in de drogerlucht
    const h2o = pv('AT-124-H2O') / 100;
    const o2d = pv('AT-124-O2') / (1 - h2o);
    expect(pv('AY-124-SO2')).toBeCloseTo((pv('AT-124-SO2') / (1 - h2o)) * (9.9 / (20.9 - o2d)), 0);
  }, 60000);
});

describe("scenario's met modeloperator", () => {
  const play = (id: string, auto: boolean): ScenarioEngine => {
    const e = new ScenarioEngine(SCENARIOS.find((s) => s.id === id)!);
    while (!e.finished) { if (auto) AUTOPILOTS[id](e); e.t.plant.tick(0.5); }
    return e;
  };
  it('S3 verstoring afgastoevoer: goede operator ≥ 90 %, zonder ingreep MFT', () => {
    expect(play('S3-WASTE-UPSET', true).percent).toBeGreaterThanOrEqual(90);
    const idle = play('S3-WASTE-UPSET', false);
    expect(idle.penaltyHits.has('mft')).toBe(true);
  }, 180000);
  it('S2 normale shutdown: goede operator 100 %', () => {
    expect(play('S2-SHUTDOWN', true).percent).toBe(100);
  }, 180000);
  it('S1 koude opstart: goede operator 100 %', () => {
    expect(play('S1-STARTUP', true).percent).toBe(100);
  }, 300000);
});

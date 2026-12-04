/**
 * Koppeling procesmodel ↔ DCS voor TO-101 (laag 1 ↔ laag 2).
 *
 *  - AI-modules voor alle transmitters (met alarmlimieten), inclusief rookgasanalyse AT-124 en berekende emissies AY-124
 *    (droog, genormaliseerd op 11 % O2).
 *  - Regelingen volgens Zeeco P&ID C0102:
 *      TIC-120 (PV = HS-120, keuze TT-120A/B) split range: 50–100 % → FIC-101 (aardgas), 0–50 % → extra lucht
 *      AIC-123 (O2) → extra lucht; FY-110: lucht-SP = aardgas × AFR × (1+marge) + max(extra lucht TIC, AIC)
 *      FIC-110 → VFD B-101 (SC-110) ; FIC-101 → FV-101
 *  - Discrete devices: B-101, blok-/ventielkleppen, HEI (bediend door SEQ-101), afgaskleppen XV-130/131 (operator,
 *    met vrijgave "op temperatuur" en trip-interlock).
 *  - SEQ-101 brandersturing (BMS) – zie dcs/burnerSequence.ts.
 *
 * Volgorde per tick: pre (actuatoren → model.step) → modules (AI, PID, DC, SEQ) → post (terugmeldingen kleppen).
 */
import { Plant } from '../dcs/plant';
import { AnalogInput } from '../dcs/ai';
import { Pid } from '../dcs/pid';
import { DiscreteDevice, type DiscreteCfg } from '../dcs/discrete';
import type { LimitSpec } from '../dcs/limits';
import type { AlarmDef } from '../dcs/types';
import { BurnerSequence, DEFAULT_SEQ_CFG, type BurnerIo, type BurnerSeqCfg } from '../dcs/burnerSequence';
import { ThermalOxidizer, type GasValve } from '../model';
import { DEFAULT_TO, type ToConfig } from '../model/toConfig';

/** TSLL: kamertemperatuur laag-laag → afgassen dicht: 100 °C onder het bedrijfssetpoint (850 → 750 °C) */
export const TSLL_MARGIN = 100;
export const AFR = 9.7; // Nm³ lucht / Nm³ aardgas (stoichiometrisch, H-gas)
export const AIR_MARGIN = 0.2;
export const NG_MAX = 200; // Nm³/h bij TIC 100 %
export const NG_MIN = 40; // Nm³/h minimaal vuur (turndown 5:1)
export const AIR_EXTRA_MAX = 4000; // Nm³/h koellucht bij TIC 0 % / AIC 100 %
export const AIR_MIN = 800; // Nm³/h minimale verbrandingslucht in bedrijf

export interface ToWorld {
  plant: Plant;
  to: ThermalOxidizer;
  seq: BurnerSequence;
  io: BurnerIo;
  /** noodstop HS-100 (HMI/veld) */
  esd: { hs100: boolean };
  cfg: ToConfig;
  /** vrije notities voor scenario's (bv. "STOP gegeven met afgassen in dienst") */
  notes: Record<string, number | boolean>;
}

const VALVE_CFG: DiscreteCfg = {
  spNames: ['CLOSE', 'OPEN'], pvNames: ['CLOSED', 'OPEN'],
  states: { off: 'Closed', on: 'Open', turningOn: 'Opening', turningOff: 'Closing' },
  transitTime: 2, timeLimit: 10, abnormal: 1, failWord: ['Close Confirm Lost', 'Open Confirm Lost'],
};
const VENT_CFG: DiscreteCfg = { ...VALVE_CFG, abnormal: 0 };
const MOTOR_CFG: DiscreteCfg = {
  spNames: ['STOP', 'START'], pvNames: ['STOPPED', 'RUNNING'],
  states: { off: 'Stopped', on: 'Running', turningOn: 'Starting', turningOff: 'Stopping' },
  transitTime: 3, timeLimit: 30, abnormal: 0, failWord: ['Stop Confirm Lost', 'Run Confirm Lost'],
};
const IGN_CFG: DiscreteCfg = {
  spNames: ['OFF', 'ON'], pvNames: ['OFF', 'ON'],
  states: { off: 'Off', on: 'On', turningOn: 'On', turningOff: 'Off' },
  transitTime: 0.2, timeLimit: 5, abnormal: 1, failWord: ['Off Confirm Lost', 'On Confirm Lost'],
};

export function buildWorld(state: 'cold' | 'hot' = 'cold', cfg: ToConfig = DEFAULT_TO, seqCfg: Partial<BurnerSeqCfg> = {}): ToWorld {
  const TSLL = (seqCfg.heat?.sp ?? DEFAULT_SEQ_CFG.heat.sp) - TSLL_MARGIN;
  const plant = new Plant('TO-101 Thermal Oxidizer', 7, 'TO_AREA', 'CTLR-TO1');
  plant.addNode({ name: 'CTLR-TO1', type: 'Controller', primaryOk: true, secondaryOk: true });
  const ctx = plant.ctx;
  const to = new ThermalOxidizer(cfg);
  const m = to.meas;
  const esd = { hs100: false };
  const U = { TO: 'TO-101', FUEL: 'FUEL-SKID', AIR: 'B-101', WG: 'WASTE-GAS', AN: 'ANALYZERS' };

  // ── analoge ingangen ────────────────────────────────────────────────────────────────────────────────────────────────
  const ai = (tag: string, desc: string, unit: string, eu: string, lo: number, hi: number, specs: LimitSpec[], read?: () => number, dec = 1): AnalogInput => {
    const a = new AnalogInput(ctx, tag, desc, unit, eu, lo, hi, read ?? (() => m[tag].value), specs, { tau: 0.5, noise: 0, deadband: (hi - lo) * 0.01, decimals: dec });
    plant.addModule(a);
    plant.historian.register({ path: `${tag}/PV.CV`, module: tag, label: 'PV', eu, lo, hi, get: () => a.pv });
    return a;
  };
  ai('FT-101', 'Fuel gas flow to burner', U.FUEL, 'Nm3/h', 0, 250, [{ param: 'HI_ALM', limit: 215, priority: 'WARNING' }]);
  ai('PT-101', 'Fuel gas pressure upstream SSOV', U.FUEL, 'mbarg', 0, 3000, [
    { param: 'LO_ALM', limit: 1000, priority: 'WARNING' }, { param: 'LO_LO_ALM', limit: 700, priority: 'CRITICAL' },
    { param: 'HI_ALM', limit: 1600, priority: 'WARNING' },
  ], undefined, 0);
  ai('PT-102', 'Fuel gas pressure to burner', U.FUEL, 'mbarg', 0, 2000, [{ param: 'HI_ALM', limit: 1400, priority: 'WARNING' }, { param: 'HI_HI_ALM', limit: 1800, priority: 'CRITICAL' }], undefined, 0);
  ai('PT-103', 'Instrument air pressure', U.FUEL, 'barg', 0, 10, [{ param: 'LO_ALM', limit: 5, priority: 'WARNING' }, { param: 'LO_LO_ALM', limit: 4, priority: 'CRITICAL' }], undefined, 2);
  ai('PT-104', 'Pressure between XV-101A/B (VPS)', U.FUEL, 'mbarg', 0, 3000, [], undefined, 0);
  ai('FT-110', 'Combustion air flow', U.AIR, 'Nm3/h', 0, 8000, [{ param: 'LO_LO_ALM', limit: 600, priority: 'CRITICAL' }], undefined, 0)
    .limits.gate = () => seq.step >= 40 && seq.step < 150; // FSLL enkel als de blower lucht moet leveren
  ai('SC-110', 'B-101 VFD speed', U.AIR, '%', 0, 100, []);
  const beA = ai('BE-111A', 'Flame scanner A', U.TO, '%', 0, 100, [{ param: 'LO_ALM', limit: 20, priority: 'WARNING' }]);
  const beB = ai('BE-111B', 'Flame scanner B', U.TO, '%', 0, 100, [{ param: 'LO_ALM', limit: 20, priority: 'WARNING' }]);
  beA.limits.gate = beB.limits.gate = () => seq.step >= 65 && seq.step < 120 && !seq.tripped; // vlam verwacht
  const ttA = ai('TT-120A', 'Combustion chamber temperature A', U.TO, 'degC', 0, 1400, [{ param: 'HI_ALM', limit: 950, priority: 'WARNING' }, { param: 'HI_HI_ALM', limit: 1100, priority: 'CRITICAL' }], undefined, 0);
  const ttB = ai('TT-120B', 'Combustion chamber temperature B', U.TO, 'degC', 0, 1400, [{ param: 'HI_ALM', limit: 950, priority: 'WARNING' }, { param: 'HI_HI_ALM', limit: 1100, priority: 'CRITICAL' }], undefined, 0);
  ai('TT-121', 'Stack temperature (BMS)', U.TO, 'degC', 0, 1400, [{ param: 'HI_ALM', limit: 950, priority: 'WARNING' }, { param: 'HI_HI_ALM', limit: 1050, priority: 'CRITICAL' }], undefined, 0);
  const tt122 = ai('TT-122', 'Stack temperature', U.TO, 'degC', 0, 1400, [{ param: 'HI_ALM', limit: 950, priority: 'WARNING' }, { param: 'LO_ALM', limit: 650, priority: 'ADVISORY' }], undefined, 0);
  tt122.limits.gate = () => seq.atTemperature;
  const at123 = ai('AT-123', 'Chamber outlet O2 (wet)', U.TO, '%', 0, 25, [{ param: 'LO_ALM', limit: 2, priority: 'WARNING' }, { param: 'LO_LO_ALM', limit: 1, priority: 'CRITICAL' }]);
  at123.limits.gate = () => seq.released;
  // rookgasanalyse AT-124 (nat) + berekende emissies AY-124 (droog, 11 % O2)
  const an = (tag: string, desc: string, eu: string, hi: number, specs: LimitSpec[] = []): AnalogInput => ai(tag, desc, U.AN, eu, 0, hi, specs);
  an('AT-124-CO2', 'Stack CO2 (wet)', 'vol%', 20);
  an('AT-124-H2O', 'Stack H2O (wet)', 'vol%', 30);
  an('AT-124-O2', 'Stack O2 (wet)', 'vol%', 25);
  an('AT-124-CO', 'Stack CO (wet)', 'mg/Nm3', 500, [{ param: 'HI_ALM', limit: 100, priority: 'WARNING' }]);
  an('AT-124-NO', 'Stack NO (wet)', 'mg/Nm3', 500);
  an('AT-124-NO2', 'Stack NO2 (wet)', 'mg/Nm3', 200);
  an('AT-124-SO2', 'Stack SO2 (wet)', 'mg/Nm3', 500);
  an('AT-124-HCL', 'Stack HCl (wet)', 'mg/Nm3', 200);
  const pv = (t: string): number => plant.ai(t).pv;
  const dryRef = (c: number): number => {
    const h2o = Math.min(pv('AT-124-H2O') / 100, 0.5);
    const o2d = Math.min(pv('AT-124-O2') / (1 - h2o), 20);
    return (c / (1 - h2o)) * ((20.9 - 11) / (20.9 - o2d));
  };
  const ay = (tag: string, desc: string, hi: number, f: () => number, specs: LimitSpec[]): AnalogInput => ai(tag, desc, U.AN, 'mg/Nm3', 0, hi, specs, f);
  ay('AY-124-NOX', 'NOx as NO2 (dry, 11% O2)', 500, () => dryRef(pv('AT-124-NO') * (46.006 / 30.006) + pv('AT-124-NO2')), [{ param: 'HI_ALM', limit: 200, priority: 'WARNING' }]);
  ay('AY-124-CO', 'CO (dry, 11% O2)', 500, () => dryRef(pv('AT-124-CO')), [{ param: 'HI_ALM', limit: 100, priority: 'WARNING' }]);
  ay('AY-124-SO2', 'SO2 (dry, 11% O2)', 500, () => dryRef(pv('AT-124-SO2')), [{ param: 'HI_ALM', limit: 75, priority: 'WARNING' }]);
  ay('AY-124-HCL', 'HCl (dry, 11% O2)', 200, () => dryRef(pv('AT-124-HCL')), [{ param: 'HI_ALM', limit: 30, priority: 'WARNING' }]);
  // afgassen
  for (const w of to.waste) {
    const t = w.cfg.tag;
    const fsl = 0.5 * w.cfg.designNm3h;
    const ft = ai(`FT-${t}`, `${w.cfg.name} flow`, U.WG, 'Nm3/h', 0, w.ft.cfg.hi, [{ param: 'LO_ALM', limit: fsl, priority: 'ADVISORY' }], undefined, 0);
    ft.limits.gate = () => w.xv.open; // FSL enkel als de klep open is
    ai(`PT-${t}`, `${w.cfg.name} pressure`, U.WG, 'mbarg', 0, w.pt.cfg.hi, [{ param: 'HI_ALM', limit: ((w.cfg.pSupply - 101325) / 100) * 1.6, priority: 'WARNING' }], undefined, 0);
  }

  // ── HS-120: keuze kamertemperatuur (gemiddelde van de goede sensoren) ────────────────────────────────────────────────
  const hs120 = (): { pv: number; status: 'GOOD' | 'BAD' } => {
    const g = [ttA, ttB].filter((a) => a.status === 'GOOD');
    if (!g.length) return { pv: ttA.pv, status: 'BAD' };
    return { pv: g.reduce((s, a) => s + a.pv, 0) / g.length, status: 'GOOD' };
  };
  ai('TY-120', 'Chamber temperature selected (HS-120)', U.TO, 'degC', 0, 1400, [{ param: 'LO_ALM', limit: TSLL + 50, priority: 'WARNING' }, { param: 'LO_LO_ALM', limit: TSLL, priority: 'CRITICAL' }], () => hs120().pv, 0)
    .limits.gate = () => seq.atTemperature;

  // ── sequentie / BMS ──────────────────────────────────────────────────────────────────────────────────────────────────
  const io: BurnerIo = {
    flameA: 0, flameB: 0, airFlow: 0, blowerRunning: false, pFuelUp: 0, pFuelDown: 0, pVps: 0, pIa: 6, tChamber: 25, tChamberHH: false,
    tStack: 25, fvLowFire: false, fuelValvesClosed: true, ventsOpen: true, wasteClosed: true, eStop: false, loopNotCas: null,
    out: { blower: false, xv101a: false, xv101b: false, xv101c: true, xv102a: false, xv102b: false, xv102c: true, igniter: false, airForce: 0, fvForce: 0, ticSp: null, wasteRelease: false, wasteClose: true },
  };
  const totalVolume = to.zones.reduce((s, z) => s + z.V, 0);
  const seq = new BurnerSequence(ctx, 'SEQ-101', 'TO-101 burner sequence / BMS', U.TO, io, { ...DEFAULT_SEQ_CFG, purgeVolume: totalVolume, ...seqCfg });

  // ── discrete devices ─────────────────────────────────────────────────────────────────────────────────────────────────
  const dc = (tag: string, desc: string, unit: string, kind: 'VALVE' | 'MOTOR', c: DiscreteCfg, init: 0 | 1, bms = true): DiscreteDevice => {
    const d = plant.addModule(new DiscreteDevice(ctx, tag, desc, unit, kind, c, init));
    if (bms) { d.target = 'CAS'; d.lockText = () => 'Bediend door SEQ-101 (BMS)'; }
    return d;
  };
  const bmsValves: [DiscreteDevice, GasValve, keyof BurnerIo['out']][] = [
    [dc('XV-101A', 'Main gas SSOV 1', U.FUEL, 'VALVE', VALVE_CFG, 0), to.ngXvA, 'xv101a'],
    [dc('XV-101B', 'Main gas SSOV 2', U.FUEL, 'VALVE', VALVE_CFG, 0), to.ngXvB, 'xv101b'],
    [dc('XV-101C', 'Main gas vent', U.FUEL, 'VALVE', VENT_CFG, 1), to.ngVent, 'xv101c'],
    [dc('XV-102A', 'Pilot gas SSOV 1', U.FUEL, 'VALVE', VALVE_CFG, 0), to.pilotXv, 'xv102a'],
    [dc('XV-102B', 'Pilot gas SSOV 2', U.FUEL, 'VALVE', VALVE_CFG, 0), to.pilotXvB, 'xv102b'],
    [dc('XV-102C', 'Pilot gas vent', U.FUEL, 'VALVE', VENT_CFG, 1), to.pilotVent, 'xv102c'],
  ];
  const hei = dc('XMR-111', 'High energy igniter', U.TO, 'VALVE', IGN_CFG, 0);
  const blower = dc('B-101', 'Combustion air blower', U.AIR, 'MOTOR', MOTOR_CFG, 0, false);
  blower.conditions.push({ id: 'IA', text: 'Instrument air low (PT-103)', blocking: () => pv('PT-103') < 4, bypassed: false });
  const wasteDcs = to.waste.map((w) => {
    const d = dc(`XV-${w.cfg.tag}`, `${w.cfg.name} isolation`, U.WG, 'VALVE', { ...VALVE_CFG, transitTime: 4 }, 0, false);
    d.conditions.push(
      { id: 'PERM', text: 'Waste entry permissive (TO-101 at temperature, TT-121)', blocking: () => d.sp === 0 && !io.out.wasteRelease, bypassed: false },
      { id: 'BMS', text: 'BMS: burner not in run / TRIP', blocking: () => io.out.wasteClose || seq.tripped, bypassed: false },
      { id: 'TSLL', text: `Chamber temperature low-low (TY-120 < ${TSLL} °C): destruction not guaranteed`, blocking: () => tsll.active, bypassed: false },
    );
    return { d, w };
  });

  // ── regelingen ───────────────────────────────────────────────────────────────────────────────────────────────────────
  const aiPv = (a: AnalogInput) => () => ({ pv: a.pv, status: a.status });
  const tic = plant.addModule(new Pid(ctx, 'TIC-120', 'Combustion chamber temperature', U.TO, 'degC', 0, 1400, hs120, [], { kp: 3, ti: 240, direct: false }, { sp: 850, out: 50, mode: 'AUTO' }));
  const aic = plant.addModule(new Pid(ctx, 'AIC-123', 'O2 control (excess air)', U.TO, '%', 0, 25, aiPv(at123), [], { kp: 0.5, ti: 60, direct: false }, { sp: 3, out: 0, mode: 'AUTO' }));
  const fic101 = plant.addModule(new Pid(ctx, 'FIC-101', 'Fuel gas flow control', U.FUEL, 'Nm3/h', 0, 250, aiPv(plant.ai('FT-101')), [], { kp: 1, ti: 5, direct: false }, { sp: 0, out: 0, mode: 'CAS' }));
  const fic110 = plant.addModule(new Pid(ctx, 'FIC-110', 'Combustion air flow control', U.AIR, 'Nm3/h', 0, 8000, aiPv(plant.ai('FT-110')), [], { kp: 1, ti: 5, direct: false }, { sp: 0, out: 0, mode: 'CAS' }));
  /** FY-120A/B: split range TIC → gasvraag en extra lucht */
  const gasDemand = (): number => Math.max(NG_MIN, ((tic.out - 50) / 50) * NG_MAX);
  const extraAir = (): number => (Math.max(0, 50 - tic.out) / 50) * AIR_EXTRA_MAX;
  /** FY-110: luchtbehoefte aardgas + hoge keuze (TIC-koellucht, AIC) */
  const airDemand = (): number => Math.max(AIR_MIN, pv('FT-101') * AFR * (1 + AIR_MARGIN) + Math.max(extraAir(), (aic.out / 100) * AIR_EXTRA_MAX));
  tic.casSpProvider = () => io.out.ticSp ?? tic.sp;
  tic.track = () => (seq.released ? null : 50);
  aic.track = () => (seq.atTemperature ? null : 0); // O2-trim enkel in RUN (stap 095)
  fic101.casSpProvider = () => gasDemand();
  fic101.track = () => io.out.fvForce ?? (seq.released ? null : 0);
  fic110.casSpProvider = () => io.out.airForce ?? airDemand();
  fic110.track = () => (blower.pv === 1 ? null : 0);
  for (const p of [tic, aic, fic101, fic110]) {
    for (const [lbl, g] of [['PV', () => p.pv], ['SP', () => p.sp], ['OUT', () => p.out]] as const) {
      plant.historian.register({ path: `${p.tag}/${lbl}`, module: p.tag, label: lbl, eu: lbl === 'OUT' ? '%' : p.eu, lo: lbl === 'OUT' ? 0 : p.lo, hi: lbl === 'OUT' ? 100 : p.hi, get: g });
    }
  }
  plant.addModule(seq);
  let ticRemote = false;
  const tsll = { timer: 0, active: false };
  const modeDefs = new Map<string, AlarmDef>();
  const modeDef = (l: Pid): AlarmDef => {
    let d = modeDefs.get(l.tag);
    if (!d) { d = { module: l.tag, param: 'MODE', description: l.description, unit: l.unit, area: ctx.area, node: ctx.node, type: 'PROCESS', priority: 'WARNING' }; modeDefs.set(l.tag, d); }
    return d;
  };
  plant.units.push(
    { tag: U.TO, description: 'Thermal oxidizer TO-101', area: 'TO_AREA', modules: ['TT-120A', 'TT-120B', 'TY-120', 'TT-121', 'TT-122', 'AT-123', 'BE-111A', 'BE-111B', 'TIC-120', 'AIC-123', 'SEQ-101', 'XMR-111'] },
    { tag: U.FUEL, description: 'Fuel gas skid', area: 'TO_AREA', modules: ['FT-101', 'PT-101', 'PT-102', 'PT-103', 'PT-104', 'FIC-101', 'XV-101A', 'XV-101B', 'XV-101C', 'XV-102A', 'XV-102B', 'XV-102C'] },
    { tag: U.AIR, description: 'Combustion air blower B-101', area: 'TO_AREA', modules: ['FT-110', 'SC-110', 'FIC-110', 'B-101'] },
    { tag: U.WG, description: 'Waste gas inlets', area: 'TO_AREA', modules: to.waste.flatMap((w) => [`FT-${w.cfg.tag}`, `PT-${w.cfg.tag}`, `XV-${w.cfg.tag}`]) },
    { tag: U.AN, description: 'Stack gas analysis AT-124', area: 'TO_AREA', modules: [...Object.keys(m).filter((k) => k.startsWith('AT-124')), 'AY-124-NOX', 'AY-124-CO', 'AY-124-SO2', 'AY-124-HCL'] },
  );

  // ── pre: DCS-uitgangen → actuatoren, model rekenen; post: terugmeldingen ───────────────────────────────────────────────
  plant.onPre((dt) => {
    // sequentie-ingangen uit de AI's (voting zoals de BMS)
    io.flameA = beA.status === 'GOOD' ? beA.pv : 0;
    io.flameB = beB.status === 'GOOD' ? beB.pv : 0;
    io.airFlow = pv('FT-110');
    io.blowerRunning = blower.pv === 1 && pv('SC-110') > 5;
    io.pFuelUp = pv('PT-101');
    io.pFuelDown = pv('PT-102');
    io.pVps = pv('PT-104');
    io.pIa = pv('PT-103');
    io.tChamber = hs120().pv;
    io.tChamberHH = ttA.pv > 1100 && ttB.pv > 1100;
    io.tStack = pv('TT-121');
    io.fvLowFire = Math.abs(to.ngFcv.vsp * 100 - seq.cfg.lowFirePos) < 5;
    io.fuelValvesClosed = [to.ngXvA, to.ngXvB, to.pilotXv, to.pilotXvB].every((v) => v.closed);
    io.ventsOpen = to.ngVent.open && to.pilotVent.open;
    io.wasteClosed = to.waste.every((w) => w.xv.closed);
    io.eStop = esd.hs100;
    // BMS → kleppen
    for (const [d, , key] of bmsValves) d.casCommand(io.out[key] ? 1 : 0);
    hei.casCommand(io.out.igniter ? 1 : 0);
    if (seq.step >= 20 && seq.step <= 150 || seq.step === 1) blower.casCommand(io.out.blower ? 1 : 0);
    else if (blower.target === 'CAS') { blower.setMode('AUTO'); blower.sp = blower.casSp; }
    // TIC naar CAS bij het begin van het opwarmen (SP uit de sequentie), daarna AUTO. Schakelt de operator tijdens het
    // opwarmen een kring uit CAS, dan wordt die NIET teruggedwongen: SEQ-101 gaat in HOLD tot de kring terug in CAS staat.
    if (io.out.ticSp !== null && !ticRemote) tic.setMode('CAS');
    ticRemote = io.out.ticSp !== null;
    if (io.out.ticSp === null && tic.target === 'CAS') { tic.setMode('AUTO'); }
    io.loopNotCas = seq.step >= 80 && seq.step <= 90 ? ([tic, fic101, fic110].find((l) => l.target !== 'CAS')?.tag ?? null) : null;
    // TSLL: kamer te koud voor een gegarandeerde destructie → afgassen dicht (10 s vertraging, vrijgave opnieuw vanaf 800 °C)
    tsll.timer = hs120().pv < TSLL && seq.step === 95 ? tsll.timer + dt : 0;
    if (tsll.timer > 10) tsll.active = true;
    if (hs120().pv >= TSLL + 20 || seq.step !== 95) tsll.active = false;
    // modusbewaking: een regelkring buiten zijn normale modus terwijl de brander vuurt
    for (const [l, normal] of [[tic, seq.step < 95 ? 'CAS' : 'AUTO'], [fic101, 'CAS'], [fic110, 'CAS'], [aic, 'AUTO']] as const) {
      const firing = seq.step >= 80 && seq.step <= 95 && !seq.tripped && (l !== aic || seq.step === 95);
      plant.alarms.set(modeDef(l), firing && l.target !== normal, `${l.tag} in ${l.target} (normaal ${normal})`, null);
    }
    // opwarmen: geen koellucht via de split range (TIC-uitgang ≥ 50 %), anders blaast de koude vlam uit
    tic.outLo = seq.step >= 80 && seq.step < 95 ? 50 : 0;
    // DCS → model
    for (const [d, v] of bmsValves) v.signal = d.sp;
    to.igniter = hei.sp === 1;
    to.fdFan.run = blower.sp === 1 && !blower.blockOn;
    to.fdFan.speedCmd = fic110.out / 100;
    to.ngFcv.signal = fic101.out / 100;
    for (const { d, w } of wasteDcs) w.xv.signal = d.sp;
    to.step(dt);
  });
  plant.onPost(() => {
    for (const [d, v] of bmsValves) d.position = v.vsp;
    hei.position = to.igniter ? 1 : 0;
    blower.position = to.fdFan.speed > 0.05 ? Math.max(blower.position, to.fdFan.run ? 1 : 0) * (to.fdFan.run ? 1 : 0) : 0;
    if (to.fdFan.run && to.fdFan.speed > 0.05) blower.position = 1;
    for (const { d, w } of wasteDcs) d.position = w.xv.vsp;
  });

  const world: ToWorld = { plant, to, seq, io, esd, cfg, notes: {} };
  if (state === 'hot') initHotWorld(world);
  else { to.initCold(); resetAis(world); }
  return world;
}

/** alle AI-filters op de actuele transmitterwaarde zetten */
export function resetAis(w: ToWorld): void {
  for (const m of w.plant.modules.values()) if (m instanceof AnalogInput) m.reset();
}

/** warme toestand: brander in bedrijf op 850 °C, beide afgassen in dienst, regelingen in automaat */
export function initHotWorld(w: ToWorld): void {
  const { to, seq, plant, io } = w;
  to.burner.mainFlame = true;
  const set = (v: GasValve, x: number): void => { v.signal = x; v.vsp = x; };
  set(to.ngXvA, 1); set(to.ngXvB, 1); set(to.ngVent, 0); set(to.ngFcv, 0.6);
  for (const x of to.waste) set(x.xv, 1);
  to.fdFan.run = true; to.fdFan.speed = 0.35; to.fdFan.speedCmd = 0.35;
  Object.assign(io.out, { blower: true, xv101a: true, xv101b: true, xv101c: false, xv102a: false, xv102b: false, xv102c: true, igniter: false, airForce: null, fvForce: null, ticSp: null, wasteRelease: true, wasteClose: false });
  seq.step = 95;
  for (const tag of ['XV-101A', 'XV-101B']) { const d = plant.dc(tag); d.sp = 1; d.casSp = 1; d.position = 1; }
  { const d = plant.dc('XV-101C'); d.sp = 0; d.casSp = 0; d.position = 0; }
  { const d = plant.dc('B-101'); d.target = 'CAS'; d.sp = 1; d.casSp = 1; d.position = 1; }
  for (const x of to.waste) { const d = plant.dc(`XV-${x.cfg.tag}`); d.sp = 1; d.position = 1; }
  to.initHot(); // na het zetten van de actuatoren: transmitters tonen direct de warme toestand
  to.burner.scanners = [80, 75];
  to.updateInstrumentsNow();
  resetAis(w);
  plant.pid('TIC-120').ix = 60;
  plant.pid('FIC-110').ix = 35;
  plant.pid('FIC-101').ix = 60;
  // inregelen (10 min) en daarna alarmen/journaal leegmaken zodat het scenario schoon begint
  seq.frozen = true;
  for (let i = 0; i < 1200; i++) { if (i === 40) seq.frozen = false; plant.tick(0.5); }
  for (const a of [...plant.alarms.alarms.values()]) if (!a.acked) plant.alarms.ack(a.id);
  plant.journal.records.length = 0;
  // inregelperiode niet in de historian tonen: alleen het laatste sample behouden
  const hist = plant.historian;
  const keep = hist.times.length - 1;
  if (keep > 0) { hist.times.splice(0, keep); for (const ser of hist.series.values()) ser.splice(0, keep); }
}

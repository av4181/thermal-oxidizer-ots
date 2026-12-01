/**
 * Demonstratie / rooktest van het procesmodel zonder DCS: een eenvoudige "automatische operator" volgt de
 * Zeeco-regelfilosofie (P&ID C0102) en doorloopt een koude opstart:
 *   blower → spoelen → waakvlam → hoofdvlam (laagvuur) → opwarmen → afgassen in dienst.
 * Regeling (vereenvoudigd): TIC (keuze TT-120A/B) split range
 *   50–100 % → aardgas-SP (FIC-101) ;  0–50 % omgekeerd → extra (koel)lucht
 *   lucht-SP (FIC-110 → VFD) = stoichiometrische lucht voor het aardgas × marge + max(extra lucht TIC, O2-regelaar AIC-123)
 *   npm run demo
 */
import { ThermalOxidizer, kToC } from '../src/model';

class PI {
  i: number;
  constructor(public kp: number, public ti: number, public lo = 0, public hi = 1, init = 0) { this.i = init; }
  run(sp: number, pv: number, dt: number, reverse = false): number {
    const e = reverse ? pv - sp : sp - pv;
    this.i = Math.min(this.hi, Math.max(this.lo, this.i + (this.kp * e * dt) / this.ti));
    return Math.min(this.hi, Math.max(this.lo, this.i + this.kp * e));
  }
}

const to = new ThermalOxidizer();
to.initCold();
const dt = 0.5;
const pv = (t: string): number => to.meas[t].value;
const log = (msg: string): void => console.log(`${(to.t / 60).toFixed(1).padStart(6)} min | ${msg}`);
const status = (): string =>
  `TT-120 ${pv('TT-120A').toFixed(0)} TT-121 ${pv('TT-121').toFixed(0)} °C | air ${pv('FT-110').toFixed(0)} NG ${pv('FT-101').toFixed(0)} Nm³/h | O2 ${pv('AT-123').toFixed(1)} % | ` +
  `BE ${pv('BE-111A').toFixed(0)}/${pv('BE-111B').toFixed(0)} | P ${to.chamberPressure.toFixed(1)} mbarg | CO ${to.stackRaw.CO?.toFixed(1)} NOx ${to.stackRaw.NOX?.toFixed(0)} mg/Nm³`;
const run = (sec: number, each?: () => void): void => { for (let i = 0; i < sec / dt; i++) { each?.(); to.step(dt); } };

const AFR = 9.7; // stoichiometrische lucht/gas Nm³/Nm³
const tic = new PI(1.0, 240, 0, 100, 60); // % uitgang
const fic101 = new PI(0.004, 5, 0, 1, 0.6); // aardgas → FV-101
const fic110 = new PI(0.00015, 4, 0.1, 1, 0.15); // lucht → VFD
const aic = new PI(80, 120, 0, 3000, 0); // O2 → extra lucht Nm³/h (laag O2 → meer lucht)
let tSp = 0;
const NG_MAX = 200, AIR_EXTRA_MAX = 3000;
const control = (ramp = 4): void => {
  tSp = Math.min(850, tSp + (ramp / 60) * dt);
  const out = tic.run(tSp, pv('TT-120A'), dt); // REV: te koud → uitgang omhoog
  const ngSp = Math.max(0.25, (out - 50) / 50) * NG_MAX; // 50–100 % → gas (minimaal laagvuur 25 %)
  const extraTic = (Math.max(0, 50 - out) / 50) * AIR_EXTRA_MAX; // 0–50 % → koellucht
  const extraO2 = aic.run(3, pv('AT-123'), dt);
  const airSp = Math.max(800, pv('FT-101') * AFR * 1.1 + Math.max(extraTic, extraO2));
  to.ngFcv.signal = fic101.run(Math.min(ngSp, pv('FT-110') / (AFR * 1.05)), pv('FT-101'), dt);
  to.fdFan.speedCmd = fic110.run(airSp, pv('FT-110'), dt);
};

const t0 = performance.now();
log('blower B-101 start, spoelen 5 min op hoog debiet (FSH purge)');
to.fdFan.run = true; to.fdFan.speedCmd = 0.9;
run(300);
log(`${status()} | %LEL kamer ${to.chamberLEL.toFixed(2)}`);
to.fdFan.speedCmd = 0.15;
run(30);
log('waakvlam: XV-102A/B open, ventiel XV-102C dicht, HEI 10 s');
to.pilotVent.signal = 0; to.pilotXv.signal = 1; to.pilotXvB.signal = 1; to.igniter = true;
run(10);
to.igniter = false;
log(`waakvlam ${to.burner.pilotFlame ? 'AAN' : 'UIT'} | BE-111A/B ${pv('BE-111A').toFixed(0)}/${pv('BE-111B').toFixed(0)} %`);
log('hoofdgas: XV-101C dicht, XV-101A/B open, FV-101 laagvuur');
to.ngVent.signal = 0; to.ngXvA.signal = 1; to.ngXvB.signal = 1; to.ngFcv.signal = 0.55;
run(15);
log(`hoofdvlam ${to.burner.mainFlame ? 'AAN' : 'UIT'} | ${status()}`);
to.pilotXv.signal = 0; to.pilotXvB.signal = 0; to.pilotVent.signal = 1;
// opwarmen: TIC-uitgang begrensd op ≥ 50 % (geen koellucht); anders blaast de split range de koude vlam uit
tic.lo = 50;
tSp = pv('TT-120A');
// opwarmen tot de 'waste entry permissive' (kamer ≥ 800 °C en SP bereikt)
while (pv('TT-120A') < 820 || tSp < 850) { run(1200, () => control(4)); log(`SP ${tSp.toFixed(0)} | ${status()} | hot face ${kToC(to.walls[3].hotFace).toFixed(0)} °C`); }
log('afgas R-701 dryer (XV-131) in dienst; TIC-uitgang weer 0–100 % (koellucht toegestaan)');
tic.lo = 0;
to.waste[1].xv.signal = 1;
run(600, () => control());
log(status());
log('afgas Organoleptic tower (XV-130) in dienst');
to.waste[0].xv.signal = 1;
for (let k = 0; k < 3; k++) {
  run(900, () => control());
  log(`${status()} | FT-130 ${pv('FT-130').toFixed(0)} FT-131 ${pv('FT-131').toFixed(0)} Nm³/h | DRE hexaan ${(100 * to.dre('C6H14')).toFixed(4)} % | τ ${to.residenceTime.toFixed(2)} s`);
}
log(`gebeurtenissen: ${to.events.map((e) => `${(e.t / 60).toFixed(1)} min ${e.msg}`).join(' | ')}`);
console.log(`rekentijd ${((performance.now() - t0) / 1000).toFixed(1)} s voor ${(to.t / 3600).toFixed(2)} h procestijd`);
console.log('schoorsteen (ruw, mg/Nm³ droog):', Object.fromEntries(Object.entries(to.stackRaw).map(([k, v]) => [k, +v.toFixed(2)])));

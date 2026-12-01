/**
 * Demonstratie / rooktest van het procesmodel zonder DCS: een eenvoudige "automatische operator" met PI-regelaars
 * doorloopt een koude opstart: fans → spoelen → waakvlam → hoofdvlam → opwarmen → afgassen in → ketel op druk.
 *   npm run demo
 * De regelingen hier zijn bewust simpel (geen BMS); de echte regel- en beveiligingslogica komt in src/dcs.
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
const m = to.meas;
const pv = (t: string): number => m[t].value;
const log = (msg: string): void => console.log(`${(to.t / 60).toFixed(1).padStart(6)} min | ${msg}`);
const status = (): string =>
  `T1 ${pv('TT-101').toFixed(0)} T3 ${pv('TT-103').toFixed(0)} °C | P ${pv('PT-101').toFixed(1)} mbarg | air ${pv('FT-101').toFixed(0)} NG ${pv('FT-102').toFixed(0)} Nm³/h | O2 ${pv('AT-101').toFixed(1)} % | UV ${pv('BE-101').toFixed(0)} | ` +
  `WHB ${pv('TT-201').toFixed(0)} °C ${pv('PT-201').toFixed(1)} barg L ${pv('LT-201').toFixed(0)} % ${pv('FT-201').toFixed(2)} t/h | CO ${to.stackRaw.CO?.toFixed(1)} NOx ${to.stackRaw.NOX?.toFixed(0)} SO2 ${to.stackRaw.SO2?.toFixed(0)} mg/Nm³`;
const run = (sec: number, each?: () => void): void => { for (let i = 0; i < sec / dt; i++) { each?.(); to.step(dt); } };

// regelaars
const pPI = new PI(-0.04, 5, 0.2, 1, 0.5); // kamerdruk → ID-fan toerental
const lPI = new PI(0.03, 120, 0, 1, 0); // trommelniveau → voedingswaterklep
const tPI = new PI(0.5, 150, 30, 220, 60); // kamertemperatuur → aardgasdebiet-SP [Nm³/h]
const fPI = new PI(0.004, 5, 0, 1, 0.6); // aardgasdebiet → FV-NG
const aPI = new PI(0.0006, 4, 0.1, 1, 0.3); // luchtdebiet → FV-AIR
const oPI = new PI(0.03, 90, 0.85, 1.6, 1.1); // O2-trim op de lucht/gas-verhouding
const sPI = new PI(0.1, 60, 0, 1, 0); // trommeldruk → stoomklep
const AFR = 9.7; // stoich. lucht/gas (Nm³/Nm³) voor H-gas
let tSp = 0;
let o2Trim = false, wasteIn = false;
const pressure = (): void => { to.idFan!.speedCmd = pPI.run(-2, pv('PT-101'), dt); };
const drum = (): void => { to.boiler!.fwValve.signal = lPI.run(50, pv('LT-201'), dt); };
const combustion = (): void => {
  tSp = Math.min(850, tSp + (3 / 60) * dt);
  const ngSp = tPI.run(tSp, pv('TT-103'), dt);
  const trim = o2Trim ? oPI.run(3.5, pv('AT-101'), dt, true) : 1.6;
  // kruisbegrenzing: gas niet meer dan de lucht toelaat, lucht minstens wat het gas vraagt (en minimaal 900 Nm³/h)
  // met afgas A (lucht + VOC) in dienst komt de zuurstof uit het afgas: brander op minimale (koel)lucht, geen kruisbegrenzing
  const airSp = wasteIn ? 700 : Math.max(900, ngSp * AFR * trim, pv('FT-102') * AFR * 1.05);
  const ngLim = wasteIn ? ngSp : Math.min(ngSp, pv('FT-101') / (AFR * 1.05));
  to.ngFcv.signal = fPI.run(ngLim, pv('FT-102'), dt);
  to.airValve.signal = aPI.run(airSp, pv('FT-101'), dt);
  pressure(); drum();
  if (pv('PT-201') > 1) to.boiler!.steamValve.signal = sPI.run(10, pv('PT-201'), dt, true);
};

const t0 = performance.now();
log('ID-fan en FD-fan starten, spoelen (5 min, ~5 volumewisselingen)');
to.idFan!.run = true; to.fdFan.run = true; to.fdFan.speedCmd = 0.9; to.airValve.signal = 0.7;
run(300, () => { pressure(); drum(); });
log(status());
to.airValve.signal = 0.25;
run(30, pressure);
log('waakvlam: ontsteker + XV-PILOT (10 s)');
to.igniter = true; to.pilotXv.signal = 1;
run(10, pressure);
to.igniter = false;
log(`waakvlam ${to.burner.pilotFlame ? 'AAN' : 'UIT'} | UV ${pv('BE-101').toFixed(0)} %`);
log('hoofdgas: XV-NG-A/B open, laagvuur');
to.ngXvA.signal = 1; to.ngXvB.signal = 1; to.ngFcv.signal = 0.6;
run(15, pressure);
log(`hoofdvlam ${to.burner.mainFlame ? 'AAN' : 'UIT'} | ${status()}`);
to.pilotXv.signal = 0;
tSp = pv('TT-103');
for (let k = 0; k < 9; k++) {
  run(1200, combustion);
  if (pv('TT-103') > 700) o2Trim = true;
  log(`SP ${tSp.toFixed(0)} | ${status()} | hot face ${kToC(to.walls[2].hotFace).toFixed(0)} °C`);
}
log('afgas B (procesafgas) in dienst');
to.waste[1].xv.signal = 1;
run(600, () => { to.waste[1].fcv.signal = Math.min(0.85, to.waste[1].fcv.signal + dt / 300); combustion(); });
log(status());
log('afgas A (VOC-lucht) langzaam in dienst; verbrandingslucht naar minimum (afgas A levert de O2)');
to.waste[0].xv.signal = 1;
run(1800, () => { to.waste[0].fcv.signal = Math.min(0.3, to.waste[0].fcv.signal + dt / 1200); if (to.waste[0].fcv.signal > 0.2) wasteIn = true; combustion(); });
for (let k = 0; k < 3; k++) {
  run(900, combustion);
  log(`${status()} | WG-A ${pv('FT-WG-A').toFixed(0)} Nm³/h ${pv('AT-WG-A-LEL').toFixed(1)} %LEL | DRE tolueen ${(100 * to.dre('C7H8')).toFixed(4)} % | τ ${to.residenceTime.toFixed(2)} s`);
}
log(`gebeurtenissen: ${to.events.map((e) => `${(e.t / 60).toFixed(1)} min ${e.msg}`).join(' | ')}`);
console.log(`rekentijd ${((performance.now() - t0) / 1000).toFixed(1)} s voor ${(to.t / 3600).toFixed(2)} h procestijd`);
console.log('schoorsteen (ruw, mg/Nm³ droog):', Object.fromEntries(Object.entries(to.stackRaw).map(([k, v]) => [k, +v.toFixed(2)])));

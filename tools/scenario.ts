/**
 * Scenario headless draaien (zonder HMI):
 *   npm run scenario -- S3-WASTE-UPSET          (zonder ingrepen: wat gebeurt er als de operator niets doet?)
 *   npm run scenario -- S3-WASTE-UPSET --auto   (met de modeloperator uit tools/autopilot.ts)
 */
import { ScenarioEngine } from '../src/scenarios/engine';
import { SCENARIOS } from '../src/scenarios/library';
import { AUTOPILOTS } from './autopilot';

declare const process: { argv: string[]; exit(code: number): never };

const id = process.argv[2] ?? 'S3-WASTE-UPSET';
const auto = process.argv.includes('--auto');
const found = SCENARIOS.find((s) => s.id === id || s.id.startsWith(id));
if (!found) {
  console.log(`Onbekend scenario. Beschikbaar: ${SCENARIOS.map((s) => s.id).join(', ')}`);
  process.exit(1);
}
const def = found;
const t0 = performance.now();
const e = new ScenarioEngine(def);
const { plant, seq } = e.t;
const pv = (t: string): number => plant.ai(t).pv;
console.log(`${def.title}${auto ? ' – met modeloperator' : ' – zonder ingrepen'}\n${def.briefing}\n`);
let lastLog = 0, lastStep = -1, nextPrint = 0;
while (!e.finished) {
  if (auto) AUTOPILOTS[def.id]?.(e);
  plant.tick(0.5);
  for (; lastLog < e.log.length; lastLog++) console.log(`  [${(e.log[lastLog].time / 60).toFixed(1).padStart(6)} min] ${e.log[lastLog].text}`);
  if (seq.step !== lastStep || e.elapsed >= nextPrint) {
    lastStep = seq.step;
    nextPrint = e.elapsed + Math.max(300, def.maxTime / 20);
    console.log(
      `${(e.elapsed / 60).toFixed(1).padStart(6)} min | SEQ ${String(seq.step).padStart(3, '0')} ${seq.stepName.padEnd(28)} | TY-120 ${pv('TY-120').toFixed(0)} °C TT-121 ${pv('TT-121').toFixed(0)} | ` +
        `FT-101 ${pv('FT-101').toFixed(0)} FT-110 ${pv('FT-110').toFixed(0)} FT-130 ${pv('FT-130').toFixed(0)} FT-131 ${pv('FT-131').toFixed(0)} Nm³/h | O2 ${pv('AT-123').toFixed(1)} % | ` +
        `NOx ${pv('AY-124-NOX').toFixed(0)} CO ${pv('AY-124-CO').toFixed(0)} SO2 ${pv('AY-124-SO2').toFixed(0)} HCl ${pv('AY-124-HCL').toFixed(1)} mg/Nm³ (11 % O2)`,
    );
  }
}
console.log('\nNabespreking:\n' + e.debrief().join('\n'));
console.log(`\nrekentijd ${((performance.now() - t0) / 1000).toFixed(0)} s`);

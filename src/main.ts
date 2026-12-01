/**
 * TIJDELIJKE modeltestbank – geen DeltaV-HMI. Hiermee kan het procesmodel met de hand bediend worden (kleppen, fans, ontsteker)
 * terwijl de DCS-laag en de DeltaV Live-displays nog gebouwd worden.
 */
import { ThermalOxidizer, type GasValve } from './model';

const to = new ThermalOxidizer();
to.initCold();
let speed = 1;
let running = true;

const root = document.querySelector<HTMLDivElement>('#app')!;
root.innerHTML = `
<style>
  body { font: 13px system-ui, sans-serif; margin: 12px; background: #e9e9e9; }
  h1 { font-size: 16px; margin: 0 0 8px; }
  .grid { display: grid; grid-template-columns: 360px 1fr; gap: 12px; }
  fieldset { background: #fff; border: 1px solid #bbb; margin: 0 0 8px; }
  label { display: grid; grid-template-columns: 130px 1fr 44px; gap: 6px; align-items: center; margin: 2px 0; }
  table { border-collapse: collapse; background: #fff; }
  td { padding: 2px 8px; border-bottom: 1px solid #eee; font-variant-numeric: tabular-nums; }
  td.v { text-align: right; min-width: 70px; }
  .bad { color: #c00; } .ev { font-family: monospace; font-size: 12px; max-height: 180px; overflow: auto; background: #fff; padding: 4px; }
</style>
<h1>Thermal Oxidizer – procesmodel testbank <small>(tijdelijk; de DeltaV Live HMI volgt)</small></h1>
<div class="grid"><div id="ctl"></div><div><table id="meas"></table><h3>Gebeurtenissen</h3><div class="ev" id="ev"></div></div></div>`;

const ctl = root.querySelector('#ctl')!;
const group = (title: string): HTMLFieldSetElement => { const f = document.createElement('fieldset'); f.innerHTML = `<legend>${title}</legend>`; ctl.append(f); return f; };
const slider = (f: HTMLElement, label: string, get: () => number, set: (v: number) => void): void => {
  const l = document.createElement('label');
  l.innerHTML = `<span>${label}</span><input type="range" min="0" max="100" step="1"><span></span>`;
  const inp = l.querySelector('input')!, out = l.querySelectorAll('span')[1];
  inp.value = String(get() * 100);
  out.textContent = inp.value;
  inp.oninput = () => { set(+inp.value / 100); out.textContent = inp.value; };
  f.append(l);
};
const check = (f: HTMLElement, label: string, get: () => boolean, set: (v: boolean) => void): void => {
  const l = document.createElement('label');
  l.innerHTML = `<span>${label}</span><input type="checkbox"><span></span>`;
  const inp = l.querySelector('input')!;
  inp.checked = get();
  inp.onchange = () => set(inp.checked);
  f.append(l);
};
const valve = (f: HTMLElement, v: GasValve): void => slider(f, v.tag, () => v.signal, (x) => { v.signal = x; });

const sim = group('Simulatie');
const sp = document.createElement('label');
sp.innerHTML = `<span>snelheid</span><select><option>1</option><option>5</option><option>10</option><option>30</option></select><span></span>`;
sp.querySelector('select')!.onchange = (e) => { speed = +(e.target as HTMLSelectElement).value; };
sim.append(sp);
check(sim, 'lopen', () => running, (b) => { running = b; });
const btn = (f: HTMLElement, text: string, fn: () => void): void => { const b = document.createElement('button'); b.textContent = text; b.onclick = fn; f.append(b, ' '); };
btn(sim, 'koude start', () => to.initCold());
btn(sim, 'warme start', () => to.initHot());

const fans = group('Verbrandingslucht B-101');
check(fans, 'B-101 run', () => to.fdFan.run, (b) => { to.fdFan.run = b; });
slider(fans, 'VFD speed', () => to.fdFan.speedCmd, (x) => { to.fdFan.speedCmd = x; });
valve(fans, to.airValve);
const fg = group('Aardgas (C0101)');
for (const v of [to.ngXvA, to.ngVent, to.ngXvB, to.ngFcv]) valve(fg, v);
const pg = group('Waakvlam');
check(pg, 'HEI XMR-111', () => to.igniter, (b) => { to.igniter = b; });
for (const v of [to.pilotXv, to.pilotVent, to.pilotXvB]) valve(pg, v);
const wg = group('Afgassen');
for (const w of to.waste) { valve(wg, w.xv); if (w.fcv) valve(wg, w.fcv); }
if (to.boiler) { const b = group('Ketel'); for (const v of [to.boiler.fwValve, to.boiler.steamValve, to.boiler.bdValve]) valve(b, v); }

const table = root.querySelector<HTMLTableElement>('#meas')!;
const ev = root.querySelector<HTMLDivElement>('#ev')!;
let nEv = 0;
const render = (): void => {
  const rows = Object.values(to.meas).map((s) => `<tr><td>${s.tag}</td><td class="v ${s.good ? '' : 'bad'}">${s.value.toFixed(s.cfg.hi - s.cfg.lo > 200 ? 0 : 2)}</td></tr>`);
  rows.push(`<tr><td>vlam (waak/hoofd)</td><td class="v">${to.burner.pilotFlame ? 'P' : '-'} / ${to.burner.mainFlame ? 'M' : '-'}</td></tr>`);
  rows.push(`<tr><td>%LEL kamer (diagnose)</td><td class="v">${to.chamberLEL.toFixed(1)}</td></tr>`);
  rows.push(`<tr><td>kamerdruk mbarg (diagnose)</td><td class="v">${to.chamberPressure.toFixed(2)}</td></tr>`);
  rows.push(`<tr><td>CO / NOx mg/Nm³ (diagnose)</td><td class="v">${(to.stackRaw.CO ?? 0).toFixed(0)} / ${(to.stackRaw.NOX ?? 0).toFixed(0)}</td></tr>`);
  rows.push(`<tr><td>verblijftijd s (diagnose)</td><td class="v">${to.residenceTime.toFixed(2)}</td></tr>`);
  table.innerHTML = `<tr><td><b>t = ${(to.t / 60).toFixed(1)} min</b></td><td></td></tr>` + rows.join('');
  if (to.events.length !== nEv) { nEv = to.events.length; ev.innerHTML = to.events.map((e) => `${(e.t / 60).toFixed(1)} min  ${e.msg}`).reverse().join('<br>'); }
};
setInterval(() => {
  if (running) for (let i = 0; i < speed * 2; i++) to.step(0.5);
  render();
}, 1000);
render();
(window as unknown as { __to: ThermalOxidizer }).__to = to;

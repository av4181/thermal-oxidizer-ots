import { fmtTime } from '../dcs/clock';
import type { App } from './app';
import { clear, fmt, h } from './dom';
import { COLORS, TrendChart } from './trend';
import type { View } from './wm';

/**
 * Vaste trendgroepen per interessegebied (zoals de oorspronkelijke OTS): de operator kiest een gebied, geen losse tags.
 * Elke pen krijgt een eigen schaal (lo..hi) zodat verschillende eenheden in één venster leesbaar blijven; SP's zijn gestippeld.
 */
export interface Pen { tag: string; kind: 'AI' | 'PV' | 'SP' | 'OUT'; label: string; lo: number; hi: number }
export interface TrendGroup { id: string; title: string; note: string; span: number; pens: Pen[] }

const ai = (tag: string, label: string, lo: number, hi: number): Pen => ({ tag, kind: 'AI', label, lo, hi });
const pv = (tag: string, label: string, lo: number, hi: number): Pen => ({ tag, kind: 'PV', label, lo, hi });
const sp = (tag: string, label: string, lo: number, hi: number): Pen => ({ tag, kind: 'SP', label, lo, hi });

export const penPath = (p: Pen): string => (p.kind === 'AI' ? `${p.tag}/PV.CV` : `${p.tag}/${p.kind}`);

export const TREND_GROUPS: TrendGroup[] = [
  {
    id: 'TO', title: 'Kamer TO-101', span: 3600,
    note: 'Kamertemperatuur (TIC-120 PV/SP), schoorsteen TT-121, O2 en de split range-uitgang. Opwarmen: SP-helling 180 °C/h.',
    pens: [pv('TIC-120', 'T kamer', 0, 1200), sp('TIC-120', 'SP', 0, 1200), ai('TT-121', 'T schoorsteen', 0, 1200), ai('AT-123', 'O2 %', 0, 25), { tag: 'TIC-120', kind: 'OUT', label: 'TIC OUT %', lo: 0, hi: 100 }],
  },
  {
    id: 'BURN', title: 'Brander / lucht', span: 1800,
    note: 'Aardgas, verbrandingslucht en scannersignalen. Bij opstart: spoeldebiet 4500, ontstekingsdebiet 1000 Nm³/h.',
    pens: [pv('FIC-101', 'Aardgas', 0, 250), sp('FIC-101', 'SP gas', 0, 250), pv('FIC-110', 'Lucht', 0, 8000), sp('FIC-110', 'SP lucht', 0, 8000), ai('BE-111A', 'Scanner A', 0, 100), ai('PT-101', 'P gas', 0, 3000)],
  },
  {
    id: 'WG', title: 'Afgassen', span: 3600,
    note: 'Afgasdebieten en -drukken naast de kamertemperatuur: een koolwaterstofpiek in waste gas 2 doet de temperatuur stijgen en de TIC-uitgang dalen.',
    pens: [ai('FT-130', 'FT-130', 0, 5000), ai('FT-131', 'FT-131', 0, 1500), ai('PT-131', 'PT-131', 0, 300), pv('TIC-120', 'T kamer', 0, 1200), { tag: 'TIC-120', kind: 'OUT', label: 'TIC OUT %', lo: 0, hi: 100 }],
  },
  {
    id: 'EM', title: 'Emissies', span: 3600,
    note: 'Gerapporteerde emissies (droog, 11 % O2) en O2 in de schoorsteen.',
    pens: [ai('AY-124-NOX', 'NOx', 0, 400), ai('AY-124-CO', 'CO', 0, 400), ai('AY-124-SO2', 'SO2', 0, 200), ai('AY-124-HCL', 'HCl', 0, 50), ai('AT-124-O2', 'O2 nat', 0, 25)],
  },
];

/** Trendvenster met een groepskeuze, vaste pennen, tijdspanne en live-legenda. */
export function buildTrendGroups(app: App, start = 'TO'): View {
  const hist = app.plant.historian;
  let grp = TREND_GROUPS.find((g) => g.id === start) ?? TREND_GROUPS[0];
  const chart = new TrendChart(app, [], { axes: true, height: 260, span: grp.span });
  const spanSel = h('select', { onchange: () => { chart.span = Number(spanSel.value); chart.draw(); } },
    ...[['300', '5 min'], ['900', '15 min'], ['3600', '1 uur'], ['7200', '2 uur'], ['21600', '6 uur'], ['43200', '12 uur']].map(([v, l]) => h('option', { value: v }, l)));
  const note = h('div', { class: 'tg-note' });
  const legend = h('tbody');
  const tabs = h('div', { class: 'penbar' });
  const apply = (g: TrendGroup): void => {
    grp = g;
    chart.paths = g.pens.map(penPath);
    chart.scales = Object.fromEntries(g.pens.map((p) => [penPath(p), [p.lo, p.hi] as [number, number]]));
    chart.dashed = new Set(g.pens.filter((p) => p.kind === 'SP').map(penPath));
    chart.span = g.span; spanSel.value = String(g.span);
    note.textContent = g.note;
    clear(tabs);
    for (const t of TREND_GROUPS) tabs.append(h('button', { class: 'tbtn' + (t === g ? ' on' : ''), onclick: () => { apply(t); chart.draw(); } }, t.title));
  };
  apply(grp);
  const el = h('div', { class: 'phv trendgroups' },
    h('div', { class: 'toolbar' }, h('span', { class: 'k' }, 'Tijdspanne:'), spanSel), tabs, note, chart.el,
    h('table', { class: 'areas' }, h('thead', null, h('tr', null, h('th', null, ''), h('th', null, 'Pen'), h('th', null, 'Waarde'), h('th', null, 'Schaal'))), legend));
  return {
    el,
    refresh: () => {
      chart.draw();
      clear(legend);
      grp.pens.forEach((p, i) => {
        const m = hist.params.get(penPath(p));
        legend.append(h('tr', null,
          h('td', null, h('span', { style: `display:inline-block;width:12px;height:12px;background:${COLORS[i % COLORS.length]};border-radius:2px${p.kind === 'SP' ? ';opacity:.6' : ''}` })),
          h('td', null, `${p.label} (${p.tag}${p.kind === 'SP' ? ' SP' : ''})`), h('td', null, m ? `${fmt(m.get(), Math.abs(m.get()) < 1 ? 3 : 1)} ${m.eu}` : '–'), h('td', null, `${p.lo}…${p.hi}`)));
      });
      void fmtTime;
    },
    dispose: () => chart.dispose(),
  };
}

import type { App } from './app';
import { fmt, h, s } from './dom';

/**
 * Tekenkit in de stijl van de Europoort DeltaV Live-displays: dunne grijze leidingen, gestippelde gebiedskaders met
 * label linksboven, blauwgrijze connectorvlakken (navigatie naar een ander display), gecentreerde vetgedrukte titel.
 */
export const pts = (p: number[]): string => p.reduce((a, v, i) => a + (i % 2 ? `,${v}` : `${i ? ' ' : ''}${v}`), '');

/** leiding (polyline) met optionele pijl op het einde */
export function line(p: number[], cls = '', arrow = false): SVGElement {
  const g = s('g', { class: `pl ${cls}` }, s('polyline', { points: pts(p) }));
  if (arrow && p.length >= 4) {
    const n = p.length;
    const [x1, y1, x2, y2] = [p[n - 4], p[n - 3], p[n - 2], p[n - 1]];
    const a = Math.atan2(y2 - y1, x2 - x1);
    const tip = (dx: number, dy: number) => `${x2 + dx * Math.cos(a) - dy * Math.sin(a)},${y2 + dx * Math.sin(a) + dy * Math.cos(a)}`;
    g.append(s('polygon', { points: `${tip(0, 0)} ${tip(-11, -5)} ${tip(-11, 5)}`, class: 'pl-arrow' }));
  }
  return g;
}

/** signaallijn (gestippeld) voor regelschema's */
export const sig = (p: number[]): SVGElement => s('polyline', { points: pts(p), class: 'sigl' });

export const text = (x: number, y: number, t: string, cls = 'glabel', anchor = 'start'): SVGElement => s('text', { x, y, class: cls, 'text-anchor': anchor }, t);

/** gestippeld gebiedskader met label linksboven (zoals "VP2-PIG", "PPL2-MIDDEN") */
export function area(x: number, y: number, w: number, ht: number, label: string): SVGElement {
  return s('g', { class: 'area' }, s('rect', { x, y, width: w, height: ht, class: 'area-r' }), text(x + 6, y + 15, label, 'area-l'));
}

/** connector (blauwgrijs vlak) – klik opent het doel-display */
export function connector(app: App, x: number, y: number, w: number, label: string, target?: string, vertical = false): SVGElement {
  const ht = 24;
  const g = s('g', { class: 'conn' + (target ? ' nav' : '') },
    vertical ? s('rect', { x, y, width: ht, height: w }) : s('rect', { x, y, width: w, height: ht }),
    vertical
      ? s('text', { x: x + 16, y: y + w / 2, 'text-anchor': 'middle', transform: `rotate(-90 ${x + 16} ${y + w / 2})` }, label)
      : s('text', { x: x + w / 2, y: y + 16, 'text-anchor': 'middle' }, label));
  if (target) g.addEventListener('click', () => app.showDisplay(target));
  return g;
}

/** titel bovenaan het display (HTML, gecentreerd) */
export const title = (t: string, w: number): HTMLElement => h('div', { class: 'dv-title', style: `width:${w}px` }, t);

/** kleur van een gaszone/vuurvaste wand op basis van de temperatuur (koud = grijs, 1000 °C = oranjerood) */
export function heat(tC: number): string {
  const f = Math.max(0, Math.min(1, (tC - 60) / 1000));
  const c0 = [196, 202, 212], c1 = [236, 148, 72], c2 = [214, 64, 40];
  const mix = (a: number[], b: number[], t: number) => a.map((v, i) => Math.round(v + (b[i] - v) * t));
  const c = f < 0.6 ? mix(c0, c1, f / 0.6) : mix(c1, c2, (f - 0.6) / 0.4);
  return `rgb(${c[0]},${c[1]},${c[2]})`;
}

/** waardevlak met rand (blauw = normaal, rood = alarm) voor berekende/interne waarden zonder module */
export function valueBox(x: number, y: number, w: number, label: string, get: () => string, opts: { alarm?: () => boolean; title?: string } = {}): { el: HTMLElement; refresh(): void } {
  const v = h('span', { class: 'vb-v' });
  const el = h('div', { class: 'vbox', style: `left:${x}px;top:${y}px;width:${w}px`, title: opts.title ?? '' }, h('div', { class: 'vb-l' }, label), v);
  return { el, refresh: () => { v.textContent = get(); el.classList.toggle('alm', !!opts.alarm?.()); } };
}

/** paneel (HTML) met kopstrook zoals de DeltaV Live-detailpanelen */
export function panel(x: number, y: number, w: number, ht: number, head: string, ...kids: (HTMLElement | null)[]): HTMLElement {
  return h('div', { class: 'dvp', style: `left:${x}px;top:${y}px;width:${w}px;${ht ? `height:${ht}px` : ''}` }, h('div', { class: 'dvp-h' }, head), h('div', { class: 'dvp-b' }, ...kids));
}

/** lamp + tekst (permissief / tripoorzaak) */
export function lamp(textStr: string): { el: HTMLElement; set(state: 'ok' | 'bad' | 'off' | 'fo', extra?: string): void } {
  const l = h('span', { class: 'lamp' });
  const t = h('span', { class: 'lamp-t' }, textStr);
  const x = h('span', { class: 'lamp-x' });
  const el = h('div', { class: 'lamp-row' }, l, t, x);
  return { el, set: (st, extra = '') => { l.className = `lamp ${st}`; x.textContent = extra; el.classList.toggle('fo', st === 'fo'); } };
}

/** horizontale balk met waarde en markeringen */
export function bar(w: number, lo: number, hi: number, marks: { v: number; cls?: string; title?: string }[] = []): { el: HTMLElement; set(v: number, txt?: string, cls?: string): void } {
  const fill = h('div', { class: 'hbar-f' });
  const txt = h('div', { class: 'hbar-t' });
  const pos = (v: number) => `${Math.max(0, Math.min(100, ((v - lo) / (hi - lo)) * 100))}%`;
  const el = h('div', { class: 'hbar', style: `width:${w}px` }, fill, ...marks.map((m) => h('div', { class: `hbar-m ${m.cls ?? ''}`, style: `left:${pos(m.v)}`, title: m.title ?? '' })), txt);
  return { el, set: (v, t, cls = '') => { fill.style.width = pos(v); fill.className = `hbar-f ${cls}`; txt.textContent = t ?? fmt(v, 0); } };
}

export const fmtT = (s: number): string => `${Math.floor(s / 60)}:${String(Math.floor(s % 60)).padStart(2, '0')}`;

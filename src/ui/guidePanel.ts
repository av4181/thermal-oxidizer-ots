import type { GuideStep } from '../scenarios/engine';
import type { App } from './app';
import { h } from './dom';

const mmss = (s: number): string => `${Math.floor(s / 3600)}:${String(Math.floor((s % 3600) / 60)).padStart(2, '0')}`;

/** leesbare live waarde van een tag (AI / regelaar / klep of motor / sequentie) */
export function readTag(app: App, tag: string): string {
  const m = app.plant.mod(tag);
  if (!m) return '–';
  if (m.kind === 'AI') { const a = app.plant.ai(tag); return `${a.pv.toFixed(Math.abs(a.pv) < 1 ? 3 : Math.abs(a.pv) < 10 ? 2 : Math.abs(a.pv) < 100 ? 1 : 0)} ${a.eu}`; }
  if (m.kind === 'PID') { const p = app.plant.pid(tag); const d = Math.abs(p.pv) < 10 ? 2 : Math.abs(p.pv) < 100 ? 1 : 0; return `PV ${p.pv.toFixed(d)} · SP ${p.sp.toFixed(d)} ${p.eu} · ${p.actual}`; }
  if (m.kind === 'DC') return app.plant.dc(tag).deviceState;
  if (m.kind === 'EM') return app.plant.em(tag).state;
  if (m.kind === 'SEQ') { const q = app.cat.seq; return `${String(q.step).padStart(3, '0')} ${q.stepName}${q.hold ? ' – HOLD' : ''}`; }
  return '–';
}

/**
 * Opstartgids: uitleg links (wat + waarom + bewaken) en de volledige volgorde rechts (status, opstartblad, kernwaarden).
 * Blijft zichtbaar bij elke navigatie, zodat de operator tussen schermen kan werken terwijl de uitleg zichtbaar blijft.
 */
export function buildGuide(app: App): { left: HTMLElement; right: HTMLElement; refresh(): void } {
  const e = app.scenario!;
  const g = e.def.guide!;
  const steps = g.steps;
  let sel: number | null = null; // door de operator gekozen stap; null = volg de actuele stap
  let key = '';
  const left = h('aside', { class: 'gd gd-left' });
  const right = h('aside', { class: 'gd gd-right' });
  let live: { el: HTMLElement; tag: string }[] = [];
  let keyEls: { el: HTMLElement; tag: string }[] = [];
  let condEls: { el: HTMLElement; ok: () => boolean }[] = [];
  let progEl: HTMLElement | null = null;

  const liveRow = (tag: string): HTMLElement => {
    const v = h('span', { class: 'gd-val' }, readTag(app, tag));
    live.push({ el: v, tag });
    return h('div', { class: 'gd-watch', title: app.plant.mod(tag)?.description ?? tag, onclick: () => app.openFaceplate(tag) }, h('span', { class: 'gd-tag' }, tag), v);
  };

  const status = (i: number): 'done' | 'cur' | 'todo' => (e.results[i].doneAt !== null ? 'done' : i === e.current ? 'cur' : 'todo');

  const build = (): void => {
    const cur = e.current;
    const idx = sel ?? Math.min(cur, steps.length - 1);
    const s: GuideStep = steps[idx];
    const ph = g.phases.find((p) => p.id === s.phase)!;
    live = []; keyEls = []; condEls = [];

    // ---------------- links: uitleg ----------------
    const finished = cur >= steps.length;
    const leftKids = [
      h('div', { class: 'gd-head' }, h('span', { class: 'gd-phase' }, ph.title), h('span', { class: 'gd-count' }, `stap ${idx + 1} / ${steps.length}`)),
      h('div', { class: 'gd-title' }, s.title),
      idx !== cur && !finished ? h('div', { class: 'gd-note' }, idx < cur ? 'Deze stap is al afgerond – je leest de uitleg terug.' : 'Deze stap komt later – je kijkt vooruit.') : null,
      finished ? h('div', { class: 'gd-ok' }, 'Alle stappen zijn afgerond. Bekijk de nabespreking in het scenariovenster.') : null,
      h('div', { class: 'gd-sec' }, h('div', { class: 'gd-lbl' }, 'Wat doe je?'), h('div', { class: 'gd-txt' }, s.doit)),
      h('div', { class: 'gd-sec why' }, h('div', { class: 'gd-lbl' }, 'Waarom?'), h('div', { class: 'gd-txt' }, s.why)),
      s.caution ? h('div', { class: 'gd-sec warn' }, h('div', { class: 'gd-lbl' }, 'Let op'), h('div', { class: 'gd-txt' }, s.caution)) : null,
      s.watch?.length ? h('div', { class: 'gd-sec' }, h('div', { class: 'gd-lbl' }, 'Bewaak (klik = faceplate)'), ...s.watch.map(liveRow)) : null,
      s.conds?.length ? h('div', { class: 'gd-sec' }, h('div', { class: 'gd-lbl' }, 'Voorwaarden om door te gaan'), ...s.conds.map((c) => {
        const li = h('div', { class: 'gd-cond' }); condEls.push({ el: li, ok: () => c.ok(e.t) });
        li.textContent = `○ ${c.label}`;
        return li;
      })) : null,
      s.ref ? h('div', { class: 'gd-ref' }, `Bron: ${s.ref}`) : null,
      h('div', { class: 'gd-btns' },
        s.screen ? h('button', { class: 'ots-btn accent', onclick: () => app.showDisplay(s.screen!) }, 'Open scherm ▸') : null,
        s.confirm && idx === cur && !finished ? h('button', { class: 'ots-btn', onclick: () => { e.confirm(s.id); } }, 'Bevestig ✓') : null,
      ),
      h('div', { class: 'gd-btns' },
        h('button', { class: 'ots-btn', disabled: idx === 0, onclick: () => { sel = idx - 1; key = ''; } }, '◀ vorige'),
        h('button', { class: 'ots-btn', disabled: idx >= steps.length - 1, onclick: () => { sel = idx + 1; key = ''; } }, 'volgende ▶'),
        sel !== null && sel !== cur ? h('button', { class: 'ots-btn', onclick: () => { sel = null; key = ''; } }, 'naar actuele stap') : null),
      h('details', { class: 'gd-phase-why' }, h('summary', null, `Waarom deze fase? – ${ph.title}`), h('div', { class: 'gd-txt' }, ph.why)),
    ];
    left.replaceChildren(...(leftKids.filter(Boolean) as Node[]));

    // ---------------- rechts: volgorde ----------------
    progEl = h('div', { class: 'gd-prog' });
    const list: HTMLElement[] = [];
    for (const p of g.phases) {
      list.push(h('div', { class: 'gd-pt' }, p.title));
      steps.forEach((st, i) => {
        if (st.phase !== p.id) return;
        const stt = status(i);
        list.push(h('div', { class: `gd-step ${stt}${i === idx ? ' sel' : ''}`, onclick: () => { sel = i; key = ''; } },
          h('span', { class: 'gd-ico' }, stt === 'done' ? '✓' : stt === 'cur' ? '▶' : '○'), h('span', null, st.title)));
      });
    }
    const keyRows = g.keyTags.map((tag) => {
      const v = h('span', { class: 'gd-val' }, readTag(app, tag));
      keyEls.push({ el: v, tag });
      return h('div', { class: 'gd-watch', title: app.plant.mod(tag)?.description ?? tag, onclick: () => app.openFaceplate(tag) }, h('span', { class: 'gd-tag' }, tag), v);
    });
    right.replaceChildren(
      h('div', { class: 'gd-head' }, h('span', { class: 'gd-phase' }, g.title ?? 'VOLGORDE'), progEl),
      h('div', { class: 'gd-intro' }, g.intro),
      h('details', { class: 'gd-det', open: true }, h('summary', null, 'Streefwaarden'),
        h('table', { class: 'gd-sheet' }, ...g.sheet.map((r) => h('tr', null, h('td', null, r.label), h('td', null, r.value))))),
      h('details', { class: 'gd-det', open: true }, h('summary', null, 'Kernwaarden (live)'), ...keyRows),
      h('div', { class: 'gd-list' }, ...list),
    );
  };

  const refresh = (): void => {
    const k = `${e.current}|${e.results.map((r) => (r.doneAt === null ? 0 : 1)).join('')}|${sel}|${e.confirmed.size}`;
    if (k !== key) { key = k; build(); }
    for (const c of condEls) { const ok = c.ok(); c.el.classList.toggle('ok', ok); c.el.textContent = c.el.textContent!.replace(/^[○✓]/, ok ? '✓' : '○'); }
    for (const l of [...live, ...keyEls]) l.el.textContent = readTag(app, l.tag);
    if (progEl) progEl.textContent = `${mmss(e.elapsed)} · ${Math.min(e.current, steps.length)}/${steps.length} · score ${e.percent}%`;
  };
  refresh();
  return { left, right, refresh };
}

import type { App } from './app';
import type { DisplayDef } from './displays';
import { fmt, h, makeStage, s, toast } from './dom';
import { aiGem, lineControlValveGem, lineValveGem, motorGem, type Gem } from './gems';
import { area, bar, fmtT, lamp, line, panel, text, title } from './draw';
import { STEP_NAMES } from '../dcs/burnerSequence';

const W = 1600, H = 900;

/** startketen (kolom 1), stopketen en TRIP-pad (kolom 2) */
const START_CHAIN = [10, 20, 30, 40, 50, 60, 65, 70, 75, 80, 85, 90, 95];
const STOP_CHAIN = [100, 110, 120, 130, 140, 150];
const TRIP_CHAIN = [1, 0];

/** korte omschrijving van wat de sequentie in elke stap doet (tooltip + infopaneel) */
const STEP_INFO: Record<number, string> = {
  0: 'TRIP. Alle brandstofkleppen dicht, ventielen open. Blower gestopt. Oorzaak wegnemen en RESET geven.',
  1: 'TRIP met draaiende blower: naspoelen van de kamer (5 volumewisselingen) voor een herstart.',
  10: 'Safe-start check: alle startvoorwaarden moeten groen zijn. START geeft de sequentie vrij.',
  20: 'Blower B-101 starten (VFD), wachten op terugmelding en luchtdebiet.',
  30: 'Lucht naar spoelpositie (FIC-110 SP = spoeldebiet).',
  40: 'Voorspoelen: 5 × kamervolume bij spoeldebiet, minimum 60 s. Tegelijk valve proving (VPS) van XV-101A/B.',
  50: 'Lucht naar ontstekingsdebiet, FV-101 naar laagvuurpositie.',
  60: 'Waakvlam: XV-102A/B open, ventiel XV-102C dicht, ontsteker aan. Veiligheidstijd (TFI) 10 s.',
  65: 'Waakvlam stabiel (ontsteker uit), vlambewaking actief.',
  70: 'Hoofdvlam: XV-101A/B open, ventiel XV-101C dicht. TFI hoofdvlam.',
  75: 'Hoofdvlam stabiel, waakvlam uit.',
  80: 'Opwarmen tot 500 °C met 180 °C/h (TIC-120 in CAS, SP-helling uit de sequentie). Staat TIC-120, FIC-101 of FIC-110 niet in CAS, dan gaat de sequentie in HOLD: de helling bevriest tot de kring terug in CAS staat.',
  85: 'Opwarmen tot 700 °C.',
  90: 'Opwarmen tot het setpoint (850 °C).',
  95: 'Op temperatuur: TIC-120 in AUTO, AIC-123 vrijgegeven, afgassen vrijgegeven zodra TT-121 ≥ 600 °C.',
  100: 'Stop: afgaskleppen dicht.',
  110: 'Afbouwen naar laagvuur.',
  120: 'Hoofdgas dicht (XV-101A/B), ventiel open.',
  130: 'Naspoelen van de kamer.',
  140: 'Afkoelen met lucht tot de kamer < 250 °C.',
  150: 'Blower stoppen; terug naar 010.',
};

export const bmsDisplay: DisplayDef = {
  id: 'BMS', nav: 'BMS', title: 'BURNER MANAGEMENT SYSTEM – SEQ-101 (BR-101)', revisions: ['EN 746-2'], unit: 'TO-101', units: ['FUEL-SKID', 'B-101'], level: 2, parent: 'OVERVIEW',
  build(app) {
    const { outer, stage } = makeStage(W, H);
    const svg = s('svg', { viewBox: `0 0 ${W} ${H}`, width: W, height: H, class: 'pid-svg' });
    const gems: Gem[] = [];
    const add = (g: Gem) => { gems.push(g); stage.append(g.el); };
    const w = app.cat, seq = w.seq, io = w.io, p = w.plant;

    svg.append(
      area(20, 40, 460, 850, 'SEQ-101 STEP CHAIN'),
      area(495, 40, 370, 300, 'COMMANDS'),
      area(880, 40, 300, 300, 'PRE-PURGE'),
      area(495, 355, 685, 535, 'BURNER BR-101 – DOUBLE BLOCK & BLEED'),
      area(1195, 40, 385, 300, 'START PERMISSIVES (SAFE START)'),
      area(1195, 355, 385, 330, 'TRIP CAUSES (trip) – FIRST-OUT'),
      area(1195, 700, 385, 190, 'VALVE PROVING XV-101A/B'),
    );

    // ---------------------------------------------------------------- stappenketen
    const bw = 196, bh = 40;
    const boxes = new Map<number, { g: SVGElement; t: SVGElement }>();
    const stepBox = (n: number, x: number, y: number) => {
      const t = text(x + bw - 8, y + 33, '', 'sb-time', 'end');
      const g = s('g', { class: 'sb' },
        s('rect', { x, y, width: bw, height: bh, rx: 3 }),
        text(x + 8, y + 17, String(n).padStart(3, '0'), 'sb-n'),
        text(x + 8, y + 33, STEP_NAMES[n] ?? '', 'sb-name'), t,
        s('title', {}, `${String(n).padStart(3, '0')} ${STEP_NAMES[n]}\n${STEP_INFO[n] ?? ''}`));
      g.addEventListener('click', () => { info.textContent = `${String(n).padStart(3, '0')} ${STEP_NAMES[n]} – ${STEP_INFO[n] ?? ''}`; });
      svg.append(g);
      boxes.set(n, { g, t });
    };
    const dy = 63, x1 = 36, x2 = 264, y0 = 66;
    START_CHAIN.forEach((n, i) => {
      stepBox(n, x1, y0 + i * dy);
      if (i) svg.append(line([x1 + bw / 2, y0 + (i - 1) * dy + bh, x1 + bw / 2, y0 + i * dy], 'chain', true));
    });
    STOP_CHAIN.forEach((n, i) => {
      stepBox(n, x2, y0 + i * dy);
      if (i) svg.append(line([x2 + bw / 2, y0 + (i - 1) * dy + bh, x2 + bw / 2, y0 + i * dy], 'chain', true));
    });
    // 095 → STOP (100), 150 → 010
    const y95 = y0 + 12 * dy + bh / 2;
    svg.append(
      line([x1 + bw, y95, x1 + bw + 14, y95, x1 + bw + 14, y0 + bh / 2, x2, y0 + bh / 2], 'chain stop', true),
      text(x1 + bw + 18, y95 - 6, 'STOP', 'chain-l'),
      line([x2 + bw / 2, y0 + 5 * dy + bh, x2 + bw / 2, y0 + 5 * dy + bh + 14, x1 + bw + 6, y0 + 5 * dy + bh + 14, x1 + bw + 6, y0 + bh / 2 + 6, x1 + bw, y0 + bh / 2 + 6], 'chain', true),
    );
    // TRIP-pad
    const ym = y0 + 7 * dy + 20;
    svg.append(text(x2, ym - 10, 'TRIP (from any step)', 'chain-l mft'));
    TRIP_CHAIN.forEach((n, i) => {
      stepBox(n, x2, ym + i * dy);
      if (i) svg.append(line([x2 + bw / 2, ym + bh, x2 + bw / 2, ym + dy], 'chain mft', true));
    });
    svg.append(line([x2 + bw, ym + dy + bh / 2, x2 + bw + 8, ym + dy + bh / 2, x2 + bw + 8, ym + 2 * dy + 30], 'chain mft'), text(x2 + 4, ym + 2 * dy + 26, 'RESET → 010', 'chain-l mft'));
    const info = h('div', { class: 'sb-info', style: `left:${x2}px;top:${ym + 2 * dy + 40}px;width:${bw}px` }, 'Klik op een stap voor uitleg.');
    stage.append(info);

    // ---------------------------------------------------------------- commando's
    const cmd = (label: string, cls: string, f: () => void, tip: string) => h('button', { class: `bms-btn ${cls}`, title: tip, onclick: f }, label);
    const res = (r: { ok: boolean; reason?: string }) => { if (!r.ok) toast(r.reason ?? 'Rejected', 'error'); };
    const stepTxt = h('div', { class: 'bms-step' });
    const stTxt = h('div', { class: 'dvp-line' });
    const rejTxt = h('div', { class: 'dvp-line bad' });
    const heatTxt = h('div', { class: 'dvp-line' });
    const estop = h('button', { class: 'estop', title: 'HS-100 emergency stop (latching). Click again to release.', onclick: () => {
      w.esd.hs100 = !w.esd.hs100;
      p.journal.add({ type: 'CHANGE', category: 'OPERATOR', area: p.ctx.area, node: p.ctx.node, unit: 'TO-101', module: 'HS-100', moduleDesc: 'Emergency stop TO-101', parameter: 'PV', state: w.esd.hs100 ? 'PRESSED' : 'RELEASED', desc1: app.role });
    } }, 'HS-100', h('br'), 'E-STOP');
    stage.append(h('div', { class: 'bms-cmd', style: 'left:510px;top:66px;width:340px' },
      stepTxt, stTxt, heatTxt, rejTxt,
      h('div', { class: 'bms-row' }, h('div', { class: 'bms-btns' },
        cmd('START', 'start', () => res(seq.start()), 'Start the burner sequence (only from 010, all permissives OK)'),
        cmd('STOP', 'stop', () => res(seq.stop()), 'Normal shutdown: waste gas off, low fire, gas off, post-purge, cool down'),
        cmd('RESET', 'reset', () => res(seq.reset()), 'Reset after TRIP (cause must be cleared)'),
        cmd('TRIP', 'mft', () => { if (window.confirm('Manual burner trip of BR-101?')) { seq.trip('Handmatige brandertrip (operator)'); } }, 'Manual burner trip'),
      ), estop)));

    // ---------------------------------------------------------------- voorspoelen
    const purgeBar = bar(270, 0, 100, [{ v: 100, cls: 'hi', title: '5 volume changes' }]);
    const purgeTime = bar(270, 0, seq.cfg.purgeMinTime * 1.5, [{ v: seq.cfg.purgeMinTime, cls: 'hi', title: 'minimum purge time' }]);
    const airBar = bar(270, 0, 6000, [{ v: seq.cfg.purgeFlow, cls: 'hi', title: 'purge flow' }, { v: seq.cfg.fsll, cls: 'lo', title: 'FSLL' }]);
    const purgeTxt = h('div', { class: 'dvp-line' });
    stage.append(h('div', { class: 'bms-purge', style: 'left:895px;top:66px;width:270px' },
      h('div', { class: 'bl' }, 'Purged volume (5 × chamber + stack)'), purgeBar.el,
      h('div', { class: 'bl' }, `Purge time (min ${seq.cfg.purgeMinTime} s)`), purgeTime.el,
      h('div', { class: 'bl' }, `Air flow FT-110 (purge ${seq.cfg.purgeFlow} Nm³/h)`), airBar.el, purgeTxt));

    // ---------------------------------------------------------------- brander-mimic (double block & bleed)
    const ym1 = 470, ym2 = 640, xb = 1080;
    svg.append(
      text(515, ym1 - 14, 'Main gas', 'glabel b'), line([515, ym1, xb - 20, ym1], 'gas', true),
      line([700, ym1, 700, 400, 760, 400], 'gas', true), text(766, 404, 'vent', 'glabel dim'),
      text(515, ym2 - 14, 'Pilot gas', 'glabel b'), line([515, ym2, xb - 20, ym2], 'gas', true),
      line([700, ym2, 700, 570, 760, 570], 'gas', true), text(766, 574, 'vent', 'glabel dim'),
      line([515, 800, xb - 20, 800], 'air', true), text(515, 786, 'Combustion air', 'glabel b'),
      s('rect', { x: xb - 20, y: 380, width: 60, height: 470, class: 'windbox' }), text(xb + 10, 870, 'BR-101', 'glabel b', 'middle'),
    );
    add(lineValveGem(app, 'XV-101A', 620, ym1, false));
    add(lineValveGem(app, 'XV-101C', 700, 430, true));
    add(lineValveGem(app, 'XV-101B', 780, ym1, false));
    add(lineControlValveGem(app, 'FIC-101', 900, ym1, false, 'FV-101', () => p.pid('FIC-101').out));
    add(lineValveGem(app, 'XV-102A', 620, ym2, false));
    add(lineValveGem(app, 'XV-102C', 700, 600, true));
    add(lineValveGem(app, 'XV-102B', 780, ym2, false));
    add(aiGem(app, 'PT-101', 520, ym1 + 28)); add(aiGem(app, 'PT-104', 650, ym1 + 28)); add(aiGem(app, 'PT-102', 940, ym1 + 28));
    add(motorGem(app, 'B-101', 520, 690)); add(aiGem(app, 'FT-110', 760, 806));
    add(lineValveGem(app, 'XMR-111', 980, 720, true));
    svg.append(text(1004, 724, 'HEI', 'glabel dim'));
    const fl = s('path', { class: 'flame', d: '' });
    svg.append(fl);
    // scanners
    const scA = bar(150, 0, 100, [{ v: seq.cfg.flameOn, cls: 'hi', title: 'flame ON threshold' }]);
    const scB = bar(150, 0, 100, [{ v: seq.cfg.flameOn, cls: 'hi', title: 'flame ON threshold' }]);
    const tfi = h('div', { class: 'dvp-line' });
    stage.append(panel(860, 560, 190, 0, 'FLAME SCANNERS (2oo2)', h('div', { class: 'bl' }, 'BE-111A'), scA.el, h('div', { class: 'bl' }, 'BE-111B'), scB.el, tfi));

    // ---------------------------------------------------------------- permissieven / trips / VPS
    const perms = seq.startPermissives.map((x) => lamp(x.text));
    stage.append(h('div', { class: 'lamps', style: 'left:1205px;top:64px;width:365px' }, ...perms.map((l) => l.el)));
    const trips = seq.tripCauses.map((x) => lamp(x.text));
    const foTxt = h('div', { class: 'fo-txt' });
    stage.append(h('div', { class: 'lamps', style: 'left:1205px;top:380px;width:365px' }, ...trips.map((l) => l.el), foTxt));
    const phases = ['A', 'B', 'C', 'D', 'E'];
    const phEls = phases.map((ph) => h('div', { class: 'vps-ph', title: ({ A: 'Vent closed, stabilise', B: 'XV-101B open: depressurise, test XV-101A', C: 'XV-101B closed: no pressure rise (XV-101A tight)', D: 'XV-101A open: pressurise', E: 'XV-101A closed: no pressure decay (XV-101B tight)' } as Record<string, string>)[ph] }, ph));
    const vpsBar = bar(355, 0, 2000, [{ v: seq.cfg.vps.lowLim, cls: 'lo', title: 'low limit' }, { v: seq.cfg.vps.highLim, cls: 'hi', title: 'high limit' }]);
    const vpsTxt = h('div', { class: 'dvp-line' });
    stage.append(h('div', { class: 'bms-vps', style: 'left:1205px;top:724px;width:365px' }, h('div', { class: 'vps-row' }, ...phEls), h('div', { class: 'bl' }, 'PT-104 between the block valves (mbarg)'), vpsBar.el, vpsTxt));

    stage.prepend(svg);
    stage.append(title(this.title, W));

    const chainOf = (n: number): number[] => (START_CHAIN.includes(n) ? START_CHAIN : STOP_CHAIN.includes(n) ? STOP_CHAIN : TRIP_CHAIN);
    return {
      el: outer, gems,
      update: () => {
        const cur = seq.step;
        const ch = chainOf(cur);
        for (const [n, b] of boxes) {
          const done = chainOf(n) === ch && ch.indexOf(n) < ch.indexOf(cur);
          const act = n === cur;
          b.g.setAttribute('class', 'sb' + (act ? (seq.tripped ? ' mft' : seq.hold ? ' hold' : ' act') : done ? ' done' : ''));
          b.t.textContent = act ? fmtT(seq.stepTime) : '';
        }
        stepTxt.textContent = `${String(cur).padStart(3, '0')}  ${seq.stepName}`;
        stepTxt.className = 'bms-step' + (seq.tripped ? ' mft' : seq.hold ? ' hold' : cur === 95 ? ' run' : '');
        if (seq.hold) stepTxt.textContent += '  – HOLD';
        stTxt.textContent = `Step time ${fmtT(seq.stepTime)} · flame ${w.to.burner.mainFlame ? 'MAIN' : w.to.burner.pilotFlame ? 'PILOT' : 'OFF'} · waste ${io.out.wasteRelease ? 'released' : 'blocked'}`;
        heatTxt.textContent = cur >= 80 && cur <= 95 ? `Heat-up: TIC-120 SP ${fmt(p.pid('TIC-120').sp, 0)} °C · TY-120 ${fmt(p.ai('TY-120').pv, 0)} °C (${seq.cfg.heat.rate} °C/h)` : '';
        rejTxt.textContent = seq.hold ? `HOLD: ${seq.hold}. Zet de kring terug in CAS.` : seq.lastReject ? `Rejected: ${seq.lastReject}` : '';
        estop.classList.toggle('on', w.esd.hs100);
        // purge
        const pp = 100 * seq.purgeProgress;
        const purging = cur === 40 || cur === 1 || cur === 130;
        purgeBar.set(pp, `${fmt(seq.purgedVolume, 0)} / ${fmt(5 * seq.cfg.purgeVolume, 0)} m³`, pp >= 100 ? 'ok' : purging ? 'busy' : '');
        purgeTime.set(seq.purgeTime, `${fmt(seq.purgeTime, 0)} s`, seq.purgeTime >= seq.cfg.purgeMinTime ? 'ok' : '');
        airBar.set(p.ai('FT-110').pv, `${fmt(p.ai('FT-110').pv, 0)} Nm³/h`, p.ai('FT-110').pv < seq.cfg.fsll ? 'bad' : '');
        purgeTxt.textContent = seq.purgeDone ? 'PURGE COMPLETE' : purging ? 'Purging…' : '';
        // flame
        const b = w.to.burner, wob = Math.sin(Date.now() / 90) * 3;
        fl.setAttribute('d', b.mainFlame ? `M${xb + 40},${ym1 - 40} Q${xb + 90},${ym1 + 60 + wob} ${xb + 150},${ym1 + 120} Q${xb + 90},${ym1 + 180 - wob} ${xb + 40},${ym2 + 60} Z`
          : b.pilotFlame ? `M${xb + 40},${ym2 - 10} Q${xb + 60},${ym2 - 12} ${xb + 75},${ym2} Q${xb + 60},${ym2 + 12} ${xb + 40},${ym2 + 10} Z` : '');
        scA.set(io.flameA, `${fmt(io.flameA, 0)} %`, io.flameA >= seq.cfg.flameOn ? 'ok' : '');
        scB.set(io.flameB, `${fmt(io.flameB, 0)} %`, io.flameB >= seq.cfg.flameOn ? 'ok' : '');
        tfi.textContent = cur === 60 || cur === 70 ? `TFI running: ${fmt(seq.stepTime, 1)} s` : io.flameA >= seq.cfg.flameOn !== io.flameB >= seq.cfg.flameOn ? 'Scanner discrepancy!' : '';
        // permissieven
        seq.startPermissives.forEach((x, i) => perms[i]?.set(x.ok ? 'ok' : 'bad'));
        seq.tripCauses.forEach((x, i) => {
          const isFo = seq.tripped && seq.firstOut === x.text;
          trips[i]?.set(isFo ? 'fo' : x.active ? 'bad' : 'ok', isFo ? 'FIRST-OUT' : '');
        });
        foTxt.textContent = seq.tripped ? `First-out: ${seq.firstOut ?? ''}` : 'No TRIP';
        foTxt.classList.toggle('bad', seq.tripped);
        // VPS
        const ph = seq.vpsPhase.charAt(0);
        phEls.forEach((e, i) => {
          const idx = phases.indexOf(ph);
          e.className = 'vps-ph' + (seq.vpsResult === 'PASSED' ? ' ok' : seq.vpsResult === 'FAILED' && phases[i] === ph ? ' bad' : seq.vpsResult === 'RUNNING' && phases[i] === ph ? ' act' : seq.vpsResult === 'RUNNING' && i < idx ? ' ok' : '');
        });
        vpsBar.set(p.ai('PT-104').pv, `${fmt(p.ai('PT-104').pv, 0)} mbarg`, seq.vpsResult === 'FAILED' ? 'bad' : '');
        vpsTxt.textContent = `Result: ${seq.vpsResult}${seq.vpsResult === 'FAILED' ? ` – ${seq.vpsPhase}` : ''}`;
        vpsTxt.className = 'dvp-line' + (seq.vpsResult === 'FAILED' ? ' bad' : seq.vpsResult === 'PASSED' ? ' ok' : '');
      },
    };
  },
};

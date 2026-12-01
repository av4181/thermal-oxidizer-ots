import type { App } from './app';
import type { DisplayDef } from './displays';
import { fmt, h, makeStage, s } from './dom';
import { aiGem, lineControlValveGem, lineValveGem, motorGem, pidGem, valveGem, type Gem } from './gems';
import { area, bar, pts, connector, heat, line, panel, sig, text, title, valueBox } from './draw';
import { TrendChart } from './trend';
import { AFR, AIR_EXTRA_MAX, AIR_MARGIN, AIR_MIN, NG_MAX, NG_MIN } from '../scenarios/toWorld';
import { getSpecies } from '../model';

const W = 1600, H = 900;

/** gem voor SEQ-101: staptekst, kleur volgens toestand; klik opent het BMS-display */
export function seqGem(app: App, x: number, y: number, w = 260): Gem {
  const seq = app.cat.seq;
  const st = h('div', { class: 'seq-st' });
  const fo = h('div', { class: 'seq-fo' });
  const el = h('div', { class: 'gem gem-seq', style: `left:${x}px;top:${y}px;width:${w}px`, title: 'SEQ-101 burner sequence – click: BMS display' },
    h('div', { class: 'bhead' }, h('span', { class: 'btag' }, 'SEQ-101'), h('span', { class: 'bmode' }, 'BMS')), st, fo);
  el.addEventListener('click', () => app.showDisplay('BMS'));
  return {
    el,
    refresh: () => {
      st.textContent = `${String(seq.step).padStart(3, '0')}  ${seq.stepName}`;
      fo.textContent = seq.tripped ? `First-out: ${seq.firstOut ?? ''}` : seq.vpsResult === 'RUNNING' ? `Valve proving fase ${seq.vpsPhase}` : '';
      el.classList.toggle('mft', seq.tripped);
      el.classList.toggle('run', !seq.tripped && seq.step === 95);
      el.classList.toggle('busy', !seq.tripped && seq.step > 10 && seq.step !== 95);
    },
  };
}

/** gemiddelde gastemperatuur per sectie (°C) */
function sectionT(app: App): number[] {
  const to = app.cat.to;
  const sum = to.cfg.sections.map(() => 0), n = to.cfg.sections.map(() => 0);
  to.zones.forEach((z, i) => { const k = to.zoneSection[i]; if (k >= 0) { sum[k] += z.T - 273.15; n[k]++; } });
  return sum.map((v, i) => (n[i] ? v / n[i] : 25));
}

/** verticale TO-101 met temperatuurkleuring, vlam en brander; geeft een update-functie terug */
function drawOxidizer(app: App, svg: SVGElement, cx: number, geo: { y: number[]; hw: number[] }): () => void {
  const to = app.cat.to;
  // secties van boven (schoorsteen) naar onder (brander): index in cfg.sections = 3,2,1,0
  const order = [3, 2, 1, 0];
  const rects = order.map((sec, i) => {
    const r = s('rect', { x: cx - geo.hw[i], y: geo.y[i], width: 2 * geo.hw[i], height: geo.y[i + 1] - geo.y[i], class: 'to-sec' });
    svg.append(r);
    return { sec, r };
  });
  // refractory-omtrek
  const outline: number[] = [];
  order.forEach((_, i) => outline.push(cx - geo.hw[i], geo.y[i], cx - geo.hw[i], geo.y[i + 1]));
  const right: number[] = [];
  order.forEach((_, i) => right.push(cx + geo.hw[i], geo.y[i], cx + geo.hw[i], geo.y[i + 1]));
  svg.append(
    s('polyline', { points: pts(outline), class: 'to-wall' }),
    s('polyline', { points: pts(right), class: 'to-wall' }),
  );
  const yb = geo.y[geo.y.length - 1];
  const flame = s('path', { class: 'flame', d: '' });
  const pilot = s('path', { class: 'flame pilot', d: '' });
  svg.append(flame, pilot);
  const tl = order.map((sec, i) => { const t = text(cx, (geo.y[i] + geo.y[i + 1]) / 2 + 4, '', 'to-t', 'middle'); svg.append(t); return { sec, t }; });
  return () => {
    const T = sectionT(app);
    for (const { sec, r } of rects) r.setAttribute('style', `fill:${heat(T[sec])}`);
    for (const { sec, t } of tl) t.textContent = `${fmt(T[sec], 0)} °C`;
    const b = to.burner;
    const k = Math.max(0.25, Math.min(1, b.firingKW / 2000));
    const L = 40 + 150 * k, Wf = 14 + 22 * k;
    const wob = Math.sin(Date.now() / 90) * 3;
    flame.setAttribute('d', b.mainFlame ? `M${cx - Wf},${yb - 4} Q${cx - Wf * 1.2},${yb - L * 0.5} ${cx + wob},${yb - L} Q${cx + Wf * 1.2},${yb - L * 0.5} ${cx + Wf},${yb - 4} Z` : '');
    pilot.setAttribute('d', b.pilotFlame ? `M${cx + 14},${yb - 4} Q${cx + 10},${yb - 22} ${cx + 18 + wob / 2},${yb - 34} Q${cx + 26},${yb - 22} ${cx + 22},${yb - 4} Z` : '');
  };
}

// ======================================================================================= OVERVIEW (L1)
export const overviewDisplay: DisplayDef = {
  id: 'OVERVIEW', nav: 'Overview', title: 'TO-101 THERMAL OXIDIZER – OVERVIEW', revisions: ['REV.1 01-12-26'], level: 1,
  units: ['TO-101', 'FUEL-SKID', 'B-101', 'WASTE-GAS', 'ANALYZERS'],
  build(app) {
    const { outer, stage } = makeStage(W, H);
    const svg = s('svg', { viewBox: `0 0 ${W} ${H}`, width: W, height: H, class: 'pid-svg' });
    const gems: Gem[] = [];
    const add = (g: Gem) => { gems.push(g); stage.append(g.el); };
    const to = app.cat.to;
    const cx = 830;
    svg.append(
      area(20, 40, 560, 850, 'COMBUSTION AIR / FUEL GAS'),
      area(590, 40, 660, 850, 'TO-101'),
      area(1260, 40, 330, 850, 'BMS / PERFORMANCE'),
    );
    const upd = drawOxidizer(app, svg, cx, { y: [70, 330, 610, 700, 790], hw: [36, 72, 44, 44] });
    svg.append(
      text(cx, 62, 'to atmosphere', 'glabel dim', 'middle'),
      s('rect', { x: cx - 50, y: 790, width: 100, height: 46, class: 'windbox' }), text(cx + 56, 828, 'BR-101', 'glabel b'),
      text(cx - 140, 345, 'Combustion chamber', 'glabel dim'),
    );
    // lucht: B-101 → FT-110 → windbox
    svg.append(line([150, 812, cx - 50, 812], 'air', true), text(60, 806, 'Ambient air', 'glabel dim'));
    add(motorGem(app, 'B-101', 170, 720));
    add(aiGem(app, 'FT-110', 330, 822));
    add(pidGem(app, 'FIC-110', 300, 700));
    add(aiGem(app, 'SC-110', 170, 822));
    // brandstof: connector → FV-101 → brander
    svg.append(connector(app, 30, 848, 150, 'FUEL GAS SKID', 'FUEL'), line([180, 860, 650, 860, cx - 20, 860, cx - 20, 836], 'gas', true));
    add(lineControlValveGem(app, 'FIC-101', 560, 860, false, 'FV-101', () => app.cat.plant.pid('FIC-101').out));
    add(aiGem(app, 'FT-101', 420, 862));
    add(pidGem(app, 'FIC-101', 300, 590));
    // afgassen in de afgasinlaat (rechts)
    const wy = [628, 682];
    to.waste.forEach((w, i) => {
      const t = w.cfg.tag;
      svg.append(connector(app, 1110, wy[i] - 12, 130, `WASTE GAS ${t}`, 'WASTE'), line([1110, wy[i], cx + 44, wy[i]], 'waste', true));
      add(lineValveGem(app, `XV-${t}`, 960, wy[i], false));
      add(aiGem(app, `FT-${t}`, 1000, i ? wy[i] + 10 : wy[i] - 48));
    });
    // instrumenten kamer / schoorsteen
    add(aiGem(app, 'TT-120A', 620, 420)); add(aiGem(app, 'TT-120B', 620, 470));
    add(aiGem(app, 'AT-123', 920, 322));
    add(aiGem(app, 'TT-121', 650, 160)); add(aiGem(app, 'TT-122', 650, 210));
    add(pidGem(app, 'TIC-120', 300, 400));
    add(pidGem(app, 'AIC-123', 300, 490));
    svg.append(sig([450, 431, 620, 438]), sig([450, 521, 920, 521, 920, 357]));
    // rookgasanalyse
    svg.append(line([cx + 36, 120, 920, 120], 'fg'), connector(app, 920, 108, 150, 'AT-124 ANALYSER', 'ANALYZER'));
    add(aiGem(app, 'AY-124-NOX', 1090, 80)); add(aiGem(app, 'AY-124-CO', 1090, 125));
    add(aiGem(app, 'AT-124-O2', 1090, 170));
    // BMS en kengetallen (rechts)
    const sg = seqGem(app, 1275, 70, 300); add(sg);
    const nav = (lbl: string, id: string) => h('button', { class: 'dvbtn', onclick: () => app.showDisplay(id) }, lbl);
    stage.append(h('div', { class: 'btncol', style: 'left:1275px;top:150px;width:300px' }, nav('BMS – burner sequence', 'BMS'), nav('Fuel gas skid', 'FUEL'), nav('Combustion air & control', 'AIR'), nav('Waste gases', 'WASTE'), nav('Stack analyser', 'ANALYZER'), nav('Trends', 'TRENDS')));
    const kv = [
      valueBox(1275, 400, 300, 'Firing rate (burner)', () => `${fmt(to.burner.firingKW, 0)} kW`),
      valueBox(1275, 440, 300, 'Residence time chamber', () => (to.residenceTime < 60 ? `${fmt(to.residenceTime, 2)} s` : '---')),
      valueBox(1275, 480, 300, 'Chamber pressure', () => `${fmt(to.chamberPressure, 2)} mbarg`),
      valueBox(1275, 520, 300, 'Chamber flammability (max)', () => `${fmt(to.chamberLEL, 1)} % LEL`, { alarm: () => to.chamberLEL > 25 }),
      valueBox(1275, 560, 300, 'Flue gas to stack', () => `${fmt(to.exitFlow * 22.414 * 3600, 0)} Nm³/h`),
      valueBox(1275, 600, 300, 'DRE n-hexane', () => { const d = to.dre('C6H14'); return Number.isFinite(d) ? `${fmt(100 * d, 3)} %` : '---'; }, { alarm: () => to.dre('C6H14') < 0.99 }),
    ];
    kv.forEach((k) => stage.append(k.el));
    stage.prepend(svg);
    stage.append(title(this.title, W));
    return { el: outer, gems, update: () => { upd(); kv.forEach((k) => k.refresh()); } };
  },
};

// ======================================================================================= FUEL GAS SKID (C0101)
export const fuelDisplay: DisplayDef = {
  id: 'FUEL', nav: 'Fuel Gas', title: 'FUEL GAS SKID – MAIN GAS / PILOT GAS / INSTRUMENT AIR', revisions: ['P&ID C0101'], unit: 'FUEL-SKID', level: 2, parent: 'OVERVIEW',
  build(app) {
    const { outer, stage } = makeStage(W, H);
    const svg = s('svg', { viewBox: `0 0 ${W} ${H}`, width: W, height: H, class: 'pid-svg' });
    const gems: Gem[] = [];
    const add = (g: Gem) => { gems.push(g); stage.append(g.el); };
    const to = app.cat.to, seq = app.cat.seq;
    const y = 300, yp = 600;
    svg.append(area(20, 60, 1560, 420, 'MAIN GAS'), area(20, 500, 1560, 240, 'PILOT GAS'), area(20, 760, 1560, 130, 'INSTRUMENT AIR'));
    // hoofdgas
    svg.append(
      connector(app, 40, y - 12, 140, 'NATURAL GAS 8.3 barg'),
      line([180, y, 1430, y], 'gas', true), connector(app, 1430, y - 12, 140, 'BURNER BR-101', 'AIR'),
      // PCV-101 (zelfregelaar)
      s('path', { d: `M235,${y - 12} L265,${y + 12} L265,${y - 12} L235,${y + 12} Z`, class: 'selfreg' }), s('path', { d: `M250,${y} L250,${y - 26} M238,${y - 26} L262,${y - 26}`, class: 'selfreg-s' }),
      text(250, y + 32, 'PCV-101', 'gtag-s', 'middle'), text(250, y + 46, '1.4 barg', 'glabel dim', 'middle'),
      // ventiel tussen de blokkleppen
      line([480, y, 480, 130, 560, 130], 'gas', true), text(568, 134, 'vent to safe location', 'glabel dim'),
      // FV-101 omloop (CSC)
      line([660, y, 660, y + 80, 860, y + 80, 860, y], 'gas'),
      s('path', { d: `M748,${y + 72} L772,${y + 88} L772,${y + 72} L748,${y + 88} Z`, class: 'selfreg' }), text(760, y + 108, 'HV-101 bypass (CSC)', 'glabel dim', 'middle'),
    );
    add(lineValveGem(app, 'XV-101A', 400, y, false));
    add(lineValveGem(app, 'XV-101C', 480, 200, true));
    add(lineValveGem(app, 'XV-101B', 580, y, false));
    add(lineControlValveGem(app, 'FIC-101', 760, y, false, 'FV-101', () => app.cat.plant.pid('FIC-101').out));
    add(aiGem(app, 'PT-101', 300, y - 90));
    add(aiGem(app, 'PT-104', 430, y + 40));
    add(aiGem(app, 'FT-101', 960, y - 90));
    add(aiGem(app, 'PT-102', 1110, y - 90));
    add(pidGem(app, 'FIC-101', 690, 120));
    svg.append(sig([359, y - 55, 359, y]), sig([489, y + 40, 489, y]), sig([1019, y - 55, 1019, y]), sig([1169, y - 55, 1169, y]), sig([765, 182, 765, y - 22]));
    // VPS-paneel
    const vpsBar = bar(260, 0, 2000, [{ v: seq.cfg.vps.lowLim, cls: 'lo', title: 'low limit' }, { v: seq.cfg.vps.highLim, cls: 'hi', title: 'high limit' }]);
    const vpsTxt = h('div', { class: 'dvp-line' });
    stage.append(panel(1190, 360, 360, 0, 'VALVE PROVING (PT-104)', vpsTxt, vpsBar.el));
    // waakvlam
    svg.append(
      line([140, y, 140, yp, 1430, yp], 'gas', true), connector(app, 1430, yp - 12, 140, 'PILOT BURNER', 'AIR'),
      s('path', { d: `M235,${yp - 12} L265,${yp + 12} L265,${yp - 12} L235,${yp + 12} Z`, class: 'selfreg' }), text(250, yp + 32, 'PCV-102', 'gtag-s', 'middle'),
      line([480, yp, 480, 530, 560, 530], 'gas', true), text(568, 534, 'vent', 'glabel dim'),
      s('rect', { x: 760, y: yp - 10, width: 6, height: 20, class: 'orifice' }), text(763, yp + 32, 'RO-102', 'gtag-s', 'middle'),
    );
    add(lineValveGem(app, 'XV-102A', 400, yp, false));
    add(lineValveGem(app, 'XV-102C', 480, 560, true));
    add(lineValveGem(app, 'XV-102B', 580, yp, false));
    const pilotFlow = valueBox(900, yp + 30, 200, 'Pilot gas', () => `${fmt(to.pilotFlowK * 22.414 * 3600, 1)} Nm³/h`);
    // instrumentlucht
    svg.append(connector(app, 40, 808, 140, 'INSTRUMENT AIR'), line([180, 820, 1200, 820], 'air', true), text(1210, 824, 'to valve actuators / pilot air', 'glabel dim'));
    add(aiGem(app, 'PT-103', 300, 830));
    stage.append(pilotFlow.el);
    stage.prepend(svg);
    stage.append(title(this.title, W));
    return {
      el: outer, gems,
      update: () => {
        pilotFlow.refresh();
        const r = seq.vpsResult;
        vpsTxt.textContent = `Result: ${r}${seq.vpsPhase ? `   phase ${seq.vpsPhase}` : ''}`;
        vpsBar.set(app.cat.plant.ai('PT-104').pv, `${fmt(app.cat.plant.ai('PT-104').pv, 0)} mbarg`, r === 'FAILED' ? 'bad' : '');
      },
    };
  },
};

// ======================================================================================= COMBUSTION AIR / BURNER / CONTROL (C0102)
export const airDisplay: DisplayDef = {
  id: 'AIR', nav: 'Air & Control', title: 'COMBUSTION AIR B-101, BURNER BR-101 AND TEMPERATURE CONTROL', revisions: ['P&ID C0102'], units: ['B-101', 'TO-101'], level: 2, parent: 'OVERVIEW',
  build(app) {
    const { outer, stage } = makeStage(W, H);
    const svg = s('svg', { viewBox: `0 0 ${W} ${H}`, width: W, height: H, class: 'pid-svg' });
    const gems: Gem[] = [];
    const add = (g: Gem) => { gems.push(g); stage.append(g.el); };
    const p = app.cat.plant;
    svg.append(area(20, 50, 700, 840, 'COMBUSTION AIR / BURNER'), area(740, 50, 840, 840, 'CONTROL SCHEME (FY-110 / FY-120 SPLIT RANGE)'));
    // lucht
    const y = 520;
    svg.append(
      text(40, y - 28, 'Ambient air', 'glabel dim'), s('rect', { x: 40, y: y - 20, width: 30, height: 40, class: 'filter' }),
      line([70, y, 520, y], 'air', true),
      s('rect', { x: 520, y: y - 60, width: 70, height: 120, class: 'windbox' }), text(555, y + 80, 'BR-101', 'glabel b', 'middle'),
      line([590, y, 640, y, 640, 120], 'fg', true), connector(app, 600, 70, 100, 'TO-101', 'OVERVIEW'),
    );
    add(motorGem(app, 'B-101', 110, y - 110));
    add(aiGem(app, 'SC-110', 110, y + 60));
    add(aiGem(app, 'FT-110', 300, y + 20));
    add(pidGem(app, 'FIC-110', 280, y - 160));
    add(valveGem(app, 'XMR-111', 420, y + 90));
    add(aiGem(app, 'BE-111A', 460, y - 240)); add(aiGem(app, 'BE-111B', 460, y - 195));
    svg.append(sig([280, y - 129, 150, y - 129, 150, y - 105]), sig([520, y - 205, 545, y - 205, 545, y - 60]), sig([480, y + 120, 530, y + 120, 530, y + 60]));
    // flame-indicatie in de windbox
    const fl = s('path', { class: 'flame', d: '' });
    svg.append(fl);
    // regelschema
    const box = (x: number, yy: number, w: number, t: string) => { const v = text(x + w / 2, yy + 36, '', 'cs-v', 'middle'); svg.append(s('rect', { x, y: yy, width: w, height: 46, class: 'cs-box' }), text(x + w / 2, yy + 17, t, 'cs-t', 'middle'), v); return v; };
    add(aiGem(app, 'TT-120A', 770, 90)); add(aiGem(app, 'TT-120B', 770, 140));
    const hs = box(940, 100, 130, 'HS-120 (avg)');
    svg.append(sig([888, 110, 940, 120]), sig([888, 158, 940, 135]), sig([1070, 123, 1120, 123]));
    add(pidGem(app, 'TIC-120', 1120, 95));
    const fy120 = box(1120, 230, 200, 'FY-120 split range');
    svg.append(sig([1195, 157, 1195, 230]));
    const gas = box(900, 340, 200, 'TIC 50–100 % → fuel gas');
    const air = box(1340, 340, 200, 'TIC 0–50 % → cooling air');
    svg.append(sig([1170, 276, 1000, 340]), sig([1270, 276, 1440, 340]));
    add(pidGem(app, 'FIC-101', 925, 450));
    svg.append(sig([1000, 386, 1000, 450]));
    add(aiGem(app, 'FT-101', 770, 460));
    add(aiGem(app, 'AT-123', 1400, 460));
    add(pidGem(app, 'AIC-123', 1380, 520));
    const fy110 = box(1100, 640, 300, 'FY-110 air demand');
    svg.append(sig([888, 478, 1150, 640]), sig([1440, 386, 1440, 420, 1360, 420, 1360, 640]), sig([1455, 582, 1455, 610, 1380, 610, 1380, 640]));
    add(pidGem(app, 'FIC-110', 1175, 760));
    svg.append(sig([1250, 686, 1250, 760]));
    stage.append(h('div', { class: 'cs-note', style: 'left:760px;top:560px;width:300px' },
      `FY-110: SP lucht = FT-101 × ${AFR} × ${(1 + AIR_MARGIN).toFixed(1)} + max(koellucht TIC, AIC-123), min ${AIR_MIN} Nm³/h. ` +
      `FY-120: TIC-uitgang 50–100 % → aardgas ${NG_MIN}–${NG_MAX} Nm³/h; 0–50 % → extra lucht 0–${AIR_EXTRA_MAX} Nm³/h.`));
    stage.prepend(svg);
    stage.append(title(this.title, W));
    return {
      el: outer, gems,
      update: () => {
        const tic = p.pid('TIC-120'), aic = p.pid('AIC-123');
        hs.textContent = `${fmt(p.ai('TY-120').pv, 0)} °C`;
        fy120.textContent = `OUT ${fmt(tic.out, 1)} %`;
        const g = Math.max(NG_MIN, ((tic.out - 50) / 50) * NG_MAX), ea = (Math.max(0, 50 - tic.out) / 50) * AIR_EXTRA_MAX;
        gas.textContent = `${fmt(g, 0)} Nm³/h`;
        air.textContent = `${fmt(ea, 0)} Nm³/h  (AIC ${fmt((aic.out / 100) * AIR_EXTRA_MAX, 0)})`;
        fy110.textContent = `SP ${fmt(p.pid('FIC-110').sp, 0)} Nm³/h`;
        const b = app.cat.to.burner;
        const wob = Math.sin(Date.now() / 90) * 3;
        fl.setAttribute('d', b.mainFlame ? `M590,${y - 30} Q640,${y - 40 + wob} 690,${y} Q640,${y + 40 - wob} 590,${y + 30} Z` : b.pilotFlame ? `M590,${y - 8} Q610,${y - 10} 620,${y} Q610,${y + 10} 590,${y + 8} Z` : '');
      },
    };
  },
};

// ======================================================================================= WASTE GASES
export const wasteDisplay: DisplayDef = {
  id: 'WASTE', nav: 'Waste Gas', title: 'WASTE GAS INLETS – ORGANOLEPTIC TOWER (130) / R-701 DRYER (131)', revisions: [], unit: 'WASTE-GAS', level: 2, parent: 'OVERVIEW',
  build(app) {
    const { outer, stage } = makeStage(W, H);
    const svg = s('svg', { viewBox: `0 0 ${W} ${H}`, width: W, height: H, class: 'pid-svg' });
    const gems: Gem[] = [];
    const add = (g: Gem) => { gems.push(g); stage.append(g.el); };
    const to = app.cat.to, p = app.cat.plant;
    svg.append(area(20, 50, 1100, 520, 'WASTE GAS LINES'), area(1140, 50, 440, 520, 'TO-101 WASTE GAS INLET'), area(20, 590, 1560, 300, 'COMPOSITION / DESTRUCTION'));
    svg.append(s('rect', { x: 1300, y: 80, width: 140, height: 460, class: 'to-sec' }), text(1370, 560, 'TO-101', 'glabel b', 'middle'));
    const chamberRect = svg.lastChild?.previousSibling as SVGElement;
    const rows: { refresh(): void }[] = [];
    to.waste.forEach((w, i) => {
      const y = 180 + i * 220, t = w.cfg.tag;
      svg.append(connector(app, 40, y - 12, 220, w.cfg.name.toUpperCase()), line([260, y, 1300, y], 'waste', true));
      add(aiGem(app, `PT-${t}`, 320, y - 80));
      add(aiGem(app, `FT-${t}`, 520, y - 80));
      add(valveGem(app, `XV-${t}`, 780, y - 60));
      svg.append(sig([379, y - 45, 379, y]), sig([579, y - 45, 579, y]));
      // permissieven van de afgasklep
      const d = p.dc(`XV-${t}`);
      const perm = h('div', { class: 'dvp-line' }), bms = h('div', { class: 'dvp-line' });
      stage.append(panel(920, y - 80, 220, 0, `XV-${t} PERMISSIVES`, perm, bms));
      rows.push({ refresh: () => {
        const c = d.conditions;
        const pm = c.find((x) => x.id === 'PERM'), bm = c.find((x) => x.id === 'BMS');
        perm.textContent = `${pm?.blocking() ? '✕' : '✓'} TO-101 at temperature (TT-121 ≥ ${app.cat.seq.cfg.wastePermissive} °C)`;
        bms.textContent = `${bm?.blocking() ? '✕' : '✓'} BMS in RUN, no MFT`;
        perm.className = 'dvp-line ' + (pm?.blocking() ? 'bad' : 'ok'); bms.className = 'dvp-line ' + (bm?.blocking() ? 'bad' : 'ok');
      } });
      // samenstellingstabel
      const tb = h('tbody');
      const tbl = h('table', { class: 'comp' }, h('thead', null, h('tr', null, h('th', null, 'Component'), h('th', null, 'mol-%'), h('th', null, 'DRE %'))), tb);
      stage.append(panel(40 + i * 520, 620, 500, 260, `${w.cfg.name} (${t}) – composition`, tbl));
      rows.push({ refresh: () => {
        tb.replaceChildren(...Object.entries(w.line.x).sort((a, b) => b[1] - a[1]).map(([id, x]) => {
          const inert = ['N2', 'O2', 'Ar', 'H2O', 'CO2'].includes(id);
          const dre = inert ? NaN : to.dre(id);
          let nm = id; try { nm = getSpecies(id).name; } catch { /* id */ }
          return h('tr', null, h('td', null, nm), h('td', { class: 'num' }, x >= 0.01 ? fmt(100 * x, 2) : fmt(1e6 * x, 0) + ' ppm'), h('td', { class: 'num' + (dre < 0.99 ? ' bad' : '') }, Number.isFinite(dre) ? fmt(100 * dre, 3) : ''));
        }));
      } });
    });
    const kv = [
      valueBox(1150, 620, 400, 'Chamber temperature (TY-120)', () => `${fmt(p.ai('TY-120').pv, 0)} °C`),
      valueBox(1150, 660, 400, 'Stack temperature (TT-121)', () => `${fmt(p.ai('TT-121').pv, 0)} °C`),
      valueBox(1150, 700, 400, 'Residence time', () => (to.residenceTime < 60 ? `${fmt(to.residenceTime, 2)} s` : '---')),
      valueBox(1150, 740, 400, 'Waste release (SEQ-101)', () => (app.cat.io.out.wasteRelease ? 'RELEASED' : 'NOT RELEASED')),
    ];
    kv.forEach((k) => stage.append(k.el));
    stage.prepend(svg);
    stage.append(title(this.title, W));
    return { el: outer, gems, update: () => { rows.forEach((r) => r.refresh()); kv.forEach((k) => k.refresh()); chamberRect?.setAttribute('style', `fill:${heat(p.ai('TY-120').pv)}`); } };
  },
};

// ======================================================================================= STACK ANALYSER (detailpagina)
export const analyzerDisplay: DisplayDef = {
  id: 'ANALYZER', nav: 'Analyser', title: 'STACK GAS ANALYSER AT-124 – EMISSIONS', revisions: [], unit: 'ANALYZERS', level: 2, parent: 'OVERVIEW',
  build(app) {
    const { outer, stage } = makeStage(W, H);
    const gems: Gem[] = [];
    const add = (g: Gem) => { gems.push(g); stage.append(g.el); };
    const col = (x: number, head: string, rows: [string, string][]) => {
      stage.append(h('div', { class: 'det-h', style: `left:${x}px;top:70px;width:440px` }, head));
      rows.forEach(([lbl, tag], i) => {
        stage.append(h('div', { class: 'det-l', style: `left:${x}px;top:${118 + i * 52}px;width:250px` }, lbl));
        add(aiGem(app, tag, x + 270, 108 + i * 52));
      });
    };
    col(60, 'Measured (wet) – AT-124', [['Carbon dioxide CO2', 'AT-124-CO2'], ['Water H2O', 'AT-124-H2O'], ['Oxygen O2', 'AT-124-O2'], ['Carbon monoxide CO', 'AT-124-CO'],
      ['Nitric oxide NO', 'AT-124-NO'], ['Nitrogen dioxide NO2', 'AT-124-NO2'], ['Sulphur dioxide SO2', 'AT-124-SO2'], ['Hydrogen chloride HCl', 'AT-124-HCL']]);
    col(560, 'Reported (dry, 11 % O2) – AY-124', [['NOx as NO2', 'AY-124-NOX'], ['Carbon monoxide CO', 'AY-124-CO'], ['Sulphur dioxide SO2', 'AY-124-SO2'], ['Hydrogen chloride HCl', 'AY-124-HCL']]);
    col(1060, 'Combustion', [['Chamber outlet O2 (wet)', 'AT-123'], ['Chamber temperature', 'TY-120'], ['Stack temperature', 'TT-122'], ['Fuel gas', 'FT-101'], ['Combustion air', 'FT-110']]);
    stage.append(h('div', { class: 'cs-note', style: 'left:560px;top:330px;width:440px' },
      'AY-124 = AT-124 / (1 − H2O) × (20.9 − 11) / (20.9 − O2,dry). Alarmgrenzen (ruw rookgas, geen wasser): NOx 200, CO 100, SO2 75, HCl 30 mg/Nm³.'));
    const chart = new TrendChart(app, ['AY-124-NOX/PV.CV', 'AY-124-CO/PV.CV', 'AT-124-O2/PV.CV', 'TY-120/PV.CV'], { axes: true, height: 220, span: 1800,
      scales: { 'AY-124-NOX/PV.CV': [0, 400], 'AY-124-CO/PV.CV': [0, 400], 'AT-124-O2/PV.CV': [0, 25], 'TY-120/PV.CV': [0, 1200] } });
    const tr = h('div', { class: 'rx-trend', style: 'position:absolute;left:60px;top:560px;width:1480px' }, h('div', { class: 'trend-title' }, 'NOx (blue), CO (green) mg/Nm³ 0–400 · O2 stack (red) 0–25 % · chamber T (orange) 0–1200 °C – 30 min'), chart.el);
    stage.append(tr, title(this.title, W));
    return { el: outer, gems, update: () => chart.draw(), dispose: () => chart.dispose() };
  },
};

// ======================================================================================= TRENDS
export const trendDisplay: DisplayDef = {
  id: 'TRENDS', nav: 'Trends', title: 'TO-101 TRENDS', revisions: [], level: 2, parent: 'OVERVIEW',
  build(app) {
    const { outer, stage } = makeStage(W, H);
    const mk = (y: number, ttl: string, paths: [string, number, number][], dashed: string[] = []) => {
      const chart = new TrendChart(app, paths.map((p) => p[0]), { axes: true, height: 200, span: 3600, scales: Object.fromEntries(paths.map((p) => [p[0], [p[1], p[2]] as [number, number]])), dashed: new Set(dashed) });
      stage.append(h('div', { class: 'rx-trend', style: `position:absolute;left:30px;top:${y}px;width:1540px` }, h('div', { class: 'trend-title' }, ttl), chart.el));
      return chart;
    };
    const c = [
      mk(60, 'Temperatures °C (0–1200): TIC-120 PV / SP (dashed), TT-121 stack, TT-120A', [['TIC-120/PV', 0, 1200], ['TIC-120/SP', 0, 1200], ['TT-121/PV.CV', 0, 1200], ['TT-120A/PV.CV', 0, 1200]], ['TIC-120/SP']),
      mk(330, 'Flows: fuel gas FT-101 (0–250 Nm³/h), air FT-110 (0–8000 Nm³/h), waste FT-130 (0–5000), FT-131 (0–1500)', [['FT-101/PV.CV', 0, 250], ['FT-110/PV.CV', 0, 8000], ['FT-130/PV.CV', 0, 5000], ['FT-131/PV.CV', 0, 1500]]),
      mk(600, 'O2 AT-123 / AIC-123 SP (0–25 %), NOx and CO (0–400 mg/Nm³)', [['AT-123/PV.CV', 0, 25], ['AIC-123/SP', 0, 25], ['AY-124-NOX/PV.CV', 0, 400], ['AY-124-CO/PV.CV', 0, 400]], ['AIC-123/SP']),
    ];
    stage.append(title(this.title, W));
    return { el: outer, gems: [], update: () => c.forEach((x) => x.draw()), dispose: () => c.forEach((x) => x.dispose()) };
  },
};

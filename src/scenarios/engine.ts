import { buildWorld, type ToWorld } from './toWorld';

/** De wereld waarop scenario's draaien: TO-101 (procesmodel + DCS + SEQ-101). */
export type World = ToWorld;

/**
 * Scenario-engine (laag 3): scripted tijdlijn van malfunctions, verwachte operatoracties met tijdvenster,
 * score en nabespreking. Scenario's zijn data; er is geen bouwgereedschap in de UI.
 */

/** Een gebeurtenis op de tijdlijn. `apply(frac)` wordt tijdens de ramp aangeroepen met 0..1 (bij ramp 0 eenmaal met 1). */
export interface TimelineEvent {
  at: number; // s na start
  ramp?: number; // s
  label: string; // Nederlands, voor het instructeurslog
  apply: (t: World, frac: number) => void;
}

export interface ExpectedAction {
  id: string;
  text: string; // wat de operator moet doen (NL)
  hint: string;
  /** venster t.o.v. de scenario-start (s); in het venster = vol punt, daarna = half punt */
  from: number;
  until: number;
  points: number;
  check: (t: World, e?: ScenarioEngine) => boolean;
  /** toelichting in de nabespreking */
  why: string;
}

export interface Penalty {
  id: string;
  text: string;
  points: number;
  check: (t: World) => boolean;
}

/** stap in een opstartgids: wat, waarom, waar kijken en hoe de simulator controleert dat het gedaan is */
export interface GuideStep {
  id: string;
  phase: string;
  title: string;
  /** wat moet de operator doen */
  doit: string;
  /** waarom: de procesreden achter de stap */
  why: string;
  /** tags om te bewaken (live waarde in het uitlegpaneel) */
  watch?: string[];
  /** display waar deze stap uitgevoerd wordt */
  screen?: string;
  /** veiligheid / valkuil */
  caution?: string;
  /** bron in de INEOS-documenten */
  ref?: string;
  /** geen modelcontrole mogelijk: de operator bevestigt zelf */
  confirm?: boolean;
  check?: (t: World, e: ScenarioEngine) => boolean;
  /** voorwaarden die de stap afronden (live afgevinkt in het uitlegpaneel); zonder `check` is de stap klaar als alle voorwaarden waar zijn */
  conds?: { label: string; ok: (t: World) => boolean }[];
  points?: number;
}
export interface GuidePhase { id: string; title: string; why: string }
export interface GuideDef {
  /** kop van de volgordelijst rechts (standaard 'VOLGORDE') */
  title?: string;
  /** false: acties mogen in willekeurige volgorde gebeuren (verstoringsscenario's); standaard strikt */
  strict?: boolean;
  intro: string;
  phases: GuidePhase[];
  /** opstartblad: streefwaarden voor deze opstart */
  sheet: { label: string; value: string }[];
  steps: GuideStep[];
  /** kernwaarden die altijd rechts getoond worden */
  keyTags: string[];
}

export interface ScenarioDef {
  id: string;
  title: string;
  level: 'basis' | 'gevorderd' | 'opstart';
  /** beginstand: koud (installatie stil) of warm (in bedrijf op temperatuur, afgassen in dienst) */
  initial?: 'cold' | 'hot';
  /** extra beginvoorwaarden na de beginstand */
  setup?: (t: World) => void;
  /** opstartgids met uitleg links en rechts van het scherm; acties moeten dan in volgorde */
  guide?: GuideDef;
  /** briefing voor de trainee (geen oplossing verklappen) */
  briefing: string;
  /** instructeursnotitie: wat gebeurt er en wat is het doel */
  instructorNote: string;
  timeline: TimelineEvent[];
  actions: ExpectedAction[];
  penalties: Penalty[];
  maxTime: number;
  speedHint?: number;
}

export interface ActionResult {
  id: string;
  doneAt: number | null;
  earned: number;
  late: boolean;
}

export class ScenarioEngine {
  t: World;
  elapsed = 0;
  finished = false;
  readonly results: ActionResult[];
  readonly penaltyHits = new Map<string, number>();
  readonly log: { time: number; text: string }[] = [];
  /** door de operator bevestigde (niet-meetbare) stappen */
  readonly confirmed = new Set<string>();
  private fired = new Set<number>();
  private ramping = new Map<number, number>();
  private acc = 0;

  constructor(readonly def: ScenarioDef, t?: World) {
    this.t = t ?? buildWorld(def.initial ?? 'cold');
    def.setup?.(this.t);
    this.results = def.actions.map((a) => ({ id: a.id, doneAt: null, earned: 0, late: false }));
    this.t.plant.onPost((dt: number) => this.update(dt));
    this.logLine('Scenario gestart');
  }

  private logLine(text: string): void {
    this.log.push({ time: this.elapsed, text });
  }

  get maxScore(): number {
    return this.def.actions.reduce((s, a) => s + a.points, 0);
  }
  get score(): number {
    const earned = this.results.reduce((s, r) => s + r.earned, 0);
    const pen = [...this.penaltyHits.keys()].reduce((s, id) => s + (this.def.penalties.find((p) => p.id === id)?.points ?? 0), 0);
    return Math.max(0, earned - pen);
  }
  get percent(): number {
    return this.maxScore > 0 ? Math.round((100 * this.score) / this.maxScore) : 0;
  }

  update(dt: number): void {
    if (this.finished) return;
    this.elapsed += dt;
    // tijdlijn
    this.def.timeline.forEach((ev, i) => {
      if (this.elapsed < ev.at) return;
      if (!this.fired.has(i)) {
        this.fired.add(i);
        this.logLine(`Malfunction: ${ev.label}`);
        if (!ev.ramp) ev.apply(this.t, 1);
        else this.ramping.set(i, 0);
      }
      if (this.ramping.has(i)) {
        const frac = Math.min(1, (this.elapsed - ev.at) / (ev.ramp ?? 1));
        ev.apply(this.t, frac);
        if (frac >= 1) this.ramping.delete(i);
      }
    });
    // evalueer 2× per seconde
    this.acc += dt;
    if (this.acc < 0.5) return;
    this.acc = 0;
    this.def.actions.forEach((a, i) => {
      const r = this.results[i];
      if (r.doneAt !== null || this.elapsed < a.from) return;
      if (this.def.guide && this.def.guide.strict !== false && i > 0 && this.results[i - 1].doneAt === null) return; // opstartgids: strikt in volgorde
      if (a.check(this.t, this)) {
        r.doneAt = this.elapsed;
        r.late = this.elapsed > a.until;
        r.earned = r.late ? Math.round(a.points / 2) : a.points;
        this.logLine(`Actie: ${a.text}${r.late ? ' (te laat)' : ''}`);
      }
    });
    for (const p of this.def.penalties) {
      if (!this.penaltyHits.has(p.id) && p.check(this.t)) {
        this.penaltyHits.set(p.id, this.elapsed);
        this.logLine(`Fout: ${p.text}`);
      }
    }
    const allDone = this.results.every((r) => r.doneAt !== null);
    if (allDone || this.elapsed >= this.def.maxTime) {
      this.finished = true;
      this.logLine(`Einde: score ${this.percent}%`);
    }
  }

  /** index van de eerstvolgende niet-voltooide stap (opstartgids) */
  get current(): number {
    const i = this.results.findIndex((r) => r.doneAt === null);
    return i < 0 ? this.results.length : i;
  }
  confirm(id: string): void { this.confirmed.add(id); }

  /** nabespreking: per actie wat er gebeurde en waarom het ertoe doet */
  debrief(): string[] {
    const lines: string[] = [`Score: ${this.score} / ${this.maxScore} (${this.percent}%)`];
    this.def.actions.forEach((a, i) => {
      const r = this.results[i];
      const state = r.doneAt === null ? 'NIET UITGEVOERD' : r.late ? `te laat (${Math.round(r.doneAt)} s, venster ${a.until} s)` : `OK (${Math.round(r.doneAt)} s)`;
      lines.push(`• ${a.text} – ${state}. ${a.why}`);
    });
    for (const id of this.penaltyHits.keys()) {
      const p = this.def.penalties.find((x) => x.id === id);
      if (p) lines.push(`• Fout: ${p.text} (−${p.points})`);
    }
    return lines;
  }
}

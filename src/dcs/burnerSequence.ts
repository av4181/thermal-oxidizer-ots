/**
 * SEQ-101 – Brandersturing TO-101: één sequentie voor opstart, bedrijf en stop van de brander, met de BMS-beveiligingen
 * (Master Fuel Trip) erin geïntegreerd zoals de Zeeco-PLC.
 *
 * Gebaseerd op EN 746-2 en de aangeleverde referenties:
 *  - BMS control narrative PK-2002 (Technip/Unipetrol): safe-start check, spoelpositie, voorspoelen ≥ 5 volumewisselingen,
 *    valve proving (VPS) stappen A–E, laagvuurpositie, waakvlam-TFI 10 s + PFEP 3 s, hoofdvlam-TFI 10 s + MFEP 3 s
 *    (onderbroken waakvlam), run mode, reset na TRIP.
 *  - Bertrams A681 AWL (FB680 lektest, FB740/FC612 ontsteking, FC651 opwarmen 500/700 °C, FC620 restgas-vrijgave):
 *    stapnummering, opwarmfasen en vrijgave van de afgassen pas "op temperatuur".
 *
 * Stappen (startprogramma):
 *   000 TRIP – reset vereist        010 gereed (safe-start)        020 blower start
 *   030 spoelpositie lucht          040 voorspoelen + VPS          050 laagvuurpositie
 *   060 waakvlam TFI (10 s)         065 waakvlam stabiel (3 s)     070 hoofdvlam TFI (10 s)
 *   075 hoofdvlam stabiel (3 s)     080 opwarmen 1 (→ 500 °C)      085 opwarmen 2 (→ 700 °C)
 *   090 opwarmen 3 (→ SP)           095 op temperatuur, afgassen vrijgegeven (RUN)
 * Stopprogramma:
 *   100 afgassen uit                110 afbouwen naar laagvuur      120 hoofdgas dicht
 *   130 naspoelen                   140 afkoelen met lucht          150 blower stop → 010
 * Na een TRIP: 001 naspoelen (blower blijft draaien), daarna 000 tot reset.
 */
import type { SimContext } from './context';
import { logChange, logEvent } from './context';
import type { AlarmDef, SimModule, WriteResult } from './types';

/** wat de sequentie van het veld ziet en aanstuurt (de koppeling met model en DCS-modules zit in scenarios/toWorld.ts) */
export interface BurnerIo {
  // ingangen (voting/selectie gebeurt in toWorld)
  flameA: number; // % UV-signaal BE-111A
  flameB: number;
  airFlow: number; // Nm³/h FT-110
  blowerRunning: boolean;
  pFuelUp: number; // mbarg PT-101
  pFuelDown: number; // mbarg PT-102
  pVps: number; // mbarg PT-104
  pIa: number; // barg PT-103
  tChamber: number; // °C (HS-120)
  tChamberHH: boolean; // 2oo2 op TT-120A/B
  tStack: number; // °C TT-121
  fvLowFire: boolean; // ZSL FV-101
  fuelValvesClosed: boolean; // ZSC XV-101A/B, XV-102A/B
  ventsOpen: boolean; // ZSO XV-101C, XV-102C
  wasteClosed: boolean; // ZSC XV-130/131
  eStop: boolean;
  /** eerste regelkring die tijdens het opwarmen niet in CAS staat (TIC-120, FIC-101, FIC-110) of null */
  loopNotCas: string | null;
  // uitgangen (worden door toWorld naar de kleppen/regelaars geschreven)
  out: {
    blower: boolean;
    xv101a: boolean; xv101b: boolean; xv101c: boolean; // c = ventiel (true = open)
    xv102a: boolean; xv102b: boolean; xv102c: boolean;
    igniter: boolean;
    /** luchtvraag van de BMS (Nm³/h) of null = vrijgegeven aan de verbrandingsregeling */
    airForce: number | null;
    /** FV-101 forceren (0..100 %) of null = vrijgegeven aan FIC-101 */
    fvForce: number | null;
    /** TIC-120 setpoint tijdens opwarmen/afbouwen of null = operator */
    ticSp: number | null;
    wasteRelease: boolean;
    wasteClose: boolean;
  };
}

export interface BurnerSeqCfg {
  purgeFlow: number; // Nm³/h
  lightOffFlow: number; // Nm³/h
  coolFlow: number; // Nm³/h
  lowFirePos: number; // % FV-101
  purgeVolume: number; // m³ (kamer + schoorsteen) voor 5 volumewisselingen
  purgeMinTime: number; // s
  fsll: number; // Nm³/h luchtdebiet LL
  pFuelLL: number; // mbarg
  pFuelHH: number; // mbarg
  pIaL: number; // barg
  tStackHH: number; // °C
  flameOn: number; // % UV-signaal "vlam"
  ffrt: number; // s flame failure response time
  heat: { t1: number; t2: number; sp: number; rate: number }; // °C, °C, °C, °C/h
  wastePermissive: number; // °C TT-121 voor afgasvrijgave
  coolEnd: number; // °C kamer waarop de blower na een stop mag stoppen
  vps: { stab: number; quick: number; test: number; lowLim: number; highLim: number }; // s, s, s, mbarg, mbarg
}

export const DEFAULT_SEQ_CFG: BurnerSeqCfg = {
  purgeFlow: 4500, lightOffFlow: 1000, coolFlow: 3000, lowFirePos: 60, purgeVolume: 26, purgeMinTime: 60,
  fsll: 600, pFuelLL: 700, pFuelHH: 1800, pIaL: 4, tStackHH: 1050, flameOn: 20, ffrt: 3,
  heat: { t1: 500, t2: 700, sp: 850, rate: 180 }, wastePermissive: 600, coolEnd: 250,
  vps: { stab: 5, quick: 3, test: 22, lowLim: 100, highLim: 900 },
};

export interface TripCause { id: string; text: string; active: (io: BurnerIo, s: BurnerSequence) => boolean }

export class BurnerSequence implements SimModule {
  readonly kind = 'SEQ' as const;
  step = 10;
  stepTime = 0;
  /** tijd in de huidige substap van de VPS */
  vpsPhase = '';
  vpsResult: 'NOT RUN' | 'RUNNING' | 'PASSED' | 'FAILED' = 'NOT RUN';
  purgedVolume = 0; // m³ actueel
  purgeTime = 0;
  firstOut: string | null = null;
  tripped = false;
  /** stopprogramma aangevraagd */
  stopReq = false;
  /** laatste geweigerde opdracht (voor de faceplate) */
  lastReject = '';
  ticRampSp = 0;
  private flameLostT = 0;
  private flameSeenIdleT = 0;
  private causes: TripCause[];
  private tripDef: AlarmDef;
  private flameDiscDef: AlarmDef;
  private vpsDef: AlarmDef;
  private holdDef: AlarmDef;
  /** reden waarom de sequentie wacht (HOLD) of null */
  hold: string | null = null;

  constructor(
    private ctx: SimContext,
    readonly tag: string,
    public description: string,
    public unit: string,
    readonly io: BurnerIo,
    readonly cfg: BurnerSeqCfg = DEFAULT_SEQ_CFG,
  ) {
    const base = { module: tag, description, unit, area: ctx.area, node: ctx.node };
    this.tripDef = { ...base, param: 'TRIP', type: 'PROCESS', priority: 'CRITICAL' };
    this.flameDiscDef = { ...base, param: 'FLAME_DISC', type: 'DEVICE', priority: 'WARNING' };
    this.vpsDef = { ...base, param: 'VPS_FAIL', type: 'PROCESS', priority: 'WARNING' };
    this.holdDef = { ...base, param: 'HOLD', type: 'PROCESS', priority: 'WARNING' };
    const gasInUse = (s: BurnerSequence): boolean => s.step >= 60 && s.step < 130;
    const flameExpected = (s: BurnerSequence): boolean => (s.step >= 65 && s.step < 120);
    this.causes = [
      { id: 'ESD', text: 'Noodstop HS-100', active: (io) => io.eStop },
      { id: 'IA', text: 'Instrumentlucht laag PT-103 (PALL)', active: (io, s) => s.step >= 20 && io.pIa < cfg.pIaL },
      { id: 'BLOWER', text: 'Verbrandingsluchtblower B-101 gestopt', active: (io, s) => s.step >= 30 && s.step < 150 && !io.blowerRunning },
      { id: 'FSLL', text: 'Verbrandingslucht laag-laag FT-110 (FSLL)', active: (io, s) => s.step >= 40 && s.step < 150 && io.airFlow < cfg.fsll },
      { id: 'PLL', text: 'Aardgasdruk laag-laag PT-101', active: (io, s) => gasInUse(s) && io.pFuelUp < cfg.pFuelLL },
      { id: 'PHH', text: 'Aardgasdruk hoog-hoog PT-102', active: (io, s) => s.step >= 70 && s.step < 120 && io.pFuelDown > cfg.pFuelHH },
      { id: 'FLAME', text: 'Vlamverlies BE-111A/B (2oo2)', active: (io, s) => flameExpected(s) && s.flameLostT >= cfg.ffrt },
      { id: 'TCHHH', text: 'Kamertemperatuur hoog-hoog TT-120A/B (2oo2)', active: (io) => io.tChamberHH },
      { id: 'TSTHH', text: 'Schoorsteentemperatuur hoog-hoog TT-121', active: (io) => io.tStack > cfg.tStackHH },
    ];
    this.resetOutputs();
  }

  get stepName(): string { return STEP_NAMES[this.step] ?? `${this.step}`; }
  /** brander brandt en is vrijgegeven aan de regeling */
  get released(): boolean { return this.step >= 80 && this.step <= 110 && !this.tripped; }
  get atTemperature(): boolean { return this.step === 95; }
  get running(): boolean { return this.step > 10 && this.step !== 0 && this.step !== 1; }
  get tripCauses(): { id: string; text: string; active: boolean }[] {
    return this.causes.map((c) => ({ id: c.id, text: c.text, active: c.active(this.io, this) }));
  }
  /** voorwaarden om te starten (safe-start check) */
  get startPermissives(): { text: string; ok: boolean }[] {
    const io = this.io;
    return [
      { text: 'Geen TRIP / gereset', ok: !this.tripped && this.step === 10 },
      { text: 'Brandstofkleppen dicht (ZSC XV-101A/B, XV-102A/B)', ok: io.fuelValvesClosed },
      { text: 'Ventielen open (ZSO XV-101C, XV-102C)', ok: io.ventsOpen },
      { text: 'Geen vlam gezien (BE-111A/B)', ok: io.flameA < this.cfg.flameOn && io.flameB < this.cfg.flameOn },
      { text: 'Afgaskleppen dicht (ZSC XV-130/131)', ok: io.wasteClosed },
      { text: 'Instrumentlucht OK (PT-103)', ok: io.pIa >= this.cfg.pIaL },
      { text: 'Aardgasdruk OK (PT-101)', ok: io.pFuelUp >= this.cfg.pFuelLL },
      { text: 'Noodstop niet actief', ok: !io.eStop },
    ];
  }

  // ── operatoropdrachten ─────────────────────────────────────────────────────────────────────────────────────────────
  private reject(t: string): WriteResult {
    this.lastReject = t;
    logEvent(this.ctx, this, 'EVENT', 'COMMAND', 'REJECTED', t);
    return { ok: false, reason: t };
  }
  start(): WriteResult {
    if (this.step !== 10) return this.reject(`Start enkel vanuit stap 010 (nu ${this.step} ${this.stepName})`);
    const nok = this.startPermissives.find((p) => !p.ok);
    if (nok) return this.reject(`Startvoorwaarde: ${nok.text}`);
    logChange(this.ctx, this, 'COMMAND', 'IDLE', 'START');
    this.lastReject = '';
    this.goto(20);
    return { ok: true };
  }
  stop(): WriteResult {
    if (this.step < 20 || this.step >= 100 || this.step === 0 || this.step === 1) return this.reject('Geen lopend startprogramma / bedrijf');
    logChange(this.ctx, this, 'COMMAND', 'RUN', 'STOP');
    this.stopReq = true;
    // vóór de vlam: direct naar naspoelen; met vlam: gecontroleerd afbouwen
    this.goto(this.step >= 65 ? 100 : 130);
    return { ok: true };
  }
  reset(): WriteResult {
    if (this.step !== 0) return this.reject('Reset enkel na een TRIP (stap 000)');
    const act = this.causes.find((c) => c.id !== 'FLAME' && c.active(this.io, this));
    if (act) return this.reject(`Trip-oorzaak nog actief: ${act.text}`);
    logChange(this.ctx, this, 'COMMAND', 'TRIP', 'RESET');
    this.tripped = false;
    this.firstOut = null;
    this.vpsResult = 'NOT RUN';
    this.goto(10);
    return { ok: true };
  }
  /** noodstop vanaf het HMI (HS-100) wordt via io.eStop gelezen; dit is de softknop "TRIP" */
  trip(text = 'Handmatige brandertrip'): void {
    this.mft(text);
  }

  // ── uitvoering ─────────────────────────────────────────────────────────────────────────────────────────────────────
  private resetOutputs(): void {
    Object.assign(this.io.out, {
      xv101a: false, xv101b: false, xv101c: true, xv102a: false, xv102b: false, xv102c: true, igniter: false,
      fvForce: 0, wasteRelease: false, wasteClose: true,
    });
  }
  private goto(n: number): void {
    logEvent(this.ctx, this, 'EVENT', 'STEP', `${String(n).padStart(3, '0')} ${STEP_NAMES[n] ?? ''}`);
    this.step = n;
    this.stepTime = 0;
  }
  private mft(text: string): void {
    if (this.tripped) return;
    this.tripped = true;
    if (!this.firstOut) this.firstOut = text;
    logEvent(this.ctx, this, 'EVENT', 'TRIP', 'TRIPPED', text);
    this.resetOutputs();
    this.io.out.ticSp = null;
    this.stopReq = false;
    this.purgedVolume = 0;
    this.purgeTime = 0;
    this.goto(this.io.blowerRunning ? 1 : 0);
  }

  /** initialisatie (snapshot): sequentie bevroren, uitgangen blijven staan */
  frozen = false;

  update(dt: number): void {
    if (this.frozen) return;
    const io = this.io, o = io.out, c = this.cfg;
    this.stepTime += dt;
    // vlambewaking (2oo2: trip pas als beide scanners de vlam verliezen; discrepantie = alarm)
    const fA = io.flameA >= c.flameOn, fB = io.flameB >= c.flameOn;
    this.flameLostT = !fA && !fB ? this.flameLostT + dt : 0;
    const flameExpected = this.step >= 65 && this.step < 120;
    this.ctx.alarms.set(this.flameDiscDef, flameExpected && fA !== fB, `Vlamdetectie ongelijk: A ${io.flameA.toFixed(0)} % / B ${io.flameB.toFixed(0)} %`, null);
    // vlam gezien zonder brandstof (stap 010–050) > 20 s → TRIP (safe-start check)
    this.flameSeenIdleT = this.step >= 10 && this.step <= 50 && (fA || fB) ? this.flameSeenIdleT + dt : 0;
    if (this.flameSeenIdleT > 20) this.mft('Vlam gezien zonder brandstof (safe-start check)');
    // trip-oorzaken
    if (!this.tripped) {
      const act = this.causes.find((x) => x.active(io, this));
      if (act) this.mft(act.text);
    }

    switch (this.step) {
      case 0: // TRIP – wacht op reset
        o.blower = io.blowerRunning;
        o.airForce = c.coolFlow;
        break;
      case 1: // naspoelen na TRIP
        o.blower = true;
        o.airForce = c.purgeFlow;
        this.purge(dt);
        if (this.purgeDone || !io.blowerRunning) this.goto(0);
        break;
      case 10:
        this.resetOutputs();
        o.airForce = io.blowerRunning ? c.coolFlow : 0;
        o.ticSp = null;
        break;
      case 20:
        o.blower = true;
        o.airForce = c.lightOffFlow;
        if (io.blowerRunning && io.airFlow > c.fsll) this.goto(30);
        else if (this.stepTime > 60) this.mft('Blower B-101 start niet');
        break;
      case 30:
        o.airForce = c.purgeFlow;
        if (io.airFlow >= 0.9 * c.purgeFlow) { this.purgedVolume = 0; this.purgeTime = 0; this.vpsResult = 'RUNNING'; this.vpsPhase = ''; this.goto(40); }
        else if (this.stepTime > 240) this.mft('Spoeldebiet niet bereikt binnen 4 min (FSH)');
        break;
      case 40:
        o.airForce = c.purgeFlow;
        if (io.airFlow < 0.8 * c.purgeFlow) { this.mft('Spoeldebiet verloren tijdens voorspoelen'); break; }
        this.purge(dt);
        this.vps(dt);
        if (this.vpsResult === 'FAILED') { this.mft(`Valve proving XV-101A/B mislukt (${this.vpsPhase})`); break; }
        if (this.purgeDone && this.vpsResult === 'PASSED') this.goto(50);
        break;
      case 50:
        o.airForce = c.lightOffFlow;
        o.fvForce = c.lowFirePos;
        if (Math.abs(io.airFlow - c.lightOffFlow) < 0.2 * c.lightOffFlow && io.fvLowFire && this.stepTime > 5) this.goto(60);
        else if (this.stepTime > 120) this.mft('Laagvuurpositie niet bevestigd (ZSL FV-101 / luchtdebiet)');
        break;
      case 60: // waakvlam trial for ignition
        o.xv102c = false; o.xv102a = true; o.xv102b = true; o.igniter = true;
        if (this.stepTime >= 10) {
          if (fA || fB) this.goto(65);
          else this.mft('Geen waakvlam na TFI 10 s');
        }
        break;
      case 65: // waakvlam stabilisatie
        o.igniter = false;
        if (this.stepTime >= 3) this.goto(70);
        break;
      case 70: // hoofdvlam trial for ignition
        o.xv101c = false; o.xv101a = true; o.xv101b = true; o.fvForce = c.lowFirePos;
        if (this.stepTime >= 10) {
          if (fA || fB) this.goto(75);
          else this.mft('Geen hoofdvlam na TFI 10 s');
        }
        break;
      case 75: // hoofdvlam stabilisatie, waakvlam uit (onderbroken waakvlam)
        o.xv102a = false; o.xv102b = false; o.xv102c = true;
        if (this.stepTime >= 3) { this.ticRampSp = io.tChamber; this.goto(80); }
        break;
      case 80: case 85: case 90: { // opwarmen in drie fasen (Bertrams FC651: 500 / 700 °C)
        o.fvForce = null; o.airForce = null;
        const target = this.step === 80 ? c.heat.t1 : this.step === 85 ? c.heat.t2 : c.heat.sp;
        o.ticSp = this.ticRampSp;
        // HOLD: het opwarmprogramma werkt alleen met de regelkringen in cascade; anders bevriest de helling
        if (io.loopNotCas) { this.hold = `${io.loopNotCas} niet in CAS – opwarmen staat stil`; break; }
        this.hold = null;
        this.ticRampSp = Math.min(target, Math.max(this.ticRampSp, io.tChamber - 50) + (c.heat.rate / 3600) * dt);
        o.ticSp = this.ticRampSp;
        if (io.tChamber >= target - 10 && this.ticRampSp >= target) this.goto(this.step === 80 ? 85 : this.step === 85 ? 90 : 95);
        break;
      }
      case 95: // RUN: op temperatuur, afgassen vrijgegeven
        o.fvForce = null; o.airForce = null; o.ticSp = null;
        o.wasteClose = false;
        o.wasteRelease = io.tChamber >= c.heat.sp - 50 && io.tStack >= c.wastePermissive;
        break;
      case 100: // stop: afgassen uit
        o.wasteRelease = false; o.wasteClose = true;
        if (io.wasteClosed && this.stepTime > 5) this.goto(110);
        else if (this.stepTime > 60) this.goto(110);
        break;
      case 110: // afbouwen naar laagvuur
        o.fvForce = c.lowFirePos; o.airForce = c.lightOffFlow * 1.5; o.ticSp = null;
        if (this.stepTime >= 60) this.goto(120);
        break;
      case 120: // hoofdgas dicht
        o.xv101a = false; o.xv101b = false; o.xv101c = true; o.fvForce = 0;
        if (io.fuelValvesClosed && this.stepTime > 3) { this.purgedVolume = 0; this.purgeTime = 0; this.goto(130); }
        break;
      case 130: // naspoelen
        this.resetOutputs();
        o.airForce = c.purgeFlow;
        this.purge(dt);
        if (this.purgeDone) this.goto(140);
        break;
      case 140: // afkoelen met lucht
        o.airForce = c.coolFlow;
        if (io.tChamber < c.coolEnd) this.goto(150);
        break;
      case 150:
        o.blower = false; o.airForce = 0; this.stopReq = false;
        if (!io.blowerRunning || this.stepTime > 60) this.goto(10);
        break;
    }
    this.ctx.alarms.set(this.tripDef, this.tripped, `TRIP: ${this.firstOut ?? ''}`, null);
    if (this.step < 80 || this.step > 90 || this.tripped) this.hold = null;
    this.ctx.alarms.set(this.holdDef, this.hold !== null, `HOLD: ${this.hold ?? ''}`, null);
    this.ctx.alarms.set(this.vpsDef, this.vpsResult === 'FAILED', `Valve proving mislukt: ${this.vpsPhase}`, null);
  }

  /** spoelvolume integreren (Nm³/h lucht → werkelijke m³ bij ~20 °C is voldoende nauwkeurig, conservatief bij hete kamer) */
  private purge(dt: number): void {
    this.purgedVolume += (this.io.airFlow / 3600) * dt;
    this.purgeTime += dt;
  }
  get purgeDone(): boolean { return this.purgedVolume >= 5 * this.cfg.purgeVolume && this.purgeTime >= this.cfg.purgeMinTime; }
  get purgeProgress(): number { return Math.min(1, this.purgedVolume / (5 * this.cfg.purgeVolume)); }

  /** valve proving (narrative PK-2002 stappen A–E): lek-test XV-101A met B open naar de kamer, daarna XV-101B met A open */
  private vpsT = 0;
  private vps(dt: number): void {
    if (this.vpsResult !== 'RUNNING') return;
    const o = this.io.out, v = this.cfg.vps, p = this.io.pVps;
    if (this.vpsPhase === '') { this.vpsPhase = 'A'; this.vpsT = 0; }
    this.vpsT += dt;
    const next = (ph: string): void => { this.vpsPhase = ph; this.vpsT = 0; };
    switch (this.vpsPhase) {
      case 'A': // ventiel sluiten
        o.xv101c = false; o.xv101a = false; o.xv101b = false;
        if (this.vpsT >= v.stab) next('B');
        break;
      case 'B': // XV-101B open: tussenruimte drukloos maken, snelle drukdaling-test XV-101A
        o.xv101b = true;
        if (this.vpsT >= v.quick) { if (p > v.lowLim) { this.vpsResult = 'FAILED'; this.vpsPhase = 'B: XV-101A lekt (druk blijft)'; } else next('C'); }
        break;
      case 'C': // XV-101B dicht, 22 s: druk mag niet stijgen (XV-101A lek)
        o.xv101b = false;
        if (this.vpsT >= v.test) { if (p > v.lowLim) { this.vpsResult = 'FAILED'; this.vpsPhase = 'C: XV-101A lekt (drukopbouw)'; } else next('D'); }
        break;
      case 'D': // XV-101A open: tussenruimte op druk
        o.xv101a = true;
        if (this.vpsT >= v.quick + v.stab) { if (p < v.highLim) { this.vpsResult = 'FAILED'; this.vpsPhase = 'D: geen druk tussen de kleppen'; } else next('E'); }
        break;
      case 'E': // XV-101A dicht, 22 s: druk mag niet zakken (XV-101B lek)
        o.xv101a = false;
        if (this.vpsT >= v.test) {
          if (p < v.highLim) { this.vpsResult = 'FAILED'; this.vpsPhase = 'E: XV-101B lekt (drukverlies)'; }
          else { o.xv101c = true; this.vpsResult = 'PASSED'; this.vpsPhase = 'OK'; }
        }
        break;
    }
  }
}

export const STEP_NAMES: Record<number, string> = {
  0: 'TRIP – RESET VEREIST', 1: 'TRIP – NASPOELEN', 10: 'GEREED (SAFE-START)', 20: 'BLOWER START', 30: 'SPOELPOSITIE LUCHT',
  40: 'VOORSPOELEN + VALVE PROVING', 50: 'LAAGVUURPOSITIE', 60: 'WAAKVLAM TFI', 65: 'WAAKVLAM STABIEL', 70: 'HOOFDVLAM TFI',
  75: 'HOOFDVLAM STABIEL', 80: 'OPWARMEN 1 (500 °C)', 85: 'OPWARMEN 2 (700 °C)', 90: 'OPWARMEN 3 (SP)', 95: 'OP TEMPERATUUR – RUN',
  100: 'STOP: AFGASSEN UIT', 110: 'STOP: AFBOUWEN LAAGVUUR', 120: 'STOP: HOOFDGAS DICHT', 130: 'NASPOELEN', 140: 'AFKOELEN', 150: 'BLOWER STOP',
};

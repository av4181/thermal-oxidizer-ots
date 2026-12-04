/**
 * Operatortrainingsscenario's TO-101 (laag 3).
 *   S1 – Koude opstart: BMS resetten, SEQ-101 starten (spoelen, valve proving, waakvlam, hoofdvlam, opwarmen),
 *        afgassen in dienst nemen.
 *   S2 – Normale shutdown: afgassen uit dienst, SEQ-101 stop (afbouwen, hoofdgas dicht, naspoelen, afkoelen).
 *   S3 – Normaal bedrijf met verstoring van de afgastoevoer: koolwaterstofpiek in waste gas 2, daarna valt de
 *        ventilator van waste gas 1 uit.
 */
import type { GuideDef, GuideStep, ScenarioDef, World } from './engine';
import { molarMass, toMoleFractions, P_ATM } from '../model';

const active = (t: World, id: string): boolean => t.plant.alarms.alarms.get(id)?.active ?? false;
const acked = (t: World, id: string): boolean => { const a = t.plant.alarms.alarms.get(id); return !!a && a.acked; };
const dcSp = (t: World, tag: string): number => t.plant.dc(tag).sp;
const dcPv = (t: World, tag: string): number | null => t.plant.dc(tag).pv;
const ty = (t: World): number => t.plant.ai('TY-120').pv;
const rejectedPermissive = (t: World, tag: string): boolean => (t.plant.dc(tag).lastReject?.text ?? '').startsWith('Permissive');

/** samenstelling van waste gas 2 met een gegeven hexaangehalte (mol-%) */
function wg2Hexane(t: World, pct: number): void {
  const line = t.to.waste[1].line;
  const x = toMoleFractions({ basis: 'mol', components: { N2: 97.2 - (pct - 1.2), 'n-hexane': pct, isobutane: 0.8, C2H4: 0.3, H2O: 0.5, C2H5Cl: 0.01 } });
  line.x = x;
  line.mw = molarMass(x);
}

type StepText = Pick<GuideStep, 'phase' | 'doit'> & Partial<Pick<GuideStep, 'watch' | 'screen' | 'caution'>>;
/** gids links/rechts op het scherm: één uitlegstap per verwachte actie (zelfde volgorde) */
function guide(def: ScenarioDef, g: Omit<GuideDef, 'steps'>, texts: Record<string, StepText>): ScenarioDef {
  const steps: GuideStep[] = def.actions.map((a) => {
    const tx = texts[a.id];
    if (!tx) throw new Error(`gids: geen uitleg voor actie ${a.id}`);
    return { id: a.id, title: a.text, why: a.why, ...tx, check: a.check };
  });
  return { ...def, guide: { ...g, steps } };
}

const BASE: ScenarioDef[] = [
  {
    id: 'S1-STARTUP',
    title: 'S1 · Koude opstart TO-101',
    level: 'opstart',
    initial: 'cold',
    setup: (t) => {
      // de vorige stop was een noodstop: TRIP staat nog vergrendeld
      t.seq.step = 0;
      t.seq.tripped = true;
      t.seq.firstOut = 'Noodstop HS-100 (vorige shift)';
    },
    briefing:
      'TO-101 staat koud. De vorige shift heeft de installatie met de noodstop stilgelegd; de oorzaak is opgelost. ' +
      'Start de naverbrander op volgens de procedure en neem beide afgassen (waste gas 2 en waste gas 1) in dienst ' +
      'zodra de installatie op temperatuur is. Houd de emissies binnen de grenzen.',
    instructorNote:
      'Geen storingen. Doel: correcte volgorde – startvoorwaarden controleren, BMS reset, SEQ-101 start, spoelen + valve proving ' +
      'volgen, vlamopbouw, opwarmen in drie fasen (500/700/850 °C) en pas na de vrijgave (stap 095, TT-121) de afgassen openen. ' +
      'Eerst de waste gas 1 (koude lucht → meer aardgas), daarna waste gas 2 (hoge koolwaterstoflast). In omgekeerde volgorde schiet TY-120 boven 950 °C. Versnel de simulatie tijdens het opwarmen.',
    timeline: [],
    actions: [
      { id: 'reset', text: 'Reset de BMS na controle van de first-out (SEQ-101 in stap 010)', hint: 'De first-out staat op het BMS-scherm. Reset kan pas als geen trip-oorzaak meer actief is.', from: 0, until: 600, points: 10, check: (t) => t.seq.step === 10 || (t.seq.step > 10 && !t.seq.tripped), why: 'Na een TRIP moet de oorzaak gekend en opgelost zijn vóór een reset (EN 746-2).' },
      { id: 'start', text: 'Start SEQ-101 (brander start)', hint: 'Alle startvoorwaarden moeten groen zijn.', from: 0, until: 1200, points: 10, check: (t) => t.seq.step >= 20 && t.seq.step < 200, why: 'De sequentie voert het voorspoelen, de lektest en de ontsteking automatisch en in de juiste volgorde uit.' },
      { id: 'purge', text: 'Voorspoelen en valve proving geslaagd', hint: 'Volg de spoelvoortgang en PT-104 tijdens de lektest.', from: 0, until: 1800, points: 10, check: (t) => t.seq.step >= 50 && t.seq.vpsResult === 'PASSED', why: 'Minstens 5 volumewisselingen verwijderen een eventuele brandbare atmosfeer; de lektest bewijst dat de blokkleppen dicht zijn.' },
      { id: 'flame', text: 'Hoofdvlam aan en vrijgegeven aan de regeling (stap 080)', hint: 'Waakvlam-TFI 10 s, hoofdvlam-TFI 10 s; beide scanners BE-111A/B.', from: 0, until: 2400, points: 15, check: (t) => t.seq.step >= 80 && t.seq.step <= 95, why: 'Onderbroken waakvlam: de hoofdvlam moet zelfstandig door beide scanners gezien worden.' },
      { id: 'hot', text: 'Kamer op temperatuur, afgasvrijgave (stap 095)', hint: 'Opwarmen in fasen beschermt het vuurvast; versnel de simulatie.', from: 0, until: 16000, points: 10, check: (t) => t.seq.step === 95 && t.io.out.wasteRelease, why: 'Afgassen pas toelaten als de destructie gegarandeerd is (temperatuur kamer én schoorsteen).' },
      { id: 'xv130', text: 'Neem eerst waste gas 1 in dienst (XV-130 open)', hint: 'Grote, koude luchtstroom met weinig koolwaterstof: de aardgasvraag stijgt, de temperatuur blijft beheersbaar.', from: 0, until: 17000, points: 15, check: (t) => dcPv(t, 'XV-130') === 1, why: 'Met de koude luchtstroom eerst heeft de TIC reserve (meer aardgas) om de warmte van de drogerlucht daarna op te vangen.' },
      { id: 'xv131', text: 'Neem daarna waste gas 2 in dienst (XV-131 open)', hint: 'Waste gas 2 bevat veel koolwaterstof: TIC-120 neemt het aardgas terug.', from: 0, until: 17500, points: 15, check: (t) => dcPv(t, 'XV-131') === 1 && dcPv(t, 'XV-130') === 1, why: 'Rechtstreeks de rijke drogerlucht op een licht belaste kamer zetten jaagt de temperatuur boven 950 °C (split range < 50 % = koellucht).' },
      { id: 'stable', text: 'Stabiel bedrijf: TY-120 820–880 °C, CO < 50 mg/Nm³, beide afgassen in dienst', hint: 'TIC-120 in AUTO, AIC-123 bewaakt de O2.', from: 0, until: 18000, points: 15, check: (t) => t.seq.step === 95 && dcPv(t, 'XV-130') === 1 && dcPv(t, 'XV-131') === 1 && Math.abs(ty(t) - 850) < 30 && t.plant.ai('AY-124-CO').pv < 50, why: 'Doel van de installatie: volledige destructie bij minimaal aardgasverbruik en lage emissies.' },
    ],
    penalties: [
      { id: 'mft', text: 'TRIP tijdens de opstart', points: 40, check: (t) => t.seq.tripped && t.seq.firstOut !== 'Noodstop HS-100 (vorige shift)' },
      { id: 'perm', text: 'Afgasklep proberen te openen vóór de vrijgave', points: 10, check: (t) => rejectedPermissive(t, 'XV-130') || rejectedPermissive(t, 'XV-131') },
      { id: 'thi', text: 'Kamertemperatuur boven 950 °C (TT-120 HI)', points: 15, check: (t) => active(t, 'TT-120A/HI_ALM') || active(t, 'TT-120B/HI_ALM') },
      { id: 'esd', text: 'Noodstop gebruikt', points: 20, check: (t) => t.esd.hs100 },
    ],
    maxTime: 18000,
    speedHint: 30,
  },
  {
    id: 'S2-SHUTDOWN',
    title: 'S2 · Normale shutdown TO-101',
    level: 'basis',
    initial: 'hot',
    setup: (t) => {
      t.plant.onPost(() => {
        if (t.seq.stopReq && t.notes.stopChecked === undefined) {
          t.notes.stopChecked = true;
          t.notes.wasteOpenAtStop = t.to.waste.some((w) => !w.xv.closed);
        }
      });
    },
    briefing:
      'TO-101 draait op 850 °C met beide afgassen in dienst. De productie stopt voor onderhoud aan de afgasbronnen. ' +
      'Leg de naverbrander gecontroleerd stil en laat de blower na het afkoelen stoppen. Gebruik de noodstop niet.',
    instructorNote:
      'Goede volgorde: eerst de afgassen uit dienst (XV-131 en XV-130 dicht – stroomopwaarts melden), TY-120 en AT-123 laten ' +
      'stabiliseren, dan SEQ-101 STOP: afbouwen naar laagvuur, hoofdgas dicht, naspoelen (5 volumewisselingen), afkoelen met lucht ' +
      'tot < 250 °C, blower stop. De sequentie sluit de afgassen ook zelf, maar de procedure vraagt het vooraf (strafpunt).',
    timeline: [],
    actions: [
      { id: 'x131', text: 'Neem waste gas 2 uit dienst (XV-131 dicht)', hint: 'Afgassen eerst, de brander als laatste.', from: 0, until: 900, points: 15, check: (t) => dcSp(t, 'XV-131') === 0 && t.seq.step === 95, why: 'Zonder vlam mag er geen afgas in de kamer komen; eerst de afgassen, dan de brander.' },
      { id: 'x130', text: 'Neem waste gas 1 uit dienst (XV-130 dicht)', hint: 'Controleer FT-130 → 0.', from: 0, until: 900, points: 15, check: (t) => dcSp(t, 'XV-130') === 0 && t.seq.step === 95, why: 'Idem; de stroomopwaartse installatie moet het afgas zelf kunnen afvoeren.' },
      { id: 'stop', text: 'Geef STOP op SEQ-101', hint: 'Op het BMS-scherm.', from: 0, until: 1500, points: 20, check: (t) => t.seq.step >= 100 && t.seq.step <= 150, why: 'Het stopprogramma bouwt af naar laagvuur, sluit het hoofdgas en spoelt de kamer na.' },
      { id: 'purge', text: 'Naspoelen voltooid (stap 140 afkoelen)', hint: 'Spoelvoortgang op het BMS-scherm.', from: 0, until: 2400, points: 15, check: (t) => t.seq.step >= 140 && t.seq.step <= 150 || (t.seq.step === 10 && t.notes.stopChecked === true), why: 'Naspoelen verwijdert resten brandstof uit kamer en schoorsteen.' },
      { id: 'cold', text: 'Kamer < 250 °C en blower B-101 gestopt (SEQ-101 in stap 010)', hint: 'Afkoelen met lucht beschermt het vuurvast en de brander.', from: 0, until: 5400, points: 20, check: (t) => t.seq.step === 10 && t.notes.stopChecked === true && dcPv(t, 'B-101') === 0, why: 'De blower blijft koelen tot de brander en het vuurvast voldoende afgekoeld zijn.' },
    ],
    penalties: [
      { id: 'mft', text: 'TRIP tijdens de stop', points: 40, check: (t) => t.seq.tripped },
      { id: 'order', text: 'STOP gegeven terwijl er nog afgas in dienst was', points: 15, check: (t) => t.notes.wasteOpenAtStop === true },
      { id: 'esd', text: 'Noodstop gebruikt bij een normale stop', points: 20, check: (t) => t.esd.hs100 },
      { id: 'co', text: 'CO-emissie hoog (AY-124-CO HI)', points: 10, check: (t) => active(t, 'AY-124-CO/HI_ALM') },
    ],
    maxTime: 5400,
    speedHint: 10,
  },
  {
    id: 'S3-WASTE-UPSET',
    title: 'S3 · Normaal bedrijf: verstoring van de afgastoevoer',
    level: 'gevorderd',
    initial: 'hot',
    briefing:
      'TO-101 draait normaal op 850 °C met beide afgassen in dienst. Bewaak de naverbrander en de emissies en reageer op ' +
      'afwijkingen in de afgastoevoer. Houd de installatie in bedrijf als dat veilig kan.',
    instructorNote:
      'Na 2 min krijgt waste gas 2 een koolwaterstofpiek (hexaan 1,2 → 6 %, voedingsdruk +50 %, 3 min ramp). TIC-120 neemt het aardgas ' +
      'terug naar minimum en stuurt koellucht (split range < 50 %), maar TY-120 loopt toch boven 950 °C. Zonder ingreep blaast de overmaat ' +
      'koellucht de vlam uit (trip) of trip op TT-120 HH. Goede reactie: TT-120-alarm bevestigen, XV-131 sluiten (bron melden), na herstel ' +
      '(25 min) XV-131 weer openen. Na 30 min valt de ventilator van waste gas 1 uit: FT-130 LO (FSL) → XV-130 sluiten (dode lijn).',
    timeline: [
      { at: 120, ramp: 180, label: 'waste gas 2: koolwaterstofpiek (hexaan 1,2 → 6 %, druk +50 %)', apply: (t, f) => { wg2Hexane(t, 1.2 + 4.8 * f); const c = t.to.waste[1].cfg; t.to.waste[1].line.pSupply = c.pSupply + 0.5 * f * (c.pSupply - P_ATM); } },
      { at: 1500, label: 'waste gas 2 terug normaal', apply: (t) => { wg2Hexane(t, 1.2); t.to.waste[1].line.pSupply = t.to.waste[1].cfg.pSupply; } },
      { at: 1800, label: 'Waste gas 1: ventilator valt uit (geen afgasdruk meer)', apply: (t) => { t.to.waste[0].line.pSupply = P_ATM; } },
    ],
    actions: [
      { id: 'ackT', text: 'Bevestig het hoge-temperatuuralarm TT-120A', hint: 'Bekijk TIC-120: uitgang < 50 % = koellucht.', from: 120, until: 1200, points: 15, check: (t) => acked(t, 'TT-120A/HI_ALM') || acked(t, 'TT-120B/HI_ALM'), why: 'Elk alarm bevestigen en de oorzaak zoeken: hier de koolwaterstoflast van waste gas 2.' },
      { id: 'close131', text: 'Sluit XV-131 (waste gas 2) vóór de installatie tript', hint: 'De TIC kan niet verder terug: aardgas staat op minimum, de koellucht loopt op.', from: 120, until: 1300, points: 35, check: (t) => dcSp(t, 'XV-131') === 0 && !t.seq.tripped, why: 'Als de regeling verzadigd is, moet de warmtebron weg; te veel koellucht destabiliseert de vlam.' },
      { id: 'stable', text: 'Kamertemperatuur terug onder 900 °C zonder trip', hint: 'Volg TY-120 en AT-123.', from: 300, until: 1700, points: 15, check: (t) => t.seq.step === 95 && ty(t) < 900 && dcSp(t, 'XV-131') === 0, why: 'De regeling herstelt zodra de piek weg is.' },
      { id: 'reopen', text: 'Neem waste gas 2 opnieuw in dienst na herstel (XV-131 open)', hint: 'De afgasbron meldt dat de piek voorbij is (instructeur).', from: 1500, until: 2700, points: 10, check: (t) => dcPv(t, 'XV-131') === 1 && t.seq.step === 95, why: 'Afgas moet zo snel mogelijk weer naar de naverbrander i.p.v. naar een noodafvoer.' },
      { id: 'ackF', text: 'Bevestig het lage-debietalarm FT-130 (FSL)', hint: 'FT-130 en PT-130 vallen weg.', from: 1800, until: 2700, points: 10, check: (t) => acked(t, 'FT-130/LO_ALM'), why: 'Een wegvallend afgasdebiet wijst op een stilstaande ventilator stroomopwaarts.' },
      { id: 'close130', text: 'Sluit XV-130 (waste gas 1, dode lijn)', hint: 'PT-130 is weggevallen; de trek van de schoorsteen zuigt nu buitenlucht door de afgasleiding.', from: 1800, until: 2900, points: 15, check: (t) => dcSp(t, 'XV-130') === 0 && !t.seq.tripped, why: 'Een lijn zonder debiet isoleren voorkomt terugstroming en condensatie in de afgasleiding.' },
    ],
    penalties: [
      { id: 'mft', text: 'TRIP (installatie getript)', points: 50, check: (t) => t.seq.tripped },
      { id: 'thh', text: 'Kamertemperatuur hoog-hoog (TT-120 > 1100 °C)', points: 30, check: (t) => active(t, 'TT-120A/HI_HI_ALM') },
      { id: 'co', text: 'CO-emissie hoog (AY-124-CO HI)', points: 10, check: (t) => active(t, 'AY-124-CO/HI_ALM') },
    ],
    maxTime: 3000,
    speedHint: 5,
  },
];

// ── uitleg op het scherm (gids links: wat/waarom/let op/bewaak; rechts: volgorde, streefwaarden, kernwaarden) ─────────
const S1_GUIDE = guide(BASE[0], {
  title: 'KOUDE OPSTART',
  intro: 'De sequentie SEQ-101 doet het veiligheidswerk (spoelen, lektest, ontsteken, opwarmen). Jij controleert de voorwaarden, geeft de commando\'s en neemt de afgassen in dienst. Links staat per stap wat je doet en waarom.',
  phases: [
    { id: 'A', title: 'A · Voorbereiden en starten', why: 'Na een trip moet eerst de oorzaak gekend en weggenomen zijn. Pas dan mag de BMS gereset en opnieuw gestart worden (EN 746-2).' },
    { id: 'B', title: 'B · Voorspoelen en lektest', why: 'Een koude kamer kan brandbaar gas bevatten (lekkende klep, vorige trip). Vijf volumewisselingen lucht maken de kamer veilig; de lektest bewijst dat de blokkleppen dicht zijn vóór er gas komt.' },
    { id: 'C', title: 'C · Ontsteken', why: 'Eerst een kleine waakvlam met de ontsteker, dan de hoofdvlam op laagvuur. Elke vlam moet binnen de veiligheidstijd (TFI) door beide scanners gezien worden, anders trip.' },
    { id: 'D', title: 'D · Opwarmen', why: 'Het vuurvast mag niet sneller opwarmen dan 180 °C/h (scheuren door thermische spanning). De sequentie stuurt daarom het setpoint van TIC-120 in trappen.' },
    { id: 'E', title: 'E · Afgassen in dienst', why: 'Afgas mag pas in de kamer als de destructie gegarandeerd is: kamer ≥ 800 °C, schoorsteen ≥ 600 °C, brander in RUN.' },
  ],
  sheet: [
    { label: 'Spoeldebiet', value: '4500 Nm³/h, 5 volumes, ≥ 60 s' },
    { label: 'Laagvuur', value: 'lucht 1000 Nm³/h, FV-101 60 %' },
    { label: 'Veiligheidstijd (TFI)', value: 'waakvlam 10 s, hoofdvlam 10 s' },
    { label: 'Opwarmen', value: '500 / 700 / 850 °C, 180 °C/h' },
    { label: 'Afgasvrijgave', value: 'TY-120 ≥ 800 °C, TT-121 ≥ 600 °C' },
    { label: 'TSLL afgassen dicht', value: 'TY-120 < 750 °C (10 s)' },
    { label: 'Normaal bedrijf', value: 'TY-120 850 °C, O2 3–10 %, CO < 50' },
  ],
  keyTags: ['SEQ-101', 'TY-120', 'TT-121', 'FT-101', 'FT-110', 'AT-123', 'AY-124-CO'],
}, {
  reset: { phase: 'A', screen: 'BMS', watch: ['SEQ-101', 'PT-101', 'PT-103'],
    doit: 'Open het BMS-scherm en lees de first-out: "Noodstop HS-100 (vorige shift)". Controleer dat de noodstop vrij is en dat bij de tripoorzaken geen lamp meer rood staat. Bevestig het alarm SEQ-101/TRIP in de alarmlijst en druk RESET. De sequentie gaat naar 010.',
    caution: 'Het rode TRIP-alarm bij de start van dit scenario is geen nieuwe storing: het is de vergrendelde trip van de vorige shift. Een trip blijft actief tot RESET. Reset nooit zonder de oorzaak te kennen.' },
  start: { phase: 'A', screen: 'BMS', watch: ['SEQ-101', 'PT-101', 'PT-103'],
    doit: 'Controleer de startvoorwaarden rechtsboven op het BMS-scherm: alle lampen groen (instrumentlucht, aardgasdruk, blokkleppen dicht, ventielen open, afgassen dicht, geen noodstop). Druk START.',
    caution: 'Weigert de sequentie de start, dan staat de reden onder de knoppen. Een rode startvoorwaarde los je op in het veld, niet met een bypass.' },
  purge: { phase: 'B', screen: 'BMS', watch: ['FT-110', 'PT-104', 'SEQ-101'],
    doit: 'Niets bedienen: SEQ-101 start blower B-101 (020), zet de lucht op 4500 Nm³/h (030) en spoelt (040). Volg de spoelbalk. Tegelijk test de valve proving de blokkleppen XV-101A/B via PT-104 in de fasen A–E.',
    caution: 'Zakt het luchtdebiet onder het minimum, dan begint het spoelen opnieuw. Mislukt de lektest, dan trip: een blokklep lekt.' },
  flame: { phase: 'C', screen: 'BMS', watch: ['BE-111A', 'BE-111B', 'FT-101', 'FT-110'],
    doit: 'SEQ-101 zet laagvuur (050), opent het waakvlamgas met de ontsteker (060) en daarna het hoofdgas (070). Kijk naar de scannerbalken: beide moeten boven de vlamdrempel komen. In 075 gaat de waakvlam uit.',
    caution: 'Geen vlam binnen 10 s → trip en opnieuw spoelen. Niet blijven herstarten zonder oorzaak (ontsteker, gasdruk, scanner).' },
  hot: { phase: 'D', screen: 'AIR', watch: ['TIC-120', 'TY-120', 'TT-121', 'FT-101', 'SEQ-101'],
    doit: 'De sequentie stuurt het setpoint van TIC-120 (modus CAS) als helling van 180 °C/h naar 500, 700 en 850 °C. TIC-120 stuurt het aardgas via FIC-101; FIC-110 volgt met de lucht. Verhoog de simulatiesnelheid en volg TY-120.',
    caution: 'Zet TIC-120, FIC-101 of FIC-110 tijdens het opwarmen niet uit CAS: de sequentie gaat dan in HOLD (alarm SEQ-101/HOLD) en de helling staat stil tot de kring terug in CAS staat.' },
  xv130: { phase: 'E', screen: 'WASTE', watch: ['FT-130', 'TY-120', 'AT-123'],
    doit: 'Op het Waste Gas-scherm staan beide vrijgaven van XV-130 groen. Open XV-130 (faceplate → OPEN). De koude luchtstroom laat TY-120 even zakken; TIC-120 geeft meer aardgas.',
    caution: 'Eerst waste gas 1: het is lucht en brengt zuurstof mee. Neem je waste gas 2 (koolwaterstof in stikstof, geen zuurstof) eerst in dienst, dan is de verbrandingslucht alleen op het aardgas afgestemd: O2 zakt onder 2 % (AT-123 LO) en CO piekt tot AIC-123 lucht bijgestuurd heeft.' },
  xv131: { phase: 'E', screen: 'WASTE', watch: ['FT-131', 'TIC-120', 'AT-123', 'AY-124-CO'],
    doit: 'Open XV-131. De koolwaterstoffen in waste gas 2 leveren warmte: TIC-120 neemt het aardgas terug. Volg O2 en CO.',
    caution: 'Zakt de TIC-uitgang onder 50 %, dan stuurt de split range koellucht in plaats van minder gas: de kamer ontvangt dan meer warmte uit het afgas dan nodig.' },
  stable: { phase: 'E', screen: 'OVERVIEW', watch: ['TY-120', 'AT-123', 'AY-124-CO', 'AY-124-NOX'],
    doit: 'Controleer stabiel bedrijf: TY-120 820–880 °C, O2 3–10 %, CO < 50 mg/Nm³. TIC-120 en AIC-123 in AUTO, FIC-101 en FIC-110 in CAS. Bevestig resterende alarmen.' },
});

const S2_GUIDE = guide(BASE[1], {
  title: 'NORMALE STOP', strict: false,
  intro: 'Eerst de afgassen uit dienst, dan de brander. De sequentie bouwt daarna zelf af, spoelt na en koelt af.',
  phases: [
    { id: 'A', title: 'A · Afgassen uit dienst', why: 'Zonder vlam mag er geen afgas in de kamer komen. De bronnen stroomopwaarts moeten hun afgas zelf kunnen afvoeren: meld het vooraf.' },
    { id: 'B', title: 'B · Brander stoppen', why: 'STOP op SEQ-101 bouwt af naar laagvuur, sluit het hoofdgas, opent de ventielen en spoelt de kamer na.' },
    { id: 'C', title: 'C · Afkoelen', why: 'Het vuurvast en de brander koelen gecontroleerd af met lucht; de blower stopt pas onder 250 °C.' },
  ],
  sheet: [
    { label: 'Volgorde afgassen', value: 'waste gas 2, dan waste gas 1' },
    { label: 'Naspoelen', value: '5 volumes bij 4500 Nm³/h' },
    { label: 'Afkoelen tot', value: 'TY-120 < 250 °C' },
  ],
  keyTags: ['SEQ-101', 'TY-120', 'FT-130', 'FT-131', 'FT-101', 'FT-110'],
}, {
  x131: { phase: 'A', screen: 'WASTE', watch: ['FT-131', 'TY-120', 'TIC-120'],
    doit: 'Meld de stop aan de bron van waste gas 2 en sluit XV-131. TIC-120 compenseert de weggevallen warmte met meer aardgas.' },
  x130: { phase: 'A', screen: 'WASTE', watch: ['FT-130', 'TY-120', 'AT-123'],
    doit: 'Sluit XV-130 (waste gas 1). Wacht tot TY-120 en O2 stabiel zijn.' },
  stop: { phase: 'B', screen: 'BMS', watch: ['SEQ-101', 'FT-101'],
    doit: 'Druk STOP op het BMS-scherm. Volg de stappen 100 (afgassen dicht), 110 (laagvuur), 120 (hoofdgas dicht).',
    caution: 'Gebruik nooit de noodstop voor een normale stop: een trip sluit alles tegelijk en belast brander en vuurvast.' },
  purge: { phase: 'B', screen: 'BMS', watch: ['FT-110', 'SEQ-101'],
    doit: 'De sequentie spoelt na (130). Volg de spoelbalk tot 5 volumes.' },
  cold: { phase: 'C', screen: 'BMS', watch: ['TY-120', 'FT-110', 'B-101'],
    doit: 'Afkoelen met lucht (140) tot de kamer onder 250 °C is; daarna stopt de blower (150) en staat SEQ-101 in 010. Verhoog de simulatiesnelheid.' },
});

const S3_GUIDE = guide(BASE[2], {
  title: 'VERSTORING AFGASSEN', strict: false,
  intro: 'Normaal bedrijf. Bewaak TY-120, O2 en de emissies en reageer op afwijkingen in de afgastoevoer. De uitleg links volgt de verwachte reacties.',
  phases: [
    { id: 'A', title: 'A · Koolwaterstofpiek in waste gas 2', why: 'Meer koolwaterstof = meer warmte. Als TIC-120 het aardgas al op minimum heeft, kan hij alleen nog koellucht sturen. Wordt dat te veel, dan moet de warmtebron weg.' },
    { id: 'B', title: 'B · Herstel', why: 'Afgas hoort in de naverbrander, niet in een noodafvoer: zo snel mogelijk terug in dienst als de bron weer normaal is.' },
    { id: 'C', title: 'C · Ventilator waste gas 1 valt uit', why: 'Een lijn zonder voordruk laat de schoorsteentrek buitenlucht terugzuigen; isoleer de dode lijn.' },
  ],
  sheet: [
    { label: 'TY-120', value: 'SP 850 °C, HI 950, HH 1100 (trip)' },
    { label: 'TIC split range', value: '50–100 % gas, 0–50 % koellucht' },
    { label: 'Aardgas minimum', value: '40 Nm³/h' },
    { label: 'O2 kamer', value: '3–10 %, LO 2 %' },
  ],
  keyTags: ['TY-120', 'TIC-120', 'FT-101', 'FT-110', 'FT-130', 'FT-131', 'AT-123'],
}, {
  ackT: { phase: 'A', screen: 'AIR', watch: ['TY-120', 'TIC-120', 'FT-101', 'FT-110'],
    doit: 'TT-120A/B HI: bevestig het alarm en kijk op Air & Control naar de split range. Staat de TIC-uitgang onder 50 %, dan staat het aardgas al op minimum en stuurt de regeling koellucht.' },
  close131: { phase: 'A', screen: 'WASTE', watch: ['TY-120', 'FT-131', 'FT-110'],
    doit: 'Loopt TY-120 verder op terwijl de koellucht stijgt, sluit dan XV-131 en meld het aan de bron van waste gas 2.',
    caution: 'Niet wachten tot 1100 °C (trip TT-120 HH). Te veel koellucht kan ook de vlam uitblazen.' },
  stable: { phase: 'A', screen: 'OVERVIEW', watch: ['TY-120', 'AT-123', 'TIC-120'],
    doit: 'Volg het herstel: TIC-120 brengt TY-120 terug naar 850 °C zodra de piek weg is.' },
  reopen: { phase: 'B', screen: 'WASTE', watch: ['FT-131', 'TY-120', 'AY-124-CO'],
    doit: 'De bron meldt dat de piek voorbij is (na ±25 min): open XV-131 opnieuw en volg TY-120.' },
  ackF: { phase: 'C', screen: 'WASTE', watch: ['FT-130', 'PT-130'],
    doit: 'FT-130 LO: het debiet en de druk van waste gas 1 vallen weg. Bevestig het alarm en zoek de oorzaak (ventilator van de bron).' },
  close130: { phase: 'C', screen: 'WASTE', watch: ['FT-130', 'TY-120'],
    doit: 'Sluit XV-130 om de dode lijn te isoleren.' },
});

export const SCENARIOS: ScenarioDef[] = [S1_GUIDE, S2_GUIDE, S3_GUIDE];

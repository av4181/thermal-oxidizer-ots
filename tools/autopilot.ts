/**
 * "Modeloperator" per scenario: voert de verwachte handelingen uit zoals een goede operator ze zou doen (via dezelfde
 * DCS-ingangen als het HMI: seq.start/stop/reset, DiscreteDevice.setSp, alarm ack). Gebruikt in de tests en door
 * `npm run scenario -- <id> --auto` om de scenario's te valideren.
 */
import type { ScenarioEngine } from '../src/scenarios/engine';

export type Autopilot = (e: ScenarioEngine) => void;

const ackAll = (e: ScenarioEngine): void => {
  for (const a of [...e.t.plant.alarms.alarms.values()]) if (a.active && !a.acked) e.t.plant.alarms.ack(a.id);
};

export const AUTOPILOTS: Record<string, Autopilot> = {
  'S1-STARTUP': (e) => {
    const { seq, plant, io } = e.t;
    if (seq.step === 0 && e.elapsed > 30) seq.reset();
    if (seq.step === 10 && e.elapsed > 60) seq.start();
    if (seq.step === 95 && io.out.wasteRelease) {
      if (plant.dc('XV-130').sp === 0) plant.dc('XV-130').setSp(1);
      if (plant.dc('XV-130').pv === 1 && e.t.notes.x130 === undefined) e.t.notes.x130 = e.elapsed;
      if (e.t.notes.x130 !== undefined && e.elapsed - (e.t.notes.x130 as number) > 600 && plant.dc('XV-131').sp === 0) plant.dc('XV-131').setSp(1);
    }
    ackAll(e);
  },
  'S2-SHUTDOWN': (e) => {
    const { seq, plant } = e.t;
    if (e.elapsed > 60 && plant.dc('XV-131').sp === 1) plant.dc('XV-131').setSp(0);
    if (e.elapsed > 120 && plant.dc('XV-130').sp === 1) plant.dc('XV-130').setSp(0);
    if (e.elapsed > 300 && seq.step === 95) seq.stop();
    ackAll(e);
  },
  'S3-WASTE-UPSET': (e) => {
    const { plant } = e.t;
    const ty = plant.ai('TY-120').pv;
    const tHi = plant.alarms.alarms.get('TT-120A/HI_ALM');
    if (tHi?.active && !tHi.acked) plant.alarms.ack(tHi.id);
    if (e.elapsed < 1500 && ty > 955 && plant.dc('XV-131').sp === 1) plant.dc('XV-131').setSp(0);
    if (e.elapsed > 1560 && plant.dc('XV-131').sp === 0 && ty < 880) plant.dc('XV-131').setSp(1);
    const fsl = plant.alarms.alarms.get('FT-130/LO_ALM');
    if (fsl?.active && !fsl.acked) { plant.alarms.ack(fsl.id); }
    if (e.elapsed > 1860 && plant.ai('PT-130').pv < 5 && plant.dc('XV-130').sp === 1) plant.dc('XV-130').setSp(0); // geen voordruk meer
    ackAll(e);
  },
};

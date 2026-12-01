import type { App } from './app';
import type { Gem } from './gems';
import { overviewDisplay, fuelDisplay, airDisplay, wasteDisplay, analyzerDisplay, trendDisplay } from './toDisplays';
import { bmsDisplay } from './bmsDisplay';

/** Een procesdisplay (zoals een DeltaV Live-graphic): id, titel, revisie en een bouwfunctie die gems en animaties levert. */
export interface DisplayInstance {
  el: HTMLElement;
  gems: Gem[];
  update(): void;
  dispose?(): void;
}
export interface DisplayDef {
  id: string;
  /** tekst op de navigatieknop */
  nav: string;
  title: string;
  revisions: string[];
  /** unit waarvan het alarmrollup-kleur op de navigatieknop komt */
  unit?: string;
  /** extra units voor alarm-rollup (naast `unit`) */
  units?: string[];
  /** hiërarchieniveau (1 = overzicht … 4 = diagnose, zoals in DeltaV Live display sets) */
  level: 1 | 2 | 3 | 4;
  /** parent-display (voor de UP-pijl en de tab-dropdown) */
  parent?: string;
  build(app: App): DisplayInstance;
}

/** Volgorde = tabvolgorde (P&ID-volgorde: brandstof → lucht/brander → afgassen → BMS → analyse → trends). */
export const DISPLAYS: DisplayDef[] = [overviewDisplay, fuelDisplay, airDisplay, wasteDisplay, bmsDisplay, analyzerDisplay, trendDisplay];
export const DISPLAY_SET = { name: 'TO-101', home: 'OVERVIEW' };
export const displayChildren = (id: string): DisplayDef[] => DISPLAYS.filter((d) => d.parent === id);

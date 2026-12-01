/** Alarm Help-teksten (ISA-18.2 "master alarm database"-achtig). Sleutel: MODULE/PARAM */
export interface AlarmHelp {
  description: string;
  probableCause: string;
  consequence: string;
  action: string;
  design: string;
  responseTime: string;
}

export const ALARM_HELP: Record<string, AlarmHelp> = {
  'TT-120A/HI_ALM': {
    description: 'Combustion chamber temperature TO-101 high (> 950 °C).',
    probableCause: 'Higher hydrocarbon load in the waste gas (waste gas 2) than TIC-120 can absorb: fuel gas is at minimum (FIC-101) and the split range is sending cooling air (TIC-120 output < 50 %).',
    consequence: 'Refractory and burner overheating; at 1100 °C (2oo2) the BMS trips the oxidizer (trip). Too much cooling air can also make the flame unstable.',
    action: 'Check TIC-120 output and FT-110. If fuel is at minimum and air keeps rising, take the hot waste gas out of service (XV-131) and inform the operator of the waste gas source. Re-open when the upset is over.',
    design: 'Warning priority, trip TT-120A/B HH at 1100 °C (2oo2).',
    responseTime: '5 minutes',
  },
  'TT-120B/HI_ALM': {
    description: 'Combustion chamber temperature TO-101 high (> 950 °C).',
    probableCause: 'See TT-120A HI: hydrocarbon peak in the waste gas, split range at maximum cooling air.',
    consequence: 'Trip at 1100 °C (2oo2).',
    action: 'Take the hot waste gas (XV-131) out of service if TIC-120 is saturated.',
    design: 'Warning priority.',
    responseTime: '5 minutes',
  },
  'FT-130/LO_ALM': {
    description: 'Waste gas flow from waste gas 1 low (FSL).',
    probableCause: 'Vent fan of the waste gas 1 source stopped or upstream valve closed (PT-130 drops).',
    consequence: 'No waste gas: the stack draft pulls ambient air backwards through the dead waste gas line.',
    action: 'Confirm with the area operator; close XV-130 to isolate the dead line.',
    design: 'Advisory priority, only active when XV-130 is open.',
    responseTime: '15 minutes',
  },
  'SEQ-101/TRIP': {
    description: 'Master Fuel Trip of burner BR-101 (TO-101).',
    probableCause: 'See the first-out on the BMS display (flame failure, gas pressure, air flow, temperatures, valve proving, E-stop …).',
    consequence: 'All fuel valves closed, vents open, waste gas valves closed; the blower post-purges the chamber.',
    action: 'Find and remove the cause (first-out), then RESET the BMS and restart SEQ-101. Never reset without knowing the cause.',
    design: 'Critical priority. EN 746-2.',
    responseTime: 'Immediately',
  },
  'SEQ-101/FLAME_DISC': {
    description: 'Flame scanners BE-111A and BE-111B disagree.',
    probableCause: 'One scanner failed, dirty sight glass or scanner cooling air lost.',
    consequence: 'Only one scanner left: losing that one too trips the burner (2oo2).',
    action: 'Inform maintenance; check the scanner signals on the burner display.',
    design: 'Warning priority.',
    responseTime: '30 minutes',
  },
  'AT-123/LO_ALM': {
    description: 'O2 at the chamber outlet low (< 2 %).',
    probableCause: 'Too little combustion air for the fuel and waste gas load, or air flow measurement error.',
    consequence: 'Incomplete combustion: CO and VOC slip, soot.',
    action: 'Check FIC-110 and AIC-123; increase air or reduce firing.',
    design: 'Warning priority, LO_LO 1 % critical.',
    responseTime: '5 minutes',
  },
};

const KEY = 'to-ots.alarmhelp.v1';
export function getHelp(id: string): AlarmHelp | null {
  let ov: Record<string, AlarmHelp> = {};
  try {
    ov = JSON.parse(localStorage.getItem(KEY) ?? '{}');
  } catch {
    /* ignore */
  }
  return ov[id] ?? ALARM_HELP[id] ?? null;
}
export function saveHelp(id: string, help: AlarmHelp): void {
  let ov: Record<string, AlarmHelp> = {};
  try {
    ov = JSON.parse(localStorage.getItem(KEY) ?? '{}');
  } catch {
    /* ignore */
  }
  ov[id] = help;
  try {
    localStorage.setItem(KEY, JSON.stringify(ov));
  } catch {
    /* ignore */
  }
}

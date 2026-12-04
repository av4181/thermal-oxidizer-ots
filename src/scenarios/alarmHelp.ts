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
  'SEQ-101/HOLD': {
    description: 'Burner sequence in HOLD during heat-up (step 080–090).',
    probableCause: 'TIC-120, FIC-101 or FIC-110 was taken out of CAS by an operator. The heat-up programme only works with the loops in cascade.',
    consequence: 'The setpoint ramp is frozen: the chamber does not heat up further and the start-up takes longer. No trip.',
    action: 'Put the loop named in the message back in CAS (faceplate). The ramp continues from the actual temperature.',
    design: 'Warning priority.',
    responseTime: '15 minutes',
  },
  'FIC-110/MODE': {
    description: 'Combustion air flow controller not in its normal mode (CAS) while the burner fires.',
    probableCause: 'Operator put FIC-110 in AUTO or MAN.',
    consequence: 'Air no longer follows the fuel and temperature control: too little air gives CO and soot, too much air cools the chamber (TY-120 low → waste gas interlock at 750 °C).',
    action: 'Put FIC-110 back in CAS unless there is a documented reason (e.g. instrument problem).',
    design: 'Warning priority.',
    responseTime: '10 minutes',
  },
  'FIC-101/MODE': {
    description: 'Fuel gas flow controller not in CAS while the burner fires.',
    probableCause: 'Operator put FIC-101 in AUTO or MAN.',
    consequence: 'TIC-120 no longer controls the fuel: the chamber temperature drifts.',
    action: 'Put FIC-101 back in CAS.',
    design: 'Warning priority.',
    responseTime: '10 minutes',
  },
  'TIC-120/MODE': {
    description: 'Chamber temperature controller not in its normal mode (CAS during heat-up, AUTO in RUN).',
    probableCause: 'Operator changed the mode of TIC-120.',
    consequence: 'During heat-up the sequence holds; in RUN the temperature is no longer controlled (MAN).',
    action: 'Restore the normal mode.',
    design: 'Warning priority.',
    responseTime: '10 minutes',
  },
  'TY-120/LO_LO_ALM': {
    description: 'Chamber temperature low-low (< 750 °C): destruction of the waste gas is no longer guaranteed.',
    probableCause: 'Too much (cooling) air, e.g. FIC-110 in MAN, fuel gas limited (supply pressure) or a large cold waste gas flow.',
    consequence: 'Interlock: both waste gas valves close. They can only be reopened when the chamber is back above 800 °C.',
    action: 'Find the cause (air, fuel), restore the temperature, then reopen the waste gas valves.',
    design: 'Critical priority, 10 s delay.',
    responseTime: 'Immediately',
  },
  'AT-123/LO_ALM': {
    description: 'O2 at the chamber outlet low (< 2 %).',
    probableCause: 'Too little combustion air for the fuel and waste gas load. Typical during start-up when waste gas 2 (hydrocarbons in nitrogen, no oxygen) is taken in service before waste gas 1 (air): the burner air is only sized for the fuel gas, AIC-123 adds air slowly. Also: air flow measurement error.',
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

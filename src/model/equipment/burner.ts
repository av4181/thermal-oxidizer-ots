/**
 * Brander met waakvlam (pilot), ontsteker en UV-vlamdetector.
 *
 * Fysisch gedrag (de BMS-logica zelf – purge, safety time, trips – zit in de DCS-laag):
 *  - Voorgemengde waakvlam (pilotgas + pilotlucht via menger, Zeeco): ontsteekt als de HEI-ontsteker vonkt, er waakvlamgas
 *    is en het pilotmengsel binnen φ 0,5…1,8 ligt; de verbrandingslucht mag de waakvlam niet afblazen.
 *    Eenmaal brandend blijft ze branden zonder ontsteker zolang gas en lucht in het venster blijven.
 *  - Hoofdvlam ontsteekt aan de waakvlam als het brandermengsel ontvlambaar is (Le Chatelier + Zabetakis op de mengtemperatuur)
 *    of als de kamer al heet is. Ze blijft stabiel zolang φ binnen [φ_lean(T_kamer), φ_rich] ligt, er minimaal brandstof is
 *    en de lucht niet boven de afblaasgrens komt (een hete kamer stabiliseert de vlam).
 *  - Een hete kamer (> T_autoIgnition) ontsteekt instromende brandstof spontaan – ook zonder waakvlam (herontsteking!).
 *  - Vlam-NO: Zeldovich bij de adiabatische vlamtemperatuur van het brandermengsel gedurende τ_flame.
 *  - Twee UV-scanners (BE-A/B, 2oo2 in de BMS): zien de waakvlam en hoofdvlam, niet het gloeiende vuurvast.
 */
import { type Comp, add, enthalpy, flammability, heatRelease, o2Demand, scale, temperatureFromH, total } from '../thermo/mixture';
import { burnComplete } from '../combustion/calc';
import { getSpecies } from '../thermo/species';
import { thermalNORate } from '../combustion/kinetics';
import { R, clamp } from '../units';
import type { Malfunctional, MalfunctionDef } from './malfunction';

export interface BurnerCfg {
  /** ontwerpvermogen hoofdvlam [kW] (LHV) */
  designKW: number;
  /** ontwerp-luchtstroom [kmol/s] */
  designAir: number;
  pilotMin: number; // kmol/s waakvlamgas minimaal voor een stabiele waakvlam
  pilotAirMin?: number; // fractie van designAir
  pilotAirMax?: number;
  /** minimale hoofdbrandstof als fractie van het ontwerpvermogen (turndown) */
  minFire?: number;
  phiLeanCold?: number;
  phiLeanHot?: number;
  phiRich?: number;
  /** afblazen bij koude kamer boven deze fractie van designAir */
  blowOff?: number;
  tAutoIgnition?: number; // K
  tauFlame?: number; // s, verblijftijd in de vlamkern voor NO
  ignitionDelay?: number; // s
  /** kalibratie vlam-NO (superevenwicht-O, prompt-NO) */
  noFactor?: number;
}

export interface BurnerIn {
  pilotGas: Comp; // kmol/s
  /** pilotlucht (voorgemengd met het pilotgas) [kmol/s]; ontbreekt → de verbrandingslucht moet de waakvlam voeden */
  pilotAir?: Comp;
  fuel: Comp; // kmol/s hoofdbrandstof + afgassen die via de brander gaan (volledige samenstelling, ook hun O2/N2)
  air: Comp; // kmol/s verbrandingslucht
  mixT: number; // K mengtemperatuur van de branderstromen
  igniter: boolean;
  zoneT: number; // K temperatuur vlamzone (kamer)
  /** zuurstof die via lansen/plenum in de vlamzone komt [kmol/s] (secundaire lucht, bv. VOC-lucht) */
  secondaryO2?: number;
  P: number; // Pa
}

export class Burner implements Malfunctional {
  pilotFlame = false;
  mainFlame = false;
  /** UV-signalen 0..100 % van scanner A en B */
  scanners: [number, number] = [0, 0];
  get scanner(): number { return Math.max(...this.scanners); }
  phi = 0;
  /** φ inclusief secundaire zuurstof in de vlamzone */
  phiOverall = 0;
  firingKW = 0;
  /** laatste vlamtemperatuur [K] en NO-vorming [kmol/s] */
  tFlame = 0;
  noRate = 0;
  /** gebeurtenissen voor scenario/journal */
  events: string[] = [];
  readonly cfg: Required<BurnerCfg>;
  // malfuncties
  igniterFail = false;
  scannerFail: [boolean, boolean] = [false, false];
  scannerStuck: [boolean, boolean] = [false, false];
  pilotPlugged = false;
  tipFouling = 0; // 0..1 verkleint het stabiliteitsvenster
  private ignT = 0;
  private mainT = 0;
  private noise = [0, 0];
  constructor(readonly tag: string, c: BurnerCfg) {
    this.cfg = {
      pilotAirMin: 0.03, pilotAirMax: 1.3, minFire: 0.03, phiLeanCold: 0.25, phiLeanHot: 0.12, phiRich: 2.5, blowOff: 1.25,
      tAutoIgnition: 1023, tauFlame: 0.004, ignitionDelay: 1.0, noFactor: 25, ...c,
    };
  }

  step(dt: number, i: BurnerIn): void {
    this.events = [];
    const c = this.cfg;
    const airTot = total(i.air);
    const airFrac = airTot / c.designAir;
    const pilotGas = this.pilotPlugged ? 0 : total(i.pilotGas);
    let pilotOk: boolean;
    if (i.pilotAir) {
      const pg = this.pilotPlugged ? {} : i.pilotGas;
      const need = o2Demand(pg);
      const phiP = need > 0 ? need / Math.max(i.pilotAir.O2 ?? 0, 1e-12) : 0;
      pilotOk = pilotGas >= c.pilotMin && phiP >= 0.5 && phiP <= 1.8 && airFrac <= c.pilotAirMax;
    } else pilotOk = pilotGas >= c.pilotMin && airFrac >= c.pilotAirMin && airFrac <= c.pilotAirMax;
    // waakvlam
    if (this.pilotFlame && !pilotOk) { this.pilotFlame = false; this.events.push('pilot flame lost'); }
    if (!this.pilotFlame && pilotOk && i.igniter && !this.igniterFail) {
      this.ignT += dt;
      if (this.ignT >= c.ignitionDelay) { this.pilotFlame = true; this.events.push('pilot ignited'); }
    } else if (!i.igniter || !pilotOk) this.ignT = 0;

    // hoofdvlam
    const mix = add(i.fuel, i.air);
    const fuelKW = heatRelease(i.fuel);
    this.firingKW = this.mainFlame ? fuelKW : 0;
    const o2In = i.air.O2 ?? 0;
    const need = o2Demand(i.fuel);
    this.phi = o2In > 0 ? need / (o2In + (i.fuel.O2 ?? 0)) : need > 0 ? 99 : 0;
    const hot = clamp((i.zoneT - 873) / 400, 0, 1);
    // een brandende waakvlam stabiliseert de hoofdvlam (verbreedt het arme venster)
    const lean0 = c.phiLeanCold + (c.phiLeanHot - c.phiLeanCold) * hot + 0.25 * this.tipFouling;
    const lean = this.pilotFlame ? Math.min(lean0, 0.08 + 0.25 * this.tipFouling) : lean0;
    const rich = c.phiRich * (1 - 0.4 * this.tipFouling);
    const enoughFuel = fuelKW >= c.minFire * c.designKW;
    // rijk: een sub-stoichiometrische brandervlam blijft stabiel als er rondom secundaire O2 is (getrapte verbranding)
    const phiOverall = need > 0 ? need / Math.max(o2In + (i.fuel.O2 ?? 0) + (i.secondaryO2 ?? 0), 1e-12) : 0;
    this.phiOverall = phiOverall;
    const stable = enoughFuel && this.phi >= lean && Math.min(this.phi, Math.max(phiOverall, 1)) <= rich && (airFrac <= c.blowOff || hot > 0.5);
    if (this.mainFlame && !stable) {
      this.mainFlame = false;
      this.events.push(enoughFuel ? (this.phi < lean ? `main flame lost (lean blow-out, φ=${this.phi.toFixed(2)})` : this.phi > rich ? `main flame lost (too rich, φ=${this.phi.toFixed(2)})` : 'main flame lost (blow-off)') : 'main flame out (fuel)');
    }
    if (!this.mainFlame && enoughFuel) {
      // nozzle-mix brander: aan de rand van de gasstraal is altijd een ontvlambaar mengsel → de waakvlam ontsteekt zodra
      // er minimaal brandstof is en φ binnen het (door de waakvlam verbrede) stabiliteitsvenster ligt.
      // Voorgemengde stromen (afgas via de brander) moeten zelf ontvlambaar zijn of de kamer moet heet zijn.
      const premixOk = flammability(mix, i.mixT).flammable || stable;
      // hysterese voor herontsteking door de hete kamer (geen klapperen rond de stabiliteitsgrens)
      const wellStable = enoughFuel && this.phi >= 1.15 * lean && Math.min(this.phi, Math.max(phiOverall, 1)) <= 0.85 * rich;
      const hotIgn = i.zoneT > c.tAutoIgnition && wellStable;
      const canIgnite = (this.pilotFlame && premixOk && stable) || hotIgn;
      if (canIgnite) {
        this.mainT += dt;
        if (this.mainT >= (this.pilotFlame ? 0.3 : 2)) {
          this.mainFlame = true;
          this.events.push(this.pilotFlame ? 'main flame ignited' : 'main flame re-ignited by hot chamber');
        }
      } else this.mainT = 0;
    } else this.mainT = 0;

    // vlamtemperatuur en NO
    this.noRate = 0;
    this.tFlame = i.zoneT;
    if (this.mainFlame && fuelKW > 0) {
      const comb: Comp = {};
      // diffusievlam: NO ontstaat in de vlamfront bij lokaal φ ≈ 0,9 (niet bij de globale luchtovermaat)
      const localAir = scale(i.air, Math.min(1, this.phi / 0.9));
      const prod: Comp = { ...localAir };
      for (const k in i.fuel) {
        if (getSpecies(k).combustible) comb[k] = i.fuel[k];
        else prod[k] = (prod[k] ?? 0) + i.fuel[k]; // inerten en O2 uit de afgassen
      }
      const { products, o2 } = burnComplete(comb);
      const burnFrac = Math.min(1, (prod.O2 ?? 0) / Math.max(o2, 1e-12));
      // bij φ > 1 brandt slechts een fractie; de rest gaat onverbrand (inert voor deze schatting) mee
      for (const k in products) prod[k] = (prod[k] ?? 0) + products[k] * burnFrac;
      for (const k in comb) prod[k] = (prod[k] ?? 0) + comb[k] * (1 - burnFrac);
      prod.O2 = Math.max(0, (prod.O2 ?? 0) - o2 * burnFrac);
      const hIn = enthalpy(add(i.fuel, localAir), i.mixT);
      // straling uit de vlamkern: 10 % van de warmte
      const Tad = temperatureFromH(prod, hIn - 0.1 * fuelKW * burnFrac, 2000);
      this.tFlame = Tad;
      const nt = total(prod);
      const Vdot = (nt * R * 1000 * Tad) / i.P; // m³/s
      // superevenwicht-O in de vlamfront (factor ~10 t.o.v. [O]eq) en prompt-NO: kalibratiefactor noFactor
      this.noRate = thermalNORate(Tad, i.P, (prod.O2 ?? 0) / nt, (prod.N2 ?? 0) / nt) * Vdot * c.tauFlame * c.noFactor;
    }

    // UV-scanners (elk met eigen ruis en kijkhoek)
    let base = 0;
    if (this.mainFlame) base = 55 + 35 * clamp(fuelKW / c.designKW, 0, 1);
    else if (this.pilotFlame) base = 30;
    for (const k of [0, 1] as const) {
      this.noise[k] += (Math.random() - 0.5) * 2 - this.noise[k] * 0.2;
      let sig = base > 0 ? base * (k === 0 ? 1 : 0.92) + this.noise[k] : 0;
      if (this.scannerFail[k]) sig = 0;
      if (this.scannerStuck[k]) sig = 75;
      this.scanners[k] = clamp(sig, 0, 100);
    }
  }

  malfunctions(): MalfunctionDef[] {
    return [
      { id: 'igniterFail', label: 'Igniter failure (no spark)', min: 0, max: 1, default: 0 },
      { id: 'scannerAFail', label: 'Flame scanner A failure (no signal)', min: 0, max: 1, default: 0 },
      { id: 'scannerAStuck', label: 'Flame scanner A stuck "flame on" (dangerous)', min: 0, max: 1, default: 0 },
      { id: 'scannerBFail', label: 'Flame scanner B failure (no signal)', min: 0, max: 1, default: 0 },
      { id: 'scannerBStuck', label: 'Flame scanner B stuck "flame on" (dangerous)', min: 0, max: 1, default: 0 },
      { id: 'pilotPlugged', label: 'Pilot nozzle plugged', min: 0, max: 1, default: 0 },
      { id: 'tipFouling', label: 'Burner tip fouling (narrow stability window)', min: 0, max: 1, default: 0 },
    ];
  }
  setMalfunction(id: string, v: number): void {
    const b = v >= 0.5;
    if (id === 'igniterFail') this.igniterFail = b;
    else if (id === 'scannerAFail') this.scannerFail[0] = b;
    else if (id === 'scannerAStuck') this.scannerStuck[0] = b;
    else if (id === 'scannerBFail') this.scannerFail[1] = b;
    else if (id === 'scannerBStuck') this.scannerStuck[1] = b;
    else if (id === 'pilotPlugged') this.pilotPlugged = b;
    else if (id === 'tipFouling') this.tipFouling = clamp(v, 0, 1);
  }
  getMalfunction(id: string): number {
    const m: Record<string, number> = {
      igniterFail: +this.igniterFail, scannerAFail: +this.scannerFail[0], scannerAStuck: +this.scannerStuck[0], scannerBFail: +this.scannerFail[1],
      scannerBStuck: +this.scannerStuck[1], pilotPlugged: +this.pilotPlugged, tipFouling: this.tipFouling,
    };
    return m[id] ?? 0;
  }
}

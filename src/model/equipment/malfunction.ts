/** Zelfde malfunctie-interface als deltav-ots (`network.ts`): elke module meldt zijn eigen storingen aan de instructeur. */
export interface MalfunctionDef {
  id: string;
  label: string;
  min: number;
  max: number;
  default: number;
  unit?: string;
}

export interface Malfunctional {
  readonly tag: string;
  malfunctions(): MalfunctionDef[];
  setMalfunction(id: string, v: number): void;
  getMalfunction(id: string): number;
}

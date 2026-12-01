/**
 * Nulpunt van een monotone functie f(x) (stijgend of dalend) met bracket-uitbreiding rond een startwaarde en
 * de Illinois-variant van regula falsi. Warm starten met de vorige oplossing maakt het per tijdstap goedkoop.
 */
export function solveMonotone(f: (x: number) => number, x0: number, step: number, lo = -Infinity, hi = Infinity, tol = 1e-9, maxIt = 80): number {
  let a = Math.min(Math.max(x0 - step, lo), hi);
  let b = Math.min(Math.max(x0 + step, lo), hi);
  let fa = f(a), fb = f(b);
  let s = step;
  for (let i = 0; i < 60 && fa * fb > 0; i++) {
    s *= 2;
    // uitbreiden aan de kant met de kleinste |f|
    if (Math.abs(fa) < Math.abs(fb)) { if (a <= lo) break; a = Math.max(a - s, lo); fa = f(a); }
    else { if (b >= hi) break; b = Math.min(b + s, hi); fb = f(b); }
  }
  if (fa * fb > 0) return Math.abs(fa) < Math.abs(fb) ? a : b; // geen tekenwissel binnen de grenzen
  let side = 0;
  let c = a;
  for (let i = 0; i < maxIt; i++) {
    c = (a * fb - b * fa) / (fb - fa);
    const fc = f(c);
    if (Math.abs(fc) <= tol || Math.abs(b - a) <= tol * (1 + Math.abs(c))) return c;
    if (fc * fb > 0) {
      b = c; fb = fc;
      if (side === -1) fa /= 2;
      side = -1;
    } else {
      a = c; fa = fc;
      if (side === 1) fb /= 2;
      side = 1;
    }
  }
  return c;
}

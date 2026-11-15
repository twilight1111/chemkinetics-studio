export interface BrentOptions {
  /** Absolute tolerance on x; combined with a relative sqrt(eps) term. */
  tolerance?: number;
  maxIterations?: number;
}

export interface BrentResult {
  x: number;
  fx: number;
  iterations: number;
  evaluations: number;
  converged: boolean;
}

const CGOLD = 0.3819660112501051;
const SQRT_EPS = Math.sqrt(Number.EPSILON);

/**
 * Brent's bounded scalar minimization (golden section + parabolic interpolation).
 * Precondition: finite lower < upper; invalid bounds yield converged=false, NaN x.
 */
export function minimizeBrent(
  f: (x: number) => number,
  lower: number,
  upper: number,
  options?: BrentOptions,
): BrentResult {
  const tol = options?.tolerance ?? 1e-12;
  const maxIterations = options?.maxIterations ?? 200;
  if (!Number.isFinite(lower) || !Number.isFinite(upper) || lower >= upper) {
    return { x: NaN, fx: NaN, iterations: 0, evaluations: 0, converged: false };
  }

  let a = lower;
  let b = upper;
  let x = a + CGOLD * (b - a);
  let w = x;
  let v = x;
  let fx = f(x);
  let fw = fx;
  let fv = fx;
  let d = 0;
  let e = 0;
  let evaluations = 1;

  for (let iterations = 1; iterations <= maxIterations; iterations++) {
    const xm = 0.5 * (a + b);
    const tol1 = SQRT_EPS * Math.abs(x) + tol / 3;
    const tol2 = 2 * tol1;
    if (Math.abs(x - xm) <= tol2 - 0.5 * (b - a)) {
      return { x, fx, iterations, evaluations, converged: true };
    }

    let useGolden = true;
    if (Math.abs(e) > tol1) {
      const r = (x - w) * (fx - fv);
      let q = (x - v) * (fx - fw);
      let p = (x - v) * q - (x - w) * r;
      q = 2 * (q - r);
      if (q > 0) p = -p;
      q = Math.abs(q);
      const etemp = e;
      e = d;
      if (Math.abs(p) < Math.abs(0.5 * q * etemp) && p > q * (a - x) && p < q * (b - x)) {
        d = p / q;
        const u = x + d;
        if (u - a < tol2 || b - u < tol2) {
          d = xm >= x ? tol1 : -tol1;
        }
        useGolden = false;
      }
    }
    if (useGolden) {
      e = x >= xm ? a - x : b - x;
      d = CGOLD * e;
    }

    const u = Math.abs(d) >= tol1 ? x + d : x + (d >= 0 ? tol1 : -tol1);
    const fu = f(u);
    evaluations++;

    if (fu <= fx) {
      if (u >= x) a = x;
      else b = x;
      v = w;
      w = x;
      x = u;
      fv = fw;
      fw = fx;
      fx = fu;
    } else {
      if (u < x) a = u;
      else b = u;
      if (fu <= fw || w === x) {
        v = w;
        w = u;
        fv = fw;
        fw = fu;
      } else if (fu <= fv || v === x || v === w) {
        v = u;
        fv = fu;
      }
    }
  }
  return { x, fx, iterations: maxIterations, evaluations, converged: false };
}
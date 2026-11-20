/**
 * Pure matrix diagnostics for the Fisher information engine (P4-1).
 * Extracted from fisher.ts so they can be verified independently on
 * deterministic matrices (no model registry involved).
 */

/**
 * Cyclic Jacobi eigenvalues for a small symmetric matrix pre-normalized to
 * max |entry| = 1. The off-diagonal stopping tolerance is therefore relative
 * to the matrix scale (no absolute concentration/parameter-scale threshold).
 * Returns eigenvalues in ascending order.
 */
export function symmetricEigenvaluesNormalized(a: number[][]): number[] {
  const n = a.length;
  const m = a.map((row) => [...row]);
  for (let sweep = 0; sweep < 100; sweep++) {
    let off = 0;
    for (let i = 0; i < n; i++) {
      for (let j = i + 1; j < n; j++) off += m[i][j] * m[i][j];
    }
    if (Math.sqrt(off) < 1e-14) break;
    for (let p = 0; p < n; p++) {
      for (let q = p + 1; q < n; q++) {
        if (m[p][q] === 0) continue;
        const theta = (m[q][q] - m[p][p]) / (2 * m[p][q]);
        const t = Math.sign(theta || 1) / (Math.abs(theta) + Math.sqrt(theta * theta + 1));
        const c = 1 / Math.sqrt(t * t + 1);
        const s = t * c;
        for (let k = 0; k < n; k++) {
          const mkp = m[k][p];
          const mkq = m[k][q];
          m[k][p] = c * mkp - s * mkq;
          m[k][q] = s * mkp + c * mkq;
        }
        for (let k = 0; k < n; k++) {
          const mpk = m[p][k];
          const mqk = m[q][k];
          m[p][k] = c * mpk - s * mqk;
          m[q][k] = s * mpk + c * mqk;
        }
      }
    }
  }
  return m.map((row, i) => row[i]).sort((x, y) => x - y);
}

/**
 * Cholesky log-determinant of a symmetric positive-definite matrix.
 * Returns null when a pivot is non-positive (not PD); no ridge/epsilon is
 * ever added, so singularity is never masked.
 */
export function choleskyLogDet(a: number[][]): number | null {
  const n = a.length;
  const l = Array.from({ length: n }, () => new Array<number>(n).fill(0));
  let logDet = 0;
  for (let i = 0; i < n; i++) {
    for (let j = 0; j <= i; j++) {
      let sum = a[i][j];
      for (let k = 0; k < j; k++) sum -= l[i][k] * l[j][k];
      if (i === j) {
        if (!(sum > 0) || !Number.isFinite(sum)) return null;
        l[i][i] = Math.sqrt(sum);
        logDet += Math.log(l[i][i]);
      } else {
        l[i][j] = sum / l[j][j];
      }
    }
  }
  return 2 * logDet;
}
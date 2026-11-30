import type { KineticModel } from '../types/model';
import type { FitUncertainty, ParameterUncertainty } from '../types/fitting';
import { modelJacobian } from './jacobian';

/** Relative eigenvalue cutoff for the numerical rank of JᵀWJ. */
const RANK_TOL = 1e-12;
/** Condition number above which parameters are flagged as poorly identifiable. */
const CONDITION_LIMIT = 1e8;
/**
 * Frozen pragmatic weak-identification caution threshold: R = SE/|estimate| >= 1.
 * A pre-specified practical warning, NOT a strict statistical theorem and NOT
 * a hypothesis test that the parameter equals zero; R < 1 is likewise no proof
 * of strong identifiability.
 */
export const RELATIVE_SE_LIMIT = 1;

/** Student-t 0.975 quantiles for nu = 1..30 (small-sample aware CIs). */
const T_TABLE = [
  12.706, 4.303, 3.182, 2.776, 2.571, 2.447, 2.365, 2.306, 2.262, 2.228,
  2.201, 2.179, 2.16, 2.145, 2.131, 2.12, 2.11, 2.101, 2.093, 2.086,
  2.08, 2.074, 2.069, 2.064, 2.06, 2.056, 2.052, 2.048, 2.045, 2.042,
];

/**
 * Student-t 0.975 quantile used by every CI in this codebase (Wald, BCa
 * small-sample, and the pointwise prediction band). Exported so the prediction
 * band shares the exact same critical-value model instead of re-deriving it.
 */
export function tQuantile975(nu: number): number {
  if (nu <= 0) return Number.POSITIVE_INFINITY;
  if (nu <= 30) return T_TABLE[Math.max(1, Math.round(nu)) - 1];
  // Cornish-Fisher expansion around z = 1.96; accurate to <0.2% for nu > 30.
  return 1.96 + 2.373 / nu;
}

/** Jacobi eigenvalue algorithm for small symmetric matrices; returns ascending eigenvalues. */
function symmetricEigenvalues(a: number[][]): number[] {
  const n = a.length;
  const m = a.map((row) => [...row]);
  for (let sweep = 0; sweep < 100; sweep++) {
    let off = 0;
    for (let i = 0; i < n; i++) {
      for (let j = i + 1; j < n; j++) off += m[i][j] * m[i][j];
    }
    if (off < 1e-30) break;
    for (let p = 0; p < n; p++) {
      for (let q = p + 1; q < n; q++) {
        if (Math.abs(m[p][q]) < 1e-30) continue;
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

/** Gauss-Jordan inverse; null when singular. */
function invert(a: number[][]): number[][] | null {
  const n = a.length;
  const m = a.map((row, i) => [
    ...row,
    ...Array.from({ length: n }, (_, j) => (i === j ? 1 : 0)),
  ]);
  for (let col = 0; col < n; col++) {
    let pivot = col;
    for (let r = col + 1; r < n; r++) {
      if (Math.abs(m[r][col]) > Math.abs(m[pivot][col])) pivot = r;
    }
    if (Math.abs(m[pivot][col]) < 1e-30) return null;
    [m[col], m[pivot]] = [m[pivot], m[col]];
    const d = m[col][col];
    for (let c = 0; c < 2 * n; c++) m[col][c] /= d;
    for (let r = 0; r < n; r++) {
      if (r === col) continue;
      const f = m[r][col];
      for (let c = 0; c < 2 * n; c++) m[r][c] -= f * m[col][c];
    }
  }
  const inv = m.map((row) => row.slice(n));
  return inv.every((row) => row.every((v) => Number.isFinite(v))) ? inv : null;
}

export interface UncertaintyObservation {
  t: number;
  col: number;
  weight: number;
}

export interface UncertaintyInput {
  model: KineticModel;
  t0: number;
  y0: number[];
  /** Full parameter vector at the optimum (model.parameters order). */
  params: number[];
  /** Indices of free parameters. */
  freeIdx: number[];
  observations: readonly UncertaintyObservation[];
  /** Weighted objective value at the optimum. */
  weightedSse: number;
}

const ASSUMPTIONS =
  'SE/CI 基于局部正态近似与加权残差方差 s²=SSE_w/(n−p)：假设模型正确、噪声独立高斯、权重为用户声明的测量误差。' +
  's² 是噪声尺度的估计而非仪器误差本身；s²≫1 提示模型失配或 σ 被低估。' +
  '95% CI 使用 n−p 自由度的 Student-t 分位数（小样本感知）；logScale 参数给出对数空间非对称区间。' +
  'CI 端点在双精度浮点中不可表示时（下界下溢趋近 0、上界上溢超过最大可表示数）以 null 标记，' +
  '不截断到参数上下界，也不以 0/Infinity 伪造端点；null 端点表示"数学上有限但浮点不可表示"，而非区间缺失。' +
  '参数相关性 ρ 由 (JᵀWJ)⁻¹ 在工作空间（logScale 为对数空间）导出，是局部线性近似诊断；|ρ|→1 提示参数高度相关，须结合条件数/秩判断。' +
  '收敛不等同于拟合质量合格：条件数/秩诊断与残差诊断须一并查看。';

/**
 * Represent a log-space CI endpoint. For a positive parameter both endpoints are
 * strictly positive in exact arithmetic, so a 0 result means underflow and a
 * non-finite result means overflow; neither is representable as a double and
 * both become null instead of fabricated 0/Infinity values.
 */
function logScaleEndpoint(value: number): number | null {
  return Number.isFinite(value) && value > 0 ? value : null;
}

/** Represent a linear CI endpoint; overflow to ±Infinity or NaN becomes null. */
function linearEndpoint(value: number): number | null {
  return Number.isFinite(value) ? value : null;
}

/**
 * Lightweight uncertainty from the weighted information matrix JᵀWJ at the
 * optimum: standard errors, small-sample t CIs, condition number and numerical
 * rank. This is a local diagnostic, not a global identifiability proof;
 * bootstrap / profile likelihood (phase 3 interfaces) remain the reference
 * methods for strongly nonlinear or multimodal problems.
 */
export function computeFitUncertainty(input: UncertaintyInput): FitUncertainty {
  const { model, t0, y0, params, freeIdx, observations, weightedSse } = input;
  const nFree = freeIdx.length;
  const n = observations.length;
  const jacFn = modelJacobian(model);

  const sw: number[][] = observations.map((ob) => {
    const jac = jacFn(ob.t - t0, y0, params);
    const sqrtW = Math.sqrt(ob.weight);
    return freeIdx.map((j) => {
      const chain = model.parameters[j].logScale ? params[j] : 1;
      return sqrtW * jac[ob.col][j] * chain;
    });
  });

  const a: number[][] = Array.from({ length: nFree }, () => new Array<number>(nFree).fill(0));
  for (const row of sw) {
    for (let u = 0; u < nFree; u++) {
      for (let v = 0; v < nFree; v++) a[u][v] += row[u] * row[v];
    }
  }

  const eigenvalues = symmetricEigenvalues(a);
  const lambdaMax = Math.max(...eigenvalues, 0);
  const lambdaMin = Math.min(...eigenvalues);
  const rank = eigenvalues.filter((l) => l > RANK_TOL * Math.max(lambdaMax, 1e-30)).length;
  const conditionNumber =
    lambdaMin > RANK_TOL * Math.max(lambdaMax, 1e-30) && lambdaMax > 0
      ? lambdaMax / lambdaMin
      : Number.POSITIVE_INFINITY;

  const dof = n - nFree;
  const residualVariance = dof > 0 ? weightedSse / dof : null;
  // Invert only a numerically full-rank information matrix. A rank-deficient
  // JᵀWJ can still pass the absolute-pivot Gauss-Jordan test (the pivot floor is
  // 1e-30) and yield large finite SE/CI for directions the data do not actually
  // constrain. The eigenvalue rank is the authoritative numerical rank, so a
  // deficient matrix must report SE/CI/correlation as null rather than
  // fabricating finite values. Full-rank-but-ill-conditioned matrices (rank ===
  // nFree, conditionNumber >= 1e8) still get their (flagged) SE/CI.
  const inv = rank === nFree ? invert(a) : null;
  const tCrit = tQuantile975(dof);

  const paramUnc: Record<string, ParameterUncertainty> = {};
  freeIdx.forEach((j, k) => {
    const spec = model.parameters[j];
    const p = params[j];
    let standardError: number | null = null;
    let ci95: [number | null, number | null] | null = null;
    if (inv !== null && residualVariance !== null && inv[k][k] >= 0) {
      const seZ = Math.sqrt(residualVariance * inv[k][k]);
      if (Number.isFinite(seZ)) {
        const se = spec.logScale ? p * seZ : seZ;
        standardError = Number.isFinite(se) ? se : null;
        const half = tCrit * seZ;
        if (Number.isFinite(half)) {
          if (spec.logScale) {
            // Delta method: p = exp(z) => SE_p ≈ p·SE_z; CI in log space.
            // Exponentiate log(p) ± h directly: p·exp(h) can overflow in the
            // intermediate exp(h) even when the product itself is representable.
            const logP = Math.log(p);
            ci95 = [
              logScaleEndpoint(Math.exp(logP - half)),
              logScaleEndpoint(Math.exp(logP + half)),
            ];
          } else {
            ci95 = [linearEndpoint(p - half), linearEndpoint(p + half)];
          }
        } else {
          // Half-width itself is not representable: both limits are unbounded
          // in double terms, so neither endpoint can be reported honestly.
          ci95 = [null, null];
        }
      }
    }
    paramUnc[spec.id] = { standardError, ci95 };
  });

  // Preliminary pairwise correlation of the estimates in working space:
  // ρ_uv = inv[u][v] / sqrt(inv[u][u]·inv[v][v]); the s² factor cancels, so this
  // is defined whenever the information matrix is numerically full-rank and
  // invertible with positive variances, independent of whether the residual
  // variance is estimable. Rank-deficient matrices give null entries.
  const correlation: Record<string, Record<string, number | null>> = {};
  freeIdx.forEach((j, u) => {
    const row: Record<string, number | null> = {};
    freeIdx.forEach((l, v) => {
      const idL = model.parameters[l].id;
      if (inv === null || inv[u][u] <= 0 || inv[v][v] <= 0) {
        row[idL] = null;
      } else if (u === v) {
        row[idL] = 1;
      } else {
        const rho = inv[u][v] / Math.sqrt(inv[u][u] * inv[v][v]);
        // Clamp guards against roundoff overshoot just beyond ±1.
        row[idL] = Number.isFinite(rho) ? Math.max(-1, Math.min(1, rho)) : null;
      }
    });
    correlation[model.parameters[j].id] = row;
  });

  return {
    params: paramUnc,
    conditionNumber,
    rank,
    nFree,
    correlation,
    identifiable: rank === nFree && conditionNumber < CONDITION_LIMIT && residualVariance !== null,
    residualVariance,
    assumptions: ASSUMPTIONS,
  };
}

/**
 * Human-readable cautions derived from the uncertainty diagnostics.
 * `estimates` maps parameter id to the final fitted estimate (all params);
 * only ids present in u.params (the actual free parameters) are assessed.
 */
export function uncertaintyWarnings(
  u: FitUncertainty,
  estimates: Record<string, number>,
): string[] {
  const warnings: string[] = [];
  if (u.residualVariance === null) {
    warnings.push(
      `有效观测数不超过自由参数数（n−p≤0）：无法估计残差方差，标准误与置信区间不可用，参数统计不可辨识。`,
    );
  }
  if (u.rank < u.nFree) {
    warnings.push(
      `加权信息矩阵秩 ${u.rank} < 自由参数数 ${u.nFree}：参数联合不可辨识（存在线性相关方向），标准误与置信区间不予报告（null），不提供任何有限数值。`,
    );
  } else if (u.conditionNumber >= CONDITION_LIMIT) {
    warnings.push(
      `加权信息矩阵条件数 κ=${u.conditionNumber.toExponential(2)} ≥ 1e8：参数高度相关或数据信息不足，SE/CI 可能严重失真。`,
    );
  }
  // Representability caution: a null endpoint inside a present CI means the
  // endpoint is finite in exact arithmetic but outside the double range. Report
  // it explicitly instead of showing a fabricated 0/Infinity or clipping.
  for (const [id, pu] of Object.entries(u.params)) {
    const ci = pu.ci95;
    if (ci === null) continue;
    const sides: string[] = [];
    if (ci[0] === null) sides.push('下界');
    if (ci[1] === null) sides.push('上界');
    if (sides.length > 0) {
      const cause =
        sides.length === 2
          ? '下界下溢趋近 0、上界上溢超过最大可表示数'
          : sides[0] === '下界'
            ? '下界下溢趋近 0'
            : '上界上溢超过最大可表示数';
      warnings.push(
        `参数 ${id} 的 95% CI ${sides.join('与')}超出双精度浮点可表示范围（数学上有限：${cause}），已标记为 null；未截断至参数上下界，也不代表区间缺失。`,
      );
    }
  }
  // Pragmatic relative-SE caution. Compare SE >= |estimate| BEFORE dividing so
  // a finite pair whose ratio overflows to Infinity still triggers; the ratio
  // is computed only for the message text. Skipped inputs (null/non-finite/
  // negative SE, zero/non-finite/missing estimate) mean THIS diagnostic is not
  // applicable — not that the fit is safe.
  for (const [id, pu] of Object.entries(u.params)) {
    const se = pu.standardError;
    const est = estimates[id];
    if (se === null || !Number.isFinite(se) || se < 0) continue;
    if (!Number.isFinite(est) || est === 0) continue;
    if (se >= RELATIVE_SE_LIMIT * Math.abs(est)) {
      const pct = (se / Math.abs(est)) * 100;
      const rText = Number.isFinite(pct) ? `${pct.toFixed(0)}%` : '远超 100%（比值溢出）';
      warnings.push(
        `参数 ${id} 的相对标准误为 ${rText}，标准误不小于估计值本身，提示当前数据对该参数的定量约束较弱；请谨慎解释参数估计及局部置信区间。`,
      );
    }
  }
  return warnings;
}
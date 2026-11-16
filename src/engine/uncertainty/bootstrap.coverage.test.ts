/**
 * Parametric-bootstrap COVERAGE STUDY (research diagnostic, NOT regular CI).
 *
 * Gated behind BOOTSTRAP_COVERAGE=1 so the ordinary test run / CI skips it
 * (technical revision 二.8: the coverage study is independent of regular CI).
 * Run manually with:
 *
 *   BOOTSTRAP_COVERAGE=1 npx vitest run src/engine/uncertainty/bootstrap.coverage.test.ts
 *
 * Design: E independent simulated experiments around KNOWN rate constants, each
 * refit with B parametric-bootstrap replicates. We record (a) whether the 95%
 * percentile CI covers the truth, and (b) two CALIBRATION diagnostics that are
 * the real correctness checks: the bootstrap SE vs the P2 local-approximation SE
 * (should agree closely at low noise) and the standardized bootstrap bias
 * (mean - estimate, in SE units; should be near zero). Coverage alone is a noisy
 * statistic at finite E; the SE/bias diagnostics confirm the resampling machinery
 * is sound even when coverage fluctuates.
 *
 * This is a smoke-level study (E=100, B=150), not a publication-grade one. The
 * data uses ABSOLUTE (homoscedastic) Gaussian noise, matching the OLS bootstrap's
 * stated assumption (revision 二.2); relative/proportional noise is
 * heteroscedastic and would violate it, producing expected undercoverage that
 * reflects assumption mismatch, not an implementation defect. Percentile
 * intervals are first-order accurate and mildly under-cover for nonlinear
 * models, so the coverage band allows ~3-sigma Monte Carlo error (E=100 =>
 * +/-0.065) plus a small percentile allowance. Seeds are fixed => reproducible.
 */
import { describe, expect, it } from 'vitest';
import { consecutiveFirstOrder } from '../models/consecutiveFirstOrder';
import { generateSyntheticDataset } from '../data/synthetic';
import { fitModel } from '../fitting';
import { bootstrapUncertainty } from './bootstrap';
import type { ExperimentDataset, InitialState } from '../types/data';

const RUN = process.env.BOOTSTRAP_COVERAGE === '1';
const E = 100; // independent experiments
const B = 150; // bootstrap replicates per experiment
const NOISE = 0.01; // absolute homoscedastic Gaussian sd (mol/L), matches OLS assumption
const K1 = 0.08;
const K2 = 0.025;
const NOMINAL = 0.95;
const COVERAGE_LOWER = 0.87; // ~3-sigma MC (E=100) below nominal + percentile allowance
const SE_RATIO_BAND: [number, number] = [0.85, 1.15]; // bootstrap SE vs local SE
const MAX_STD_BIAS = 0.15; // |bootstrap bias| in SE units

const ic: InitialState = { t0: 0, values: { A: 1, B: 0, C: 0 } };
const tGrid = Array.from({ length: 21 }, (_, i) => i * 3); // 0..60 s

function synthetic(seed: number): ExperimentDataset {
  const res = generateSyntheticDataset(consecutiveFirstOrder, ic, [K1, K2], {
    name: `coverage-${seed}`,
    tGrid,
    noiseSd: NOISE,
    relativeNoise: false,
    seed,
  });
  if (!res.ok) throw new Error(res.error.message);
  return res.value;
}

describe.runIf(RUN)('parametric bootstrap coverage study (gated: BOOTSTRAP_COVERAGE=1)', () => {
  it(
    'percentile CIs are approximately calibrated: coverage near nominal, SE matches local, bias near zero',
    () => {
      let valid = 0;
      let covered1 = 0;
      let covered2 = 0;
      let reliable = 0;
      let refused = 0;
      let sumWidth1 = 0;
      let sumWidth2 = 0;
      let bse1 = 0;
      let bse2 = 0;
      let lse1 = 0;
      let lse2 = 0;
      let bias1 = 0;
      let bias2 = 0;
      const problems: string[] = [];

      for (let e = 0; e < E; e++) {
        const ds = synthetic(1000 + e);
        const fr = fitModel(ds, { modelId: 'consecutive-first-order', initialState: ic });
        if (!fr.ok) {
          refused++;
          problems.push(`e${e}: fit error ${fr.error.code}`);
          continue;
        }
        const f = fr.value;
        const br = bootstrapUncertainty({
          dataset: ds,
          fit: f,
          config: { method: 'parametric', nResamples: B, seed: 9000 + e },
        });
        if (!br.ok) {
          refused++;
          problems.push(`e${e}: bootstrap error ${br.error.code}`);
          continue;
        }
        const b = br.value;
        if (b.status !== 'completed') {
          refused++;
          problems.push(`e${e}: not-executed (${b.notExecutedReason})`);
          continue;
        }
        if (b.intervalsReliable) reliable++;
        const p1 = b.parameters.find((p) => p.id === 'k1');
        const p2 = b.parameters.find((p) => p.id === 'k2');
        if (!p1?.ci || !p2?.ci) continue;
        valid++;
        sumWidth1 += p1.ci[1] - p1.ci[0];
        sumWidth2 += p2.ci[1] - p2.ci[0];
        if (p1.ci[0] <= K1 && K1 <= p1.ci[1]) covered1++;
        if (p2.ci[0] <= K2 && K2 <= p2.ci[1]) covered2++;
        bse1 += p1.standardError ?? 0;
        bse2 += p2.standardError ?? 0;
        lse1 += f.uncertainty.params.k1.standardError ?? 0;
        lse2 += f.uncertainty.params.k2.standardError ?? 0;
        bias1 += p1.bias ?? 0;
        bias2 += p2.bias ?? 0;
      }

      const cov1 = valid > 0 ? covered1 / valid : Number.NaN;
      const cov2 = valid > 0 ? covered2 / valid : Number.NaN;
      const seRatio1 = lse1 > 0 ? bse1 / lse1 : Number.NaN;
      const seRatio2 = lse2 > 0 ? bse2 / lse2 : Number.NaN;
      const stdBias1 = bse1 > 0 ? bias1 / bse1 : Number.NaN;
      const stdBias2 = bse2 > 0 ? bias2 / bse2 : Number.NaN;
      const summary = [
        `coverage study: E=${E}, B=${B}, absolute homoscedastic sd=${NOISE} mol/L`,
        `true k1=${K1}, k2=${K2}; nominal coverage=${NOMINAL}`,
        `valid CIs=${valid}/${E}; refused/not-executed=${refused}; reliable=${reliable}/${E}`,
        `k1: coverage=${covered1}/${valid}=${cov1.toFixed(3)} meanCIwidth=${(sumWidth1 / Math.max(1, valid)).toExponential(3)} SEratio(boot/local)=${seRatio1.toFixed(3)} stdBias=${stdBias1.toFixed(3)}`,
        `k2: coverage=${covered2}/${valid}=${cov2.toFixed(3)} meanCIwidth=${(sumWidth2 / Math.max(1, valid)).toExponential(3)} SEratio(boot/local)=${seRatio2.toFixed(3)} stdBias=${stdBias2.toFixed(3)}`,
      ];
      if (problems.length > 0) summary.push(`problems:\n  ${problems.join('\n  ')}`);
      console.log('\n' + summary.join('\n'));

      // Most experiments must yield emitted CIs for the study to be meaningful.
      expect(valid).toBeGreaterThanOrEqual(Math.floor(E * 0.8));
      // Calibration: bootstrap spread matches the independent local approximation.
      expect(seRatio1).toBeGreaterThanOrEqual(SE_RATIO_BAND[0]);
      expect(seRatio1).toBeLessThanOrEqual(SE_RATIO_BAND[1]);
      expect(seRatio2).toBeGreaterThanOrEqual(SE_RATIO_BAND[0]);
      expect(seRatio2).toBeLessThanOrEqual(SE_RATIO_BAND[1]);
      // Calibration: the bootstrap distribution is centered on the estimate.
      expect(Math.abs(stdBias1)).toBeLessThan(MAX_STD_BIAS);
      expect(Math.abs(stdBias2)).toBeLessThan(MAX_STD_BIAS);
      // Approximately nominal coverage within the Monte Carlo + percentile band.
      expect(cov1).toBeGreaterThanOrEqual(COVERAGE_LOWER);
      expect(cov1).toBeLessThanOrEqual(1);
      expect(cov2).toBeGreaterThanOrEqual(COVERAGE_LOWER);
      expect(cov2).toBeLessThanOrEqual(1);
    },
    600000,
  );
});
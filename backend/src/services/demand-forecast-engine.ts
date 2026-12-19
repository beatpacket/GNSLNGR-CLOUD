import {
  DEFAULT_FORECAST_BOOTSTRAP_SEED,
  DEFAULT_FORECAST_PARAMS,
  DEFAULT_SERVICE_LEVEL_MATRIX,
  FORECAST_BOOTSTRAP_ALGORITHM_VERSION,
  FORECAST_MODEL_LABELS_RU,
  LEAD_TIME_SCENARIOS,
  RECOMMENDATION_TYPE_LABELS_RU,
  type ForecastEntityLevel,
  type ForecastModel,
  type ForecastParamsConfig,
  type LeadTimeScenarioDays,
  type ModelAlternativeDto,
  type OverridableForecastModel,
  type RecommendationCard7PointDto,
  type RecommendationType,
  type RopScenarioDto,
  type ServiceLevelMatrixConfig,
  type ServiceLevelQuantile,
  type ServiceLevelTargetConfig,
} from '../../../shared/analytics-stage2b45.ts';
import type { AnalyticsReliabilityStatus } from '../../../shared/analytics.ts';
import type { StockHealthStatus } from '../../../shared/analytics-stage2b43.ts';

const AVG_DAYS_PER_MONTH = 30.4375;

/** Deterministic FNV-1a 32-bit string hash for per-series seed derivation. */
export function hashStringToSeed(input: string): number {
  let h = 2166136261 >>> 0;
  for (let i = 0; i < input.length; i += 1) {
    h ^= input.charCodeAt(i);
    h = Math.imul(h, 16777619) >>> 0;
  }
  return h >>> 0;
}

/** Deterministic mulberry32 PRNG returning numbers in [0, 1). */
export function createMulberry32(seed: number): () => number {
  let state = seed >>> 0;
  return () => {
    state = (state + 0x6d2b79f5) >>> 0;
    let t = Math.imul(state ^ (state >>> 15), 1 | state);
    t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t;
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
}

function roundQty(value: number): number {
  if (!Number.isFinite(value) || value <= 0) return 0;
  return Math.round(value * 1000) / 1000;
}

function fmtQty(value: number | null): string | null {
  if (value === null || !Number.isFinite(value)) return null;
  return Math.max(0, value).toFixed(3);
}

function fmtMetric(value: number | null): string | null {
  if (value === null || !Number.isFinite(value)) return null;
  return value.toFixed(4);
}

function clampNonNeg(value: number): number {
  if (!Number.isFinite(value) || value < 0) return 0;
  return value;
}

function quantileFromSorted(sorted: number[], p: number): number {
  if (sorted.length === 0) return 0;
  if (sorted.length === 1) return clampNonNeg(sorted[0]!);
  const idx = Math.max(0, Math.min(sorted.length - 1, p * (sorted.length - 1)));
  const lo = Math.floor(idx);
  const hi = Math.ceil(idx);
  const frac = idx - lo;
  return clampNonNeg(sorted[lo]! * (1 - frac) + sorted[hi]! * frac);
}

function pinballLoss(actual: number, forecastQ: number, alpha: number): number {
  const err = actual - forecastQ;
  return err >= 0 ? alpha * err : (alpha - 1) * err;
}

// --- Core Forecasting Models (all strictly non-negative monthly rate outputs) ---

export function forecastNaive(series: number[], _horizon: number): number | null {
  if (series.length === 0) return null;
  return clampNonNeg(series[series.length - 1]!);
}

export function forecastMa3(series: number[], _horizon: number, minMonths = 3): number | null {
  if (series.length < minMonths) return null;
  const tail = series.slice(-3);
  const sum = tail.reduce((acc, v) => acc + clampNonNeg(v), 0);
  return clampNonNeg(sum / tail.length);
}

/**
 * Syntetos-Boylan Approximation (SBA) for intermittent demand.
 * Uses alpha = 0.15 on both non-zero demand size z and inter-demand interval p.
 */
export function forecastSba(
  series: number[],
  _horizon: number,
  minMonths = 6,
  minNonZero = 3,
  alpha = 0.15,
): number | null {
  if (series.length < minMonths) return null;
  const nonZeroIndices: number[] = [];
  for (let i = 0; i < series.length; i += 1) {
    if (series[i]! > 0) nonZeroIndices.push(i);
  }
  if (nonZeroIndices.length < minNonZero) return null;

  const firstIdx = nonZeroIndices[0]!;
  let z = clampNonNeg(series[firstIdx]!);
  const intervals: number[] = [];
  for (let i = 1; i < nonZeroIndices.length; i += 1) {
    intervals.push(nonZeroIndices[i]! - nonZeroIndices[i - 1]!);
  }
  let p = intervals.reduce((a, b) => a + b, 0) / Math.max(1, intervals.length);

  let q = 0;
  for (let i = firstIdx + 1; i < series.length; i += 1) {
    q += 1;
    const val = clampNonNeg(series[i]!);
    if (val > 0) {
      z = alpha * val + (1 - alpha) * z;
      p = alpha * q + (1 - alpha) * p;
      q = 0;
    }
  }
  if (p <= 0) return null;
  return clampNonNeg(((1 - alpha / 2) * z) / p);
}

/**
 * Teunter-Syntetos-Babai (TSB) model for intermittent / obsolescing demand.
 * Updates occurrence probability p every period and demand size z only on positive periods.
 */
export function forecastTsb(
  series: number[],
  _horizon: number,
  minMonths = 6,
  minNonZero = 3,
  alphaP = 0.15,
  alphaZ = 0.15,
): number | null {
  if (series.length < minMonths) return null;
  const nonZeroVals = series.filter((v) => v > 0).map(clampNonNeg);
  if (nonZeroVals.length < minNonZero) return null;

  let p = nonZeroVals.length / series.length;
  let z = nonZeroVals[0]!;
  for (let i = 0; i < series.length; i += 1) {
    const val = clampNonNeg(series[i]!);
    if (val > 0) {
      p = alphaP * 1 + (1 - alphaP) * p;
      z = alphaZ * val + (1 - alphaZ) * z;
    } else {
      p = (1 - alphaP) * p;
    }
  }
  return clampNonNeg(p * z);
}

/**
 * Additive Damped Holt-Winters (AddHW, m = 12).
 * Requires at least 24 full monthly observations.
 */
export function forecastAddHw(
  series: number[],
  horizon: number,
  minMonths = 24,
  alpha = 0.25,
  beta = 0.05,
  gamma = 0.2,
  phi = 0.9,
): number | null {
  const m = 12;
  if (series.length < Math.max(minMonths, 2 * m)) return null;

  const clean = series.map(clampNonNeg);
  const firstYearAvg = clean.slice(0, m).reduce((a, b) => a + b, 0) / m;
  const secondYearAvg = clean.slice(m, 2 * m).reduce((a, b) => a + b, 0) / m;

  let level = firstYearAvg;
  let trend = (secondYearAvg - firstYearAvg) / m;
  const seasonal = new Array<number>(m);
  for (let i = 0; i < m; i += 1) {
    seasonal[i] = clean[i]! - firstYearAvg;
  }

  for (let t = 0; t < clean.length; t += 1) {
    const sIdx = t % m;
    const prevLevel = level;
    const prevTrend = trend;
    const prevSeason = seasonal[sIdx]!;
    const y = clean[t]!;

    level = alpha * (y - prevSeason) + (1 - alpha) * (prevLevel + phi * prevTrend);
    trend = beta * (level - prevLevel) + (1 - beta) * phi * prevTrend;
    seasonal[sIdx] = gamma * (y - level) + (1 - gamma) * prevSeason;
  }

  let phiSum = 0;
  let phiPow = phi;
  for (let h = 1; h <= horizon; h += 1) {
    phiSum += phiPow;
    phiPow *= phi;
  }
  const sIdxFuture = (clean.length + horizon - 1) % m;
  const rawForecast = level + phiSum * trend + seasonal[sIdxFuture]!;
  return clampNonNeg(rawForecast);
}

/** (S-1, S) rare-demand rate model for S1 segment. */
export function forecastS1Policy(series: number[], _horizon: number): number | null {
  if (series.length === 0) return null;
  const sum = series.reduce((a, b) => a + clampNonNeg(b), 0);
  return clampNonNeg(sum / series.length);
}

export function runSingleModel(
  model: OverridableForecastModel,
  series: number[],
  horizon: number,
  params: ForecastParamsConfig,
): { value: number | null; eligibilityNote: string | null } {
  switch (model) {
    case 'naive': {
      const v = forecastNaive(series, horizon);
      return { value: v, eligibilityNote: v === null ? 'Пустой ряд' : null };
    }
    case 'ma3': {
      const v = forecastMa3(series, horizon, params.minMonthsForMa3);
      return {
        value: v,
        eligibilityNote: v === null ? `Нужно ≥${params.minMonthsForMa3} полных мес.` : null,
      };
    }
    case 's1_policy': {
      const v = forecastS1Policy(series, horizon);
      return { value: v, eligibilityNote: v === null ? 'Пустой ряд' : null };
    }
    case 'sba': {
      const v = forecastSba(series, horizon, params.minMonthsForSbaTsb, params.minNonZeroForSbaTsb);
      return {
        value: v,
        eligibilityNote:
          v === null
            ? `Нужно ≥${params.minMonthsForSbaTsb} мес. и ≥${params.minNonZeroForSbaTsb} ненулевых мес.`
            : null,
      };
    }
    case 'tsb': {
      const v = forecastTsb(series, horizon, params.minMonthsForSbaTsb, params.minNonZeroForSbaTsb);
      return {
        value: v,
        eligibilityNote:
          v === null
            ? `Нужно ≥${params.minMonthsForSbaTsb} мес. и ≥${params.minNonZeroForSbaTsb} ненулевых мес.`
            : null,
      };
    }
    case 'add_hw': {
      const v = forecastAddHw(series, horizon, params.minMonthsForAddHw);
      return {
        value: v,
        eligibilityNote: v === null ? `Нужно ≥${params.minMonthsForAddHw} полных мес.` : null,
      };
    }
  }
}

// --- Deterministic Markov Bootstrap Quantile Engine (markov_bootstrap_v1) ---

export interface BootstrapQuantilesResult {
  q80: number;
  q90: number;
  q95: number;
  mean: number;
}

/**
 * Computes strictly monotone predictive quantiles (q80 <= q90 <= q95) for a monthly horizon
 * using deterministic two-state Markov occurrence chain + empirical positive size resampling
 * centered smoothly around the model point forecast.
 */
export function computeMarkovBootstrapQuantiles(params: {
  series: number[];
  pointForecast: number;
  horizonMonths: number;
  seedKey: string;
  baseSeed?: number;
  iterations?: number;
}): BootstrapQuantilesResult {
  const {
    series,
    pointForecast,
    horizonMonths,
    seedKey,
    baseSeed = DEFAULT_FORECAST_BOOTSTRAP_SEED,
    iterations = 400,
  } = params;

  const clean = series.map(clampNonNeg);
  const positives = clean.filter((v) => v > 0);
  const rng = createMulberry32(hashStringToSeed(`${baseSeed}:${seedKey}`));

  const target = clampNonNeg(pointForecast);
  if (clean.length === 0 || positives.length === 0) {
    return { q80: target, q90: target, q95: target, mean: target };
  }

  const zeroRate = (clean.length - positives.length) / clean.length;

  // Smooth/seasonal/store-level series: empirical multiplicative/additive residual bootstrap
  if (zeroRate < 0.15 && clean.length >= 6) {
    const recent = clean.slice(-Math.min(24, clean.length));
    const recentMean = recent.reduce((a, b) => a + b, 0) / recent.length;
    const residuals = recent.map((v) => (recentMean > 0 ? v - recentMean : 0));
    const horizonScale = Math.sqrt(Math.max(1, horizonMonths));
    const samples: number[] = [];
    for (let i = 0; i < iterations; i += 1) {
      const r = residuals[Math.floor(rng() * residuals.length)] ?? 0;
      samples.push(clampNonNeg(target + r * horizonScale));
    }
    samples.sort((a, b) => a - b);
    const q80 = Math.max(target, quantileFromSorted(samples, 0.8));
    const q90 = Math.max(q80, quantileFromSorted(samples, 0.9));
    const q95 = Math.max(q90, quantileFromSorted(samples, 0.95));
    const mean = samples.reduce((a, b) => a + b, 0) / samples.length;
    return { q80: roundQty(q80), q90: roundQty(q90), q95: roundQty(q95), mean: roundQty(mean) };
  }

  // Intermittent / erratic / lumpy series: 2-state Markov chain (0 = idle, 1 = demand)
  let c00 = 0;
  let c01 = 0;
  let c10 = 0;
  let c11 = 0;
  for (let i = 1; i < clean.length; i += 1) {
    const prev = clean[i - 1]! > 0 ? 1 : 0;
    const curr = clean[i]! > 0 ? 1 : 0;
    if (prev === 0 && curr === 0) c00 += 1;
    else if (prev === 0 && curr === 1) c01 += 1;
    else if (prev === 1 && curr === 0) c10 += 1;
    else c11 += 1;
  }

  // Mild Laplace smoothing prevents degenerate absorbing states
  const p01 = (c01 + 0.5) / (c00 + c01 + 1.0);
  const p11 = (c11 + 0.5) / (c10 + c11 + 1.0);
  const lastState = clean[clean.length - 1]! > 0 ? 1 : 0;

  // Empirical raw expected value for mean-centering alignment
  const rawSamples: number[] = [];
  let rawSum = 0;
  for (let iter = 0; iter < iterations; iter += 1) {
    let state = lastState;
    let total = 0;
    for (let step = 0; step < horizonMonths; step += 1) {
      const probPositive = state === 1 ? p11 : p01;
      if (rng() < probPositive) {
        state = 1;
        const size = positives[Math.floor(rng() * positives.length)]!;
        total += size;
      } else {
        state = 0;
      }
    }
    rawSamples.push(total);
    rawSum += total;
  }

  const rawMean = rawSum / iterations;
  // Compare raw simulated monthly rate against model point forecast; scale gently (capped [0.5, 2.0])
  const targetForHorizon = target;
  const scale =
    rawMean > 0 && targetForHorizon > 0
      ? Math.max(0.5, Math.min(2.0, targetForHorizon / rawMean))
      : 1;

  const adjusted = rawSamples.map((v) => clampNonNeg(v * scale)).sort((a, b) => a - b);
  const q80 = Math.max(0, quantileFromSorted(adjusted, 0.8));
  const q90 = Math.max(q80, quantileFromSorted(adjusted, 0.9));
  const q95 = Math.max(q90, quantileFromSorted(adjusted, 0.95));
  const mean = adjusted.reduce((a, b) => a + b, 0) / adjusted.length;
  return { q80: roundQty(q80), q90: roundQty(q90), q95: roundQty(q95), mean: roundQty(mean) };
}

/**
 * Simulates lead-time demand quantiles for L days (7 / 14 / 30) deterministically.
 */
function simulateLeadTimeQuantile(params: {
  series: number[];
  pointMonthlyForecast: number;
  leadTimeDays: LeadTimeScenarioDays;
  quantile: ServiceLevelQuantile;
  seedKey: string;
  baseSeed: number;
  iterations: number;
}): { expectedDemandL: number; quantileDemandL: number } {
  const { series, pointMonthlyForecast, leadTimeDays, quantile, seedKey, baseSeed, iterations } =
    params;
  const fraction = leadTimeDays / AVG_DAYS_PER_MONTH;
  const expectedDemandL = clampNonNeg(pointMonthlyForecast * fraction);
  if (expectedDemandL <= 0) {
    return { expectedDemandL: 0, quantileDemandL: 0 };
  }

  const clean = series.map(clampNonNeg);
  const positives = clean.filter((v) => v > 0);
  const rng = createMulberry32(hashStringToSeed(`${baseSeed}:LT:${seedKey}:${leadTimeDays}`));
  const alpha = quantile === 'q95' ? 0.95 : quantile === 'q90' ? 0.9 : 0.8;

  const monthlyOccRate = clean.length > 0 ? positives.length / clean.length : 0.5;
  const lambdaL = Math.max(0.01, monthlyOccRate * fraction);
  const samples: number[] = [];

  if (positives.length === 0) {
    return { expectedDemandL: roundQty(expectedDemandL), quantileDemandL: roundQty(expectedDemandL) };
  }

  const pZero = Math.exp(-lambdaL);
  const rawPosMean = positives.reduce((a, b) => a + b, 0) / positives.length;
  const expectedRaw = lambdaL * rawPosMean;
  const scale = expectedRaw > 0 ? Math.max(0.5, Math.min(2.0, expectedDemandL / expectedRaw)) : 1;

  for (let i = 0; i < iterations; i += 1) {
    // Compound Poisson approximation: number of demand events inside lead time L
    let k = 0;
    let prod = rng();
    while (prod > pZero && k < 20) {
      k += 1;
      prod *= rng();
    }
    let total = 0;
    for (let j = 0; j < k; j += 1) {
      total += positives[Math.floor(rng() * positives.length)]!;
    }
    samples.push(clampNonNeg(total * scale));
  }
  samples.sort((a, b) => a - b);
  const qVal = Math.max(expectedDemandL, quantileFromSorted(samples, alpha));
  return {
    expectedDemandL: roundQty(expectedDemandL),
    quantileDemandL: roundQty(qVal),
  };
}

// --- Rolling-Origin Expanding Backtesting (WAPE, MASE, Bias, Pinball — NO MAPE!) ---

export interface ModelBacktestMetrics {
  observations: number;
  wape: number | null;
  mase: number | null;
  biasPct: number | null;
  pinballQ80: number | null;
  pinballQ90: number | null;
  pinballQ95: number | null;
}

export function backtestSingleModel(params: {
  model: OverridableForecastModel;
  series: number[];
  horizon: number;
  paramsConfig: ForecastParamsConfig;
  seedKey: string;
}): ModelBacktestMetrics {
  const { model, series, horizon, paramsConfig, seedKey } = params;
  const n = series.length;
  const minCutoffLen = Math.max(horizon + 2, 3);
  if (n < minCutoffLen + horizon) {
    return {
      observations: 0,
      wape: null,
      mase: null,
      biasPct: null,
      pinballQ80: null,
      pinballQ90: null,
      pinballQ95: null,
    };
  }

  const maxOrigin = n - horizon;
  const minOrigin = Math.max(3, maxOrigin - paramsConfig.backtestCutoffs + 1);

  let obs = 0;
  let sumAbsErr = 0;
  let sumActual = 0;
  let sumSignedErr = 0;
  let sumPin80 = 0;
  let sumPin90 = 0;
  let sumPin95 = 0;

  for (let origin = minOrigin; origin <= maxOrigin; origin += 1) {
    const train = series.slice(0, origin);
    const actual = clampNonNeg(series[origin + horizon - 1]!);
    const res = runSingleModel(model, train, horizon, paramsConfig);
    if (res.value === null) continue;

    const forecast = res.value;
    const err = forecast - actual;
    sumAbsErr += Math.abs(err);
    sumSignedErr += err;
    sumActual += actual;

    // Fast deterministic quantiles for pinball evaluation (lower iterations inside backtest loop)
    const btQ = computeMarkovBootstrapQuantiles({
      series: train,
      pointForecast: forecast,
      horizonMonths: 1,
      seedKey: `BT:${seedKey}:${model}:${origin}`,
      baseSeed: paramsConfig.bootstrapSeed,
      iterations: 60,
    });
    sumPin80 += pinballLoss(actual, btQ.q80, 0.8);
    sumPin90 += pinballLoss(actual, btQ.q90, 0.9);
    sumPin95 += pinballLoss(actual, btQ.q95, 0.95);
    obs += 1;
  }

  if (obs === 0) {
    return {
      observations: 0,
      wape: null,
      mase: null,
      biasPct: null,
      pinballQ80: null,
      pinballQ90: null,
      pinballQ95: null,
    };
  }

  // Naive one-step in-sample MAE denominator for MASE (standard Hyndman scaling)
  let naiveDiffSum = 0;
  let naiveDiffCount = 0;
  for (let i = 1; i < series.length; i += 1) {
    naiveDiffSum += Math.abs(clampNonNeg(series[i]!) - clampNonNeg(series[i - 1]!));
    naiveDiffCount += 1;
  }
  const naiveMae = naiveDiffCount > 0 ? naiveDiffSum / naiveDiffCount : 0;

  const mae = sumAbsErr / obs;
  const wape = sumActual > 0 ? (sumAbsErr / sumActual) * 100 : null;
  const mase = naiveMae > 0 ? mae / naiveMae : null;
  const biasPct = sumActual > 0 ? (sumSignedErr / sumActual) * 100 : null;

  return {
    observations: obs,
    wape: wape !== null ? Math.round(wape * 10000) / 10000 : null,
    mase: mase !== null ? Math.round(mase * 10000) / 10000 : null,
    biasPct: biasPct !== null ? Math.round(biasPct * 10000) / 10000 : null,
    pinballQ80: Math.round((sumPin80 / obs) * 10000) / 10000,
    pinballQ90: Math.round((sumPin90 / obs) * 10000) / 10000,
    pinballQ95: Math.round((sumPin95 / obs) * 10000) / 10000,
  };
}

// --- Full Series Forecasting & Model Selection ---

export interface SeriesForecastInput {
  entityLevel: ForecastEntityLevel;
  entityId: string;
  horizonMonths: 1 | 2 | 3;
  monthlySeries: number[];
  demandSegment: string | null; // null for store/category
  overrideModel?: OverridableForecastModel | null;
  overrideReason?: string | null;
  paramsConfig?: ForecastParamsConfig;
}

export interface SeriesForecastOutput {
  modelRecommended: ForecastModel;
  modelUsed: ForecastModel;
  modelOverriddenByExpert: boolean;
  modelOverrideReason: string | null;
  fallbackTriggered: boolean;
  fallbackReason: string | null;
  pointForecastQty: number | null;
  baselineForecastQty: number | null;
  baselineModel: ForecastModel | null;
  q80Qty: number | null;
  q90Qty: number | null;
  q95Qty: number | null;
  backtestWape: number | null;
  backtestMase: number | null;
  backtestBias: number | null;
  backtestPinball: number | null;
  alternatives: ModelAlternativeDto[];
  reliabilityStatus: AnalyticsReliabilityStatus;
  bootstrapSeed: number | null;
  bootstrapAlgorithmVersion: string | null;
  historyMonthsUsed: number;
  explanation: Record<string, unknown>;
}

function getCandidateList(
  entityLevel: ForecastEntityLevel,
  demandSegment: string | null,
): OverridableForecastModel[] {
  if (entityLevel === 'store' || entityLevel === 'category') {
    return ['add_hw', 'sba', 'tsb', 'ma3', 'naive'];
  }
  switch (demandSegment) {
    case 'S1':
      return ['s1_policy', 'tsb', 'ma3', 'naive'];
    case 'S2':
      return ['ma3', 'sba', 'tsb', 'naive'];
    case 'S3':
      return ['tsb', 'sba', 'ma3', 'naive'];
    case 'S4':
      return ['add_hw', 'sba', 'tsb', 'ma3', 'naive'];
    default:
      return ['ma3', 'sba', 'tsb', 'naive'];
  }
}

function pickBestCandidate(
  candidates: Array<{
    model: OverridableForecastModel;
    point: number;
    metrics: ModelBacktestMetrics;
  }>,
): { model: OverridableForecastModel; point: number; metrics: ModelBacktestMetrics } {
  const sorted = [...candidates].sort((a, b) => {
    const wa = a.metrics.wape ?? Number.POSITIVE_INFINITY;
    const wb = b.metrics.wape ?? Number.POSITIVE_INFINITY;
    if (wa !== wb) return wa - wb;
    const ma = a.metrics.mase ?? Number.POSITIVE_INFINITY;
    const mb = b.metrics.mase ?? Number.POSITIVE_INFINITY;
    if (ma !== mb) return ma - mb;
    // Prefer simpler stable models on exact tie
    const order: Record<OverridableForecastModel, number> = {
      ma3: 1,
      sba: 2,
      tsb: 3,
      add_hw: 4,
      s1_policy: 5,
      naive: 6,
    };
    return order[a.model] - order[b.model];
  });
  return sorted[0]!;
}

export function forecastEntitySeries(input: SeriesForecastInput): SeriesForecastOutput {
  const paramsConfig = input.paramsConfig ?? DEFAULT_FORECAST_PARAMS;
  const series = input.monthlySeries.map(clampNonNeg);
  const historyMonthsUsed = series.length;
  const seedKey = `${input.entityLevel}:${input.entityId}:h${input.horizonMonths}`;

  // S0: Strictly NO statistical forecast fabricated (D-03 & Block 8)
  if (input.entityLevel === 'product' && input.demandSegment === 'S0') {
    return {
      modelRecommended: 'none',
      modelUsed: 'none',
      modelOverriddenByExpert: false,
      modelOverrideReason: null,
      fallbackTriggered: false,
      fallbackReason: null,
      pointForecastQty: null,
      baselineForecastQty: null,
      baselineModel: null,
      q80Qty: null,
      q90Qty: null,
      q95Qty: null,
      backtestWape: null,
      backtestMase: null,
      backtestBias: null,
      backtestPinball: null,
      alternatives: [],
      reliabilityStatus: 'insufficient_data',
      bootstrapSeed: null,
      bootstrapAlgorithmVersion: null,
      historyMonthsUsed,
      explanation: {
        rule: 'S0_no_statistical_forecast',
        reasonRu:
          'Сегмент S0 (нет недавних продаж или недостаточно истории). Статистический прогноз намеренно не строится.',
        mapeUsed: false,
      },
    };
  }

  const candidateModels = getCandidateList(input.entityLevel, input.demandSegment);
  const evaluated: Array<{
    model: OverridableForecastModel;
    eligible: boolean;
    eligibilityNote: string | null;
    point: number | null;
    quantiles: BootstrapQuantilesResult | null;
    metrics: ModelBacktestMetrics;
  }> = [];

  for (const model of candidateModels) {
    const run = runSingleModel(model, series, input.horizonMonths, paramsConfig);
    if (run.value === null) {
      evaluated.push({
        model,
        eligible: false,
        eligibilityNote: run.eligibilityNote,
        point: null,
        quantiles: null,
        metrics: {
          observations: 0,
          wape: null,
          mase: null,
          biasPct: null,
          pinballQ80: null,
          pinballQ90: null,
          pinballQ95: null,
        },
      });
      continue;
    }

    const metrics = backtestSingleModel({
      model,
      series,
      horizon: input.horizonMonths,
      paramsConfig,
      seedKey,
    });
    const quantiles = computeMarkovBootstrapQuantiles({
      series,
      pointForecast: run.value,
      horizonMonths: 1,
      seedKey: `${seedKey}:${model}`,
      baseSeed: paramsConfig.bootstrapSeed,
      iterations: paramsConfig.bootstrapIterations,
    });

    evaluated.push({
      model,
      eligible: true,
      eligibilityNote: null,
      point: roundQty(run.value),
      quantiles,
      metrics,
    });
  }

  const eligible = evaluated.filter(
    (e): e is typeof e & { point: number; quantiles: BootstrapQuantilesResult } =>
      e.eligible && e.point !== null && e.quantiles !== null,
  );

  const naiveEval = evaluated.find((e) => e.model === 'naive');
  const baselineForecastQty = naiveEval && naiveEval.point !== null ? naiveEval.point : null;

  if (eligible.length === 0) {
    return {
      modelRecommended: 'none',
      modelUsed: 'none',
      modelOverriddenByExpert: false,
      modelOverrideReason: null,
      fallbackTriggered: true,
      fallbackReason: 'Ни одна модель не прошла минимальные требования к длине истории',
      pointForecastQty: null,
      baselineForecastQty,
      baselineModel: 'naive',
      q80Qty: null,
      q90Qty: null,
      q95Qty: null,
      backtestWape: null,
      backtestMase: null,
      backtestBias: null,
      backtestPinball: null,
      alternatives: [],
      reliabilityStatus: 'insufficient_data',
      bootstrapSeed: null,
      bootstrapAlgorithmVersion: null,
      historyMonthsUsed,
      explanation: { rule: 'no_eligible_model', mapeUsed: false },
    };
  }

  let chosen = pickBestCandidate(
    eligible.map((e) => ({ model: e.model, point: e.point, metrics: e.metrics })),
  );
  let fallbackTriggered = false;
  let fallbackReason: string | null = null;

  // Segment-specific policy rules (D-03 & Block 8)
  if (input.entityLevel === 'product' && input.demandSegment === 'S1') {
    const s1 = eligible.find((e) => e.model === 's1_policy');
    if (s1) {
      chosen = { model: s1.model, point: s1.point, metrics: s1.metrics };
    }
  } else if (input.entityLevel === 'product' && input.demandSegment === 'S2') {
    const ma3 = eligible.find((e) => e.model === 'ma3');
    const complex = eligible.filter((e) => e.model === 'sba' || e.model === 'tsb');
    const validComplex = complex.filter((c) => {
      const biasOk =
        c.metrics.biasPct === null || Math.abs(c.metrics.biasPct) <= paramsConfig.s2FallbackBiasLimitPct;
      const wapeBetter =
        ma3 && ma3.metrics.wape !== null && c.metrics.wape !== null
          ? c.metrics.wape < ma3.metrics.wape
          : false;
      return biasOk && wapeBetter;
    });

    if (validComplex.length > 0) {
      chosen = pickBestCandidate(
        validComplex.map((c) => ({ model: c.model, point: c.point, metrics: c.metrics })),
      );
    } else if (ma3) {
      chosen = { model: ma3.model, point: ma3.point, metrics: ma3.metrics };
      fallbackTriggered = true;
      fallbackReason =
        complex.length === 0
          ? 'Недостаточно данных для SBA/TSB в сегменте S2 — применён fallback MA3'
          : `SBA/TSB не превзошли MA3 по WAPE с контролируемым |Bias| ≤ ${paramsConfig.s2FallbackBiasLimitPct}% — применён fallback MA3`;
    }
  } else if (input.entityLevel === 'product' && input.demandSegment === 'S3') {
    const s3Candidates = eligible.filter(
      (e) => e.model === 'tsb' || e.model === 'sba' || e.model === 'ma3',
    );
    if (s3Candidates.length > 0) {
      chosen = pickBestCandidate(
        s3Candidates.map((c) => ({ model: c.model, point: c.point, metrics: c.metrics })),
      );
    }
  }

  const modelRecommended: ForecastModel = chosen.model;
  let modelUsed: ForecastModel = modelRecommended;
  let modelOverriddenByExpert = false;
  let modelOverrideReason: string | null = null;

  if (input.overrideModel) {
    const ovEval = eligible.find((e) => e.model === input.overrideModel);
    if (ovEval) {
      modelUsed = input.overrideModel;
      modelOverriddenByExpert = true;
      modelOverrideReason = input.overrideReason ?? null;
    } else {
      // Try running requested override model directly if outside default candidate list
      const direct = runSingleModel(input.overrideModel, series, input.horizonMonths, paramsConfig);
      if (direct.value !== null) {
        const directMetrics = backtestSingleModel({
          model: input.overrideModel,
          series,
          horizon: input.horizonMonths,
          paramsConfig,
          seedKey,
        });
        const directQ = computeMarkovBootstrapQuantiles({
          series,
          pointForecast: direct.value,
          horizonMonths: 1,
          seedKey: `${seedKey}:${input.overrideModel}`,
          baseSeed: paramsConfig.bootstrapSeed,
          iterations: paramsConfig.bootstrapIterations,
        });
        evaluated.push({
          model: input.overrideModel,
          eligible: true,
          eligibilityNote: 'Добавлено по переопределению эксперта',
          point: roundQty(direct.value),
          quantiles: directQ,
          metrics: directMetrics,
        });
        modelUsed = input.overrideModel;
        modelOverriddenByExpert = true;
        modelOverrideReason = input.overrideReason ?? null;
      }
    }
  }

  const activeEval = evaluated.find((e) => e.model === modelUsed && e.eligible && e.quantiles)!;
  const reliabilityStatus: AnalyticsReliabilityStatus =
    historyMonthsUsed >= 12
      ? 'partial_history'
      : historyMonthsUsed >= 3
        ? 'partial_history'
        : 'insufficient_data';

  const alternatives: ModelAlternativeDto[] = evaluated.map((e) => ({
    model: e.model,
    labelRu: FORECAST_MODEL_LABELS_RU[e.model],
    eligible: e.eligible,
    eligibilityNote: e.eligibilityNote,
    pointForecastQty: fmtQty(e.point),
    q80Qty: e.quantiles ? fmtQty(e.quantiles.q80) : null,
    q90Qty: e.quantiles ? fmtQty(e.quantiles.q90) : null,
    q95Qty: e.quantiles ? fmtQty(e.quantiles.q95) : null,
    backtestWape: fmtMetric(e.metrics.wape),
    backtestMase: fmtMetric(e.metrics.mase),
    backtestBias: fmtMetric(e.metrics.biasPct),
    backtestPinballQ80: fmtMetric(e.metrics.pinballQ80),
    backtestPinballQ90: fmtMetric(e.metrics.pinballQ90),
    backtestPinballQ95: fmtMetric(e.metrics.pinballQ95),
    backtestObservations: e.metrics.observations,
    isBaseline: e.model === 'naive',
    isRecommended: e.model === modelRecommended,
  }));

  return {
    modelRecommended,
    modelUsed,
    modelOverriddenByExpert,
    modelOverrideReason,
    fallbackTriggered,
    fallbackReason,
    pointForecastQty: activeEval.point,
    baselineForecastQty,
    baselineModel: 'naive',
    q80Qty: activeEval.quantiles!.q80,
    q90Qty: activeEval.quantiles!.q90,
    q95Qty: activeEval.quantiles!.q95,
    backtestWape: activeEval.metrics.wape,
    backtestMase: activeEval.metrics.mase,
    backtestBias: activeEval.metrics.biasPct,
    backtestPinball: activeEval.metrics.pinballQ90,
    alternatives,
    reliabilityStatus,
    bootstrapSeed: paramsConfig.bootstrapSeed,
    bootstrapAlgorithmVersion: FORECAST_BOOTSTRAP_ALGORITHM_VERSION,
    historyMonthsUsed,
    explanation: {
      entityLevel: input.entityLevel,
      demandSegment: input.demandSegment,
      selectedRule: fallbackTriggered
        ? 's2_fallback_to_ma3'
        : input.demandSegment === 'S1'
          ? 's1_rare_policy'
          : 'best_backtest_wape_mase',
      historyMonthsUsed,
      backtestObservations: activeEval.metrics.observations,
      bootstrapSeed: paramsConfig.bootstrapSeed,
      bootstrapAlgorithmVersion: FORECAST_BOOTSTRAP_ALGORITHM_VERSION,
      mapeUsed: false,
      noteRu:
        'Метрики качества: WAPE, MASE, Bias%, Pinball loss. MAPE для прерывистого спроса исключён.',
    },
  };
}

// --- Service Level Matrix (D-08) ---

export function resolveServiceLevelTarget(params: {
  matrix?: ServiceLevelMatrixConfig;
  categoryId: string | null;
  strategicRole: string;
  abcRevenueClass: string | null;
}): { alpha: number; quantile: ServiceLevelQuantile; reason: string } {
  const matrix = params.matrix ?? DEFAULT_SERVICE_LEVEL_MATRIX;

  if (params.categoryId && matrix.byCategoryId[params.categoryId]) {
    const t: ServiceLevelTargetConfig = matrix.byCategoryId[params.categoryId]!;
    return {
      alpha: t.alpha,
      quantile: t.quantile,
      reason: `Переопределение для категории (${params.categoryId})`,
    };
  }
  if (matrix.byRole[params.strategicRole]) {
    const t = matrix.byRole[params.strategicRole]!;
    return {
      alpha: t.alpha,
      quantile: t.quantile,
      reason: `По стратегической роли "${params.strategicRole}"`,
    };
  }
  if (params.abcRevenueClass && matrix.byAbc[params.abcRevenueClass]) {
    const t = matrix.byAbc[params.abcRevenueClass]!;
    return {
      alpha: t.alpha,
      quantile: t.quantile,
      reason: `По ABC-классу выручки "${params.abcRevenueClass}"`,
    };
  }
  return {
    alpha: matrix.default.alpha,
    quantile: matrix.default.quantile,
    reason: 'Значение по умолчанию (матрица D-08)',
  };
}

// --- Scenario Safety Stock, ROP & Recommended Reorder Qty (L = 7 / 14 / 30 days) ---

export interface ComputeRopInput {
  productId: string;
  demandSegment: string | null;
  stockHealth: StockHealthStatus | null;
  stockSyncStatus: string | null;
  currentPhysicalQty: number | null;
  currentAvailableQty: number | null;
  hasCriticalOpenDiscrepancy: boolean;
  pointForecast1mQty: number | null;
  monthlySeries: number[];
  categoryId: string | null;
  strategicRole: string;
  abcRevenueClass: string | null;
  matrix?: ServiceLevelMatrixConfig;
  paramsConfig?: ForecastParamsConfig;
}

export interface ComputeRopResult {
  ropBlocked: boolean;
  ropBlockReason: string | null;
  serviceLevelTarget: number | null;
  serviceLevelQuantile: ServiceLevelQuantile | null;
  serviceLevelReason: string | null;
  safetyStockQty: number | null;
  reorderPointQty: number | null;
  recommendedReorderQty: number | null;
  ropScenarios: RopScenarioDto[];
}

export function computeRopScenarios(input: ComputeRopInput): ComputeRopResult {
  const paramsConfig = input.paramsConfig ?? DEFAULT_FORECAST_PARAMS;
  const sl = resolveServiceLevelTarget({
    matrix: input.matrix,
    categoryId: input.categoryId,
    strategicRole: input.strategicRole,
    abcRevenueClass: input.abcRevenueClass,
  });

  // Strict data-integrity & segment blockers (never turn NULL into 0!)
  // Data integrity blockers take precedence so fix_data cards always surface first.
  if (
    input.stockSyncStatus === 'physical_vs_ledger_mismatch' ||
    input.hasCriticalOpenDiscrepancy
  ) {
    return {
      ropBlocked: true,
      ropBlockReason: 'physical_vs_ledger_mismatch',
      serviceLevelTarget: sl.alpha,
      serviceLevelQuantile: sl.quantile,
      serviceLevelReason: sl.reason,
      safetyStockQty: null,
      reorderPointQty: null,
      recommendedReorderQty: null,
      ropScenarios: [],
    };
  }
  if (
    input.stockSyncStatus === 'negative' ||
    (input.currentPhysicalQty !== null && input.currentPhysicalQty < 0)
  ) {
    return {
      ropBlocked: true,
      ropBlockReason: 'negative_balance',
      serviceLevelTarget: sl.alpha,
      serviceLevelQuantile: sl.quantile,
      serviceLevelReason: sl.reason,
      safetyStockQty: null,
      reorderPointQty: null,
      recommendedReorderQty: null,
      ropScenarios: [],
    };
  }
  if (
    input.stockSyncStatus === 'unknown' ||
    input.currentPhysicalQty === null ||
    input.currentAvailableQty === null
  ) {
    return {
      ropBlocked: true,
      ropBlockReason: 'stock_unknown',
      serviceLevelTarget: sl.alpha,
      serviceLevelQuantile: sl.quantile,
      serviceLevelReason: sl.reason,
      safetyStockQty: null,
      reorderPointQty: null,
      recommendedReorderQty: null,
      ropScenarios: [],
    };
  }
  if (input.demandSegment === 'S0' || input.pointForecast1mQty === null) {
    return {
      ropBlocked: true,
      ropBlockReason: 's0_no_forecast',
      serviceLevelTarget: sl.alpha,
      serviceLevelQuantile: sl.quantile,
      serviceLevelReason: sl.reason,
      safetyStockQty: null,
      reorderPointQty: null,
      recommendedReorderQty: null,
      ropScenarios: [],
    };
  }
  if (input.stockHealth === 'insufficient_data') {
    return {
      ropBlocked: true,
      ropBlockReason: 'insufficient_data',
      serviceLevelTarget: sl.alpha,
      serviceLevelQuantile: sl.quantile,
      serviceLevelReason: sl.reason,
      safetyStockQty: null,
      reorderPointQty: null,
      recommendedReorderQty: null,
      ropScenarios: [],
    };
  }

  const availableQty = clampNonNeg(input.currentAvailableQty);
  const dailyForecast = input.pointForecast1mQty / AVG_DAYS_PER_MONTH;

  // Compute scenarios for L = 7, 14, 30 days
  const scenarios: RopScenarioDto[] = LEAD_TIME_SCENARIOS.map((L) => {
    let expectedDemandL = 0;
    let safetyStockQty = 0;
    let reorderPointQty = 0;
    let formulaUsed: RopScenarioDto['formulaUsed'] = 'markov_bootstrap_quantile';

    if (input.demandSegment === 'S1') {
      expectedDemandL = roundQty(dailyForecast * L);
      // (S-1, S) policy keeps minimal 1-unit buffer for active rare SKU
      reorderPointQty = Math.max(1, Math.ceil(expectedDemandL));
      safetyStockQty = roundQty(Math.max(0, reorderPointQty - expectedDemandL));
      formulaUsed = 's1_policy_min';
    } else if (input.demandSegment === 'S4') {
      // Normal safety stock with empirical monthly std scaled to sqrt(L / 30.4375)
      const z = sl.quantile === 'q95' ? 1.6449 : sl.quantile === 'q90' ? 1.2816 : 0.8416;
      const tail = input.monthlySeries.slice(-Math.min(24, input.monthlySeries.length)).map(clampNonNeg);
      const mean = tail.length > 0 ? tail.reduce((a, b) => a + b, 0) / tail.length : 0;
      const variance =
        tail.length > 1
          ? tail.reduce((a, b) => a + (b - mean) ** 2, 0) / (tail.length - 1)
          : 0;
      const sigmaM = Math.sqrt(variance);
      const sigmaL = sigmaM * Math.sqrt(L / AVG_DAYS_PER_MONTH);
      expectedDemandL = roundQty(dailyForecast * L);
      safetyStockQty = roundQty(z * sigmaL);
      reorderPointQty = roundQty(expectedDemandL + safetyStockQty);
      formulaUsed = 'normal_s4';
    } else {
      const sim = simulateLeadTimeQuantile({
        series: input.monthlySeries,
        pointMonthlyForecast: input.pointForecast1mQty!,
        leadTimeDays: L,
        quantile: sl.quantile,
        seedKey: input.productId,
        baseSeed: paramsConfig.bootstrapSeed,
        iterations: paramsConfig.bootstrapIterations,
      });
      expectedDemandL = sim.expectedDemandL;
      reorderPointQty = sim.quantileDemandL;
      safetyStockQty = roundQty(Math.max(0, reorderPointQty - expectedDemandL));
      formulaUsed = 'markov_bootstrap_quantile';
    }

    const recommendedReorderQty = roundQty(Math.max(0, reorderPointQty - availableQty));
    const projectedStock = availableQty + recommendedReorderQty;
    const projectedDoc = dailyForecast > 0 ? projectedStock / dailyForecast : 0;
    const excessRiskWarning =
      input.stockHealth === 'excess' ||
      (recommendedReorderQty > 0 && projectedDoc > paramsConfig.excessDocDays);

    return {
      leadTimeDays: L,
      assumedLeadTime: true,
      reliabilityStatus: 'partial_history',
      serviceLevelAlpha: sl.alpha,
      serviceLevelQuantile: sl.quantile,
      expectedDemandL: fmtQty(expectedDemandL)!,
      safetyStockQty: fmtQty(safetyStockQty)!,
      reorderPointQty: fmtQty(reorderPointQty)!,
      availableQty: fmtQty(availableQty)!,
      onOrderQty: 0,
      moq: null,
      packMultiple: null,
      recommendedReorderQty: fmtQty(recommendedReorderQty)!,
      excessRiskWarning,
      formulaUsed,
    };
  });

  const defaultScenario = scenarios.find((s) => s.leadTimeDays === paramsConfig.defaultLeadTimeDays) ?? scenarios[1]!;

  return {
    ropBlocked: false,
    ropBlockReason: null,
    serviceLevelTarget: sl.alpha,
    serviceLevelQuantile: sl.quantile,
    serviceLevelReason: sl.reason,
    safetyStockQty: Number(defaultScenario.safetyStockQty),
    reorderPointQty: Number(defaultScenario.reorderPointQty),
    recommendedReorderQty: Number(defaultScenario.recommendedReorderQty),
    ropScenarios: scenarios,
  };
}

// --- 7-Point Consultative Recommendation Card Builder (Section 11.6) ---

export interface BuildRecommendationInput {
  windowStart: string | null;
  windowEnd: string | null;
  formulaVersion: string;
  historyMonthsUsed: number;
  inStockDays: number | null;
  oosDays: number | null;
  adsOos: string | null;
  demandSegment: string | null;
  abcRevenueClass: string | null;
  strategicRole: string;
  isProtectedRole: boolean;
  stockHealth: StockHealthStatus | null;
  currentAvailableQty: string | null;
  stockSyncStatus: string | null;
  costCoveragePct: string | null;
  modelRecommended: ForecastModel | null;
  modelUsed: ForecastModel | null;
  rop: ComputeRopResult;
}

export function buildRecommendationCard7Point(input: BuildRecommendationInput): {
  recType: RecommendationType | null;
  priority: number;
  card: RecommendationCard7PointDto | null;
} {
  const defaultScenario =
    input.rop.ropScenarios.find((s) => s.leadTimeDays === 14) ?? input.rop.ropScenarios[0] ?? null;

  let recType: RecommendationType | null = null;
  let priority = 100;
  let summary = '';
  let reason = '';
  let riskNote = '';

  const integrityBlock =
    input.rop.ropBlocked &&
    (input.rop.ropBlockReason === 'stock_unknown' ||
      input.rop.ropBlockReason === 'negative_balance' ||
      input.rop.ropBlockReason === 'physical_vs_ledger_mismatch');

  if (integrityBlock) {
    recType = 'fix_data';
    priority = 10;
    summary = 'Требуется проверка и исправление остатка перед принятием решения';
    reason =
      input.rop.ropBlockReason === 'stock_unknown'
        ? 'Текущий остаток не подтверждён (NULL). Система запрещает подставлять 0.'
        : input.rop.ropBlockReason === 'negative_balance'
          ? 'Зафиксирован отрицательный физический остаток.'
          : 'Обнаружено открытое расхождение physical_vs_ledger_mismatch.';
    riskNote = 'Расчёт ROP и количества к заказу заблокирован до устранения расхождения данных.';
  } else if (
    !input.rop.ropBlocked &&
    defaultScenario &&
    Number(defaultScenario.recommendedReorderQty) > 0 &&
    (input.stockHealth === 'deficit' || input.stockHealth === 'low' || input.stockHealth === 'optimal')
  ) {
    recType = 'replenish';
    priority =
      input.strategicRole === 'core' ||
      input.strategicRole === 'strategic' ||
      input.abcRevenueClass === 'A'
        ? 20
        : 30;
    summary = `Рассмотреть пополнение (сценарный ориентир ${defaultScenario.recommendedReorderQty} шт. при L=14 дн.)`;
    reason = `Доступный остаток (${defaultScenario.availableQty}) ниже расчётной точки перезаказа ROP (${defaultScenario.reorderPointQty}) при уровне сервиса ${Math.round(defaultScenario.serviceLevelAlpha * 100)}%.`;
    riskNote = defaultScenario.excessRiskWarning
      ? 'Внимание: пополнение может привести к запасу >270 дней. Проверьте сезонность и MOQ поставщика.'
      : 'Срок поставки L=14 дн. сценарный; OnOrder=0, MOQ и кратность упаковки не известны.';
  } else if (
    !input.rop.ropBlocked &&
    (input.stockHealth === 'deficit' || input.stockHealth === 'low')
  ) {
    recType = 'monitor_low';
    priority = 40;
    summary = 'Контролировать низкий остаток';
    reason = `Статус запаса: ${input.stockHealth}. По текущему сценарию L=14 дн. срочный дозаказ не требуется.`;
    riskNote = 'При росте спроса или увеличении срока поставки до 30 дн. проверьте сценарий L=30.';
  } else if (
    input.isProtectedRole &&
    (input.stockHealth === 'slow_moving' || input.stockHealth === 'dead_stock')
  ) {
    recType = 'protect_long_tail';
    priority = 50;
    summary = 'Защищённая стратегическая роль — не выводить из ассортимента автоматически';
    reason = `Товар имеет роль «${input.strategicRole}», несмотря на статус запаса «${input.stockHealth}».`;
    riskNote = 'Рекомендуется экспертная проверка ценности для ассортимента и якорного трафика.';
  } else if (
    !input.isProtectedRole &&
    (input.stockHealth === 'dead_stock' || input.stockHealth === 'slow_moving')
  ) {
    recType = 'audit_dead_slow';
    priority = 60;
    summary =
      input.stockHealth === 'dead_stock'
        ? 'Провести аудит неликвидного остатка (не выводить без решения эксперта)'
        : 'Провести аудит медленных продаж';
    reason = `Статус запаса «${input.stockHealth}» по правилам BR-066. Низкие продажи сами по себе не означают вывод SKU.`;
    riskNote = 'Проверьте комплектность, видимость на витрине, цену и совместимость перед любым решением.';
  } else if (input.stockHealth === 'excess') {
    recType = 'audit_excess';
    priority = 70;
    summary = 'Проверить избыточный запас и воздержаться от закупки';
    reason = 'Текущий запас превышает целевой порог покрытия (статус excess).';
    riskNote = 'Возможна заморозка оборотного капитала; проверьте сезонность и будущие акции.';
  }

  if (!recType) {
    return { recType: null, priority: 100, card: null };
  }

  const unknownFactors: string[] = [
    'фактический срок поставки (LeadTime не заведён, используются сценарии 7/14/30 дн.)',
    'товары в пути (OnOrder = 0)',
    'MOQ и кратность упаковки поставщика',
  ];
  if (input.costCoveragePct === null || Number(input.costCoveragePct) < 95) {
    unknownFactors.push('полная фактическая себестоимость (покрытие < 95%)');
  }

  const reliabilityStatus: AnalyticsReliabilityStatus = integrityBlock
    ? 'insufficient_data'
    : 'partial_history';

  const card: RecommendationCard7PointDto = {
    decisionType: recType,
    decisionTypeLabelRu: RECOMMENDATION_TYPE_LABELS_RU[recType],
    summary,
    reason,
    supportingFacts: {
      windowStart: input.windowStart,
      windowEnd: input.windowEnd,
      historyMonthsUsed: input.historyMonthsUsed,
      inStockDays: input.inStockDays,
      oosDays: input.oosDays,
      adsOos: input.adsOos,
      demandSegment: input.demandSegment,
      abcRevenueClass: input.abcRevenueClass,
      strategicRole: input.strategicRole,
      isProtectedRole: input.isProtectedRole,
      stockHealth: input.stockHealth,
      currentAvailableQty: input.currentAvailableQty,
      stockSyncStatus: input.stockSyncStatus,
      modelRecommended: input.modelRecommended,
      modelUsed: input.modelUsed,
      formulaVersion: input.formulaVersion,
      costCoveragePct: input.costCoveragePct,
      leadTimeScenarioDays: defaultScenario ? defaultScenario.leadTimeDays : null,
      assumedLeadTime: true,
      serviceLevelAlpha: defaultScenario ? defaultScenario.serviceLevelAlpha : input.rop.serviceLevelTarget,
      serviceLevelQuantile: defaultScenario
        ? defaultScenario.serviceLevelQuantile
        : input.rop.serviceLevelQuantile,
    },
    expectedEffectAndRisks: {
      safetyStockQty: defaultScenario ? defaultScenario.safetyStockQty : null,
      reorderPointQty: defaultScenario ? defaultScenario.reorderPointQty : null,
      recommendedReorderQty: defaultScenario ? defaultScenario.recommendedReorderQty : null,
      excessRiskWarning: defaultScenario ? defaultScenario.excessRiskWarning : false,
      riskNote,
    },
    reliabilityAndLimitations: {
      reliabilityStatus,
      uiBadge: reliabilityStatus === 'insufficient_data' ? 'Недостаточно данных' : 'Частичная история',
      unknownFactors,
      limitationsNote:
        'Консультативная рекомендация (BR-072). Решение принимает владелец или эксперт; автоматические заказы и списания отключены.',
    },
    expertActions: ['accept', 'modify', 'reject', 'defer'],
  };

  return { recType, priority, card };
}

import { describe, expect, it } from 'vitest';
import {
  consensus,
  harmonicDecayWeights,
  minorityProtocols,
  weightedMedian,
} from '../src/index.js';

describe('weightedMedian', () => {
  it('matches the unweighted median when all weights are equal', () => {
    expect(weightedMedian([1, 2, 3, 4, 5].map((v) => ({ value: v, weight: 1 })))).toBe(3);
    expect(weightedMedian([1, 2, 3, 4].map((v) => ({ value: v, weight: 1 })))).toBe(2.5);
  });

  it('shifts toward heavily-weighted samples', () => {
    // One source says 10 with weight 100, ten sources say 1 with weight 1 each.
    // Total weight = 110, half = 55. Walking values 1,1,1,1,1,1,1,1,1,1,10
    // cumulative weights: 1,2,3,4,5,6,7,8,9,10,110. Crosses 55 at the last
    // sample, so the median is 10.
    const samples = [
      ...Array.from({ length: 10 }, () => ({ value: 1, weight: 1 })),
      { value: 10, weight: 100 },
    ];
    expect(weightedMedian(samples)).toBe(10);
  });

  it('is robust to outliers given proportional weight', () => {
    // 100 reliable sources say 5, one outlier with the same weight says 999.
    // Median is still 5 — that's the whole point.
    const samples = [
      ...Array.from({ length: 100 }, () => ({ value: 5, weight: 1 })),
      { value: 999, weight: 1 },
    ];
    expect(weightedMedian(samples)).toBe(5);
  });

  it('handles a single sample', () => {
    expect(weightedMedian([{ value: 42, weight: 7 }])).toBe(42);
  });

  it('treats zero-weight samples as absent', () => {
    expect(
      weightedMedian([
        { value: 1, weight: 1 },
        { value: 1000, weight: 0 },
        { value: 1, weight: 1 },
      ])
    ).toBe(1);
  });

  it('throws on empty input', () => {
    expect(() => weightedMedian([])).toThrow(/empty/);
  });

  it('throws when all weights are zero', () => {
    expect(() =>
      weightedMedian([
        { value: 1, weight: 0 },
        { value: 2, weight: 0 },
      ])
    ).toThrow(/zero/);
  });

  it('throws on negative or non-finite weights', () => {
    expect(() => weightedMedian([{ value: 1, weight: -1 }])).toThrow(/non-negative/);
    expect(() => weightedMedian([{ value: 1, weight: NaN }])).toThrow(/non-negative/);
    expect(() => weightedMedian([{ value: 1, weight: Infinity }])).toThrow(/non-negative/);
  });

  it('throws on non-finite values', () => {
    expect(() => weightedMedian([{ value: NaN, weight: 1 }])).toThrow(/finite/);
    expect(() => weightedMedian([{ value: Infinity, weight: 1 }])).toThrow(/finite/);
  });
});

describe('harmonicDecayWeights', () => {
  it('gives 1, 1/2, 1/3, 1/4, … for tiers 0, 1, 2, 3, …', () => {
    expect(harmonicDecayWeights(0)).toBe(1);
    expect(harmonicDecayWeights(1)).toBe(0.5);
    expect(harmonicDecayWeights(2)).toBeCloseTo(1 / 3, 10);
    expect(harmonicDecayWeights(5)).toBeCloseTo(1 / 6, 10);
  });

  it('rejects non-integer or negative tiers', () => {
    expect(() => harmonicDecayWeights(-1)).toThrow();
    expect(() => harmonicDecayWeights(1.5)).toThrow();
  });
});

describe('consensus', () => {
  it('weights tier-A sources twice as much as tier-B', () => {
    // Two tier-A sources at 5, one tier-B source at 10.
    // Weights: 1 + 1 + 0.5 = 2.5; half = 1.25.
    // Sorted by value: [5, 5, 10] with weights [1, 1, 0.5].
    // Cum: 1, 2 (crosses 1.25), so median = 5.
    expect(
      consensus([
        { value: 5, tier: 0 },
        { value: 5, tier: 0 },
        { value: 10, tier: 1 },
      ])
    ).toBe(5);
  });

  it('does not let 100 tier-F sources outweigh one tier-A source', () => {
    // 100 sources at tier 5 (each weight 1/6 ≈ 0.167) all saying 999,
    // versus one tier-0 source (weight 1) saying 5.
    // 100 * (1/6) ≈ 16.67 total tier-5 weight + 1 = 17.67 total.
    // Half ≈ 8.83. Tier-5 cluster cumulates first, so median = 999...
    // ...UNLESS we use excludeAtOrAbove to cut off vendor noise.
    const samples = [
      { value: 5, tier: 0 },
      ...Array.from({ length: 100 }, () => ({ value: 999, tier: 5 })),
    ];
    // Without cutoff, the volume wins. That's the demonstration of why
    // we expose `excludeAtOrAbove`.
    expect(consensus(samples)).toBe(999);
    // With cutoff at tier 5, the volume is gone and we trust the trial.
    expect(consensus(samples, { excludeAtOrAbove: 5 })).toBe(5);
  });

  it('respects a custom tierWeight function', () => {
    // Exponential decay: each tier halves the weight.
    const exp = (t: number) => Math.pow(0.5, t);
    expect(
      consensus(
        [
          { value: 1, tier: 0 },
          { value: 100, tier: 3 }, // weight = 0.125
        ],
        { tierWeight: exp }
      )
    ).toBe(1);
  });
});

describe('minorityProtocols', () => {
  it('returns no clusters when everyone agrees', () => {
    const samples = Array.from({ length: 20 }, () => ({ value: 5, tier: 1 }));
    expect(minorityProtocols(samples)).toEqual([]);
  });

  it('surfaces a meaningful minority that disagrees with the consensus', () => {
    // 70% say 5, 30% say 3 — different enough and big enough to flag.
    const samples = [
      ...Array.from({ length: 7 }, () => ({ value: 5, tier: 0 })),
      ...Array.from({ length: 3 }, () => ({ value: 3, tier: 0 })),
    ];
    const clusters = minorityProtocols(samples, {
      minShare: 0.2,
      minDivergence: 0.1,
    });
    // The majority cluster is filtered out by definition (it IS the consensus);
    // the 3-value minority cluster should appear.
    const minority = clusters.find((c) => Math.abs(c.value - 3) < 0.01);
    expect(minority).toBeDefined();
    expect(minority!.share).toBeCloseTo(0.3, 5);
    expect(minority!.members.length).toBe(3);
  });

  it('ignores small minorities below minShare', () => {
    // 95% say 5, 5% say 1000.
    const samples = [
      ...Array.from({ length: 95 }, () => ({ value: 5, tier: 0 })),
      ...Array.from({ length: 5 }, () => ({ value: 1000, tier: 0 })),
    ];
    expect(minorityProtocols(samples, { minShare: 0.15 })).toEqual([]);
  });

  it('ignores large minorities that are too close in IQR-normalized terms', () => {
    // 70% say 5, 30% say 5.5 — minority is real-sized but only a small
    // fraction of the natural inter-quartile spread (which is wide here
    // because most samples sit near 5 and one tier-pulls toward 100).
    const samples = [
      ...Array.from({ length: 7 }, () => ({ value: 5, tier: 0 })),
      ...Array.from({ length: 3 }, () => ({ value: 5.5, tier: 0 })),
      { value: 100, tier: 0 }, // widens the IQR so the 0.5 gap reads small
    ];
    // With a stricter divergence requirement of 2× IQR, the 5.5 cluster
    // is below threshold and should not surface.
    const tight = minorityProtocols(samples, {
      minShare: 0.2,
      minDivergence: 2.0,
    });
    expect(tight.find((c) => Math.abs(c.value - 5.5) < 0.01)).toBeUndefined();
  });
});

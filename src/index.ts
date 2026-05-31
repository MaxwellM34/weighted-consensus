/**
 * weighted-consensus
 *
 * Tools for building a defensible "consensus value" from N estimates of
 * varying credibility. Useful any time you have multiple sources and you
 * want a single number that:
 *   - is robust to outliers (so it's not yanked around by one bad source)
 *   - reflects the weight of evidence (so a tier-A clinical trial isn't
 *     drowned out by 100 anonymous tier-F forum posts)
 *   - is monotonic and stable (small input changes give small output changes)
 *
 * Two primitives, two opinions on top:
 *
 *   - `weightedMedian(samples)` — pure weighted median, no opinion about
 *     where weights come from.
 *   - `harmonicDecayWeights(tiers)` — turn integer credibility ranks
 *     (0 = best) into a normalized weight vector using harmonic decay.
 *     The harmonic series keeps the top-ranked source from dominating
 *     (unlike exponential decay) while still letting tier matter (unlike
 *     uniform weighting).
 *   - `consensus(samples, options)` — opinionated combiner that takes
 *     `{ value, tier }` entries, applies harmonic-decay weights derived
 *     from tier, and returns the weighted median.
 *   - `minorityProtocols(samples, options)` — flags coherent minority
 *     clusters that disagree meaningfully with the median. Useful when
 *     you want to surface "most sources say X, but a non-trivial cluster
 *     says Y" rather than collapse everything to one number.
 *
 * No dependencies. Side-effect free. Works in browser, Node, Deno, Bun.
 */

export interface Sample {
  /** The numeric value being voted on (e.g. a dose, a score, a rating). */
  value: number;
  /** The weight assigned to this sample. Higher = more influential. Must be ≥ 0. */
  weight: number;
}

export interface TieredSample {
  value: number;
  /** Integer credibility rank where 0 = best (e.g. A = 0, B = 1, F = 5). */
  tier: number;
}

export interface ConsensusOptions {
  /**
   * How fast credibility decays across tiers. Pass a function (tier → weight)
   * to control this directly. The default `harmonicDecayWeights` reciprocal
   * is `1 / (tier + 1)` which gives weights 1, 1/2, 1/3, 1/4, ... — tier-0
   * sources count twice as much as tier-1, three times as much as tier-2,
   * etc. Multiplicities (multiple sources at the same tier) compound.
   */
  tierWeight?: (tier: number) => number;
  /**
   * Tiers at or above this threshold are excluded from consensus entirely
   * (their weight is set to 0). Useful for hard-cutoffs like "vendor
   * marketing material does not influence dose recommendations." Default
   * `undefined` means no exclusion.
   */
  excludeAtOrAbove?: number;
}

export interface MinorityClusterOptions extends ConsensusOptions {
  /**
   * Minimum share of total weight a cluster must hold to be flagged.
   * Defaults to 0.15 (15%). Below this, the cluster is treated as noise.
   */
  minShare?: number;
  /**
   * Minimum normalized distance from the consensus median for a cluster
   * to count as "meaningful disagreement." Distance is normalized by the
   * inter-quartile range of all samples; defaults to 0.25 (25% of the IQR).
   */
  minDivergence?: number;
}

export interface MinorityCluster {
  /** The minority cluster's own weighted-median value. */
  value: number;
  /** Fraction of total weight this cluster represents. In (0, 1). */
  share: number;
  /** Normalized distance from the global consensus. */
  divergence: number;
  /** Indices into the original samples array that fell in this cluster. */
  members: number[];
}

/**
 * Weighted median of a set of (value, weight) samples.
 *
 * Implementation: sort by value, walk the cumulative weight, return the
 * value at which cumulative weight crosses half of the total. For ties at
 * the halfway point, returns the mean of the two straddling values
 * (matches `numpy`'s weighted-quantile-with-interpolation behavior).
 *
 * Time complexity: O(n log n) from the sort.
 * @throws if `samples` is empty, or any weight is negative or non-finite.
 */
export function weightedMedian(samples: readonly Sample[]): number {
  if (samples.length === 0) {
    throw new Error('weightedMedian: cannot compute median of empty input');
  }
  for (const s of samples) {
    if (!Number.isFinite(s.weight) || s.weight < 0) {
      throw new Error(
        `weightedMedian: weight must be a non-negative finite number; got ${s.weight}`
      );
    }
    if (!Number.isFinite(s.value)) {
      throw new Error(
        `weightedMedian: value must be a finite number; got ${s.value}`
      );
    }
  }

  const positive = samples.filter((s) => s.weight > 0);
  if (positive.length === 0) {
    throw new Error('weightedMedian: all sample weights are zero');
  }

  const sorted = [...positive].sort((a, b) => a.value - b.value);
  const total = sorted.reduce((acc, s) => acc + s.weight, 0);
  const half = total / 2;

  let cum = 0;
  for (let i = 0; i < sorted.length; i++) {
    cum += sorted[i].weight;
    if (cum > half) {
      return sorted[i].value;
    }
    if (cum === half) {
      // Exactly at the boundary — average with next non-equal value.
      if (i + 1 < sorted.length) {
        return (sorted[i].value + sorted[i + 1].value) / 2;
      }
      return sorted[i].value;
    }
  }
  // Shouldn't reach: total > 0 guaranteed by the all-zero check above.
  return sorted[sorted.length - 1].value;
}

/**
 * Default tier → weight function: `1 / (tier + 1)`.
 * Tier 0 → 1.0, tier 1 → 0.5, tier 2 → 0.33, tier 3 → 0.25, …
 */
export function harmonicDecayWeights(tier: number): number {
  if (!Number.isInteger(tier) || tier < 0) {
    throw new Error(
      `harmonicDecayWeights: tier must be a non-negative integer; got ${tier}`
    );
  }
  return 1 / (tier + 1);
}

/**
 * Opinionated consensus: takes tiered samples, derives per-sample weights
 * from tier via `options.tierWeight` (default = harmonic decay), excludes
 * tiers at or above `options.excludeAtOrAbove`, returns the weighted median.
 */
export function consensus(
  samples: readonly TieredSample[],
  options: ConsensusOptions = {}
): number {
  const tierWeight = options.tierWeight ?? harmonicDecayWeights;
  const cutoff = options.excludeAtOrAbove;

  const weighted: Sample[] = samples
    .filter((s) => cutoff === undefined || s.tier < cutoff)
    .map((s) => ({ value: s.value, weight: tierWeight(s.tier) }));

  return weightedMedian(weighted);
}

/**
 * Find "meaningful minority" clusters in a sample set — subsets that hold
 * at least `minShare` of total weight AND sit at least `minDivergence × IQR`
 * away from the consensus median.
 *
 * Algorithm: group samples by value (or by close-enough buckets), compute
 * cluster weight + distance from consensus, return all clusters that pass
 * both thresholds, sorted by descending share.
 *
 * Use when surfacing a single number isn't enough — e.g., "most sources say
 * the dose is 5mg, but a coherent 22% minority with bloodwork-attached
 * reports is saying 3mg, and that minority is worth showing the user."
 */
export function minorityProtocols(
  samples: readonly TieredSample[],
  options: MinorityClusterOptions = {}
): MinorityCluster[] {
  const minShare = options.minShare ?? 0.15;
  const minDivergence = options.minDivergence ?? 0.25;
  const tierWeight = options.tierWeight ?? harmonicDecayWeights;
  const cutoff = options.excludeAtOrAbove;

  const usable = samples
    .map((s, idx) => ({ ...s, idx }))
    .filter((s) => cutoff === undefined || s.tier < cutoff);
  if (usable.length === 0) {
    return [];
  }

  const weighted: Sample[] = usable.map((s) => ({
    value: s.value,
    weight: tierWeight(s.tier),
  }));
  const consensusValue = weightedMedian(weighted);
  const totalWeight = weighted.reduce((acc, s) => acc + s.weight, 0);

  // Estimate scale = IQR. Fallback to range / 4 if IQR is zero (degenerate).
  const sortedValues = [...usable]
    .map((s) => s.value)
    .sort((a, b) => a - b);
  const q1 = sortedValues[Math.floor((sortedValues.length - 1) * 0.25)];
  const q3 = sortedValues[Math.floor((sortedValues.length - 1) * 0.75)];
  const iqr = q3 - q1;
  const scale =
    iqr > 0
      ? iqr
      : Math.max(
          1e-9,
          (sortedValues[sortedValues.length - 1] - sortedValues[0]) / 4
        );

  // Group samples by their value rounded to a bucket of width `scale * 0.1`.
  // This collapses near-duplicates without losing minority structure.
  const bucketWidth = scale * 0.1;
  const buckets = new Map<
    number,
    { weight: number; valueSum: number; members: number[] }
  >();
  for (let i = 0; i < usable.length; i++) {
    const s = usable[i];
    const w = weighted[i].weight;
    const key = bucketWidth > 0 ? Math.round(s.value / bucketWidth) : 0;
    const b = buckets.get(key) ?? { weight: 0, valueSum: 0, members: [] };
    b.weight += w;
    b.valueSum += s.value * w;
    b.members.push(s.idx);
    buckets.set(key, b);
  }

  const clusters: MinorityCluster[] = [];
  for (const b of buckets.values()) {
    const value = b.valueSum / b.weight;
    const share = b.weight / totalWeight;
    const divergence = Math.abs(value - consensusValue) / scale;
    if (share >= minShare && divergence >= minDivergence) {
      clusters.push({ value, share, divergence, members: b.members });
    }
  }

  clusters.sort((a, b) => b.share - a.share);
  return clusters;
}

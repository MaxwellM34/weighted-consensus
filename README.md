# weighted-consensus

Robust weighted-median consensus with harmonic-decayed credibility tiers and minority-cluster detection. Zero dependencies, pure TypeScript, ~250 LOC.

```bash
npm install @maxwellm34/weighted-consensus
```

## Why

You have N estimates of the same number from sources of varying credibility, and you need a single "consensus value" that:

- doesn't get yanked around by one bad source (i.e. **outlier-robust**),
- properly reflects that some sources are more trustworthy than others (i.e. **weight-aware**),
- doesn't let 100 anonymous forum posts drown out one peer-reviewed paper (i.e. **bounded influence**).

Naive averages fail #1. Naive weighted averages fail #1. Counting "votes" fails #2 and #3. This library does the boring-correct thing: weighted median + harmonic tier weighting.

## Three usage levels

### 1. Pure weighted median, no opinions

If you already have `(value, weight)` pairs and just want a robust central value:

```ts
import { weightedMedian } from '@maxwellm34/weighted-consensus';

const samples = [
  { value: 5.0, weight: 1.0 },
  { value: 5.5, weight: 2.0 },
  { value: 200, weight: 0.5 }, // outlier; will not dominate
];

weightedMedian(samples); // → 5.5
```

### 2. Credibility-tiered consensus

If your sources fall into integer credibility ranks (0 = best), let the library derive weights for you using harmonic decay:

```ts
import { consensus } from '@maxwellm34/weighted-consensus';

const sources = [
  { value: 12, tier: 0 }, // peer-reviewed trial
  { value: 12, tier: 1 }, // FDA label
  { value: 18, tier: 4 }, // forum post
  { value: 18, tier: 5 }, // vendor white paper (excluded below)
];

consensus(sources);                              // → 12
consensus(sources, { excludeAtOrAbove: 5 });     // → 12 (vendor noise removed)
```

Harmonic decay (`1/(tier+1)`) means tier-0 sources count twice tier-1, three times tier-2, etc. It's deliberately gentler than exponential decay so multiple tier-2 sources can still meaningfully outweigh a single tier-0 source.

You can override the decay function:

```ts
consensus(sources, { tierWeight: (t) => Math.pow(0.5, t) }); // exponential
consensus(sources, { tierWeight: () => 1 });                  // ignore tier entirely
```

### 3. Surface meaningful minorities

Sometimes the right answer is "most sources say X, but a coherent 22% minority is saying Y, and the user should know that." Use `minorityProtocols` to find them:

```ts
import { minorityProtocols } from '@maxwellm34/weighted-consensus';

const minorities = minorityProtocols(sources, {
  minShare: 0.15,        // cluster must hold ≥15% of total weight
  minDivergence: 0.25,   // and sit ≥0.25 × IQR away from the consensus
});

// → [{ value: 18, share: 0.30, divergence: 1.2, members: [2, 3] }]
```

A cluster is "meaningful" when it's both *big enough* to not be noise and *different enough* from the consensus to be worth showing.

## API

```ts
function weightedMedian(samples: { value: number; weight: number }[]): number;

function consensus(
  samples: { value: number; tier: number }[],
  options?: {
    tierWeight?: (tier: number) => number;
    excludeAtOrAbove?: number;
  }
): number;

function minorityProtocols(
  samples: { value: number; tier: number }[],
  options?: {
    tierWeight?: (tier: number) => number;
    excludeAtOrAbove?: number;
    minShare?: number;        // default 0.15
    minDivergence?: number;   // default 0.25
  }
): MinorityCluster[];

function harmonicDecayWeights(tier: number): number; // 1 / (tier + 1)
```

All functions throw on invalid input rather than returning `NaN` or silently coercing.

## When NOT to use this

- You have categorical values (use a weighted-mode library).
- You want to combine probability distributions (use a Bayesian update or beta-binomial conjugate).
- Your sources are not independent — e.g., 50 of them are quoting the same upstream source. Weighted consensus assumes the weights you supply already reflect independence. If they don't, decorrelate first.

## Design notes

**Why weighted median, not weighted mean?**
The mean is pulled toward outliers in proportion to their value × weight. A single bad data point with a large value can move the mean arbitrarily far. The median moves at most one position. For "what's the right dose" / "what's the right rating" / "what's the consensus estimate" use-cases, robustness usually matters more than information efficiency.

**Why harmonic decay specifically?**
Harmonic series sums diverge (slowly), so the tail of low-tier sources still has some collective voice — they're not exponentially suppressed. But the head of the series falls fast enough that tier matters. Exponential decay over-concentrates weight at tier 0; linear `1/(N+1)` was what I tried first and it felt right. Other decays are one function-argument away.

**Why expose `excludeAtOrAbove`?**
Some sources should not influence consensus at any volume. A wall of TikTok comments shouldn't budge a dose recommendation, no matter how harmonic the decay is. Hard exclusion is a feature, not a hack.

## License

MIT © Maxwell McInnis

## Contributing

Bug reports and PRs welcome — this is a small library, every PR will get a real review. If you're proposing a new algorithm (different decay, different cluster detection), please include a 1-paragraph derivation in the PR body.

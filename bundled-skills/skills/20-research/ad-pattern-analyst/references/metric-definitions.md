# Analytics Metric Definitions & Guardrails

Use this reference to interpret `get_ad_analytics` (`postplus ads stats`) outputs accurately without denominator mistakes, smoothing misunderstandings, or privacy-guard surprises.

## Metric Definitions

### 1. `scope_summary`
- `total_ads`: Total non-withdrawn ads matching `filters` (and optional free-text `query`); includes Meta `inactive` ads unless filtered by `status`. Pass `exclude_low_impression: true` (CLI `--exclude-low-impression` / `--hide-low-impression`) to strip Meta low-impression (`< 100`) tests (`is_low_impression IS NOT TRUE`).
- `tagged_ads`: Subset of matching ad rows with completed creative taxonomy tags.
- `active_brands`: Distinct brands present in the filtered scope.
- `unique_creatives`: Distinct media creatives deduplicated server-side by `asset_sha256`.
- `dedup_rate`: `1 - unique_creatives / total_ads` (`null` when `total_ads < 5`). High reuse (`dedup_rate >= 0.5`) means multiple ad IDs or copy variants share the same creative asset.
- `data_observed_at`: Latest observation timestamp (`MAX(observed_at)`) in the matched scope.

### 2. `media_mix`
- Ad-level counts and shares across `video`, `image`, and `carousel`.
- Carousel ads are identified via `asset.media_kind=carousel` rather than raw single-slot media kind.
- In mixed video/image cohorts (`>= 20%` each), video-only dimensions (`hook.*`, `video.*`) share the full-cohort denominator; filter `media_type: "video"` or `"image"` for clean within-format comparisons.

### 3. `survival_buckets`
- Ad-level `active_days` distribution across 5 buckets: `lt_7d`, `d7_29`, `d30_59`, `d60_89`, and `d90_plus`.
- Also reports `winner_30d_ads` (`active_days >= 30`), `winner_30d_tagged_ads`, and `winner_30d_tagged_creatives` (distinct tagged `asset_sha256` creatives with at least one `30+` day ad).

### 4. `launch_velocity`
- Recent launch volume in `last_48h`, `last_7d`, and `last_30d` windows computed from `COALESCE(delivery_started_at, first_seen_at)` (true delivery start when available, never pure crawl time).
- If `>= 65%` of matched ads launched within the last `30` days, newer formats have not had time to mature past the `30+` day threshold.

### 5. `tag_distributions`, `asset_sha256` Deduplication & Empirical Bayes `winner_lift`
- **Default dimensions**: Top-N (`1..20`, default `10`) across 10 default 4-stage video/mixed dimensions (`hook.mechanism`, `hook.visual_cue`, `video.content_format`, `creative.visual_elements`, `video.edit_traits`, `persuasion.pain_point_types`, `persuasion.message_angles`, `persuasion.proof_types`, `persuasion.offer_types`, `persuasion.cta_types`). Automatically switches to 10 static-image dimensions when `filters.media_type = "image"`.
- **`asset_sha256` creative deduplication**: Every `(tag, asset_sha256)` pair is counted once. `count` is the number of distinct tagged `asset_sha256` creatives carrying the tag, and `winner_30d_count` is the number of distinct tagged `asset_sha256` creatives where at least one ad reached `active_days >= 30`. Both `all_pct` (denominator: `tagged_unique_creatives`) and `winner_30d_pct` (denominator: `winner_30d_tagged_creatives`) are creative-deduplicated so one heavily replicated ad set cannot distort `winner_lift`.
- **Empirical Bayes smoothing (`m = 6`)**:
  - `smoothed_winner_pct = (winner_30d_count + 6 * all_pct) / (winner_30d_tagged_creatives + 6)`
  - `winner_lift = round(smoothed_winner_pct / all_pct, 2)`
  - Smoothing with prior weight `m = 6` pulls sparse winner buckets conservatively toward `1.0` instead of letting 1–2 noisy creatives produce extreme lift spikes.
- **Honest interpretation**: `winner_lift > 1.0` measures over-representation among `30+` day surviving unique creatives, not proven ROAS, CPA, or conversion causality.

### 6. `winner_lift_status` & `signal_summary`
- `winner_lift_status` controls whether lift rankings are trustworthy:
  - `ready`: `total_ads >= 5`, `include_winner_lift !== false`, and `winner_30d_tagged_creatives > 0`.
  - `insufficient_sample`: `total_ads < 5` (or `include_winner_lift: false`). Percentages and `winner_lift` are withheld; pivot directly to `search_ads`.
  - `insufficient_30d_maturity`: `total_ads >= 5` but `winner_30d_tagged_creatives === 0` (no tagged creatives have reached `30+` days yet). Report volume, media mix, and launch velocity only; withhold trap/blue-ocean `winner_lift` rankings until creatives mature.
- **Derived `signal_summary` buckets (when `ready`)**:
  - `crowded_traps`: `count >= 5`, `all_pct >= 0.15`, `winner_lift <= 0.85` (withheld with `crowded_traps_withheld: true` whenever `winner_30d_tagged_creatives < 5`).
  - `high_lift_winners`: `winner_30d_count >= 2`, `winner_lift >= 1.25`.
  - `underused_blue_ocean`: `winner_30d_count >= 2`, `all_pct <= 0.12`, `winner_lift >= 1.5`.
- Always surface `signal_notice` and `caveats[]` (early winner bases `n < 5` or `n < 10`, mixed video/image cohorts, high `dedup_rate`, or recent launch skew).

### 7. `top_brands` & Sample-Level `signal` Interpretation
- `top_brands`: Up to the Top 20 brands ranked by ad volume within the filtered scope.
- When validating macro findings in Phase 2 (`search_ads` / `get_ad_detail`), interpret each returned sample's structured `signal` (`Scaling`, `Rising`, `EU Reach`, `Evergreen`, `Low Delivery`) and detail `signals[]` (`Direct Offer`, `Fast Hook`, `Fast-Paced` / `Medium Pace` / `Slow-Paced`) together with its `fact_line`, `rule_line`, and `caveat_line`.
- Separate **delivery momentum** (`Scaling`, `Rising`, `EU Reach`) from **30d+ survival lift** (`winner_lift`, `Evergreen`) and **creative structure** (`Direct Offer`, `Fast Hook`, pacing cuts). Never extrapolate private spend or ROAS from delivery signals or longevity.

## Engineering Guardrails & Privacy Locks

1. **No raw leakage**: `get_ad_analytics` never outputs raw `archive_id`s or ad copy; always use `search_ads` (`6-12` ads) for creative inspection.
2. **Small-sample lock (`total_ads < 5`)**: Returns counts only (`winner_lift_status: "insufficient_sample"`) and suppresses percentages and `winner_lift`. Pivot to `search_ads` directly.
3. **Minimum tag threshold (`count < 3`)**: Individual tag buckets with fewer than `3` unique tagged creatives are collapsed automatically to prevent cross-filter differencing.
4. **Noise exclusion**: Generic noise values (`other`, `none`, `unknown`, `not_applicable`, `insufficient_evidence`, `no_product`, `not_in_catalog`) are stripped server-side.
5. **Latency & cache**: Bounded by a `4500ms` execution timeout and a 15-minute snapshot cache. DMCA `withdrawn` ads are always excluded.

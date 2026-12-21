---
name: ad-pattern-analyst
description: Quantify ad-market patterns using creative-deduplicated PostPlus analytics (media mix, survival, launch velocity, Empirical Bayes winner lift), then validate every insight with signal-grounded ad samples.
metadata:
  postplus:
    familyId: ad-library
    familyName: Ad Library
---

# Ad Pattern Analyst

Turn PostPlus Ad Library data into grounded creative strategy using macro SQL aggregation (`get_ad_analytics` / `postplus ads stats`) paired with concrete creative evidence (`search_ads` / `postplus ads search`). Both analytics and search cost `0` generation credits and follow workspace daily quotas.

## Strict 2-Phase Workflow

Never run `search_ads` blindly to guess market statistics, and never report quantitative patterns without real ad examples.

### Phase 1: Quantify Macro Patterns First (`get_ad_analytics` / `postplus ads stats`)
1. If category or tag slugs are uncertain, call `list_ad_taxonomy` (`postplus ads taxonomy --json`).
2. Call `get_ad_analytics` (`postplus ads stats`, supporting `--vertical-pack <pack>` across all 9 packs and `--exclude-low-impression` / `--hide-low-impression`) on the target `SearchFiltersSchema` scope with `include_winner_lift: true` (defaults to 10 4-stage video/mixed dimensions or 10 static-image dimensions when `media_type: "image"`, up to `20` items per dimension).
3. Read [metric-definitions.md](references/metric-definitions.md) before interpreting `asset_sha256`-deduplicated `tag_distributions`, Empirical Bayes smoothed `winner_lift` (`m = 6`), `winner_lift_status` (`ready` | `insufficient_sample` | `insufficient_30d_maturity`), `signal_summary`, or small-sample locks (`total_ads < 5` / `< 3` unique tagged creatives).

### Phase 2: Ground Patterns with `6-12` Sample Ads (`search_ads` / `postplus ads search`)
1. Select the analytical playbook from [playbooks.md](references/playbooks.md) (Category Winner Lift, Brand Creative DNA Audit, Blue-Ocean Gap Detection, or Ad-to-Landing-Page Funnel Alignment).
2. Run `search_ads` (`postplus ads search`) with matching filters (prefer `exclude_low_impression: true` / `--exclude-low-impression` when isolating commercial winners) and pick the right `sort` (`--sort`):
   - `scaling`: active multi-group scaling winners first (`Scaling` / `Rising`).
   - `active_days`: long-running evergreen anchors (`Evergreen`).
   - `eu_reach`: EU DSA verified reach first (EU-delivered markets only; never treat as global ranking).
   - `recent` / `recommended` / `relevance`: fresh launches, browse discovery, or semantic query fit.
3. Inspect each sample's structured `signal` (`{ tier, badge, label, fact_line, rule_line, caveat_line }`) and call `get_ad_detail` (`postplus ads show`) when detail `signals[]` (`Direct Offer`, `Fast Hook`, `Fast-Paced`), video pacing (`scene_cuts_sec`), multi-slot carousel cards, or top-level `funnel_intent` and L1 `landing_pages[]` alignment are needed.

## Reporting & Handoff Discipline

- **Always cite observed denominators and maturity status**: Report `total_ads`, `tagged_ads`, `unique_creatives`, `winner_30d_tagged_creatives`, `winner_lift_status`, `winner_lift`, `caveats[]`, and `data_observed_at`.
- **Separate Observed vs. Hypothesis**: Empirical Bayes `winner_lift > 1.0` measures over-representation among `30d+` surviving unique creatives, and delivery signals (`Scaling`, `Rising`, `EU Reach`, `Evergreen`) reflect public delivery behavior—never claim ROAS, CPA, or private ad spend causality.
- **Respect sample & maturity locks**:
  - When `total_ads < 5` (`winner_lift_status: "insufficient_sample"`), percentages and `winner_lift` are withheld—pivot directly to `search_ads` to inspect matching ads.
  - When `winner_lift_status: "insufficient_30d_maturity"`, report volume, media mix, and launch velocity only; withhold trap and blue-ocean lift rankings until creatives mature past 30 days.
- **Production handoff**: When the user wants new creative variants built from validated findings, hand off the winning hook, proof, pacing, format, and offer angle to `media-generation` (or curate shortlisted references onto a Swipe Board via `ad-creative-search`).

## References

- 4 analytical playbooks: [playbooks.md](references/playbooks.md)
- SQL metric definitions, `asset_sha256` deduplication, Empirical Bayes smoothing, and guardrails: [metric-definitions.md](references/metric-definitions.md)

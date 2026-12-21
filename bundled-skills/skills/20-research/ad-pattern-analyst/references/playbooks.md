# Ad Pattern Analysis Playbooks

Always execute Phase 1 (`get_ad_analytics` / `postplus ads stats`) before Phase 2 (`search_ads` / `postplus ads search`, pulling `6-12` concrete sample ads). Check `winner_lift_status` first: if `total_ads < 5` (`insufficient_sample`), inspect the matching ads directly with `search_ads`; if `insufficient_30d_maturity`, report volume, media mix, and launch velocity without trap or blue-ocean lift claims. Pass `exclude_low_impression: true` (CLI `--exclude-low-impression`, alias `--hide-low-impression`) when isolating commercial winners free of `< 100`-impression tests.

## Playbook 1: Category Winner Lift Decomposition

**Goal**: Identify which hooks, formats, angles, proof types, and offers survive `30+` days in a category or vertical pack.

1. **Aggregate**: Call `get_ad_analytics` with `category` / `subcategory` / `vertical_pack` / `product_type`, `exclude_low_impression: true`, and `include_winner_lift: true` across the default 4-stage video dimensions (or auto-switched static-image dimensions when `media_type: "image"`).
2. **Rank levers**: Confirm `winner_lift_status: "ready"` and review `signal_notice` and `caveats[]`. Using `asset_sha256`-deduplicated, Empirical Bayes smoothed (`m = 6`) `winner_lift`, separate `high_lift_winners` (`winner_30d_count >= 2`, `winner_lift >= 1.25`) from `crowded_traps` (`count >= 5`, `all_pct >= 0.15`, `winner_lift <= 0.85`, withheld when `winner_30d_tagged_creatives < 5`).
3. **Sample**: Run `search_ads` with `exclude_low_impression: true` using `sort: "scaling"` for active multi-group `Scaling` / `Rising` winners, `sort: "active_days"` with `min_active_days: 30` for `Evergreen` anchors, or `sort: "eu_reach"` for EU-targeted cohorts (EU-only reach; never treat as global). Pull `6-12` examples and cite each item's `signal` and `caveat_line`.

## Playbook 2: Brand Creative DNA Audit

**Goal**: Reverse-engineer a single brand's or competitor set's creative engine (`brand` or `brands[]` up to `20`).

1. **Aggregate**: Call `get_ad_analytics` filtered to `brand` (or run per-brand comparisons, optionally with `exclude_low_impression: true`).
2. **Audit 4 signals**:
   - **Media mix**: `video` vs `image` vs `carousel` share.
   - **Creative recycling**: `total_ads` vs `unique_creatives` (`dedup_rate` reveals localization, copy testing, or multi-ad reuse of the same asset).
   - **Test cadence vs retention**: Compare `launch_velocity` (`last_48h`, `last_7d`, `last_30d`) against `survival_buckets` (`lt_7d` churn vs `d30_59` / `d60_89` / `d90_plus` keepers) and `winner_lift_status`.
   - **Core tag profile**: Creative-deduplicated hooks, pain points, proof types, offers, and CTAs.
3. **Sample**: Pull `6-12` ads splitting `sort: "scaling"` / `sort: "active_days"` proven anchors against `sort: "recent"` newest tests. Contrast structured `signal` badges (`Scaling`, `Rising`, `Evergreen`, `Low Delivery`) and inspect video pacing (`scene_cuts_sec`, `hook_cut_count_5s`, `avg_shot_duration_sec`) via `get_ad_detail` on standout winners.

## Playbook 3: Contrarian / Blue-Ocean Gap Detection

**Goal**: Spot crowded consensus vs. under-tested, high-survival whitespace.

1. **Aggregate**: Call `get_ad_analytics` on the category/vertical (with `exclude_low_impression: true`) and confirm `winner_lift_status: "ready"`. Compare creative-deduplicated `all_pct` (market volume) against `winner_30d_pct` and smoothed `winner_lift`.
2. **Spot divergence**: Flag `crowded_traps` (`all_pct >= 0.15`, `winner_lift <= 0.85`, respecting `crowded_traps_withheld`) vs. `underused_blue_ocean` (`all_pct <= 0.12`, `winner_lift >= 1.5`, `winner_30d_count >= 2`), and missing audience/pain-point pairings.
3. **Sample & cross-pollinate**: Pull `6-12` outlier winners via `search_ads` (`exclude_low_impression: true`, `sort: "scaling"` or `"active_days"`), optionally calling `find_similar_ads` (`mode: "style"`) to borrow fresh visual grammar from adjacent categories. Frame outputs explicitly as testable hypotheses without claiming ROAS.

## Playbook 4: Ad-to-Landing-Page Funnel Alignment

**Goal**: Verify how winning ads bridge their hook, pacing, and offer onto destination pages.

1. **Aggregate**: Filter `get_ad_analytics` by `offer_type`, `cta_type`, or `message_angle` (with `exclude_low_impression: true`) to see which persuasion mechanics carry `winner_lift > 1.0`.
2. **Sample & inspect**: Pull `6-12` winners via `search_ads` (`sort: "scaling"` or `"active_days"`), then call `get_ad_detail` (`postplus ads show`) on each to inspect `signal` / `signals[]` (`Direct Offer`, `Fast Hook`, `Fast-Paced`), `headline`, `body`, `cta_text`, `scene_cuts_sec`, top-level `funnel_intent`, and `landing_pages[]` (`destination_kind`, `final_domain`, `title`, `headings[]`).
3. **Evaluate congruence**: Check whether `funnel_intent` (`direct_conversion` vs `brand_homepage`), landing-page headline, and offer continue the ad's `0-5s` promise or introduce funnel friction.

# Similarity Matching, Carousel Slots, Signals & Single-Ad Detail

Use this reference when running `find_similar_ads`, `get_ad_detail`, `postplus ads similar`, or `postplus ads show`.

## 1. Visual Similarity Modes (`find_similar_ads`)

`find_similar_ads` computes multimodal similarity (`$0` LLM cost) from an existing library creative. Supply `archive_id` (numeric string) and/or `asset_version_id` (UUID). Returned cards also include the top structured `signal` object when matched.

| Mode | Behavior | Best Used For |
| --- | --- | --- |
| `hybrid` (default) | Balances visual execution and product/category fit | Direct creative variations for the same offer or category |
| `style` | Matches cinematography, framing, pacing, and hook grammar across categories | Borrowing proven visual storytelling from adjacent categories (e.g. SaaS/beauty -> supplements) |
| `product` | Anchors tightly on product type, subject appearance, and commercial context | Auditing direct product competitors and adjacent SKUs |

## 2. Carousel Single-Slot Targeting

A carousel ad often mixes distinct creative roles across its cards (`hook_cover`, `problem_agitation`, `step_or_list_item`, `solution_product_reveal`, `proof_or_result`, `offer_cta_endcard`).

1. From `search_ads`, inspect `slot_count` and `matched_slot_order` to see which card matched the query.
2. Call `get_ad_detail` (`postplus ads show <archive_id>`) to read the ordered `slots[]` array (`id` / `asset_version_id`, `sort_order`, `media_kind`, `headline`, `body`, `preview_url`).
3. Pass both `archive_id` and that specific slot's `asset_version_id` to `find_similar_ads` to find creatives matching **that individual card** rather than averaging the whole carousel.

## 3. Single-Ad 145-Field Anatomy (`get_ad_detail`)

`get_ad_detail` combines creative classifications, delivery and pacing telemetry, multi-slot/variant media, transcript, and L1 landing-page data:

- **Delivery & copy**: `brand_names`, `delivery_status` (`active` | `inactive`), `active_days`, `country`, `publisher_platforms`, `is_low_impression`, `active_groups`, `asset_active_span_days`, `scaling_score`, `is_scaling_winner`, `eu_total_reach`, `eu_reach_per_day`, `funnel_intent` (`direct_conversion` | `unknown` | `brand_homepage`), `headline`, `body`, `cta_text`, `source_url`, `destination_url`.
- **Hook & opening (`0-5s`)**: `hook.mechanism`, `hook.visual_cue`, `hook.message_channels`, opening predicates (`opening_has_question`, `opening_has_product_closeup`), `matched_segment_start_sec`, and `hook_cut_count_5s`.
- **Persuasion & offer**: `pain_point_types`, `benefit_types`, `proof_types`, `offer_types`, `cta_types`, `message_angles`, `emotional_drivers`, `audience_types`, `market_target`.
- **Production, format & pacing**: `visual_elements`, `content_elements`, `camera_perspective`, `setting`, `lighting_quality`, `edit_traits`, `detected_languages`, `basic_transcript`, `emotion_radar`, and FFmpeg video pacing fields (`scene_cuts_sec`, `cut_count`, `hook_cut_count_5s`, `avg_shot_duration_sec`).
- **L1 Landing Pages (`landing_pages[]`)**: `source_url`, `final_url`, `final_domain`, `destination_kind`, `status`, `title`, `description`, `site_name`, and `headings[]`—paired with the top-level `funnel_intent` field on cards and `get_ad_detail` to verify whether the ad's hook and offer match the destination page promise.

## 4. Structured `signal` Object & Video Pacing Telemetry

Because agents cannot hover UI tooltips, Cloud MCP card responses (`search_ads`, `show_ad_explore`, `find_similar_ads`) attach the single highest-priority matched `signal` object (`{ tier, badge, label, fact_line, rule_line, caveat_line }`), and `get_ad_detail` returns both `signal` (top signal) and `signals[]` (all matched delivery, offer, hook, and pacing signals).

| Signal Badge | Tier | Surface & Priority | Trigger Rule | Required Honest Caveat |
| --- | --- | --- | --- | --- |
| `Scaling` | `scaling` | Card #1 + Detail | `active_groups >= 3`, `asset_active_span_days >= 14`, `is_low_impression !== true`, `funnel_intent !== "brand_homepage"` | Inferred from public delivery expansion; excludes private ad spend and ROAS |
| `Rising` | `ramping` | Card #2 + Detail | `active_groups >= 3`, `< 14` days span, `is_low_impression !== true`, `funnel_intent !== "brand_homepage"` | Early scaling momentum; watch whether delivery holds past day 14 |
| `EU Reach` (`EU <compact>`) | `eu_reach` | Card #3 + Detail | `eu_total_reach >= 1000`, `is_low_impression !== true` | Official EU DSA reach only; excludes US and non-EU regions (missing EU reach does not imply poor US delivery) |
| `Evergreen` | `evergreen` | Card #4 + Detail | `delivery_status === "active"`, `active_days >= 60`, `is_low_impression !== true` | Duration reflects sustained advertiser confidence rather than exact spend |
| `Low Delivery` | `low_impression` | Card #5 + Detail | `is_low_impression === true` (Meta minimal delivery tier, typically `< 100` impressions) | Applies to this specific ad only; other creatives from the brand may scale |
| `Direct Offer` | `funnel` | Detail `signals[]` | `funnel_intent === "direct_conversion"` (quiz, checkout, trial, pricing, signup, App/Play Store, or strong DR CTA) | Bot-protected landing pages remain unclassified (`unknown`) |
| `Fast Hook` | `hook_cuts` | Detail `signals[]` | `hook_cut_count_5s >= 3` physical scene cuts inside the first 5 seconds | Counts physical camera/scene changes only |
| `Fast-Paced` / `Medium Pace` / `Slow-Paced` | `pace` | Detail `signals[]` | From `avg_shot_duration_sec`: `Fast-Paced` `< 2.5s`, `Medium Pace` `2.5–5.0s`, `Slow-Paced` `> 5.0s` | Measures FFmpeg physical camera/scene cuts only, excluding overlay text flashes |

- **Video pacing fields**: `scene_cuts_sec` gives ordered hard-cut timestamps in seconds, `cut_count` gives total physical cuts, `hook_cut_count_5s` counts cuts in `<= 5s`, and `avg_shot_duration_sec` averages `duration_sec / (cut_count + 1)`.
- **Honest caveat discipline**: Always preserve the signal's `caveat_line` when summarizing results. Never claim ROAS, CPA, conversion rate, private ad spend, or retargeting vs. prospecting splits from delivery signals.

## 5. Archival & Availability Rules

- **Temporary preview links**: `preview_url` values expire in `2-4` hours. Download required assets locally via `stage_media_file` or `postplus media download` before referencing them in long-lived workflows.
- **Withdrawn vs. paused**: Ads removed via DMCA return `404 ad_not_found`; Meta ads paused by the advertiser remain accessible with `delivery_status: "inactive"`.

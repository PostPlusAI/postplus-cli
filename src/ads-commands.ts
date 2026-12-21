import { randomUUID } from 'node:crypto';
import { mkdir, rename, rm, writeFile } from 'node:fs/promises';
import { dirname, resolve } from 'node:path';

import { resolveFreshRemoteAuth } from './auth-session.js';
import { sendAuthedCloudRequest } from './authed-cloud-request.js';
import { readPostPlusCompatibilityError } from './client-compatibility.js';
import {
  PostPlusFailure,
  readCloudJsonResponse,
  responseFailure,
  withResponseMetadata,
} from './failure-contract.js';
import {
  HostedProductRequestError,
  readHostedProductError,
} from './hosted-command-runtime.js';
import { clearUpdateCheckCache } from './update-check.js';

const ADS_REQUEST_TIMEOUT_MS = 30_000;
const UUID_RE = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/iu;
const COUNTRY_RE = /^(?:[A-Z]{2}|ALL)$/u;
const DIGITS_RE = /^[0-9]+$/u;

const MEDIA_TYPES = new Set(['video', 'image']);
const PRODUCT_TYPES = new Set(['software', 'hardware', 'physical_goods']);
const DELIVERY_STATUSES = new Set(['active', 'inactive', 'unknown']);
const BENCHMARK_TIERS = new Set(['ai_native', 'adjacent_best_in_class']);
const VERTICAL_PACKS = new Set([
  'ai_saas',
  'supplements_fb',
  'beauty_dtc',
  'jewelry_dtc',
  'apparel_dtc',
  'hardware_edc_dtc',
  'consumer_apps',
  'home_improvement_dtc',
  'pet_dtc',
]);
const ASPECT_RATIOS = new Set(['vertical', 'horizontal', 'square']);
const SEARCH_SORTS = new Set([
  'relevance',
  'recommended',
  'recent',
  'active_days',
  'scaling',
  'eu_reach',
]);
const SIMILAR_MODES = new Set(['hybrid', 'style', 'product']);

const SINGLE_STRING_FILTERS = [
  ['brand', 'brand'],
  ['category', 'category'],
  ['subcategory', 'subcategory'],
  ['opening-predicate', 'opening_predicate'],
  ['content-element', 'content_element'],
  ['visual-format', 'visual_format'],
  ['hook-mechanism', 'hook_mechanism'],
  ['hook-visual-cue', 'hook_visual_cue'],
  ['pain-point', 'pain_point'],
  ['benefit', 'benefit'],
  ['proof-type', 'proof_type'],
  ['cta-type', 'cta_type'],
  ['offer-type', 'offer_type'],
  ['message-angle', 'message_angle'],
  ['market-target', 'market_target'],
  ['slide-role', 'slide_role'],
  ['platform', 'platform'],
  ['language', 'language'],
  ['people-count', 'people_count'],
] as const;

const ENUM_FILTERS: ReadonlyArray<readonly [string, string, ReadonlySet<string>]> = [
  ['media-type', 'media_type', MEDIA_TYPES],
  ['product-type', 'product_type', PRODUCT_TYPES],
  ['status', 'status', DELIVERY_STATUSES],
  ['benchmark-tier', 'benchmark_tier', BENCHMARK_TIERS],
  ['vertical-pack', 'vertical_pack', VERTICAL_PACKS],
  ['aspect-ratio', 'aspect_ratio', ASPECT_RATIOS],
];

const ADS_MAIN_HELP = `PostPlus CLI — ads commands
Search analyzed Meta ads, inspect full creative/landing-page details, find visually
similar ads, browse taxonomy filters, and run ad pattern analytics.

Usage:
  postplus ads search [options] [--json] [--output <result.json>]
  postplus ads similar (<archive-id> | --archive-id <id> | --asset-version-id <uuid>) [options] [--json] [--output <result.json>]
  postplus ads show <archive-id> [--version <uuid>] [--slot <uuid>] [--json] [--output <result.json>]
  postplus ads taxonomy [--domain <domain>] [--field <id>] [--json] [--output <result.json>]
  postplus ads stats [filter options] [--dimension <id>]... [--top <1..20>] [--no-winner-lift] [--json] [--output <result.json>]

Run \`postplus ads <subcommand> --help\` for subcommand flags.
Help is offline and does not inspect auth or contact PostPlus Cloud.
`;

const ADS_SEARCH_HELP = `PostPlus CLI — ads search
Search PostPlus Ad Library with hybrid visual, copy, and 145-field tag filters.

Usage:
  postplus ads search [--query <text>] [filters] [--sort relevance|recommended|recent|active_days|scaling|eu_reach]
    [--strict-only [true|false]] [--cursor <cursor>] [--limit <1..50>] [--session-id <id>]
    [--json] [--output <result.json>]

Filter options:
  --brand <id>               --brands <csv> (repeatable, max 20)
  --category <slug>          --subcategory <slug>
  --media-type video|image   --product-type software|hardware|physical_goods
  --status active|inactive|unknown
  --country <XX|ALL>         --min-active-days <0..3650>
  --benchmark-tier ai_native|adjacent_best_in_class
  --vertical-pack ai_saas|supplements_fb|beauty_dtc|jewelry_dtc|apparel_dtc|
                  hardware_edc_dtc|consumer_apps|home_improvement_dtc|pet_dtc
  --opening-predicate <id>   --content-element <id>    --visual-format <id>
  --hook-mechanism <id>      --hook-visual-cue <id>    --pain-point <id>
  --benefit <id>             --proof-type <id>         --cta-type <id>
  --offer-type <id>          --message-angle <id>      --market-target <id>
  --slide-role <id>          --classification <tag> (repeatable, max 12)
  --tag <tag> (repeatable, max 50)
  --platform <id>            --language <id>           --people-count <id>
  --duration-ms-min <0..3600000>   --duration-ms-max <1..3600000>
  --aspect-ratio vertical|horizontal|square
  --exclude-low-impression [true|false]
                             Exclude Meta low-delivery ads (< 100 impressions; alias: --hide-low-impression)
  --exclude-brand <id>       --exclude-category <id>   --exclude-tag <tag>
  --exclude-media-type video|image  --exclude-product-type software|hardware|physical_goods
  --exclude-country <XX|ALL>
  --relax-must <tag> (repeatable, max 40)

Sort options:
  --sort relevance           Best match for --query (default hybrid ranking).
  --sort recommended         Browse discovery score blending scaling momentum, active
                             longevity, and freshness. When --query is non-empty,
                             recommended is equivalent to relevance.
  --sort recent|active_days  Newest first, or longest running first.
  --sort scaling             Multi-group scaling momentum (active groups + span + funnel).
  --sort eu_reach            Highest verified EU Digital Services Act audience reach first.

At least one of --query, a filter flag, or --cursor is required.
`;

const ADS_SIMILAR_HELP = `PostPlus CLI — ads similar
Find visually or product-similar ads from an indexed archive ad or carousel slot.

Usage:
  postplus ads similar [<archive-id>] [--archive-id <id>] [--asset-version-id <uuid>]
    [--mode hybrid|style|product] [--cursor <cursor>] [--limit <1..50>]
    [--json] [--output <result.json>]

At least one of <archive-id> / --archive-id or --asset-version-id is required.
`;

const ADS_SHOW_HELP = `PostPlus CLI — ads show
Inspect full creative tags, carousel slots, variants, and L1 landing-page context.

Usage:
  postplus ads show <archive-id> [--version <uuid>] [--slot <uuid>] [--json] [--output <result.json>]
`;

const ADS_TAXONOMY_HELP = `PostPlus CLI — ads taxonomy
Fetch available 145-field taxonomy domains, filter fields, and allowed option IDs.

Usage:
  postplus ads taxonomy [--domain <domain>] [--field <id>] [--json] [--output <result.json>]
`;

const ADS_STATS_HELP = `PostPlus CLI — ads stats
Aggregate ad counts, media mix, survival buckets, launch velocity, and tag winner lift.

Usage:
  postplus ads stats [filter options] [--dimension <id>]... [--top <1..20>]
    [--include-winner-lift [true|false] | --no-winner-lift]
    [--json] [--output <result.json>]

Accepts the same filter flags as \`ads search\` (without --query).
`;

export type AdsSearchFilters = Record<string, unknown>;

export type AdsSearchSort =
  | 'relevance'
  | 'recommended'
  | 'recent'
  | 'active_days'
  | 'scaling'
  | 'eu_reach';

export type ParsedAdsSearchCommand = {
  subcommand: 'search';
  body: {
    query?: string;
    filters?: AdsSearchFilters;
    relaxed_must_keys?: string[];
    sort?: AdsSearchSort;
    strict_only: boolean;
    source: 'mcp_agent_search';
    cursor?: string;
    limit: number;
    session_id: string;
  };
  json: boolean;
  output: string | null;
};

export type ParsedAdsSimilarCommand = {
  subcommand: 'similar';
  path: string;
  json: boolean;
  output: string | null;
};

export type ParsedAdsShowCommand = {
  subcommand: 'show';
  path: string;
  json: boolean;
  output: string | null;
};

export type ParsedAdsTaxonomyCommand = {
  subcommand: 'taxonomy';
  path: string;
  domain: string | null;
  field: string | null;
  json: boolean;
  output: string | null;
};

export type ParsedAdsStatsCommand = {
  subcommand: 'stats';
  body: {
    filters?: AdsSearchFilters;
    dimensions?: string[];
    top_n?: number;
    include_winner_lift: boolean;
  };
  json: boolean;
  output: string | null;
};

export type ParsedAdsCommand =
  | ParsedAdsSearchCommand
  | ParsedAdsSimilarCommand
  | ParsedAdsShowCommand
  | ParsedAdsTaxonomyCommand
  | ParsedAdsStatsCommand;

function isHelp(value: string | undefined): boolean {
  return value === 'help' || value === '--help' || value === '-h';
}

function isHelpFlag(value: string | undefined): boolean {
  return value === '--help' || value === '-h';
}

function helpForSubcommand(subcommand: string | undefined): string {
  switch (subcommand) {
    case 'search':
      return ADS_SEARCH_HELP;
    case 'similar':
      return ADS_SIMILAR_HELP;
    case 'show':
      return ADS_SHOW_HELP;
    case 'taxonomy':
      return ADS_TAXONOMY_HELP;
    case 'stats':
      return ADS_STATS_HELP;
    default:
      return ADS_MAIN_HELP;
  }
}

function requireFlagValue(args: string[], index: number, flag: string): string {
  const value = args[index + 1];
  if (!value || !value.trim() || value.startsWith('--')) {
    throw new Error(`Missing value for ${flag}.`);
  }
  return value.trim();
}

function parseBoundedInt(
  raw: string,
  flag: string,
  min: number,
  max: number,
): number {
  if (!/^\d+$/u.test(raw)) {
    throw new Error(`${flag} must be an integer from ${min} to ${max}.`);
  }
  const value = Number(raw);
  if (!Number.isSafeInteger(value) || value < min || value > max) {
    throw new Error(`${flag} must be an integer from ${min} to ${max}.`);
  }
  return value;
}

function parseOptionalBoolean(args: string[], index: number): { value: boolean; consumedNext: boolean } {
  const next = args[index + 1];
  if (next === 'true' || next === 'false') {
    return { value: next === 'true', consumedNext: true };
  }
  return { value: true, consumedNext: false };
}

function pushLimited(target: string[], values: string[], max: number, flag: string): void {
  for (const item of values) {
    const trimmed = item.trim();
    if (!trimmed) continue;
    if (!target.includes(trimmed)) {
      target.push(trimmed);
    }
  }
  if (target.length > max) {
    throw new Error(`${flag} accepts at most ${max} distinct values.`);
  }
}

function assertShortString(value: string, flag: string, max: number): string {
  if (value.length > max) {
    throw new Error(`${flag} must be at most ${max} characters.`);
  }
  return value;
}

function parseFilterFlag(
  flag: string,
  args: string[],
  index: number,
  filters: AdsSearchFilters,
  seenSingle: Set<string>,
  subcommand: 'search' | 'stats',
): { handled: boolean; nextIndex: number } {
  const key = flag.slice(2);

  for (const [cliKey, schemaKey] of SINGLE_STRING_FILTERS) {
    if (key === cliKey) {
      if (seenSingle.has(flag)) throw new Error(`Duplicate option for ads ${subcommand}: ${flag}.`);
      seenSingle.add(flag);
      const value = assertShortString(requireFlagValue(args, index, flag), flag, 120);
      filters[schemaKey] = value;
      return { handled: true, nextIndex: index + 1 };
    }
  }

  for (const [cliKey, schemaKey, allowed] of ENUM_FILTERS) {
    if (key === cliKey) {
      if (seenSingle.has(flag)) throw new Error(`Duplicate option for ads ${subcommand}: ${flag}.`);
      seenSingle.add(flag);
      const value = requireFlagValue(args, index, flag);
      if (!allowed.has(value)) {
        throw new Error(`${flag} must be one of: ${[...allowed].join(', ')}.`);
      }
      filters[schemaKey] = value;
      return { handled: true, nextIndex: index + 1 };
    }
  }

  if (key === 'country') {
    if (seenSingle.has(flag)) throw new Error(`Duplicate option for ads ${subcommand}: ${flag}.`);
    seenSingle.add(flag);
    const value = requireFlagValue(args, index, flag);
    if (!COUNTRY_RE.test(value)) {
      throw new Error('--country must be an uppercase 2-letter ISO code or ALL.');
    }
    filters.country = value;
    return { handled: true, nextIndex: index + 1 };
  }

  if (key === 'min-active-days') {
    if (seenSingle.has(flag)) throw new Error(`Duplicate option for ads ${subcommand}: ${flag}.`);
    seenSingle.add(flag);
    filters.min_active_days = parseBoundedInt(requireFlagValue(args, index, flag), flag, 0, 3650);
    return { handled: true, nextIndex: index + 1 };
  }

  if (key === 'duration-ms-min') {
    if (seenSingle.has(flag)) throw new Error(`Duplicate option for ads ${subcommand}: ${flag}.`);
    seenSingle.add(flag);
    filters.duration_ms_min = parseBoundedInt(requireFlagValue(args, index, flag), flag, 0, 3_600_000);
    return { handled: true, nextIndex: index + 1 };
  }

  if (key === 'duration-ms-max') {
    if (seenSingle.has(flag)) throw new Error(`Duplicate option for ads ${subcommand}: ${flag}.`);
    seenSingle.add(flag);
    filters.duration_ms_max = parseBoundedInt(requireFlagValue(args, index, flag), flag, 1, 3_600_000);
    return { handled: true, nextIndex: index + 1 };
  }

  if (key === 'exclude-low-impression' || key === 'hide-low-impression') {
    if (seenSingle.has('--exclude-low-impression')) {
      throw new Error(`Duplicate option for ads ${subcommand}: ${flag}.`);
    }
    seenSingle.add('--exclude-low-impression');
    const parsed = parseOptionalBoolean(args, index);
    filters.exclude_low_impression = parsed.value;
    return { handled: true, nextIndex: parsed.consumedNext ? index + 1 : index };
  }

  if (key === 'brands') {
    const raw = requireFlagValue(args, index, flag);
    const items = raw.split(',').map((s) => assertShortString(s.trim(), flag, 120)).filter(Boolean);
    if (!items.length) throw new Error(`Missing value for ${flag}.`);
    const list = (filters.brands as string[] | undefined) ?? [];
    pushLimited(list, items, 20, flag);
    filters.brands = list;
    return { handled: true, nextIndex: index + 1 };
  }

  if (key === 'classification') {
    const value = assertShortString(requireFlagValue(args, index, flag), flag, 165);
    const list = (filters.classifications as string[] | undefined) ?? [];
    pushLimited(list, [value], 12, flag);
    filters.classifications = list;
    return { handled: true, nextIndex: index + 1 };
  }

  if (key === 'tag') {
    const value = assertShortString(requireFlagValue(args, index, flag), flag, 165);
    const list = (filters.tags as string[] | undefined) ?? [];
    pushLimited(list, [value], 50, flag);
    filters.tags = list;
    return { handled: true, nextIndex: index + 1 };
  }

  const excludeMap: Readonly<Record<string, { field: string; max: number; maxLen: number; validate?: (v: string) => void }>> = {
    'exclude-brand': { field: 'brands', max: 20, maxLen: 120 },
    'exclude-category': { field: 'categories', max: 20, maxLen: 120 },
    'exclude-tag': { field: 'tags', max: 50, maxLen: 165 },
    'exclude-media-type': {
      field: 'media_types',
      max: 2,
      maxLen: 20,
      validate: (v) => {
        if (!MEDIA_TYPES.has(v)) throw new Error('--exclude-media-type must be video or image.');
      },
    },
    'exclude-product-type': {
      field: 'product_types',
      max: 3,
      maxLen: 30,
      validate: (v) => {
        if (!PRODUCT_TYPES.has(v)) throw new Error('--exclude-product-type must be software, hardware, or physical_goods.');
      },
    },
    'exclude-country': {
      field: 'countries',
      max: 50,
      maxLen: 10,
      validate: (v) => {
        if (!COUNTRY_RE.test(v)) throw new Error('--exclude-country must be an uppercase 2-letter ISO code or ALL.');
      },
    },
  };

  const excludeSpec = excludeMap[key];
  if (excludeSpec) {
    const value = assertShortString(requireFlagValue(args, index, flag), flag, excludeSpec.maxLen);
    excludeSpec.validate?.(value);
    const exclude = (filters.exclude as Record<string, string[]> | undefined) ?? {};
    const list = exclude[excludeSpec.field] ?? [];
    pushLimited(list, [value], excludeSpec.max, flag);
    exclude[excludeSpec.field] = list;
    filters.exclude = exclude;
    return { handled: true, nextIndex: index + 1 };
  }

  return { handled: false, nextIndex: index };
}

function finalizeDurationRange(filters: AdsSearchFilters): void {
  const min = filters.duration_ms_min;
  const max = filters.duration_ms_max;
  if (typeof min === 'number' && typeof max === 'number' && min > max) {
    throw new Error('--duration-ms-min must be less than or equal to --duration-ms-max.');
  }
}

export function parseAdsCommand(args: string[]): ParsedAdsCommand {
  const [subcommand, ...rest] = args;
  if (!['search', 'similar', 'show', 'taxonomy', 'stats'].includes(subcommand ?? '')) {
    throw new Error(`Unknown command: ads ${subcommand ?? ''}`.trim());
  }

  if (subcommand === 'search') {
    const filters: AdsSearchFilters = {};
    const relaxedMust: string[] = [];
    const seenSingle = new Set<string>();
    let query: string | undefined;
    let sort: AdsSearchSort | undefined;
    let strictOnly = true;
    let cursor: string | undefined;
    let limit = 12;
    let sessionId: string | undefined;
    let json = false;
    let output: string | null = null;

    for (let i = 0; i < rest.length; i += 1) {
      const arg = rest[i]!;
      if (!arg.startsWith('--')) {
        throw new Error(`Unexpected positional argument: ${arg}`);
      }
      if (arg === '--json') {
        if (seenSingle.has(arg)) throw new Error('Duplicate option for ads search: --json.');
        seenSingle.add(arg);
        json = true;
        continue;
      }
      if (arg === '--output') {
        if (seenSingle.has(arg)) throw new Error('Duplicate option for ads search: --output.');
        seenSingle.add(arg);
        output = requireFlagValue(rest, i, arg);
        i += 1;
        continue;
      }
      if (arg === '--query') {
        if (seenSingle.has(arg)) throw new Error('Duplicate option for ads search: --query.');
        seenSingle.add(arg);
        query = assertShortString(requireFlagValue(rest, i, arg), arg, 500);
        i += 1;
        continue;
      }
      if (arg === '--sort') {
        if (seenSingle.has(arg)) throw new Error('Duplicate option for ads search: --sort.');
        seenSingle.add(arg);
        const value = requireFlagValue(rest, i, arg);
        if (!SEARCH_SORTS.has(value)) {
          throw new Error('--sort must be one of: relevance, recommended, recent, active_days, scaling, eu_reach.');
        }
        sort = value as AdsSearchSort;
        i += 1;
        continue;
      }
      if (arg === '--strict-only') {
        if (seenSingle.has(arg)) throw new Error('Duplicate option for ads search: --strict-only.');
        seenSingle.add(arg);
        const parsed = parseOptionalBoolean(rest, i);
        strictOnly = parsed.value;
        if (parsed.consumedNext) i += 1;
        continue;
      }
      if (arg === '--cursor') {
        if (seenSingle.has(arg)) throw new Error('Duplicate option for ads search: --cursor.');
        seenSingle.add(arg);
        cursor = assertShortString(requireFlagValue(rest, i, arg), arg, 512);
        i += 1;
        continue;
      }
      if (arg === '--limit') {
        if (seenSingle.has(arg)) throw new Error('Duplicate option for ads search: --limit.');
        seenSingle.add(arg);
        limit = parseBoundedInt(requireFlagValue(rest, i, arg), arg, 1, 50);
        i += 1;
        continue;
      }
      if (arg === '--session-id') {
        if (seenSingle.has(arg)) throw new Error('Duplicate option for ads search: --session-id.');
        seenSingle.add(arg);
        sessionId = assertShortString(requireFlagValue(rest, i, arg), arg, 128);
        i += 1;
        continue;
      }
      if (arg === '--relax-must') {
        const value = assertShortString(requireFlagValue(rest, i, arg), arg, 165);
        pushLimited(relaxedMust, [value], 40, arg);
        i += 1;
        continue;
      }

      const filterResult = parseFilterFlag(arg, rest, i, filters, seenSingle, 'search');
      if (filterResult.handled) {
        i = filterResult.nextIndex;
        continue;
      }

      throw new Error(`Unknown option for ads search: ${arg}`);
    }

    finalizeDurationRange(filters);
    const hasFilters = Object.keys(filters).length > 0;
    if (!query && !hasFilters && !cursor) {
      throw new Error('postplus ads search requires at least one of --query, a filter flag, or --cursor.');
    }

    return {
      subcommand: 'search',
      body: {
        ...(query !== undefined ? { query } : {}),
        ...(hasFilters ? { filters } : {}),
        ...(relaxedMust.length ? { relaxed_must_keys: relaxedMust } : {}),
        ...(sort !== undefined ? { sort } : {}),
        strict_only: strictOnly,
        source: 'mcp_agent_search',
        ...(cursor !== undefined ? { cursor } : {}),
        limit,
        session_id: sessionId ?? `cli_${randomUUID()}`,
      },
      json,
      output,
    };
  }

  if (subcommand === 'similar') {
    const seenSingle = new Set<string>();
    let archiveId: string | undefined;
    let assetVersionId: string | undefined;
    let mode: 'hybrid' | 'style' | 'product' = 'hybrid';
    let cursor: string | undefined;
    let limit = 12;
    let json = false;
    let output: string | null = null;

    for (let i = 0; i < rest.length; i += 1) {
      const arg = rest[i]!;
      if (!arg.startsWith('--')) {
        if (archiveId !== undefined) {
          throw new Error(`Unexpected positional argument: ${arg}`);
        }
        if (!DIGITS_RE.test(arg)) {
          throw new Error('--archive-id must contain only digits.');
        }
        archiveId = arg;
        continue;
      }
      if (arg === '--json') {
        if (seenSingle.has(arg)) throw new Error('Duplicate option for ads similar: --json.');
        seenSingle.add(arg);
        json = true;
        continue;
      }
      if (arg === '--output') {
        if (seenSingle.has(arg)) throw new Error('Duplicate option for ads similar: --output.');
        seenSingle.add(arg);
        output = requireFlagValue(rest, i, arg);
        i += 1;
        continue;
      }
      if (arg === '--archive-id') {
        if (seenSingle.has(arg) || archiveId !== undefined) {
          throw new Error('Duplicate archive ID for ads similar.');
        }
        seenSingle.add(arg);
        const value = requireFlagValue(rest, i, arg);
        if (!DIGITS_RE.test(value)) {
          throw new Error('--archive-id must contain only digits.');
        }
        archiveId = value;
        i += 1;
        continue;
      }
      if (arg === '--asset-version-id') {
        if (seenSingle.has(arg)) throw new Error('Duplicate option for ads similar: --asset-version-id.');
        seenSingle.add(arg);
        const value = requireFlagValue(rest, i, arg);
        if (!UUID_RE.test(value)) {
          throw new Error('--asset-version-id must be a valid UUID.');
        }
        assetVersionId = value;
        i += 1;
        continue;
      }
      if (arg === '--mode') {
        if (seenSingle.has(arg)) throw new Error('Duplicate option for ads similar: --mode.');
        seenSingle.add(arg);
        const value = requireFlagValue(rest, i, arg);
        if (!SIMILAR_MODES.has(value)) {
          throw new Error('--mode must be one of: hybrid, style, product.');
        }
        mode = value as 'hybrid' | 'style' | 'product';
        i += 1;
        continue;
      }
      if (arg === '--cursor') {
        if (seenSingle.has(arg)) throw new Error('Duplicate option for ads similar: --cursor.');
        seenSingle.add(arg);
        cursor = assertShortString(requireFlagValue(rest, i, arg), arg, 512);
        i += 1;
        continue;
      }
      if (arg === '--limit') {
        if (seenSingle.has(arg)) throw new Error('Duplicate option for ads similar: --limit.');
        seenSingle.add(arg);
        limit = parseBoundedInt(requireFlagValue(rest, i, arg), arg, 1, 50);
        i += 1;
        continue;
      }
      throw new Error(`Unknown option for ads similar: ${arg}`);
    }

    if (!archiveId && !assetVersionId) {
      throw new Error('postplus ads similar requires an <archive-id> or --asset-version-id <uuid>.');
    }

    const params = new URLSearchParams();
    if (archiveId) params.set('archive_id', archiveId);
    if (assetVersionId) params.set('asset_version_id', assetVersionId);
    params.set('mode', mode);
    params.set('limit', String(limit));
    if (cursor) params.set('cursor', cursor);

    return {
      subcommand: 'similar',
      path: `/api/similar?${params.toString()}`,
      json,
      output,
    };
  }

  if (subcommand === 'show') {
    const seenSingle = new Set<string>();
    let archiveId: string | undefined;
    let versionId: string | undefined;
    let slotId: string | undefined;
    let json = false;
    let output: string | null = null;

    for (let i = 0; i < rest.length; i += 1) {
      const arg = rest[i]!;
      if (!arg.startsWith('--')) {
        if (archiveId !== undefined) {
          throw new Error(`Unexpected positional argument: ${arg}`);
        }
        if (!DIGITS_RE.test(arg)) {
          throw new Error('ads show <archive-id> must contain only digits.');
        }
        archiveId = arg;
        continue;
      }
      if (arg === '--json') {
        if (seenSingle.has(arg)) throw new Error('Duplicate option for ads show: --json.');
        seenSingle.add(arg);
        json = true;
        continue;
      }
      if (arg === '--output') {
        if (seenSingle.has(arg)) throw new Error('Duplicate option for ads show: --output.');
        seenSingle.add(arg);
        output = requireFlagValue(rest, i, arg);
        i += 1;
        continue;
      }
      if (arg === '--archive-id') {
        if (seenSingle.has(arg) || archiveId !== undefined) {
          throw new Error('Duplicate archive ID for ads show.');
        }
        seenSingle.add(arg);
        const value = requireFlagValue(rest, i, arg);
        if (!DIGITS_RE.test(value)) {
          throw new Error('--archive-id must contain only digits.');
        }
        archiveId = value;
        i += 1;
        continue;
      }
      if (arg === '--version') {
        if (seenSingle.has(arg)) throw new Error('Duplicate option for ads show: --version.');
        seenSingle.add(arg);
        const value = requireFlagValue(rest, i, arg);
        if (!UUID_RE.test(value)) {
          throw new Error('--version must be a valid UUID.');
        }
        versionId = value;
        i += 1;
        continue;
      }
      if (arg === '--slot') {
        if (seenSingle.has(arg)) throw new Error('Duplicate option for ads show: --slot.');
        seenSingle.add(arg);
        const value = requireFlagValue(rest, i, arg);
        if (!UUID_RE.test(value)) {
          throw new Error('--slot must be a valid UUID.');
        }
        slotId = value;
        i += 1;
        continue;
      }
      throw new Error(`Unknown option for ads show: ${arg}`);
    }

    if (!archiveId) {
      throw new Error('postplus ads show requires an <archive-id>.');
    }

    const params = new URLSearchParams();
    if (versionId) params.set('version_id', versionId);
    if (slotId) params.set('media_id', slotId);
    const query = params.toString();

    return {
      subcommand: 'show',
      path: `/api/ad-library/ads/${encodeURIComponent(archiveId)}${query ? `?${query}` : ''}`,
      json,
      output,
    };
  }

  if (subcommand === 'taxonomy') {
    const seenSingle = new Set<string>();
    let domain: string | null = null;
    let field: string | null = null;
    let json = false;
    let output: string | null = null;

    for (let i = 0; i < rest.length; i += 1) {
      const arg = rest[i]!;
      if (!arg.startsWith('--')) {
        throw new Error(`Unexpected positional argument: ${arg}`);
      }
      if (arg === '--json') {
        if (seenSingle.has(arg)) throw new Error('Duplicate option for ads taxonomy: --json.');
        seenSingle.add(arg);
        json = true;
        continue;
      }
      if (arg === '--output') {
        if (seenSingle.has(arg)) throw new Error('Duplicate option for ads taxonomy: --output.');
        seenSingle.add(arg);
        output = requireFlagValue(rest, i, arg);
        i += 1;
        continue;
      }
      if (arg === '--domain') {
        if (seenSingle.has(arg)) throw new Error('Duplicate option for ads taxonomy: --domain.');
        seenSingle.add(arg);
        domain = assertShortString(requireFlagValue(rest, i, arg), arg, 120);
        i += 1;
        continue;
      }
      if (arg === '--field') {
        if (seenSingle.has(arg)) throw new Error('Duplicate option for ads taxonomy: --field.');
        seenSingle.add(arg);
        field = assertShortString(requireFlagValue(rest, i, arg), arg, 120);
        i += 1;
        continue;
      }
      throw new Error(`Unknown option for ads taxonomy: ${arg}`);
    }

    return {
      subcommand: 'taxonomy',
      path: '/api/ad-library/taxonomy',
      domain,
      field,
      json,
      output,
    };
  }

  // subcommand === 'stats'
  const filters: AdsSearchFilters = {};
  const dimensions: string[] = [];
  const seenSingle = new Set<string>();
  let topN: number | undefined;
  let includeWinnerLift = true;
  let json = false;
  let output: string | null = null;

  for (let i = 0; i < rest.length; i += 1) {
    const arg = rest[i]!;
    if (!arg.startsWith('--')) {
      throw new Error(`Unexpected positional argument: ${arg}`);
    }
    if (arg === '--json') {
      if (seenSingle.has(arg)) throw new Error('Duplicate option for ads stats: --json.');
      seenSingle.add(arg);
      json = true;
      continue;
    }
    if (arg === '--output') {
      if (seenSingle.has(arg)) throw new Error('Duplicate option for ads stats: --output.');
      seenSingle.add(arg);
      output = requireFlagValue(rest, i, arg);
      i += 1;
      continue;
    }
    if (arg === '--dimension') {
      const value = assertShortString(requireFlagValue(rest, i, arg), arg, 120);
      pushLimited(dimensions, [value], 20, arg);
      i += 1;
      continue;
    }
    if (arg === '--top') {
      if (seenSingle.has(arg)) throw new Error('Duplicate option for ads stats: --top.');
      seenSingle.add(arg);
      topN = parseBoundedInt(requireFlagValue(rest, i, arg), arg, 1, 20);
      i += 1;
      continue;
    }
    if (arg === '--no-winner-lift') {
      if (seenSingle.has('--include-winner-lift') || seenSingle.has(arg)) {
        throw new Error('Duplicate winner-lift option for ads stats.');
      }
      seenSingle.add(arg);
      includeWinnerLift = false;
      continue;
    }
    if (arg === '--include-winner-lift') {
      if (seenSingle.has('--no-winner-lift') || seenSingle.has(arg)) {
        throw new Error('Duplicate winner-lift option for ads stats.');
      }
      seenSingle.add(arg);
      const parsed = parseOptionalBoolean(rest, i);
      includeWinnerLift = parsed.value;
      if (parsed.consumedNext) i += 1;
      continue;
    }

    const filterResult = parseFilterFlag(arg, rest, i, filters, seenSingle, 'stats');
    if (filterResult.handled) {
      i = filterResult.nextIndex;
      continue;
    }

    throw new Error(`Unknown option for ads stats: ${arg}`);
  }

  finalizeDurationRange(filters);
  const hasFilters = Object.keys(filters).length > 0;

  return {
    subcommand: 'stats',
    body: {
      ...(hasFilters ? { filters } : {}),
      ...(dimensions.length ? { dimensions } : {}),
      ...(topN !== undefined ? { top_n: topN } : {}),
      include_winner_lift: includeWinnerLift,
    },
    json,
    output,
  };
}

function applyTaxonomyClientFilter(
  payload: unknown,
  domain: string | null,
  field: string | null,
): unknown {
  if ((!domain && !field) || !payload || typeof payload !== 'object' || Array.isArray(payload)) {
    return payload;
  }
  const record = payload as Record<string, unknown>;
  if (!Array.isArray(record.fields)) {
    return payload;
  }
  const filtered = record.fields.filter((entry) => {
    if (!entry || typeof entry !== 'object' || Array.isArray(entry)) return false;
    const item = entry as Record<string, unknown>;
    if (domain && item.domain !== domain) return false;
    if (field && item.id !== field && item.key !== field && item.field !== field) return false;
    return true;
  });
  return { ...record, fields: filtered };
}

const EU_REACH_BADGE_MIN = 1000;
const RAMPING_MIN_ACTIVE_GROUPS = 3;
const RAMPING_MAX_SPAN_DAYS = 14;
const EVERGREEN_BADGE_MIN_DAYS = 60;
const FAST_HOOK_MIN_CUTS_5S = 3;
const SCENE_CUT_BAR_WIDTH = 24;

type ResolvedCliSignal = {
  tier: string;
  badge: string;
  noteKey: string;
  noteLabel: string;
  noteText: string;
  factLine?: string;
};

type CliSceneCutStats = {
  hasArray: boolean;
  sceneCutsSec: number[];
  cutCount: number | null;
  hookCutCount5s: number | null;
  avgShotDurationSec: number | null;
  paceTier: 'fast' | 'medium' | 'slow' | null;
  durationSec: number | null;
};

function readTrimmedString(value: unknown): string | null {
  return typeof value === 'string' && value.trim() ? value.trim() : null;
}

function readPositiveNumber(value: unknown): number | null {
  return typeof value === 'number' && Number.isFinite(value) && value > 0 ? value : null;
}

function readNonNegativeNumber(value: unknown): number | null {
  return typeof value === 'number' && Number.isFinite(value) && value >= 0 ? value : null;
}

function formatCompactReach(value: number): string {
  const safe = Math.max(0, value);
  if (safe >= 1_000_000) {
    const num = safe >= 10_000_000 ? (safe / 1_000_000).toFixed(0) : (safe / 1_000_000).toFixed(1);
    return `${num.replace(/\.0$/u, '')}M`;
  }
  if (safe >= 1_000) {
    const num = safe >= 10_000 ? (safe / 1_000).toFixed(0) : (safe / 1_000).toFixed(1);
    return `${num.replace(/\.0$/u, '')}K`;
  }
  return String(Math.round(safe));
}

function canonicalNoteForTier(tier: string): { label: string; text: string } | null {
  switch (tier) {
    case 'scaling':
      return {
        label: 'Scaling',
        text: '3+ active ad groups over 14+ days, excluding low delivery and brand homepages (inferred from public delivery expansion; excludes private ad spend/ROAS).',
      };
    case 'ramping':
      return {
        label: 'Rising',
        text: 'Under 14 days old with 3+ concurrent active ad groups and normal delivery (early momentum; watch whether delivery holds past day 14).',
      };
    case 'eu_reach':
      return {
        label: 'EU Reach',
        text: 'Official Meta EU Digital Services Act transparency reach (covers EU audience only; excludes US/non-EU regions).',
      };
    case 'evergreen':
      return {
        label: 'Evergreen',
        text: 'Continuously active 60+ days without low-delivery flag (reflects sustained advertiser confidence rather than exact spend).',
      };
    case 'low_impression':
      return {
        label: 'Low Delivery',
        text: 'Meta flags minimal delivery (< 100 impressions) for this specific ad; use --exclude-low-impression to filter these out.',
      };
    case 'funnel':
      return {
        label: 'Direct Offer',
        text: 'Destination path or call-to-action routes directly to a quiz, checkout, trial, or store page.',
      };
    case 'hook_cuts':
      return {
        label: 'Fast Hook',
        text: '3+ physical camera/scene cuts detected inside the opening 5 seconds.',
      };
    case 'pace':
      return {
        label: 'Edit Pace',
        text: 'Fast-Paced < 2.5s/shot · Medium 2.5-5.0s · Slow-Paced > 5.0s across physical scene cuts.',
      };
    default:
      return null;
  }
}

function formatCompactMetricsBadge(
  baseLabel: string,
  tier: string,
  item: Record<string, unknown>,
): string {
  const spanDays =
    readPositiveNumber(item.asset_active_span_days) ?? readPositiveNumber(item.active_days);
  const activeDays = readPositiveNumber(item.active_days);
  const activeGroups = readPositiveNumber(item.active_groups);

  if (tier === 'scaling' || tier === 'ramping') {
    const metrics = [
      spanDays !== null ? `${Math.round(spanDays)}d` : null,
      activeGroups !== null ? `${Math.round(activeGroups)}v` : null,
    ].filter((part): part is string => part !== null);
    return metrics.length > 0 ? `[${baseLabel} ${metrics.join('·')}]` : `[${baseLabel}]`;
  }
  if (tier === 'eu_reach') {
    if (activeDays !== null && !/\b\d+d\b/u.test(baseLabel)) {
      return `[${baseLabel} ${Math.round(activeDays)}d]`;
    }
    return `[${baseLabel}]`;
  }
  if (tier === 'evergreen') {
    if (activeDays !== null && !/\b\d+d\b/u.test(baseLabel)) {
      return `[${baseLabel} ${Math.round(activeDays)}d]`;
    }
    return `[${baseLabel}]`;
  }
  return `[${baseLabel}]`;
}

function parseStructuredSignal(
  rawSignal: unknown,
  item: Record<string, unknown>,
  compact: boolean,
): ResolvedCliSignal | null {
  if (!rawSignal || typeof rawSignal !== 'object' || Array.isArray(rawSignal)) {
    return null;
  }
  const sig = rawSignal as Record<string, unknown>;
  const tier = readTrimmedString(sig.tier) ?? '';
  const rawBadge =
    readTrimmedString(sig.badge) ??
    readTrimmedString(sig.badgeText) ??
    readTrimmedString(sig.label) ??
    null;
  if (!rawBadge && !tier) return null;

  const inferredTier =
    tier ||
    (rawBadge === 'Scaling'
      ? 'scaling'
      : rawBadge === 'Rising'
        ? 'ramping'
        : rawBadge?.startsWith('EU ')
          ? 'eu_reach'
          : rawBadge === 'Evergreen'
            ? 'evergreen'
            : rawBadge === 'Low Delivery'
              ? 'low_impression'
              : rawBadge?.toLowerCase() ?? 'signal');

  const displayBase = rawBadge ?? canonicalNoteForTier(inferredTier)?.label ?? inferredTier;
  const badge = compact
    ? formatCompactMetricsBadge(displayBase, inferredTier, item)
    : `[${readTrimmedString(sig.label) ?? displayBase}]`;

  const ruleLine = readTrimmedString(sig.rule_line) ?? readTrimmedString(sig.ruleLine);
  const caveatLine = readTrimmedString(sig.caveat_line) ?? readTrimmedString(sig.caveatLine);
  const factLine = readTrimmedString(sig.fact_line) ?? readTrimmedString(sig.factLine) ?? undefined;
  const canonical = canonicalNoteForTier(inferredTier);
  const noteLabel =
    inferredTier === 'eu_reach'
      ? 'EU Reach'
      : inferredTier === 'pace'
        ? 'Edit Pace'
        : (canonical?.label ?? displayBase);
  const noteText = ruleLine
    ? `${ruleLine}${caveatLine ? ` (${caveatLine})` : ''}`
    : canonical?.text ??
      (factLine ? `${factLine}${caveatLine ? ` (${caveatLine})` : ''}` : caveatLine ?? displayBase);

  return {
    tier: inferredTier,
    badge,
    noteKey: inferredTier || noteLabel.toLowerCase(),
    noteLabel,
    noteText,
    ...(factLine ? { factLine } : {}),
  };
}

function deriveRawTopSignal(item: Record<string, unknown>): ResolvedCliSignal | null {
  const isLowImpression = item.is_low_impression === true;
  const funnelIntent = readTrimmedString(item.funnel_intent);
  const activeGroups = readPositiveNumber(item.active_groups);
  const activeDays = readPositiveNumber(item.active_days);
  const spanDays = readPositiveNumber(item.asset_active_span_days) ?? activeDays;

  if (item.is_scaling_winner === true && !isLowImpression) {
    const canonical = canonicalNoteForTier('scaling')!;
    return {
      tier: 'scaling',
      badge: formatCompactMetricsBadge('Scaling', 'scaling', item),
      noteKey: 'scaling',
      noteLabel: canonical.label,
      noteText: canonical.text,
    };
  }

  if (
    !isLowImpression &&
    funnelIntent !== 'brand_homepage' &&
    activeGroups !== null &&
    activeGroups >= RAMPING_MIN_ACTIVE_GROUPS &&
    spanDays !== null &&
    spanDays < RAMPING_MAX_SPAN_DAYS
  ) {
    const canonical = canonicalNoteForTier('ramping')!;
    return {
      tier: 'ramping',
      badge: formatCompactMetricsBadge('Rising', 'ramping', item),
      noteKey: 'ramping',
      noteLabel: canonical.label,
      noteText: canonical.text,
    };
  }

  const euReach = readPositiveNumber(item.eu_total_reach);
  if (euReach !== null && euReach >= EU_REACH_BADGE_MIN && !isLowImpression) {
    const canonical = canonicalNoteForTier('eu_reach')!;
    return {
      tier: 'eu_reach',
      badge: formatCompactMetricsBadge(`EU ${formatCompactReach(euReach)}`, 'eu_reach', item),
      noteKey: 'eu_reach',
      noteLabel: canonical.label,
      noteText: canonical.text,
    };
  }

  if (
    item.delivery_status === 'active' &&
    activeDays !== null &&
    activeDays >= EVERGREEN_BADGE_MIN_DAYS &&
    !isLowImpression
  ) {
    const canonical = canonicalNoteForTier('evergreen')!;
    return {
      tier: 'evergreen',
      badge: formatCompactMetricsBadge('Evergreen', 'evergreen', item),
      noteKey: 'evergreen',
      noteLabel: canonical.label,
      noteText: canonical.text,
    };
  }

  if (isLowImpression) {
    const canonical = canonicalNoteForTier('low_impression')!;
    return {
      tier: 'low_impression',
      badge: '[Low Delivery]',
      noteKey: 'low_impression',
      noteLabel: canonical.label,
      noteText: canonical.text,
    };
  }

  return null;
}

function resolveSearchItemSignal(item: Record<string, unknown>): ResolvedCliSignal | null {
  return parseStructuredSignal(item.signal, item, true) ?? deriveRawTopSignal(item);
}

function computeCliSceneCutStats(record: Record<string, unknown>): CliSceneCutStats | null {
  const hasArray = Array.isArray(record.scene_cuts_sec);
  const precomputedCutCount = readNonNegativeNumber(record.cut_count);
  const precomputedHookCuts = readNonNegativeNumber(record.hook_cut_count_5s);
  const precomputedAvgShot = readNonNegativeNumber(record.avg_shot_duration_sec);

  if (
    !hasArray &&
    precomputedCutCount === null &&
    precomputedHookCuts === null &&
    precomputedAvgShot === null
  ) {
    return null;
  }

  const sceneCutsSec = hasArray
    ? [
        ...new Set(
          (record.scene_cuts_sec as unknown[])
            .filter((sec): sec is number => typeof sec === 'number' && Number.isFinite(sec) && sec > 0.05)
            .map((sec) => Math.round(sec * 1000) / 1000),
        ),
      ].sort((a, b) => a - b)
    : [];

  let durationMs = readPositiveNumber(record.duration_ms);
  if (durationMs === null && Array.isArray(record.slots)) {
    for (const slot of record.slots) {
      if (slot && typeof slot === 'object' && !Array.isArray(slot)) {
        const slotDur = readPositiveNumber((slot as Record<string, unknown>).duration_ms);
        if (slotDur !== null) {
          durationMs = slotDur;
          break;
        }
      }
    }
  }
  const durationSec = durationMs !== null ? Math.round((durationMs / 1000) * 100) / 100 : null;

  const cutCount =
    precomputedCutCount !== null
      ? Math.round(precomputedCutCount)
      : hasArray
        ? sceneCutsSec.length
        : null;

  const hookCutCount5s =
    precomputedHookCuts !== null
      ? Math.round(precomputedHookCuts)
      : hasArray
        ? sceneCutsSec.filter((sec) => sec <= 5).length
        : null;

  const avgShotDurationSec =
    precomputedAvgShot !== null
      ? Math.round(precomputedAvgShot * 100) / 100
      : durationSec !== null && cutCount !== null
        ? Math.round((durationSec / (cutCount + 1)) * 100) / 100
        : null;

  if (
    sceneCutsSec.length === 0 &&
    precomputedCutCount === null &&
    precomputedHookCuts === null &&
    avgShotDurationSec === null
  ) {
    return null;
  }

  const paceTier: 'fast' | 'medium' | 'slow' | null =
    avgShotDurationSec === null
      ? null
      : avgShotDurationSec < 2.5
        ? 'fast'
        : avgShotDurationSec <= 5.0
          ? 'medium'
          : 'slow';

  return {
    hasArray,
    sceneCutsSec,
    cutCount,
    hookCutCount5s,
    avgShotDurationSec,
    paceTier,
    durationSec,
  };
}

function formatSceneCutRhythmLine(stats: CliSceneCutStats): string {
  const summaryParts: string[] = [];
  if (stats.paceTier) {
    summaryParts.push(
      stats.paceTier === 'fast'
        ? 'Fast-Paced'
        : stats.paceTier === 'medium'
          ? 'Medium Pace'
          : 'Slow-Paced',
    );
  }
  if (stats.cutCount !== null) {
    summaryParts.push(`${stats.cutCount} ${stats.cutCount === 1 ? 'cut' : 'cuts'}`);
  }
  if (stats.hookCutCount5s !== null) {
    summaryParts.push(`${stats.hookCutCount5s} in 0-5s`);
  }
  if (stats.avgShotDurationSec !== null) {
    summaryParts.push(`avg ${stats.avgShotDurationSec.toFixed(1)}s/shot`);
  }

  const lastCutSec = stats.sceneCutsSec[stats.sceneCutsSec.length - 1] ?? 0;
  const timelineEndSec =
    stats.durationSec ??
    (stats.avgShotDurationSec !== null && stats.cutCount !== null
      ? Math.max(lastCutSec, Math.round(stats.avgShotDurationSec * (stats.cutCount + 1) * 100) / 100)
      : lastCutSec > 0
        ? lastCutSec
        : null);

  if (stats.hasArray && timelineEndSec !== null && timelineEndSec > 0) {
    const cells = Array.from({ length: SCENE_CUT_BAR_WIDTH }, () => '-');
    for (const sec of stats.sceneCutsSec) {
      const idx = Math.min(
        SCENE_CUT_BAR_WIDTH - 1,
        Math.max(0, Math.floor((sec / timelineEndSec) * SCENE_CUT_BAR_WIDTH)),
      );
      cells[idx] = '|';
    }
    const endLabel = `${timelineEndSec.toFixed(1)}s`;
    return summaryParts.length > 0
      ? `Scene-cut rhythm: 0s [${cells.join('')}] ${endLabel} (${summaryParts.join(', ')})`
      : `Scene-cut rhythm: 0s [${cells.join('')}] ${endLabel}`;
  }

  return `Scene-cut rhythm: ${summaryParts.join(', ')}`;
}

function resolveDetailSignals(
  record: Record<string, unknown>,
  cutStats: CliSceneCutStats | null,
): ResolvedCliSignal[] {
  if (Array.isArray(record.signals)) {
    const parsed = record.signals
      .map((entry) => parseStructuredSignal(entry, record, false))
      .filter((entry): entry is ResolvedCliSignal => entry !== null);
    if (parsed.length > 0) return parsed;
  }

  const singleStructured = parseStructuredSignal(record.signal, record, false);
  if (singleStructured) {
    return [singleStructured];
  }

  const signals: ResolvedCliSignal[] = [];
  const isLowImpression = record.is_low_impression === true;
  const funnelIntent = readTrimmedString(record.funnel_intent);
  const activeGroups = readPositiveNumber(record.active_groups);
  const activeDays = readPositiveNumber(record.active_days);
  const spanDays = readPositiveNumber(record.asset_active_span_days) ?? activeDays;
  const isScaling = record.is_scaling_winner === true && !isLowImpression;

  if (isScaling) {
    const canonical = canonicalNoteForTier('scaling')!;
    signals.push({
      tier: 'scaling',
      badge: formatCompactMetricsBadge('Scaling', 'scaling', record),
      noteKey: 'scaling',
      noteLabel: canonical.label,
      noteText: canonical.text,
    });
  } else if (
    !isLowImpression &&
    funnelIntent !== 'brand_homepage' &&
    activeGroups !== null &&
    activeGroups >= RAMPING_MIN_ACTIVE_GROUPS &&
    spanDays !== null &&
    spanDays < RAMPING_MAX_SPAN_DAYS
  ) {
    const canonical = canonicalNoteForTier('ramping')!;
    signals.push({
      tier: 'ramping',
      badge: formatCompactMetricsBadge('Rising', 'ramping', record),
      noteKey: 'ramping',
      noteLabel: canonical.label,
      noteText: canonical.text,
    });
  }

  const euReach = readPositiveNumber(record.eu_total_reach);
  if (euReach !== null && euReach >= EU_REACH_BADGE_MIN && !isLowImpression) {
    const canonical = canonicalNoteForTier('eu_reach')!;
    signals.push({
      tier: 'eu_reach',
      badge: formatCompactMetricsBadge(`EU ${formatCompactReach(euReach)}`, 'eu_reach', record),
      noteKey: 'eu_reach',
      noteLabel: canonical.label,
      noteText: canonical.text,
    });
  }

  if (
    record.delivery_status === 'active' &&
    activeDays !== null &&
    activeDays >= EVERGREEN_BADGE_MIN_DAYS &&
    !isLowImpression
  ) {
    const canonical = canonicalNoteForTier('evergreen')!;
    signals.push({
      tier: 'evergreen',
      badge: formatCompactMetricsBadge('Evergreen', 'evergreen', record),
      noteKey: 'evergreen',
      noteLabel: canonical.label,
      noteText: canonical.text,
    });
  }

  if (funnelIntent === 'direct_conversion') {
    const canonical = canonicalNoteForTier('funnel')!;
    signals.push({
      tier: 'funnel',
      badge: '[Direct Offer]',
      noteKey: 'funnel',
      noteLabel: canonical.label,
      noteText: canonical.text,
    });
  }

  if (cutStats && cutStats.hookCutCount5s !== null && cutStats.hookCutCount5s >= FAST_HOOK_MIN_CUTS_5S) {
    const canonical = canonicalNoteForTier('hook_cuts')!;
    signals.push({
      tier: 'hook_cuts',
      badge: '[Fast Hook]',
      noteKey: 'hook_cuts',
      noteLabel: canonical.label,
      noteText: canonical.text,
    });
  }

  if (isLowImpression) {
    const canonical = canonicalNoteForTier('low_impression')!;
    signals.push({
      tier: 'low_impression',
      badge: '[Low Delivery]',
      noteKey: 'low_impression',
      noteLabel: canonical.label,
      noteText: canonical.text,
    });
  }

  if (cutStats && cutStats.paceTier && cutStats.avgShotDurationSec !== null) {
    const canonical = canonicalNoteForTier('pace')!;
    const paceLabel =
      cutStats.paceTier === 'fast'
        ? 'Fast-Paced'
        : cutStats.paceTier === 'medium'
          ? 'Medium Pace'
          : 'Slow-Paced';
    const cutSuffix = cutStats.cutCount !== null ? ` · ${cutStats.cutCount} cuts` : '';
    signals.push({
      tier: 'pace',
      badge: `[${paceLabel} · ${cutStats.avgShotDurationSec.toFixed(1)}s/shot${cutSuffix}]`,
      noteKey: 'pace',
      noteLabel: canonical.label,
      noteText: canonical.text,
    });
  }

  return signals;
}

function formatItemSummary(
  item: Record<string, unknown>,
  index: number,
  signal: ResolvedCliSignal | null,
): string {
  const archiveId = typeof item.archive_id === 'string' ? item.archive_id : 'unknown';
  const brands = Array.isArray(item.brand_names)
    ? item.brand_names.filter((v): v is string => typeof v === 'string').join(', ')
    : '';
  const media = typeof item.media_kind === 'string' ? item.media_kind : 'unknown';
  const status = typeof item.delivery_status === 'string' ? item.delivery_status : 'unknown';
  const activeDays = typeof item.active_days === 'number' ? `${item.active_days}d` : 'n/a';
  const headline = typeof item.headline === 'string' && item.headline.trim()
    ? item.headline.trim().slice(0, 100)
    : typeof item.body === 'string' && item.body.trim()
      ? item.body.trim().slice(0, 100)
      : '(no copy)';
  const signalSuffix = signal ? ` ${signal.badge}` : '';
  return `${index + 1}. [${archiveId}] ${brands || 'Unknown brand'} | ${media} | ${status} | active_days=${activeDays} | ${headline}${signalSuffix}`;
}

export function formatAdSearchReport(payload: unknown, heading = 'PostPlus Ads Search'): string {
  if (!payload || typeof payload !== 'object' || Array.isArray(payload)) {
    return `${heading}\n\nNo results payload returned.`;
  }
  const record = payload as Record<string, unknown>;
  const items = Array.isArray(record.items) ? record.items : [];
  const lines = [heading, ''];
  if (typeof record.strict_count === 'number') {
    lines.push(`Strict matches: ${record.strict_count}`);
  }
  lines.push(`Returned items: ${items.length}`);
  if (typeof record.next_cursor === 'string' && record.next_cursor) {
    lines.push(`Next cursor: ${record.next_cursor}`);
  }
  lines.push('');
  const footnotes = new Map<string, { label: string; text: string }>();
  if (items.length === 0) {
    lines.push('No ads matched the requested criteria.');
  } else {
    items.forEach((item, index) => {
      if (item && typeof item === 'object' && !Array.isArray(item)) {
        const card = item as Record<string, unknown>;
        const signal = resolveSearchItemSignal(card);
        if (signal && !footnotes.has(signal.noteKey)) {
          footnotes.set(signal.noteKey, { label: signal.noteLabel, text: signal.noteText });
        }
        lines.push(formatItemSummary(card, index, signal));
      }
    });
  }
  if (footnotes.size > 0) {
    lines.push('');
    for (const note of footnotes.values()) {
      lines.push(`* Signal note: [${note.label}] = ${note.text}`);
    }
  }
  return lines.join('\n');
}

export function formatAdDetailReport(payload: unknown): string {
  if (!payload || typeof payload !== 'object' || Array.isArray(payload)) {
    return 'PostPlus Ad Detail\n\nNo detail payload returned.';
  }
  const record = payload as Record<string, unknown>;
  const archiveId = typeof record.archive_id === 'string' ? record.archive_id : 'unknown';
  const brand = typeof record.brand_name === 'string'
    ? record.brand_name
    : Array.isArray(record.brand_names)
      ? record.brand_names.filter((v): v is string => typeof v === 'string').join(', ')
      : 'unknown';
  const status = typeof record.delivery_status === 'string' ? record.delivery_status : 'unknown';
  const lines = [
    `PostPlus Ad ${archiveId}`,
    '',
    `Brand: ${brand}`,
    `Status: ${status}`,
  ];
  if (typeof record.active_days === 'number') {
    lines.push(`Active days: ${record.active_days}`);
  }
  if (typeof record.headline === 'string' && record.headline.trim()) {
    lines.push(`Headline: ${record.headline.trim()}`);
  }
  if (typeof record.landing_url === 'string' && record.landing_url.trim()) {
    lines.push(`Landing URL: ${record.landing_url.trim()}`);
  }

  const cutStats = computeCliSceneCutStats(record);
  const signals = resolveDetailSignals(record, cutStats);
  if (signals.length > 0) {
    lines.push(`Signals: ${signals.map((signal) => signal.badge).join(' ')}`);
    for (const signal of signals) {
      if (signal.factLine) {
        lines.push(`  - ${signal.noteLabel}: ${signal.factLine}`);
      }
    }
  }
  if (cutStats) {
    lines.push(formatSceneCutRhythmLine(cutStats));
  }
  if (signals.length > 0) {
    const seenNotes = new Set<string>();
    const noteLines: string[] = [];
    for (const signal of signals) {
      if (seenNotes.has(signal.noteKey)) continue;
      seenNotes.add(signal.noteKey);
      noteLines.push(`* Signal note: [${signal.noteLabel}] = ${signal.noteText}`);
    }
    if (noteLines.length > 0) {
      lines.push('', ...noteLines);
    }
  }
  return lines.join('\n');
}

export function formatAdTaxonomyReport(payload: unknown): string {
  if (!payload || typeof payload !== 'object' || Array.isArray(payload)) {
    return 'PostPlus Ad Taxonomy\n\nNo taxonomy payload returned.';
  }
  const record = payload as Record<string, unknown>;
  const fields = Array.isArray(record.fields) ? record.fields : [];
  const lines = ['PostPlus Ad Taxonomy', '', `Fields: ${fields.length}`];
  for (const entry of fields.slice(0, 40)) {
    if (!entry || typeof entry !== 'object' || Array.isArray(entry)) continue;
    const item = entry as Record<string, unknown>;
    const id = typeof item.id === 'string' ? item.id : typeof item.key === 'string' ? item.key : 'unknown';
    const domain = typeof item.domain === 'string' ? item.domain : 'general';
    lines.push(`- ${id} (${domain})`);
  }
  if (fields.length > 40) {
    lines.push(`... (${fields.length - 40} more; use --json to inspect all)`);
  }
  return lines.join('\n');
}

export function formatAdAnalyticsReport(payload: unknown): string {
  if (!payload || typeof payload !== 'object' || Array.isArray(payload)) {
    return 'PostPlus Ad Analytics\n\nNo analytics payload returned.';
  }
  const record = payload as Record<string, unknown>;
  const lines = ['PostPlus Ad Analytics', ''];
  const summary =
    record.scope_summary && typeof record.scope_summary === 'object' && !Array.isArray(record.scope_summary)
      ? (record.scope_summary as Record<string, unknown>)
      : null;

  const totalAds = typeof summary?.total_ads === 'number' ? summary.total_ads : null;
  if (summary) {
    lines.push(
      `Scope: total_ads=${summary.total_ads ?? 'n/a'}, tagged_ads=${summary.tagged_ads ?? 'n/a'}, active_brands=${summary.active_brands ?? 'n/a'}, unique_creatives=${summary.unique_creatives ?? 'n/a'}`,
    );
    if (typeof summary.data_observed_at === 'string') {
      lines.push(`Observed at: ${summary.data_observed_at}`);
    }
  }

  const smallSampleNotice =
    typeof record.small_sample_notice === 'string'
      ? record.small_sample_notice
      : typeof record.notice === 'string'
        ? record.notice
        : totalAds !== null && totalAds < 5
          ? 'Small sample (< 5 ads): aggregate percentages and winner_lift are withheld; use `postplus ads search` to inspect matching ads directly.'
          : null;
  if (smallSampleNotice) {
    lines.push(`Notice: ${smallSampleNotice}`);
  }

  const mediaMix = Array.isArray(record.media_mix)
    ? record.media_mix
    : record.media_mix && typeof record.media_mix === 'object'
      ? Object.entries(record.media_mix as Record<string, unknown>).map(([k, v]) => ({ media_kind: k, count: v }))
      : [];
  if (mediaMix.length > 0) {
    lines.push('', `Media mix: ${JSON.stringify(mediaMix)}`);
  }
  if (record.survival_buckets !== undefined) {
    lines.push(`Survival buckets: ${JSON.stringify(record.survival_buckets)}`);
  }
  if (record.launch_velocity !== undefined) {
    lines.push(`Launch velocity: ${JSON.stringify(record.launch_velocity)}`);
  }
  if (Array.isArray(record.top_brands) && record.top_brands.length > 0) {
    lines.push('', `Top brands (${record.top_brands.length}):`);
    for (const brand of record.top_brands.slice(0, 10)) {
      if (brand && typeof brand === 'object' && !Array.isArray(brand)) {
        const b = brand as Record<string, unknown>;
        lines.push(`- ${b.brand_name ?? b.brand_id ?? 'unknown'}: count=${b.ad_count ?? b.count ?? 'n/a'}`);
      }
    }
  }
  if (Array.isArray(record.tag_distributions) && record.tag_distributions.length > 0) {
    lines.push('', 'Tag distributions:');
    for (const entry of record.tag_distributions.slice(0, 20)) {
      if (entry && typeof entry === 'object' && !Array.isArray(entry)) {
        const t = entry as Record<string, unknown>;
        const lift = t.winner_lift !== undefined ? ` winner_lift=${t.winner_lift}` : '';
        lines.push(`- ${t.label ?? t.tag ?? 'unknown'} (${t.tag ?? ''}): count=${t.count ?? 'n/a'}${lift}`);
      }
    }
  }
  return lines.join('\n');
}

export async function writeAtomicOutputFile(outputPath: string, text: string): Promise<void> {
  const destination = resolve(outputPath);
  await mkdir(dirname(destination), { recursive: true });
  const temporary = `${destination}.${randomUUID()}.tmp`;
  try {
    await writeFile(temporary, text, { flag: 'wx', mode: 0o600 });
    await rename(temporary, destination);
  } finally {
    await rm(temporary, { force: true });
  }
}

export async function runAdsCommand(args: string[]): Promise<number> {
  const [subcommand, ...rest] = args;
  if (args.length === 0 || isHelp(subcommand)) {
    process.stdout.write(ADS_MAIN_HELP);
    return 0;
  }
  if (
    ['search', 'similar', 'show', 'taxonomy', 'stats'].includes(subcommand ?? '') &&
    (rest[0] === 'help' || rest.some((arg) => isHelpFlag(arg)))
  ) {
    process.stdout.write(helpForSubcommand(subcommand));
    return 0;
  }

  const command = parseAdsCommand(args);
  const isPost = command.subcommand === 'search' || command.subcommand === 'stats';
  const method = isPost ? 'POST' : 'GET';
  const pathName =
    command.subcommand === 'search'
      ? '/api/search'
      : command.subcommand === 'stats'
        ? '/api/ad-library/analytics'
        : command.path;

  const response = await sendAuthedCloudRequest({
    auth: await resolveFreshRemoteAuth(),
    method,
    pathName,
    ...(command.subcommand === 'search' || command.subcommand === 'stats'
      ? { body: command.body }
      : {}),
    retryOn401: () => resolveFreshRemoteAuth({ forceRefresh: true }),
    timeoutMs: ADS_REQUEST_TIMEOUT_MS,
  });

  const rawPayload = await readCloudJsonResponse(response, `ads-${command.subcommand}`);

  if (!response.ok) {
    const compatibilityError = readPostPlusCompatibilityError(rawPayload);
    if (compatibilityError) {
      await clearUpdateCheckCache();
      throw withResponseMetadata(compatibilityError, response);
    }
    const productError = readHostedProductError(rawPayload);
    if (productError.code) {
      productError.httpStatus = response.status;
      const err = new HostedProductRequestError(productError, response.status);
      if (
        productError.userAction &&
        typeof productError.userAction === 'object' &&
        !('action' in err && (err as { action?: unknown }).action)
      ) {
        Object.assign(err, {
          action: `${productError.userAction.label}: ${productError.userAction.url}`,
        });
      }
      throw withResponseMetadata(err, response);
    }
    throw responseFailure(rawPayload, response, {
      stage: `ads-${command.subcommand}`,
    });
  }

  if (!rawPayload || typeof rawPayload !== 'object') {
    throw withResponseMetadata(
      new PostPlusFailure('PostPlus Cloud returned an invalid ads response.', {
        code: 'postplus_cli_invalid_response',
        stage: `ads-${command.subcommand}`,
        service: 'postplus-cloud',
        retryable: false,
        action: 'Retry the command or report the correlation ID if the issue persists.',
      }),
      response,
    );
  }

  const payload =
    command.subcommand === 'taxonomy'
      ? applyTaxonomyClientFilter(rawPayload, command.domain, command.field)
      : rawPayload;

  const jsonText = `${JSON.stringify(payload, null, 2)}\n`;
  if (command.output) {
    await writeAtomicOutputFile(command.output, jsonText);
  }

  if (command.json) {
    process.stdout.write(jsonText);
  } else {
    const formatted =
      command.subcommand === 'search'
        ? formatAdSearchReport(payload, 'PostPlus Ads Search')
        : command.subcommand === 'similar'
          ? formatAdSearchReport(payload, 'PostPlus Similar Ads')
          : command.subcommand === 'show'
            ? formatAdDetailReport(payload)
            : command.subcommand === 'taxonomy'
              ? formatAdTaxonomyReport(payload)
              : formatAdAnalyticsReport(payload);
    process.stdout.write(`${formatted}\n`);
  }

  return 0;
}

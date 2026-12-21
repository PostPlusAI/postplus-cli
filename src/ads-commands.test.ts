import assert from 'node:assert/strict';
import { mkdtemp, readFile, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { resolve } from 'node:path';
import test, { afterEach } from 'node:test';

import {
  formatAdAnalyticsReport,
  formatAdDetailReport,
  formatAdSearchReport,
  formatAdTaxonomyReport,
  parseAdsCommand,
  runAdsCommand,
} from './ads-commands.js';
import { PostPlusClientUpgradeRequiredError } from './client-compatibility.js';
import { PostPlusFailure, toFailureFact } from './failure-contract.js';
import { HostedProductRequestError } from './hosted-command-runtime.js';
import { setLocalSession } from './local-state.js';

const tempDirs: string[] = [];
const originalConfigDir = process.env.POSTPLUS_CONFIG_DIR;
const originalFetch = globalThis.fetch;

async function setupSession(): Promise<string> {
  const dir = await mkdtemp(resolve(tmpdir(), 'postplus-ads-test-'));
  tempDirs.push(dir);
  process.env.POSTPLUS_CONFIG_DIR = resolve(dir, 'config');
  await setLocalSession({
    accountId: 'account_1',
    accountName: 'Acme',
    accountType: 'team',
    apiBaseUrl: 'https://postplus.test',
    cliSessionToken: 'cli-session-token',
    sessionExpiresAt: null,
    userEmail: 'agent@example.com',
    userId: 'user_1',
  });
  return dir;
}

afterEach(async () => {
  globalThis.fetch = originalFetch;
  if (originalConfigDir === undefined) {
    delete process.env.POSTPLUS_CONFIG_DIR;
  } else {
    process.env.POSTPLUS_CONFIG_DIR = originalConfigDir;
  }
  while (tempDirs.length > 0) {
    await rm(tempDirs.pop()!, { recursive: true, force: true });
  }
});

test('parseAdsCommand builds exact Wave 2 payloads and paths across all 5 subcommands', () => {
  const search = parseAdsCommand([
    'search',
    '--query',
    'ugc skincare hook',
    '--brand',
    'brand-1',
    '--brands',
    'brand-a,brand-b',
    '--media-type',
    'video',
    '--product-type',
    'physical_goods',
    '--status',
    'active',
    '--country',
    'US',
    '--min-active-days',
    '14',
    '--tag',
    'opening:problem',
    '--tag',
    'proof:before_after',
    '--classification',
    'hook_pain',
    '--exclude-brand',
    'bad-brand',
    '--exclude-country',
    'ALL',
    '--relax-must',
    'proof:before_after',
    '--sort',
    'active_days',
    '--strict-only',
    'false',
    '--limit',
    '25',
    '--session-id',
    'sess-123',
    '--json',
  ]);
  assert.equal(search.subcommand, 'search');
  assert.deepEqual(search.body, {
    query: 'ugc skincare hook',
    filters: {
      brand: 'brand-1',
      brands: ['brand-a', 'brand-b'],
      media_type: 'video',
      product_type: 'physical_goods',
      status: 'active',
      country: 'US',
      min_active_days: 14,
      tags: ['opening:problem', 'proof:before_after'],
      classifications: ['hook_pain'],
      exclude: {
        brands: ['bad-brand'],
        countries: ['ALL'],
      },
    },
    relaxed_must_keys: ['proof:before_after'],
    sort: 'active_days',
    strict_only: false,
    source: 'mcp_agent_search',
    limit: 25,
    session_id: 'sess-123',
  });
  assert.equal(search.json, true);

  const similar = parseAdsCommand([
    'similar',
    '1234567890',
    '--mode',
    'style',
    '--limit',
    '8',
    '--cursor',
    'cur_1',
  ]);
  assert.deepEqual(similar, {
    subcommand: 'similar',
    path: '/api/similar?archive_id=1234567890&mode=style&limit=8&cursor=cur_1',
    json: false,
    output: null,
  });

  const assetUuid = '11111111-2222-4333-8444-555555555555';
  const show = parseAdsCommand([
    'show',
    '99887766',
    '--version',
    assetUuid,
    '--slot',
    'aaaaaaaa-bbbb-4ccc-8ddd-eeeeeeeeeeee',
  ]);
  assert.deepEqual(show, {
    subcommand: 'show',
    path: `/api/ad-library/ads/99887766?version_id=${assetUuid}&media_id=aaaaaaaa-bbbb-4ccc-8ddd-eeeeeeeeeeee`,
    json: false,
    output: null,
  });

  const taxonomy = parseAdsCommand(['taxonomy', '--domain', 'hook', '--field', 'hook_mechanism']);
  assert.deepEqual(taxonomy, {
    subcommand: 'taxonomy',
    path: '/api/ad-library/taxonomy',
    domain: 'hook',
    field: 'hook_mechanism',
    json: false,
    output: null,
  });

  const stats = parseAdsCommand([
    'stats',
    '--category',
    'beauty',
    '--dimension',
    'hook_mechanism',
    '--dimension',
    'cta_type',
    '--top',
    '10',
    '--no-winner-lift',
  ]);
  assert.deepEqual(stats, {
    subcommand: 'stats',
    body: {
      filters: { category: 'beauty' },
      dimensions: ['hook_mechanism', 'cta_type'],
      top_n: 10,
      include_winner_lift: false,
    },
    json: false,
    output: null,
  });
});

test('parseAdsCommand rejects invalid inputs before any network call', () => {
  assert.throws(() => parseAdsCommand(['search']), /requires at least one of --query/u);
  assert.throws(() => parseAdsCommand(['search', '--country', 'usa']), /uppercase 2-letter ISO code/u);
  assert.throws(
    () => parseAdsCommand(['search', '--duration-ms-min', '5000', '--duration-ms-max', '1000']),
    /--duration-ms-min must be less than or equal to --duration-ms-max/u,
  );
  assert.throws(() => parseAdsCommand(['search', '--limit', '51']), /integer from 1 to 50/u);
  assert.throws(() => parseAdsCommand(['similar']), /requires an <archive-id> or --asset-version-id/u);
  assert.throws(() => parseAdsCommand(['similar', 'abc']), /only digits/u);
  assert.throws(() => parseAdsCommand(['similar', '--asset-version-id', 'not-a-uuid']), /valid UUID/u);
  assert.throws(() => parseAdsCommand(['show']), /requires an <archive-id>/u);
  assert.throws(() => parseAdsCommand(['show', '123', '--slot', 'bad']), /valid UUID/u);
  assert.throws(() => parseAdsCommand(['stats', '--query', 'banned']), /Unknown option for ads stats: --query/u);
  assert.throws(
    () => parseAdsCommand(['stats', '--no-winner-lift', '--include-winner-lift', 'true']),
    /Duplicate winner-lift option/u,
  );
});

test('parseAdsCommand accepts all 6 sorts (including recommended, scaling, eu_reach) and rejects unknown sorts', () => {
  const browse = parseAdsCommand(['search', '--category', 'beauty-personal-care', '--sort', 'recommended']);
  assert.equal(browse.subcommand, 'search');
  assert.equal((browse.body as { sort?: string }).sort, 'recommended');

  const withQuery = parseAdsCommand(['search', '--query', 'man running', '--sort', 'recommended']);
  assert.equal((withQuery.body as { sort?: string }).sort, 'recommended');

  const scaling = parseAdsCommand(['search', '--vertical-pack', 'pet_dtc', '--sort', 'scaling']);
  assert.equal(scaling.subcommand, 'search');
  assert.equal(scaling.body.sort, 'scaling');
  assert.equal(scaling.body.filters?.vertical_pack, 'pet_dtc');

  const euReach = parseAdsCommand(['search', '--country', 'DE', '--sort', 'eu_reach']);
  assert.equal(euReach.subcommand, 'search');
  assert.equal(euReach.body.sort, 'eu_reach');

  assert.throws(
    () => parseAdsCommand(['search', '--query', 'x', '--sort', 'popular']),
    /--sort must be one of: relevance, recommended, recent, active_days, scaling, eu_reach\./u,
  );
});

test('parseAdsCommand accepts all 9 canonical vertical packs and --exclude-low-impression filter', () => {
  const allPacks = [
    'ai_saas',
    'supplements_fb',
    'beauty_dtc',
    'jewelry_dtc',
    'apparel_dtc',
    'hardware_edc_dtc',
    'consumer_apps',
    'home_improvement_dtc',
    'pet_dtc',
  ];
  for (const pack of allPacks) {
    const parsed = parseAdsCommand(['search', '--vertical-pack', pack]);
    assert.equal(parsed.subcommand, 'search');
    assert.equal(parsed.body.filters?.vertical_pack, pack);
  }
  assert.throws(
    () => parseAdsCommand(['search', '--vertical-pack', 'unknown_pack']),
    /--vertical-pack must be one of: .*pet_dtc/u,
  );

  const bareExclude = parseAdsCommand(['search', '--exclude-low-impression', '--query', 'serum']);
  assert.equal(bareExclude.subcommand, 'search');
  assert.equal(bareExclude.body.filters?.exclude_low_impression, true);
  assert.equal(bareExclude.body.query, 'serum');

  const explicitFalse = parseAdsCommand(['search', '--query', 'serum', '--exclude-low-impression', 'false']);
  assert.equal(explicitFalse.subcommand, 'search');
  assert.equal(explicitFalse.body.filters?.exclude_low_impression, false);

  const aliasFlag = parseAdsCommand(['search', '--hide-low-impression']);
  assert.equal(aliasFlag.subcommand, 'search');
  assert.equal(aliasFlag.body.filters?.exclude_low_impression, true);

  const statsExclude = parseAdsCommand(['stats', '--vertical-pack', 'consumer_apps', '--exclude-low-impression']);
  assert.equal(statsExclude.subcommand, 'stats');
  assert.equal(statsExclude.body.filters?.exclude_low_impression, true);
  assert.equal(statsExclude.body.filters?.vertical_pack, 'consumer_apps');

  assert.throws(
    () => parseAdsCommand(['search', '--exclude-low-impression', '--hide-low-impression']),
    /Duplicate option for ads search: --hide-low-impression\./u,
  );
});

test('ads search help documents all 9 vertical packs, --exclude-low-impression, and all 6 sorts', async () => {
  const originalWrite = process.stdout.write.bind(process.stdout);
  let stdout = '';
  process.stdout.write = ((chunk: unknown) => {
    stdout += String(chunk);
    return true;
  }) as typeof process.stdout.write;
  try {
    assert.equal(await runAdsCommand(['search', '--help']), 0);
  } finally {
    process.stdout.write = originalWrite;
  }
  assert.match(stdout, /--sort relevance\|recommended\|recent\|active_days\|scaling\|eu_reach/u);
  assert.match(stdout, /--sort recommended\s+Browse discovery score/u);
  assert.match(stdout, /When --query is non-empty,\s+recommended is equivalent to relevance\./u);
  assert.match(stdout, /--sort scaling\s+/u);
  assert.match(stdout, /--sort eu_reach\s+/u);
  assert.match(stdout, /--exclude-low-impression/u);
  for (const pack of [
    'ai_saas',
    'supplements_fb',
    'beauty_dtc',
    'jewelry_dtc',
    'apparel_dtc',
    'hardware_edc_dtc',
    'consumer_apps',
    'home_improvement_dtc',
    'pet_dtc',
  ]) {
    assert.ok(stdout.includes(pack), `help missing vertical pack: ${pack}`);
  }
});

test('ads help is offline and makes zero network requests', async () => {
  let fetchCalls = 0;
  globalThis.fetch = async () => {
    fetchCalls += 1;
    throw new Error('offline help must not hit network');
  };
  const originalWrite = process.stdout.write.bind(process.stdout);
  let stdout = '';
  process.stdout.write = ((chunk: unknown) => {
    stdout += String(chunk);
    return true;
  }) as typeof process.stdout.write;
  try {
    for (const args of [[], ['--help'], ['search', '--help'], ['similar', '-h'], ['show', 'help'], ['taxonomy', '--help'], ['stats', '--help']]) {
      assert.equal(await runAdsCommand(args), 0);
    }
    assert.match(stdout, /postplus ads search/u);
    assert.match(stdout, /postplus ads stats/u);
    assert.equal(fetchCalls, 0);
  } finally {
    process.stdout.write = originalWrite;
  }
});

test('runAdsCommand sends authed Wave 2 requests, filters taxonomy client-side, and writes --output atomically', async () => {
  const dir = await setupSession();
  const requests: Array<{ url: string; method: string | undefined; body: unknown }> = [];
  globalThis.fetch = async (input, init) => {
    const url = String(input);
    const body = init?.body ? JSON.parse(String(init.body)) : undefined;
    requests.push({ url, method: init?.method, body });
    if (url.endsWith('/api/search')) {
      return Response.json({
        strict_count: 1,
        items: [
          {
            archive_id: '12345',
            brand_names: ['GlowLab'],
            media_kind: 'video',
            delivery_status: 'active',
            active_days: 42,
            headline: 'Stop wasting serum',
          },
        ],
      });
    }
    if (url.endsWith('/api/ad-library/taxonomy')) {
      return Response.json({
        fields: [
          { id: 'hook_mechanism', domain: 'hook' },
          { id: 'cta_type', domain: 'cta' },
        ],
      });
    }
    return Response.json({ ok: true });
  };

  const originalWrite = process.stdout.write.bind(process.stdout);
  let stdout = '';
  process.stdout.write = ((chunk: unknown) => {
    stdout += String(chunk);
    return true;
  }) as typeof process.stdout.write;

  try {
    const outputFile = resolve(dir, 'ads-search.json');
    assert.equal(await runAdsCommand(['search', '--query', 'serum', '--json', '--output', outputFile]), 0);
    assert.equal(requests[0]?.url, 'https://postplus.test/api/search');
    assert.equal(requests[0]?.method, 'POST');
    assert.equal(JSON.parse(stdout).strict_count, 1);
    assert.equal(JSON.parse(await readFile(outputFile, 'utf8')).items[0].archive_id, '12345');

    stdout = '';
    assert.equal(await runAdsCommand(['taxonomy', '--domain', 'hook', '--json']), 0);
    assert.equal(requests[1]?.url, 'https://postplus.test/api/ad-library/taxonomy');
    assert.equal(requests[1]?.method, 'GET');
    assert.deepEqual(JSON.parse(stdout).fields, [{ id: 'hook_mechanism', domain: 'hook' }]);
  } finally {
    process.stdout.write = originalWrite;
  }
});

test('runAdsCommand fails fast without fake fallback data when endpoints return 402/404/426/429/invalid', async () => {
  await setupSession();

  globalThis.fetch = async () =>
    Response.json(
      {
        code: 'insufficient_credits',
        message: 'Insufficient credits for ads search.',
        userAction: { label: 'Top up', url: 'https://postplus.test/billing' },
      },
      { status: 402 },
    );
  await assert.rejects(
    () => runAdsCommand(['search', '--query', 'serum']),
    (err: unknown) => err instanceof HostedProductRequestError && err.productError.code === 'insufficient_credits',
  );

  globalThis.fetch = async () =>
    Response.json({ code: 'not_found', error: 'Ad archive not found.' }, { status: 404 });
  await assert.rejects(
    () => runAdsCommand(['show', '999999']),
    (err: unknown) => err instanceof HostedProductRequestError && err.productError.code === 'not_found',
  );

  globalThis.fetch = async () =>
    Response.json(
      {
        code: 'postplus_client_upgrade_required',
        error: 'Update required.',
        compatibility: { upgrade: { cli: { required: true } } },
      },
      { status: 426 },
    );
  await assert.rejects(
    () => runAdsCommand(['stats']),
    (err: unknown) => err instanceof PostPlusClientUpgradeRequiredError,
  );

  globalThis.fetch = async () =>
    Response.json({ error: 'Rate limit exceeded.' }, { status: 429 });
  await assert.rejects(
    () => runAdsCommand(['similar', '12345']),
    (err: unknown) => err instanceof Error && /Rate limit exceeded/u.test(err.message),
  );

  globalThis.fetch = async () => new Response('not-json', { status: 200 });
  await assert.rejects(
    () => runAdsCommand(['taxonomy']),
    (err: unknown) => err instanceof PostPlusFailure,
  );
});

test('ads formatters render concise summaries including small-sample notice', () => {
  const plainReport = formatAdSearchReport({
    strict_count: 1,
    items: [{ archive_id: '101', brand_names: ['Acme'], media_kind: 'image', delivery_status: 'active', active_days: 7, headline: 'Buy now' }],
  });
  assert.match(plainReport, /\[101\] Acme \| image \| active \| active_days=7d \| Buy now$/mu);
  assert.doesNotMatch(plainReport, /\* Signal note:/u);

  const plainDetail = formatAdDetailReport({
    archive_id: '101',
    brand_name: 'Acme',
    delivery_status: 'active',
    active_days: 7,
    landing_url: 'https://acme.example',
  });
  assert.match(plainDetail, /PostPlus Ad 101.*Landing URL: https:\/\/acme\.example/su);
  assert.doesNotMatch(plainDetail, /Scene-cut rhythm:|Signals:/u);

  assert.match(
    formatAdTaxonomyReport({ fields: [{ id: 'hook_mechanism', domain: 'hook' }] }),
    /Fields: 1.*hook_mechanism \(hook\)/su,
  );
  assert.match(
    formatAdAnalyticsReport({ scope_summary: { total_ads: 3, tagged_ads: 2, active_brands: 1, unique_creatives: 3 } }),
    /Small sample \(< 5 ads\)/u,
  );
});

test('formatAdSearchReport renders compact signal badges and deduplicated dynamic Signal notes', () => {
  const report = formatAdSearchReport({
    strict_count: 6,
    items: [
      {
        archive_id: '201',
        brand_names: ['GlowLab'],
        media_kind: 'video',
        delivery_status: 'active',
        active_days: 42,
        asset_active_span_days: 42,
        active_groups: 4,
        is_scaling_winner: true,
        headline: 'Hero scaling creative',
      },
      {
        archive_id: '202',
        brand_names: ['FreshDrop'],
        media_kind: 'video',
        delivery_status: 'active',
        active_days: 8,
        asset_active_span_days: 8,
        active_groups: 3,
        funnel_intent: 'direct_conversion',
        headline: 'Fast rising test',
      },
      {
        archive_id: '203',
        brand_names: ['EuroFit'],
        media_kind: 'image',
        delivery_status: 'active',
        active_days: 21,
        eu_total_reach: 240_000,
        headline: 'EU verified reach',
      },
      {
        archive_id: '204',
        brand_names: ['SteadyCo'],
        media_kind: 'image',
        delivery_status: 'active',
        active_days: 65,
        headline: 'Long runner',
      },
      {
        archive_id: '205',
        brand_names: ['TinyTest'],
        media_kind: 'image',
        delivery_status: 'active',
        active_days: 12,
        is_low_impression: true,
        headline: 'Minimal delivery',
      },
      {
        archive_id: '206',
        brand_names: ['StructuredCo'],
        media_kind: 'video',
        delivery_status: 'active',
        active_days: 30,
        active_groups: 5,
        signal: {
          tier: 'scaling',
          badge: 'Scaling',
          label: 'Scaling',
          rule_line: 'Requires 3+ active groups and 14+ days span.',
          caveat_line: 'Excludes private ROAS.',
        },
        headline: 'Structured signal card',
      },
    ],
  });

  assert.match(report, /\[201\] GlowLab \| video \| active \| active_days=42d \| Hero scaling creative \[Scaling 42d·4v\]/u);
  assert.match(report, /\[202\] FreshDrop \| video \| active \| active_days=8d \| Fast rising test \[Rising 8d·3v\]/u);
  assert.match(report, /\[203\] EuroFit \| image \| active \| active_days=21d \| EU verified reach \[EU 240K 21d\]/u);
  assert.match(report, /\[204\] SteadyCo \| image \| active \| active_days=65d \| Long runner \[Evergreen 65d\]/u);
  assert.match(report, /\[205\] TinyTest \| image \| active \| active_days=12d \| Minimal delivery \[Low Delivery\]/u);
  assert.match(report, /\[206\] StructuredCo \| video \| active \| active_days=30d \| Structured signal card \[Scaling 30d·5v\]/u);

  // Deduplicated footnotes: 5 distinct tiers on page (two scaling cards emit one Scaling note)
  const noteLines = report.split('\n').filter((line) => line.startsWith('* Signal note:'));
  assert.equal(noteLines.length, 5);
  assert.match(report, /\* Signal note: \[Scaling\] = /u);
  assert.match(report, /\* Signal note: \[Rising\] = /u);
  assert.match(report, /\* Signal note: \[EU Reach\] = /u);
  assert.match(report, /\* Signal note: \[Evergreen\] = /u);
  assert.match(report, /\* Signal note: \[Low Delivery\] = /u);

  // Structured-only page uses structured rule_line & caveat_line verbatim
  const structuredOnly = formatAdSearchReport({
    items: [
      {
        archive_id: '301',
        brand_names: ['Alpha'],
        media_kind: 'video',
        delivery_status: 'active',
        active_days: 19,
        signal: {
          tier: 'challenger',
          badge: 'Breakout',
          label: 'Breakout',
          rule_line: 'Spots smaller brands achieving 3.0x+ outlier survival.',
          caveat_line: 'Excludes private ROAS.',
        },
        headline: 'Cold hook winner',
      },
    ],
  });
  assert.match(structuredOnly, /\[Breakout\]/u);
  assert.match(
    structuredOnly,
    /\* Signal note: \[Breakout\] = Spots smaller brands achieving 3\.0x\+ outlier survival\. \(Excludes private ROAS\.\)/u,
  );
});

test('formatAdDetailReport renders matched signals and single-line ASCII scene-cut rhythm bar', () => {
  const detailWithCuts = formatAdDetailReport({
    archive_id: '555001',
    brand_name: 'GlowLab',
    delivery_status: 'active',
    active_days: 42,
    duration_ms: 20_000,
    headline: '3-second morning routine',
    landing_url: 'https://glowlab.example/quiz',
    is_scaling_winner: true,
    active_groups: 4,
    asset_active_span_days: 42,
    funnel_intent: 'direct_conversion',
    scene_cuts_sec: [1.1, 2.4, 4.2, 8.5, 13.0, 16.5],
  });
  assert.match(detailWithCuts, /Signals: \[Scaling 42d·4v\] \[Direct Offer\] \[Fast Hook\] \[Medium Pace · 2\.9s\/shot · 6 cuts\]/u);
  assert.match(
    detailWithCuts,
    /Scene-cut rhythm: 0s \[[|-]{24}\] 20\.0s \(Medium Pace, 6 cuts, 3 in 0-5s, avg 2\.9s\/shot\)/u,
  );
  assert.match(detailWithCuts, /\* Signal note: \[Scaling\] = /u);
  assert.match(detailWithCuts, /\* Signal note: \[Fast Hook\] = /u);

  // Structured signals + precomputed cut stats without scene_cuts_sec array (no fabricated bar positions)
  const detailPrecomputed = formatAdDetailReport({
    archive_id: '555002',
    brand_name: 'PaceBrand',
    delivery_status: 'active',
    active_days: 15,
    cut_count: 10,
    hook_cut_count_5s: 4,
    avg_shot_duration_sec: 1.8,
    signals: [
      {
        tier: 'hook_cuts',
        badge: 'Fast Hook',
        label: 'Fast Hook',
        fact_line: 'Features 4 physical scene cuts inside the first 5 seconds.',
        rule_line: 'Opening 5s contains 3+ physical cuts.',
        caveat_line: 'Counts physical camera changes only.',
      },
    ],
  });
  assert.match(detailPrecomputed, /Signals: \[Fast Hook\]/u);
  assert.match(detailPrecomputed, /  - Fast Hook: Features 4 physical scene cuts inside the first 5 seconds\./u);
  assert.match(detailPrecomputed, /Scene-cut rhythm: Fast-Paced, 10 cuts, 4 in 0-5s, avg 1\.8s\/shot$/mu);

  // Only scene_cuts_sec present (without duration_ms) still renders an honest ASCII rhythm bar
  const detailCutsOnly = formatAdDetailReport({
    archive_id: '555003',
    brand_name: 'CutOnly',
    delivery_status: 'active',
    active_days: 10,
    scene_cuts_sec: [1.0, 2.5, 4.5, 9.0, 14.5],
  });
  assert.match(detailCutsOnly, /Signals: \[Fast Hook\]/u);
  assert.match(
    detailCutsOnly,
    /Scene-cut rhythm: 0s \[[|-]{24}\] 14\.5s \(5 cuts, 3 in 0-5s\)/u,
  );
});

test('runAdsCommand treats --query help as a literal search term and classifies invalid ads args as postplus_invalid_arguments', async () => {
  await setupSession();
  let capturedBody: Record<string, unknown> | null = null;
  globalThis.fetch = async (_input, init) => {
    capturedBody = init?.body ? (JSON.parse(String(init.body)) as Record<string, unknown>) : null;
    return Response.json({ strict_count: 0, items: [] });
  };
  const originalWrite = process.stdout.write.bind(process.stdout);
  let stdout = '';
  process.stdout.write = ((chunk: unknown) => {
    stdout += String(chunk);
    return true;
  }) as typeof process.stdout.write;
  try {
    assert.equal(await runAdsCommand(['search', '--query', 'help', '--json']), 0);
    assert.equal(capturedBody?.query, 'help');
    assert.equal(JSON.parse(stdout).strict_count, 0);
  } finally {
    process.stdout.write = originalWrite;
  }

  const invalidInvocations: Array<{ args: string[]; helpCommand: string }> = [
    { args: ['search', '--query', 'a', '--query', 'b'], helpCommand: 'postplus ads search' },
    { args: ['search', '--query', 'a', '--limit', '5', '--limit', '10'], helpCommand: 'postplus ads search' },
    { args: ['stats', '--no-winner-lift', '--include-winner-lift', 'true'], helpCommand: 'postplus ads stats' },
    { args: ['show', 'abc123'], helpCommand: 'postplus ads show' },
    {
      args: ['search', '--brands', Array.from({ length: 21 }, (_, idx) => `b${idx}`).join(',')],
      helpCommand: 'postplus ads search',
    },
  ];
  for (const { args, helpCommand } of invalidInvocations) {
    try {
      parseAdsCommand(args);
      assert.fail(`Expected parseAdsCommand(${args.join(' ')}) to throw`);
    } catch (error) {
      const fact = toFailureFact(error, { stage: 'ads', helpCommand });
      assert.equal(fact.code, 'postplus_invalid_arguments', args.join(' '));
      assert.equal(fact.action, `Run ${helpCommand} --help.`, args.join(' '));
    }
  }
});

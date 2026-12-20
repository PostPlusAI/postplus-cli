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

test('parseAdsCommand accepts --sort recommended and rejects unknown sorts', () => {
  const browse = parseAdsCommand(['search', '--category', 'beauty-personal-care', '--sort', 'recommended']);
  assert.equal(browse.subcommand, 'search');
  assert.equal((browse.body as { sort?: string }).sort, 'recommended');

  const withQuery = parseAdsCommand(['search', '--query', 'man running', '--sort', 'recommended']);
  assert.equal((withQuery.body as { sort?: string }).sort, 'recommended');

  assert.throws(
    () => parseAdsCommand(['search', '--query', 'x', '--sort', 'popular']),
    /--sort must be one of: relevance, recommended, recent, active_days\./u,
  );
});

test('ads search help documents --sort recommended and its query-to-relevance equivalence', async () => {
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
  assert.match(stdout, /--sort relevance\|recommended\|recent\|active_days/u);
  assert.match(stdout, /--sort recommended\s+Browse discovery score/u);
  assert.match(stdout, /When --query is non-empty,\s+recommended is equivalent to relevance\./u);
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
  assert.match(
    formatAdSearchReport({
      strict_count: 1,
      items: [{ archive_id: '101', brand_names: ['Acme'], media_kind: 'image', delivery_status: 'active', active_days: 7, headline: 'Buy now' }],
    }),
    /\[101\] Acme \| image \| active \| active_days=7d \| Buy now/u,
  );
  assert.match(
    formatAdDetailReport({ archive_id: '101', brand_name: 'Acme', delivery_status: 'active', active_days: 7, landing_url: 'https://acme.example' }),
    /PostPlus Ad 101.*Landing URL: https:\/\/acme\.example/su,
  );
  assert.match(
    formatAdTaxonomyReport({ fields: [{ id: 'hook_mechanism', domain: 'hook' }] }),
    /Fields: 1.*hook_mechanism \(hook\)/su,
  );
  assert.match(
    formatAdAnalyticsReport({ scope_summary: { total_ads: 3, tagged_ads: 2, active_brands: 1, unique_creatives: 3 } }),
    /Small sample \(< 5 ads\)/u,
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

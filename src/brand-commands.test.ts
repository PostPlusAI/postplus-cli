import assert from 'node:assert/strict';
import { mkdtemp, readFile, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { resolve } from 'node:path';
import test, { afterEach } from 'node:test';

import { parseBrandCommand, runBrandCommand } from './brand-commands.js';
import { PostPlusClientUpgradeRequiredError } from './client-compatibility.js';
import { PostPlusFailure, toFailureFact } from './failure-contract.js';
import { HostedProductRequestError } from './hosted-command-runtime.js';
import { setLocalSession } from './local-state.js';

const tempDirs: string[] = [];
const originalConfigDir = process.env.POSTPLUS_CONFIG_DIR;
const originalFetch = globalThis.fetch;

async function setupSession(): Promise<string> {
  const dir = await mkdtemp(resolve(tmpdir(), 'postplus-brand-test-'));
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

test('parseBrandCommand builds exact BFF library payloads and validates inputs pre-network', async () => {
  const dir = await setupSession();
  const brandId = '11111111-2222-4333-8444-555555555555';
  const versionId = 'aaaaaaaa-bbbb-4ccc-8ddd-eeeeeeeeeeee';

  const preview = await parseBrandCommand(['preview', '--url', 'https://acme.example']);
  assert.deepEqual(preview.body, {
    action: 'preview_brand_website',
    website: 'https://acme.example',
  });

  const list = await parseBrandCommand(['list', '--query', 'acme', '--cursor', versionId, '--limit', '12', '--json']);
  assert.deepEqual(list.body, {
    action: 'brands',
    q: 'acme',
    before: versionId,
    limit: 12,
  });
  assert.equal(list.json, true);

  const show = await parseBrandCommand(['show', brandId]);
  assert.deepEqual(show.body, {
    action: 'brand',
    brand_id: brandId,
  });

  const showSections = await parseBrandCommand(['show', brandId, '--version', versionId, '--sections', 'facts,visual']);
  assert.deepEqual(showSections.body, {
    action: 'resolve_brand',
    brand_id: brandId,
    version_id: versionId,
    sections: ['facts', 'visual'],
  });

  const contentFile = resolve(dir, 'brand.json');
  await writeFile(contentFile, JSON.stringify({ facts: { tagline: 'Built to last' } }));

  const saveCurrent = await parseBrandCommand(['save', brandId, '--revision', '3', '--file', contentFile]);
  assert.deepEqual(saveCurrent.body, {
    action: 'save_current_brand',
    brand_id: brandId,
    expected_revision: 3,
    content: { facts: { tagline: 'Built to last' } },
  });

  const saveDraft = await parseBrandCommand(['save', brandId, '--revision', '3', '--file', contentFile, '--draft']);
  assert.deepEqual(saveDraft.body, {
    action: 'save_brand',
    brand_id: brandId,
    expected_revision: 3,
    content: { facts: { tagline: 'Built to last' } },
  });

  await assert.rejects(() => parseBrandCommand(['preview', '--url', 'http://acme.example']), /HTTPS/u);
  await assert.rejects(() => parseBrandCommand(['preview', '--url', 'https://acme.example?token=secret']), /HTTPS without userinfo or secret/u);
  await assert.rejects(() => parseBrandCommand(['list', '--limit', '0']), /integer from 1 to 48/u);
  await assert.rejects(() => parseBrandCommand(['show', 'not-a-uuid']), /valid UUID/u);
  await assert.rejects(() => parseBrandCommand(['show', brandId, '--sections', 'facts,invalid']), /facts, voice, visual/u);
  await assert.rejects(() => parseBrandCommand(['save', brandId, '--file', contentFile]), /--revision/u);
  await assert.rejects(() => parseBrandCommand(['save', brandId, '--revision', '1', '--file', resolve(dir, 'missing.json')]), /Failed to read JSON file/u);
});

test('brand help is offline and performs zero network calls', async () => {
  let fetchCalls = 0;
  globalThis.fetch = async () => {
    fetchCalls += 1;
    throw new Error('offline help must not connect');
  };
  const originalWrite = process.stdout.write.bind(process.stdout);
  let stdout = '';
  process.stdout.write = ((chunk: unknown) => {
    stdout += String(chunk);
    return true;
  }) as typeof process.stdout.write;
  try {
    for (const args of [[], ['--help'], ['preview', '--help'], ['list', '-h'], ['show', 'help'], ['save', '--help']]) {
      assert.equal(await runBrandCommand(args), 0);
    }
    assert.match(stdout, /postplus brand preview/u);
    assert.match(stdout, /postplus brand save/u);
    assert.equal(fetchCalls, 0);
  } finally {
    process.stdout.write = originalWrite;
  }
});

test('runBrandCommand routes to /api/postplus-cli/library and handles revision conflicts and write uncertainty cleanly', async () => {
  const dir = await setupSession();
  const brandId = '11111111-2222-4333-8444-555555555555';
  const contentFile = resolve(dir, 'brand.json');
  await writeFile(contentFile, JSON.stringify({ facts: { name: 'Acme' } }));

  const requests: Array<{ url: string; body: Record<string, unknown> }> = [];
  globalThis.fetch = async (input, init) => {
    const body = JSON.parse(String(init?.body)) as Record<string, unknown>;
    requests.push({ url: String(input), body });
    return Response.json({
      brands: [{ id: brandId, name: 'Acme', revision: 4 }],
    });
  };

  const originalWrite = process.stdout.write.bind(process.stdout);
  let stdout = '';
  process.stdout.write = ((chunk: unknown) => {
    stdout += String(chunk);
    return true;
  }) as typeof process.stdout.write;

  try {
    const outputFile = resolve(dir, 'brands.json');
    assert.equal(await runBrandCommand(['list', '--json', '--output', outputFile]), 0);
    assert.equal(requests[0]?.url, 'https://postplus.test/api/postplus-cli/library');
    assert.equal(JSON.parse(stdout).brands[0].id, brandId);
    assert.equal(JSON.parse(await readFile(outputFile, 'utf8')).brands[0].revision, 4);
  } finally {
    process.stdout.write = originalWrite;
  }

  // Revision conflict (409) surfaces structured product error without fallback.
  globalThis.fetch = async () =>
    Response.json(
      { code: 'brand_revision_conflict', message: 'Expected revision 3, current revision is 4.' },
      { status: 409 },
    );
  await assert.rejects(
    () => runBrandCommand(['save', brandId, '--revision', '3', '--file', contentFile]),
    (err: unknown) => err instanceof HostedProductRequestError && err.productError.code === 'brand_revision_conflict',
  );

  // Network/TLS failure on save emits explicit write-uncertainty failure instructing exact retry.
  globalThis.fetch = async () => {
    throw new TypeError('fetch failed', { cause: { code: 'ECONNRESET' } });
  };
  await assert.rejects(
    () => runBrandCommand(['save', brandId, '--revision', '4', '--file', contentFile]),
    (err: unknown) =>
      err instanceof PostPlusFailure &&
      err.code === 'postplus_cli_cloud_transport_failed' &&
      /Read the original brand ID.*exact same request and revision/u.test(err.details.action ?? ''),
  );

  // 426 upgrade error is preserved verbatim.
  globalThis.fetch = async () =>
    Response.json({ code: 'postplus_client_upgrade_required', error: 'Update client.' }, { status: 426 });
  await assert.rejects(
    () => runBrandCommand(['list']),
    (err: unknown) => err instanceof PostPlusClientUpgradeRequiredError,
  );
});

test('runBrandCommand treats --query help as a literal query, maps object userAction to action, and classifies invalid brand args', async () => {
  await setupSession();
  const brandId = '11111111-2222-4333-8444-555555555555';
  let capturedBody: Record<string, unknown> | null = null;
  globalThis.fetch = async (_input, init) => {
    capturedBody = init?.body ? (JSON.parse(String(init.body)) as Record<string, unknown>) : null;
    return Response.json({ brands: [] });
  };

  const originalWrite = process.stdout.write.bind(process.stdout);
  let stdout = '';
  process.stdout.write = ((chunk: unknown) => {
    stdout += String(chunk);
    return true;
  }) as typeof process.stdout.write;
  try {
    assert.equal(await runBrandCommand(['list', '--query', 'help', '--json']), 0);
    assert.equal(capturedBody?.q, 'help');
    assert.deepEqual(JSON.parse(stdout), { brands: [] });
  } finally {
    process.stdout.write = originalWrite;
  }

  globalThis.fetch = async () =>
    Response.json(
      {
        code: 'insufficient_credits',
        message: 'Insufficient credits.',
        userAction: { label: 'Top up', type: 'open_url', url: 'https://postplus.test/billing' },
      },
      { status: 402 },
    );
  await assert.rejects(
    () => runBrandCommand(['preview', '--url', 'https://acme.example']),
    (err: unknown) =>
      err instanceof HostedProductRequestError &&
      'action' in err &&
      (err as { action?: string }).action === 'Top up: https://postplus.test/billing',
  );

  const invalidCases: Array<{ args: string[]; helpCommand: string }> = [
    { args: ['show', 'not-a-uuid'], helpCommand: 'postplus brand show' },
    { args: ['save', 'not-a-uuid', '--revision', '1', '--file', 'brand.json'], helpCommand: 'postplus brand save' },
    { args: ['save', brandId, '--revision', '1', '--revision', '2'], helpCommand: 'postplus brand save' },
  ];
  for (const { args, helpCommand } of invalidCases) {
    try {
      await parseBrandCommand(args);
      assert.fail(`Expected parseBrandCommand(${args.join(' ')}) to throw`);
    } catch (error) {
      const fact = toFailureFact(error, { stage: 'brand', helpCommand });
      assert.equal(fact.code, 'postplus_invalid_arguments', args.join(' '));
      assert.equal(fact.action, `Run ${helpCommand} --help.`, args.join(' '));
    }
  }
});

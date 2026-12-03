import assert from 'node:assert/strict';
import { execFile } from 'node:child_process';
import { mkdtemp, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { resolve } from 'node:path';
import test, { afterEach } from 'node:test';
import { promisify } from 'node:util';

import {
  fetchHostedAccountStatus,
  formatHostedAccountReport,
  runAccountCommand,
} from './account-commands.js';
import { PostPlusClientUpgradeRequiredError } from './client-compatibility.js';
import { setLocalSession } from './local-state.js';

const execFileAsync = promisify(execFile);
const tempDirs: string[] = [];
const originalConfigDir = process.env.POSTPLUS_CONFIG_DIR;
const originalFetch = globalThis.fetch;

async function setupSession(): Promise<string> {
  const dir = await mkdtemp(resolve(tmpdir(), 'postplus-account-test-'));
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

test('account help is offline and performs zero network calls', async () => {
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
    for (const args of [['--help'], ['-h'], ['help']]) {
      assert.equal(await runAccountCommand(args), 0);
    }
    assert.match(stdout, /postplus account \[--json\]/u);
    assert.equal(fetchCalls, 0);
  } finally {
    process.stdout.write = originalWrite;
  }
});

test('fetchHostedAccountStatus reads GET /api/postplus-cli/hosted/account and sanitizes unsafe URLs', async () => {
  await setupSession();
  globalThis.fetch = async (input, init) => {
    assert.equal(String(input), 'https://postplus.test/api/postplus-cli/hosted/account');
    assert.equal(init?.method, 'GET');
    return Response.json({
      accountId: 'account_1',
      accountType: 'team',
      accountName: 'Acme',
      accountSlug: 'acme',
      subscriptionStatus: 'active',
      subscriptionTier: 'pro',
      cliAccessGranted: true,
      accessReason: null,
      availableCredits: 88,
      reservedCredits: 2.5,
      upgradeUrl: 'javascript:alert(1)',
      topUpUrl: 'https://postplus.test/billing/top-up',
    });
  };

  const report = await fetchHostedAccountStatus();
  assert.deepEqual(report, {
    accountId: 'account_1',
    accountType: 'team',
    accountName: 'Acme',
    accountSlug: 'acme',
    subscriptionStatus: 'active',
    subscriptionTier: 'pro',
    cliAccessGranted: true,
    accessReason: null,
    availableCredits: 88,
    reservedCredits: 2.5,
    upgradeUrl: null,
    topUpUrl: 'https://postplus.test/billing/top-up',
  });

  const text = formatHostedAccountReport(report);
  assert.match(text, /Account: Acme \(team\)/u);
  assert.match(text, /Subscription: pro \(active\)/u);
  assert.match(text, /CLI\/MCP access: granted/u);
  assert.match(text, /Top-Up available credits: 88/u);
  assert.match(text, /Reserved \(in-flight\): 2\.5 credits/u);
  assert.match(text, /Top-Up URL: https:\/\/postplus\.test\/billing\/top-up/u);
  assert.doesNotMatch(text, /Upgrade URL/u);
});

test('fetchHostedAccountStatus fails fast without fabricated fallback when endpoint fails or returns 426', async () => {
  await setupSession();

  globalThis.fetch = async () =>
    Response.json({ code: 'not_found', error: 'Endpoint unavailable.' }, { status: 404 });
  await assert.rejects(
    () => fetchHostedAccountStatus(),
    (err: unknown) => err instanceof Error && /Endpoint unavailable/u.test(err.message),
  );

  globalThis.fetch = async () =>
    Response.json({ code: 'postplus_client_upgrade_required', error: 'Update required.' }, { status: 426 });
  await assert.rejects(
    () => fetchHostedAccountStatus(),
    (err: unknown) => err instanceof PostPlusClientUpgradeRequiredError,
  );

  globalThis.fetch = async () => Response.json(['invalid-array']);
  await assert.rejects(
    () => fetchHostedAccountStatus(),
    /invalid account response/u,
  );
});

test('deprecated balance alias emits deprecation notice on stderr while keeping --json stdout pure, and is quiet on --help', async () => {
  await setupSession();
  const payload = {
    accountId: 'account_1',
    accountType: 'team',
    accountName: 'Acme',
    subscriptionStatus: 'active',
    cliAccessGranted: true,
    availableCredits: 15,
    reservedCredits: 0,
  };
  const stub = `globalThis.fetch = async () => Response.json(${JSON.stringify(payload)});`;

  const jsonRun = await execFileAsync(process.execPath, [
    '--import',
    `data:text/javascript,${encodeURIComponent(stub)}`,
    'build/index.js',
    'balance',
    '--json',
  ]);
  assert.match(jsonRun.stderr, /Deprecation: `postplus balance` has been replaced by `postplus account`\./u);
  assert.equal(JSON.parse(jsonRun.stdout).availableCredits, 15);

  const helpRun = await execFileAsync(process.execPath, ['build/index.js', 'balance', '--help']);
  assert.equal(helpRun.stderr, '');
  assert.match(helpRun.stdout, /postplus account \[--json\]/u);
});

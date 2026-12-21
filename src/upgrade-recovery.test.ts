import assert from 'node:assert/strict';
import { execFile } from 'node:child_process';
import { mkdtemp, readFile, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import path from 'node:path';
import test from 'node:test';
import { promisify } from 'node:util';

import { readLocalConfig, setLocalSession } from './local-state.js';

const execFileAsync = promisify(execFile);

const ACCOUNT_ONE = {
  accountId: 'account_1',
  accountName: 'Acme',
  accountSlug: 'acme',
  accountType: 'team' as const,
  apiBaseUrl: 'https://postplus.test',
  cliSessionToken: 'cli-session-token-1',
  sessionExpiresAt: null,
  userEmail: 'agent@example.com',
  userId: 'user_1',
};

function buildMockFetchCode(scenario: string, statePath: string): string {
  return `
    import { readFileSync, writeFileSync } from 'node:fs';
    const statePath = ${JSON.stringify(statePath)};
    const scenario = ${JSON.stringify(scenario)};
    globalThis.fetch = async (input, init) => {
      const state = JSON.parse(readFileSync(statePath, 'utf8'));
      const url = String(input);
      state.calls.push({ url, method: init?.method ?? 'GET' });
      const shouldReject = !state.rejected || scenario === 'repeat';
      if (shouldReject) {
        state.rejected = true;
        writeFileSync(statePath, JSON.stringify(state));
        return new Response(
          JSON.stringify({
            code: 'postplus_client_upgrade_required',
            error: 'Please update the client.',
            compatibility: {
              upgrade: {
                cli: { required: true },
                skills: { required: false },
                restartAgentSession: false,
              },
            },
          }),
          { status: 426, headers: { 'content-type': 'application/json' } },
        );
      }
      writeFileSync(statePath, JSON.stringify(state));
      if (url.endsWith('/api/postplus-cli/hosted/account')) {
        return new Response(
          JSON.stringify({
            accountId: 'account_1',
            accountType: 'team',
            accountName: 'Acme',
            availableCredits: 42,
            reservedCredits: 0,
            subscriptionStatus: 'active',
          }),
          { status: 200, headers: { 'content-type': 'application/json' } },
        );
      }
      if (url.endsWith('/api/postplus-cli/hosted/runs')) {
        return new Response(JSON.stringify({ runs: [] }), {
          status: 200,
          headers: { 'content-type': 'application/json' },
        });
      }
      if (url.endsWith('/api/postplus-cli/workspaces')) {
        return new Response(
          JSON.stringify({
            accountId: 'account_2',
            accountName: 'Beta',
            accountSlug: 'beta',
            accountType: 'team',
            cliSessionToken: 'cli-session-token-2',
            sessionExpiresAt: 1_900_000_000,
            userEmail: 'agent@example.com',
            userId: 'user_1',
          }),
          { status: 200, headers: { 'content-type': 'application/json' } },
        );
      }
      if (url.endsWith('/api/search')) {
        return new Response(JSON.stringify({ strict_count: 0, items: [] }), {
          status: 200,
          headers: { 'content-type': 'application/json' },
        });
      }
      if (url.endsWith('/api/ad-library/boards')) {
        return new Response(
          JSON.stringify({
            schema_version: 1,
            view: 'overview',
            boards: [],
            saved_archive_ids: [],
            total_saved_count: 0,
          }),
          {
            status: 200,
            headers: { 'content-type': 'application/json' },
          },
        );
      }
      if (url.endsWith('/api/postplus-cli/library')) {
        return new Response(JSON.stringify({ brands: [] }), {
          status: 200,
          headers: { 'content-type': 'application/json' },
        });
      }
      return new Response(JSON.stringify({ error: 'unexpected url' }), {
        status: 404,
        headers: { 'content-type': 'application/json' },
      });
    };
  `;
}

async function writeUpdateMock(
  mockPath: string,
  statePath: string,
  failUpdate: boolean,
): Promise<void> {
  await writeFile(
    mockPath,
    `
    import { readFileSync, writeFileSync } from 'node:fs';
    if (process.argv[2] === 'update') {
      const statePath = ${JSON.stringify(statePath)};
      const state = JSON.parse(readFileSync(statePath, 'utf8'));
      state.updates += 1;
      writeFileSync(statePath, JSON.stringify(state));
      if (${failUpdate ? 'true' : 'false'}) {
        process.stderr.write('simulated installer failure\\n');
        process.exit(1);
      }
      process.stdout.write(JSON.stringify({ ok: true, cliUpdated: true }) + '\\n');
      process.exit(0);
    }
    `,
  );
}

for (const scenario of ['account', 'runs', 'workspace', 'ads', 'boards', 'brand'] as const) {
  test(`real CLI 426 update-and-replay succeeds for surviving command: ${scenario}`, async (t) => {
    const root = await mkdtemp(path.join(tmpdir(), `postplus-upgrade-${scenario}-`));
    t.after(() => rm(root, { recursive: true, force: true }));
    const configDir = path.join(root, 'config');
    const oldConfig = process.env.POSTPLUS_CONFIG_DIR;
    process.env.POSTPLUS_CONFIG_DIR = configDir;
    try {
      await setLocalSession(ACCOUNT_ONE);

      const statePath = path.join(root, 'state.json');
      const fetchMockPath = path.join(root, 'fetch-mock.mjs');
      const updateMockPath = path.join(root, 'update-mock.mjs');
      await writeFile(statePath, JSON.stringify({ calls: [], updates: 0, rejected: false }));
      await writeFile(fetchMockPath, buildMockFetchCode(scenario, statePath));
      await writeUpdateMock(updateMockPath, statePath, false);

      const argsByScenario: Record<typeof scenario, string[]> = {
        account: ['account', '--json'],
        runs: ['runs', 'list', '--json'],
        workspace: ['workspace', 'use', 'account_2', '--json'],
        ads: ['ads', 'search', '--query', 'skincare', '--json'],
        boards: ['boards', 'list', '--json'],
        brand: ['brand', 'list', '--json'],
      };

      const { stdout } = await execFileAsync(
        process.execPath,
        ['--import', fetchMockPath, 'build/index.js', ...argsByScenario[scenario]],
        {
          env: {
            ...process.env,
            POSTPLUS_CONFIG_DIR: configDir,
            POSTPLUS_CLIENT_RECOVERY_ATTEMPT: '',
            NODE_OPTIONS: `--import=${JSON.stringify(fetchMockPath)} --import=${JSON.stringify(updateMockPath)}`,
          },
        },
      );

      const parsed = JSON.parse(stdout);
      assert.equal(typeof parsed, 'object');
      const state = JSON.parse(await readFile(statePath, 'utf8'));
      assert.equal(state.calls.length, 2, 'initial 426 call + single replay after update');
      assert.equal(state.updates, 1);
      if (scenario === 'workspace') {
        assert.equal((await readLocalConfig())?.accountId, 'account_2');
      }
    } finally {
      if (oldConfig === undefined) delete process.env.POSTPLUS_CONFIG_DIR;
      else process.env.POSTPLUS_CONFIG_DIR = oldConfig;
    }
  });
}

test('real CLI 426 recovery fails cleanly when update fails or repeat 426 persists', async (t) => {
  for (const mode of ['update-fails', 'repeat'] as const) {
    const root = await mkdtemp(path.join(tmpdir(), `postplus-upgrade-${mode}-`));
    t.after(() => rm(root, { recursive: true, force: true }));
    const configDir = path.join(root, 'config');
    const oldConfig = process.env.POSTPLUS_CONFIG_DIR;
    process.env.POSTPLUS_CONFIG_DIR = configDir;
    try {
      await setLocalSession(ACCOUNT_ONE);
      const statePath = path.join(root, 'state.json');
      const fetchMockPath = path.join(root, 'fetch-mock.mjs');
      const updateMockPath = path.join(root, 'update-mock.mjs');
      await writeFile(statePath, JSON.stringify({ calls: [], updates: 0, rejected: false }));
      await writeFile(fetchMockPath, buildMockFetchCode(mode, statePath));
      await writeUpdateMock(updateMockPath, statePath, mode === 'update-fails');

      await assert.rejects(
        execFileAsync(
          process.execPath,
          ['--import', fetchMockPath, 'build/index.js', 'account', '--json'],
          {
            env: {
              ...process.env,
              POSTPLUS_CONFIG_DIR: configDir,
              POSTPLUS_CLIENT_RECOVERY_ATTEMPT: '',
              NODE_OPTIONS: `--import=${JSON.stringify(fetchMockPath)} --import=${JSON.stringify(updateMockPath)}`,
            },
          },
        ),
        (err: unknown) => (err as { code?: number }).code === 1,
      );

      const state = JSON.parse(await readFile(statePath, 'utf8'));
      assert.equal(state.updates, 1);
      assert.equal(state.calls.length, mode === 'update-fails' ? 1 : 2);
    } finally {
      if (oldConfig === undefined) delete process.env.POSTPLUS_CONFIG_DIR;
      else process.env.POSTPLUS_CONFIG_DIR = oldConfig;
    }
  }
});

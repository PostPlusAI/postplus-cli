import assert from 'node:assert/strict';
import { execFile } from 'node:child_process';
import { chmod, mkdtemp, readFile, readdir, rm, stat, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join, resolve } from 'node:path';
import { promisify } from 'node:util';
import test from 'node:test';
import { buildVerbTargetIndex } from './hosted-manifest-index.js';

const exec = promisify(execFile);
const cli = resolve('build/index.js');

const paths: string[][] = [
  [],
  ...[
    'doctor',
    'status',
    'list',
    'version',
    'install',
    'update',
    'uninstall',
    'auth',
    'skills',
    'account',
    'balance',
    'workspace',
    'runs',
    'ads',
    'boards',
    'brand',
    'media',
  ].map((x) => [x]),
  ...['login', 'refresh', 'revoke', 'status', 'validate', 'logout'].map((x) => ['auth', x]),
  ...['status', 'list', 'use'].map((x) => ['workspace', x]),
  ...['search', 'similar', 'show', 'taxonomy', 'stats'].map((x) => ['ads', x]),
  ...['list', 'create', 'show', 'add', 'remove'].map((x) => ['boards', x]),
  ...['preview', 'list', 'show', 'save'].map((x) => ['brand', x]),
  ['skills', 'verify'],
  ['runs', 'list'],
  ['runs', 'show'],
  ['media', 'schema'],
  ['media', 'estimate'],
  ['media', 'poll'],
  ['media', 'upload'],
  ['media', 'download'],
];
for (const [verb, targets] of buildVerbTargetIndex('media')) {
  paths.push(['media', verb]);
  for (const target of targets.keys()) paths.push(['media', verb, target]);
}

test('every public help path and alias is offline and leaves account state untouched', async () => {
  const directory = await mkdtemp(join(tmpdir(), 'postplus-help-'));
  const config = join(directory, 'config.json');
  const guard = join(directory, 'offline.mjs');
  await writeFile(config, '{broken-on-purpose', { mode: 0o644 });
  await writeFile(
    guard,
    `import net from 'node:net'; import http from 'node:http'; import https from 'node:https'; import tls from 'node:tls'; import {syncBuiltinESMExports} from 'node:module'; const deny=()=>{throw new Error('Help attempted network access');}; globalThis.fetch=deny; net.Socket.prototype.connect=deny; http.request=deny; https.request=deny; tls.connect=deny; syncBuiltinESMExports();`,
  );
  const initial = await stat(config);
  const env = {
    ...process.env,
    HOME: directory,
    POSTPLUS_CONFIG_DIR: directory,
    POSTPLUS_ACCESS_TOKEN: '',
    POSTPLUS_REFRESH_TOKEN: '',
    NODE_USE_ENV_PROXY: '0',
    NODE_OPTIONS: '',
    https_proxy: 'unsupported://help-must-not-connect',
    HTTPS_PROXY: 'unsupported://help-must-not-connect',
  };
  try {
    const cases = [
      ...paths.flatMap((p) => [[...p, '--help'], [...p, '-h'], ['help', ...p]]),
      ['list'],
      ['list', '--json'],
    ];
    for (let i = 0; i < cases.length; i += 4) {
      await Promise.all(
        cases.slice(i, i + 4).map(async (args) => {
          const { stdout, stderr } = await exec(process.execPath, ['--import', guard, cli, ...args], {
            env,
            timeout: 30000,
            maxBuffer: 1024 * 1024,
          });
          assert.match(stdout, /postplus/i, args.join(' '));
          assert.equal(stderr, '', args.join(' '));
        }),
      );
    }
    assert.equal(await readFile(config, 'utf8'), '{broken-on-purpose');
    assert.equal((await stat(config)).mode, initial.mode);
    assert.deepEqual((await readdir(directory)).sort(), ['config.json', 'offline.mjs']);
  } finally {
    await rm(directory, { recursive: true, force: true });
  }
});

test('bundled discovery is available even when the account config location is unusable', async (t) => {
  const directory = await mkdtemp(join(tmpdir(), 'postplus-discovery-config-'));
  t.after(() => rm(directory, { recursive: true, force: true }));
  const occupied = join(directory, 'occupied');
  await writeFile(occupied, 'Keep this existing file.');
  const env = { ...process.env, HOME: directory, POSTPLUS_CONFIG_DIR: occupied };
  for (const args of [['list'], ['list', '--json']]) {
    const { stdout, stderr } = await exec(process.execPath, [cli, ...args], { env });
    assert.equal(stderr, '');
    assert.ok(stdout.length > 0);
    if (args.includes('--json')) assert.ok(JSON.parse(stdout).skills.length > 0);
  }
  await assert.rejects(exec(process.execPath, [cli, 'status', '--json'], { env }));
  assert.equal(await readFile(occupied, 'utf8'), 'Keep this existing file.');
  assert.deepEqual(await readdir(directory), ['occupied']);
});

test('invalid options suggest the nearest valid command help and diagnostics explain scope', async (t) => {
  const directory = await mkdtemp(join(tmpdir(), 'postplus-help-errors-'));
  t.after(() => rm(directory, { recursive: true, force: true }));
  const options = {
    env: {
      ...process.env,
      HOME: directory,
      POSTPLUS_CONFIG_DIR: directory,
      POSTPLUS_ACCESS_TOKEN: '',
      POSTPLUS_REFRESH_TOKEN: '',
    },
  };
  for (const p of [['doctor'], ['auth', 'status'], ['skills', 'verify'], ['runs', 'list'], ['ads', 'search'], ['boards', 'list'], ['brand', 'list'], ['account']]) {
    await assert.rejects(exec(process.execPath, [cli, ...p, '--not-an-option', '--json'], options), (error: any) => {
      const failure = JSON.parse(error.stdout).error;
      assert.equal(failure.code, 'postplus_invalid_arguments');
      assert.equal(failure.action, `Run postplus ${p.join(' ')} --help.`);
      return true;
    });
  }
  const { stdout } = await exec(process.execPath, [cli, 'doctor', '--help', '--json'], options);
  const help = JSON.parse(stdout);
  assert.equal(help.checks.length, 6);
  assert.equal(help.examples.length, 2);
  assert.match(help.related, /status includes doctor/);
  assert.match(help.results, /does not guarantee/);
  assert.match(help.next, /skills verify/);
});

test('unknown public subcommands return one JSON failure and a valid family help action', async () => {
  for (const command of ['ads', 'boards', 'brand', 'media', 'runs']) {
    await assert.rejects(exec(process.execPath, [cli, command, 'not-a-command', '--json']), (error: any) => {
      const payload = JSON.parse(error.stdout);
      assert.equal(payload.ok, false, command);
      assert.equal(payload.error.code, 'postplus_invalid_arguments', command);
      assert.equal(payload.error.action, `Run postplus ${command} --help.`, command);
      return true;
    });
  }
});

test('all 6 retired top-level commands return postplus_cli_command_retired with migration guidance even with broken config', async (t) => {
  const directory = await mkdtemp(join(tmpdir(), 'postplus-retired-commands-'));
  t.after(() => rm(directory, { recursive: true, force: true }));
  const config = join(directory, 'config.json');
  await writeFile(config, '{broken-on-purpose', { mode: 0o644 });
  const env = { ...process.env, HOME: directory, POSTPLUS_CONFIG_DIR: directory };
  for (const retired of ['research', 'channels', 'ad-library', 'library', 'media-file', 'studio']) {
    for (const args of [
      [retired, '--json'],
      [retired, '--help', '--json'],
      ['help', retired, '--json'],
    ]) {
      await assert.rejects(exec(process.execPath, [cli, ...args], { env }), (error: any) => {
        assert.equal(error.code, 1, `${args.join(' ')}`);
        const payload = JSON.parse(error.stdout);
        assert.equal(payload.ok, false);
        assert.equal(payload.error.code, 'postplus_cli_command_retired');
        assert.equal(payload.error.stage, retired);
        assert.equal(payload.error.retryable, false);
        assert.ok(typeof payload.error.action === 'string' && payload.error.action.length > 0);
        return true;
      });
    }
  }
});

test('retired media verbs return postplus_cli_command_retired with migration guidance', async () => {
  for (const verb of ['create', 'analyze', 'transcribe', 'prepare']) {
    await assert.rejects(exec(process.execPath, [cli, 'media', verb, '--json']), (error: any) => {
      assert.equal(error.code, 1);
      const payload = JSON.parse(error.stdout);
      assert.equal(payload.ok, false);
      assert.equal(payload.error.code, 'postplus_cli_command_retired');
      assert.equal(payload.error.stage, 'media');
      assert.ok(typeof payload.error.action === 'string' && payload.error.action.length > 0);
      return true;
    });
  }
});

test('retired publish command is absent from the public CLI', async () => {
  await assert.rejects(exec(process.execPath, [cli, 'publish', '--json']), (error: any) => {
    const payload = JSON.parse(error.stdout);
    assert.equal(payload.error.code, 'postplus_unknown_command');
    assert.equal(payload.error.action, 'Run postplus --help.');
    return true;
  });
});

test('retired workflow commands are rejected as unknown top-level commands', async () => {
  await assert.rejects(exec(process.execPath, [cli, 'workflow', 'list', '--json']), (error: any) => {
    assert.equal(error.stderr, '');
    const failure = JSON.parse(error.stdout);
    assert.equal(failure.ok, false);
    assert.equal(failure.error.code, 'postplus_unknown_command');
    assert.match(failure.error.message, /Unknown command: workflow/u);
    assert.equal(failure.error.action, 'Run postplus --help.');
    return true;
  });
});

test('unauthenticated doctor preserves the login action and local checks in JSON', async (t) => {
  const directory = await mkdtemp(join(tmpdir(), 'postplus-no-session-'));
  t.after(() => rm(directory, { recursive: true, force: true }));
  await assert.rejects(
    exec(process.execPath, [cli, 'doctor', '--json'], {
      env: { ...process.env, POSTPLUS_CONFIG_DIR: directory, POSTPLUS_CLI_SESSION_TOKEN: '' },
    }),
    (error: any) => {
      const report = JSON.parse(error.stdout);
      const auth = report.checks.find((check: any) => check.id === 'remote_auth');
      assert.equal(auth.failure.code, 'postplus_auth_required');
      assert.equal(auth.failure.action, 'Run postplus auth login.');
      assert.ok(report.checks.some((check: any) => check.id === 'local_dependencies'));
      return true;
    },
  );
});

test('package discovery and maintenance help keep the original task without shared onboarding', async () => {
  const { stdout: top } = await exec(process.execPath, [cli, '--help']);
  const catalog = JSON.parse(await readFile('bundled-skills/skills/catalog.json', 'utf8'));
  assert.ok(top.includes(catalog.productBrief.paragraphs[0]));
  assert.match(top, /postplus install → postplus list/);
  assert.match(top, /postplus ads search/);
  assert.match(top, /postplus boards list/);
  assert.match(top, /postplus brand preview/);
  assert.match(top, /postplus media generate-image/);
  assert.match(top, /postplus account/);
  for (const retired of ['channels', 'library', 'ad-library', 'research', 'media-file', 'studio']) {
    assert.doesNotMatch(top, new RegExp(`postplus ${retired}\\b`, 'u'));
  }
  for (const command of ['install', 'update']) {
    const { stdout } = await exec(process.execPath, [cli, command, '--help', '--json']);
    const help = JSON.parse(stdout);
    assert.match(help.next, /Continue the original task/);
    assert.match(help.next, /Read the updated Skill/);
    assert.doesNotMatch(help.next, /new agent session|restart/i);
    assert.doesNotMatch(help.next, /Help me get started|postplus-shared/);
  }
});

test('all pre-network argument validation errors emit postplus_invalid_arguments with help action', async (t) => {
  const directory = await mkdtemp(join(tmpdir(), 'postplus-invalid-args-'));
  t.after(() => rm(directory, { recursive: true, force: true }));
  const brandFile = join(directory, 'brand.json');
  await writeFile(brandFile, JSON.stringify({ facts: { name: 'Acme' } }));
  const env = {
    ...process.env,
    HOME: directory,
    POSTPLUS_CONFIG_DIR: directory,
    POSTPLUS_ACCESS_TOKEN: '',
    POSTPLUS_REFRESH_TOKEN: '',
  };
  const brandUuid = '11111111-2222-4333-8444-555555555555';
  const twentyOneBrands = Array.from({ length: 21 }, (_, idx) => `b${idx}`).join(',');
  const cases: Array<{ args: string[]; expectedAction: string }> = [
    {
      args: ['ads', 'search', '--query', 'a', '--query', 'b', '--json'],
      expectedAction: 'Run postplus ads search --help.',
    },
    {
      args: ['ads', 'search', '--query', 'a', '--limit', '5', '--limit', '10', '--json'],
      expectedAction: 'Run postplus ads search --help.',
    },
    {
      args: ['ads', 'stats', '--no-winner-lift', '--include-winner-lift', 'true', '--json'],
      expectedAction: 'Run postplus ads stats --help.',
    },
    {
      args: ['ads', 'show', 'abc123', '--json'],
      expectedAction: 'Run postplus ads show --help.',
    },
    {
      args: ['ads', 'search', '--brands', twentyOneBrands, '--json'],
      expectedAction: 'Run postplus ads search --help.',
    },
    {
      args: ['boards', 'show', 'not-a-uuid', '--json'],
      expectedAction: 'Run postplus boards show --help.',
    },
    {
      args: ['boards', 'create', '--json'],
      expectedAction: 'Run postplus boards create --help.',
    },
    {
      args: ['boards', 'add', brandUuid, 'not-digits', '--json'],
      expectedAction: 'Run postplus boards add --help.',
    },
    {
      args: ['boards', 'remove', 'not-a-uuid', '12345', '--json'],
      expectedAction: 'Run postplus boards remove --help.',
    },
    {
      args: ['brand', 'show', 'not-a-uuid', '--json'],
      expectedAction: 'Run postplus brand show --help.',
    },
    {
      args: ['brand', 'save', 'not-a-uuid', '--revision', '1', '--file', brandFile, '--json'],
      expectedAction: 'Run postplus brand save --help.',
    },
    {
      args: ['brand', 'save', brandUuid, '--revision', '1', '--revision', '2', '--json'],
      expectedAction: 'Run postplus brand save --help.',
    },
    {
      args: ['media', 'estimate', 'not-an-endpoint', '--json'],
      expectedAction: 'Run postplus media estimate --help.',
    },
    {
      args: ['media', 'download', '--url', 'http://example.com/a.mp4', '--output-file', join(directory, 'out.mp4'), '--json'],
      expectedAction: 'Run postplus media download --help.',
    },
    {
      args: ['media', 'generate-image', 'image-gpt-image-2-text', '--prompt', 'hi', '--aspect-ratio', 'bogus', '--json'],
      expectedAction: 'Run postplus media generate-image image-gpt-image-2-text --help.',
    },
    {
      args: ['media', 'generate-image', 'image-gpt-image-2-edit', '--prompt', 'hi', '--reference-image', 'http://example.com/a.png', '--json'],
      expectedAction: 'Run postplus media generate-image image-gpt-image-2-edit --help.',
    },
  ];
  for (const { args, expectedAction } of cases) {
    await assert.rejects(exec(process.execPath, [cli, ...args], { env }), (error: any) => {
      assert.equal(error.code, 1, args.join(' '));
      assert.equal(error.stderr, '', args.join(' '));
      const payload = JSON.parse(error.stdout);
      assert.equal(payload.ok, false, args.join(' '));
      assert.equal(payload.error.code, 'postplus_invalid_arguments', args.join(' '));
      assert.equal(payload.error.action, expectedAction, args.join(' '));
      return true;
    });
  }
});

test('literal "help" passed as --query option value executes query and preserves config permission checks', async (t) => {
  const directory = await mkdtemp(join(tmpdir(), 'postplus-query-help-'));
  t.after(() => rm(directory, { recursive: true, force: true }));
  const configPath = join(directory, 'config.json');
  await writeFile(
    configPath,
    JSON.stringify({
      accountId: 'account_1',
      apiBaseUrl: 'https://postplus.test',
      cliSessionToken: 'fixture-session',
      userId: 'user_1',
    }),
    { mode: 0o600 },
  );
  const env = {
    ...process.env,
    HOME: directory,
    POSTPLUS_CONFIG_DIR: directory,
    POSTPLUS_ACCESS_TOKEN: '',
    POSTPLUS_REFRESH_TOKEN: '',
  };
  const stub = `globalThis.fetch = async (url, init) => {
    const body = init?.body ? JSON.parse(String(init.body)) : {};
    if (String(url).endsWith('/api/search')) {
      return Response.json({ strict_count: 1, echoedQuery: body.query, items: [] });
    }
    if (String(url).endsWith('/api/postplus-cli/library')) {
      return Response.json({ echoedQ: body.q, brands: [] });
    }
    return new Response('not found', { status: 404 });
  };`;
  const importUrl = `data:text/javascript,${encodeURIComponent(stub)}`;

  const adsRes = await exec(
    process.execPath,
    ['--import', importUrl, cli, 'ads', 'search', '--query', 'help', '--json'],
    { env },
  );
  assert.equal(adsRes.stderr, '');
  assert.equal(JSON.parse(adsRes.stdout).echoedQuery, 'help');

  const brandRes = await exec(
    process.execPath,
    ['--import', importUrl, cli, 'brand', 'list', '--query', 'help', '--json'],
    { env },
  );
  assert.equal(brandRes.stderr, '');
  assert.equal(JSON.parse(brandRes.stdout).echoedQ, 'help');

  // Verify index.ts does NOT skip assertConfigFilePermissions() when "help" is a flag value:
  // non-help invocations repair 0o644 config.json permissions back to 0o600.
  for (const args of [
    ['ads', 'search', '--query', 'help', '--json'],
    ['brand', 'list', '--query', 'help', '--json'],
  ]) {
    await chmod(configPath, 0o644);
    const repaired = await exec(process.execPath, ['--import', importUrl, cli, ...args], { env });
    assert.match(repaired.stderr, /repairing config file permissions/u, args.join(' '));
    assert.equal((await stat(configPath)).mode & 0o777, 0o600, args.join(' '));
  }
});

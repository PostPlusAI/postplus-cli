import assert from 'node:assert/strict';
import { mkdtemp, readFile, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { resolve } from 'node:path';
import test, { afterEach } from 'node:test';

import {
  formatBoardDetailReport,
  formatBoardsListReport,
  parseBoardsCommand,
  runBoardsCommand,
} from './boards-commands.js';
import { PostPlusClientUpgradeRequiredError } from './client-compatibility.js';
import { PostPlusFailure, toFailureFact } from './failure-contract.js';
import { HostedProductRequestError } from './hosted-command-runtime.js';
import { setLocalSession } from './local-state.js';

const tempDirs: string[] = [];
const originalConfigDir = process.env.POSTPLUS_CONFIG_DIR;
const originalFetch = globalThis.fetch;

const BOARD_UUID = '11111111-2222-4333-8444-555555555555';
const VERSION_UUID = 'aaaaaaaa-bbbb-4ccc-8ddd-eeeeeeeeeeee';

async function setupSession(): Promise<string> {
  const dir = await mkdtemp(resolve(tmpdir(), 'postplus-boards-test-'));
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

test('parseBoardsCommand builds exact /api/ad-library/boards requests across all 5 subcommands', () => {
  const list = parseBoardsCommand(['list', '--json']);
  assert.deepEqual(list, {
    subcommand: 'list',
    method: 'GET',
    path: '/api/ad-library/boards',
    json: true,
    output: null,
  });

  const create = parseBoardsCommand([
    'create',
    'Q1 UGC Hooks',
    '--description',
    'High-converting skincare hooks',
    '--private',
    '--output',
    'board.json',
  ]);
  assert.deepEqual(create, {
    subcommand: 'create',
    method: 'POST',
    path: '/api/ad-library/boards',
    body: {
      action: 'create',
      name: 'Q1 UGC Hooks',
      description: 'High-converting skincare hooks',
      is_private: true,
    },
    json: false,
    output: 'board.json',
  });

  const show = parseBoardsCommand(['show', BOARD_UUID]);
  assert.deepEqual(show, {
    subcommand: 'show',
    method: 'GET',
    path: `/api/ad-library/boards?board_id=${BOARD_UUID}`,
    json: false,
    output: null,
  });

  const add = parseBoardsCommand([
    'add',
    BOARD_UUID,
    '99887766',
    '--version',
    VERSION_UUID,
    '--json',
  ]);
  assert.deepEqual(add, {
    subcommand: 'add',
    method: 'POST',
    path: '/api/ad-library/boards',
    body: {
      action: 'save_ad',
      board_id: BOARD_UUID,
      archive_id: '99887766',
      asset_version_id: VERSION_UUID,
    },
    json: true,
    output: null,
  });

  const remove = parseBoardsCommand(['remove', BOARD_UUID, '99887766']);
  assert.deepEqual(remove, {
    subcommand: 'remove',
    method: 'POST',
    path: '/api/ad-library/boards',
    body: {
      action: 'remove_ad',
      board_id: BOARD_UUID,
      archive_id: '99887766',
    },
    json: false,
    output: null,
  });
});

test('parseBoardsCommand rejects invalid arguments pre-network and maps them to postplus_invalid_arguments', () => {
  const invalidCases: Array<{ args: string[]; helpCommand: string; match: RegExp }> = [
    {
      args: ['delete', BOARD_UUID],
      helpCommand: 'postplus boards',
      match: /Unknown command: boards delete/u,
    },
    {
      args: ['list', 'extra-arg'],
      helpCommand: 'postplus boards list',
      match: /Unexpected positional argument: extra-arg/u,
    },
    {
      args: ['create'],
      helpCommand: 'postplus boards create',
      match: /requires a <name>/u,
    },
    {
      args: ['create', '   '],
      helpCommand: 'postplus boards create',
      match: /must not be empty/u,
    },
    {
      args: ['create', 'x'.repeat(49)],
      helpCommand: 'postplus boards create',
      match: /at most 48 characters/u,
    },
    {
      args: ['create', 'Valid', '--description', 'd'.repeat(241)],
      helpCommand: 'postplus boards create',
      match: /--description must be at most 240 characters/u,
    },
    {
      args: ['create', 'Valid', '--private', '--private'],
      helpCommand: 'postplus boards create',
      match: /Duplicate option for boards create: --private/u,
    },
    {
      args: ['show'],
      helpCommand: 'postplus boards show',
      match: /requires a <board-id>/u,
    },
    {
      args: ['show', 'not-a-uuid'],
      helpCommand: 'postplus boards show',
      match: /must be a valid UUID/u,
    },
    {
      args: ['add', BOARD_UUID],
      helpCommand: 'postplus boards add',
      match: /requires an <archive-id>/u,
    },
    {
      args: ['add', 'not-a-uuid', '12345'],
      helpCommand: 'postplus boards add',
      match: /must be a valid UUID/u,
    },
    {
      args: ['add', BOARD_UUID, 'abc123'],
      helpCommand: 'postplus boards add',
      match: /must contain only digits/u,
    },
    {
      args: ['add', BOARD_UUID, '12345', '--version', 'bad-uuid'],
      helpCommand: 'postplus boards add',
      match: /--version must be a valid UUID/u,
    },
    {
      args: ['remove', BOARD_UUID, 'abc'],
      helpCommand: 'postplus boards remove',
      match: /must contain only digits/u,
    },
    {
      args: ['remove', BOARD_UUID, '12345', '--version', VERSION_UUID],
      helpCommand: 'postplus boards remove',
      match: /Unknown option for boards remove: --version/u,
    },
  ];

  for (const { args, helpCommand, match } of invalidCases) {
    try {
      parseBoardsCommand(args);
      assert.fail(`Expected parseBoardsCommand(${args.join(' ')}) to throw`);
    } catch (error) {
      assert.ok(error instanceof Error);
      assert.match(error.message, match, args.join(' '));
      const fact = toFailureFact(error, { stage: 'boards', helpCommand });
      assert.equal(fact.code, 'postplus_invalid_arguments', args.join(' '));
      assert.equal(fact.action, `Run ${helpCommand} --help.`, args.join(' '));
    }
  }
});

test('boards help is offline and makes zero network requests', async () => {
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
    for (const args of [
      [],
      ['--help'],
      ['-h'],
      ['help'],
      ['list', '--help'],
      ['create', '--help'],
      ['show', '-h'],
      ['add', 'help'],
      ['remove', '--help'],
    ]) {
      assert.equal(await runBoardsCommand(args), 0);
    }
    assert.match(stdout, /postplus boards list/u);
    assert.match(stdout, /postplus boards create/u);
    assert.match(stdout, /postplus boards show/u);
    assert.match(stdout, /postplus boards add/u);
    assert.match(stdout, /postplus boards remove/u);
    assert.equal(fetchCalls, 0);
  } finally {
    process.stdout.write = originalWrite;
  }
});

test('runBoardsCommand sends authed requests without workspace override headers, writes --output atomically, and formats output', async () => {
  const dir = await setupSession();
  const requests: Array<{
    url: string;
    method: string | undefined;
    headers: Record<string, string>;
    body: unknown;
  }> = [];

  globalThis.fetch = async (input, init) => {
    const url = String(input);
    const headers: Record<string, string> = {};
    if (init?.headers && typeof init.headers === 'object') {
      for (const [key, value] of Object.entries(init.headers as Record<string, string>)) {
        headers[key.toLowerCase()] = value;
      }
    }
    const body = init?.body ? JSON.parse(String(init.body)) : undefined;
    requests.push({ url, method: init?.method, headers, body });

    if (init?.method === 'GET' && url.endsWith('/api/ad-library/boards')) {
      return Response.json({
        schema_version: 1,
        view: 'overview',
        boards: [
          {
            id: BOARD_UUID,
            name: 'Q1 Skincare',
            description: 'Top winners',
            is_private: false,
            item_count: 1,
            items: [],
          },
        ],
        saved_archive_ids: ['12345'],
        total_saved_count: 1,
      });
    }
    if (init?.method === 'GET' && url.includes(`board_id=${BOARD_UUID}`)) {
      return Response.json({
        schema_version: 1,
        view: 'detail',
        boards: [],
        board: {
          id: BOARD_UUID,
          name: 'Q1 Skincare',
          is_private: false,
          item_count: 1,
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
        },
        saved_archive_ids: ['12345'],
        total_saved_count: 1,
      });
    }
    if (init?.method === 'POST' && body?.action === 'create') {
      return Response.json({
        schema_version: 1,
        view: 'detail',
        board: {
          id: BOARD_UUID,
          name: body.name,
          description: body.description,
          is_private: Boolean(body.is_private),
          item_count: 0,
          items: [],
        },
        boards: [],
        added: true,
        saved_count: 0,
        saved_archive_ids: [],
        total_saved_count: 0,
      });
    }
    if (init?.method === 'POST' && body?.action === 'save_ad') {
      return Response.json({
        schema_version: 1,
        view: 'detail',
        board: {
          id: BOARD_UUID,
          name: 'Q1 Skincare',
          is_private: false,
          item_count: 1,
          items: [{ archive_id: body.archive_id, brand_names: ['GlowLab'], media_kind: 'video', headline: 'Pinned' }],
        },
        boards: [],
        added: true,
        saved_count: 1,
        board_name: 'Q1 Skincare',
        saved_archive_ids: [body.archive_id],
        total_saved_count: 1,
      });
    }
    if (init?.method === 'POST' && body?.action === 'remove_ad') {
      return Response.json({
        schema_version: 1,
        view: 'detail',
        board: {
          id: BOARD_UUID,
          name: 'Q1 Skincare',
          is_private: false,
          item_count: 0,
          items: [],
        },
        boards: [],
        added: false,
        saved_count: 0,
        board_name: 'Q1 Skincare',
        saved_archive_ids: [],
        total_saved_count: 0,
      });
    }
    return Response.json({ error: 'unexpected_request' }, { status: 500 });
  };

  const originalWrite = process.stdout.write.bind(process.stdout);
  let stdout = '';
  process.stdout.write = ((chunk: unknown) => {
    stdout += String(chunk);
    return true;
  }) as typeof process.stdout.write;

  try {
    const outFile = resolve(dir, 'boards-list.json');
    assert.equal(await runBoardsCommand(['list', '--json', '--output', outFile]), 0);
    assert.equal(JSON.parse(stdout).boards[0].id, BOARD_UUID);
    assert.equal(JSON.parse(await readFile(outFile, 'utf8')).total_saved_count, 1);

    stdout = '';
    assert.equal(
      await runBoardsCommand(['create', 'Hooks Board', '--description', 'Fast hooks', '--private']),
      0,
    );
    assert.match(stdout, /Created Board: Hooks Board/u);
    assert.match(stdout, /Visibility: private/u);

    stdout = '';
    assert.equal(await runBoardsCommand(['show', BOARD_UUID]), 0);
    assert.match(stdout, /PostPlus Board: Q1 Skincare/u);
    assert.match(stdout, /\[12345\] GlowLab \| video \| active \| active_days=42d \| Stop wasting serum/u);

    stdout = '';
    assert.equal(await runBoardsCommand(['add', BOARD_UUID, '12345', '--version', VERSION_UUID]), 0);
    assert.match(stdout, /Board Updated \(saved ad\): Q1 Skincare/u);

    stdout = '';
    assert.equal(await runBoardsCommand(['remove', BOARD_UUID, '12345', '--json']), 0);
    assert.equal(JSON.parse(stdout).added, false);
  } finally {
    process.stdout.write = originalWrite;
  }

  assert.equal(requests.length, 5);
  for (const req of requests) {
    assert.equal(req.headers.authorization, 'Bearer cli-session-token');
    assert.equal(req.headers['x-postplus-workspace-id'], undefined);
    assert.equal(req.headers.origin, undefined);
    if (req.body && typeof req.body === 'object') {
      assert.equal((req.body as Record<string, unknown>).account_id, undefined);
    }
  }
  assert.equal(requests[0]?.url, 'https://postplus.test/api/ad-library/boards');
  assert.equal(requests[0]?.method, 'GET');
  assert.deepEqual(requests[1]?.body, {
    action: 'create',
    name: 'Hooks Board',
    description: 'Fast hooks',
    is_private: true,
  });
  assert.equal(requests[2]?.url, `https://postplus.test/api/ad-library/boards?board_id=${BOARD_UUID}`);
  assert.deepEqual(requests[3]?.body, {
    action: 'save_ad',
    board_id: BOARD_UUID,
    archive_id: '12345',
    asset_version_id: VERSION_UUID,
  });
  assert.deepEqual(requests[4]?.body, {
    action: 'remove_ad',
    board_id: BOARD_UUID,
    archive_id: '12345',
  });
});

test('runBoardsCommand fails fast on 402/403/404/426/503/invalid responses without fake fallback', async () => {
  await setupSession();

  globalThis.fetch = async () =>
    Response.json(
      {
        code: 'postplus_cli_subscription_required',
        error: 'CLI access requires a paid plan.',
        userAction: { label: 'Upgrade', type: 'open_url', url: 'https://postplus.test/billing' },
      },
      { status: 402 },
    );
  await assert.rejects(
    () => runBoardsCommand(['list']),
    (err: unknown) =>
      err instanceof HostedProductRequestError &&
      err.productError.code === 'postplus_cli_subscription_required',
  );

  globalThis.fetch = async () =>
    Response.json(
      {
        error: 'free_board_limit_reached',
        message: 'This workspace can have up to 5 boards.',
      },
      { status: 402 },
    );
  await assert.rejects(
    () => runBoardsCommand(['create', 'Overflow']),
    (err: unknown) =>
      err instanceof PostPlusFailure &&
      err.code === 'free_board_limit_reached' &&
      /up to 5 boards/u.test(err.message),
  );

  globalThis.fetch = async () =>
    Response.json(
      {
        error: 'workspace_frozen',
        message: 'This workspace is frozen (read-only).',
      },
      { status: 403 },
    );
  await assert.rejects(
    () => runBoardsCommand(['add', BOARD_UUID, '12345']),
    (err: unknown) => err instanceof PostPlusFailure && err.code === 'workspace_frozen',
  );

  globalThis.fetch = async () =>
    Response.json(
      { error: 'board_not_found', message: 'Board not found.' },
      { status: 404 },
    );
  await assert.rejects(
    () => runBoardsCommand(['show', BOARD_UUID]),
    (err: unknown) => err instanceof PostPlusFailure && err.code === 'board_not_found',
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
    () => runBoardsCommand(['list']),
    (err: unknown) => err instanceof PostPlusClientUpgradeRequiredError,
  );

  globalThis.fetch = async () => new Response('not-json', { status: 200 });
  await assert.rejects(
    () => runBoardsCommand(['list']),
    (err: unknown) => err instanceof PostPlusFailure && err.code === 'postplus_cli_invalid_response',
  );
});

test('boards formatters render clean empty and populated states', () => {
  const emptyList = formatBoardsListReport({
    schema_version: 1,
    view: 'overview',
    boards: [],
    saved_archive_ids: [],
    total_saved_count: 0,
  });
  assert.match(emptyList, /Boards: 0 \| Total saved ads: 0/u);
  assert.match(emptyList, /No boards found in this workspace\./u);

  const detail = formatBoardDetailReport({
    schema_version: 1,
    view: 'detail',
    board: {
      id: BOARD_UUID,
      name: 'Winners',
      description: 'Best Q1 hooks',
      is_private: false,
      item_count: 1,
      share: {
        share_enabled: true,
        share_url: 'https://postplus.test/s/abc',
        clone_count: 2,
      },
      items: [
        {
          archive_id: '777',
          brand_names: ['Acme'],
          media_kind: 'image',
          delivery_status: 'active',
          active_days: 35,
          headline: 'Try free today',
        },
      ],
    },
  });
  assert.match(detail, /PostPlus Board: Winners/u);
  assert.match(detail, /Description: Best Q1 hooks/u);
  assert.match(detail, /Share URL: https:\/\/postplus\.test\/s\/abc/u);
  assert.match(detail, /1\. \[777\] Acme \| image \| active \| active_days=35d \| Try free today/u);
});

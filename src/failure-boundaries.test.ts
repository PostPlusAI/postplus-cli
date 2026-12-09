import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import { mkdtemp, readFile, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { beforeEach, afterEach, test } from 'node:test';
import { fetchHostedAccountStatus } from './account-commands.js';
import { fetchHostedRunDetail, fetchHostedRunsList } from './hosted-account-commands.js';
import { refreshRemoteAuthSession } from './auth-session.js';
import { validateRemoteAuth } from './auth-validate.js';
import { revokeRemoteAuth } from './auth-lifecycle.js';
import { validateCliSession } from './auth-login.js';
import { setLocalSession } from './local-state.js';
import { formatFailure, responseFailure, toFailureFact, withResponseMetadata } from './failure-contract.js';
import { HostedProductRequestError, postHostedJson } from './hosted-command-runtime.js';

let directory: string;
let originalConfig: string | undefined;
let originalFetch: typeof fetch;
beforeEach(async () => {
  directory = await mkdtemp(path.join(tmpdir(), 'postplus-failure-boundary-'));
  originalConfig = process.env.POSTPLUS_CONFIG_DIR;
  process.env.POSTPLUS_CONFIG_DIR = directory;
  originalFetch = globalThis.fetch;
  await setLocalSession({ accountId: 'account', apiBaseUrl: 'https://postplus.test', cliSessionToken: 'fixture-session', sessionExpiresAt: null, userEmail: null, userId: 'user' });
});
afterEach(async () => {
  globalThis.fetch = originalFetch;
  if (originalConfig === undefined) delete process.env.POSTPLUS_CONFIG_DIR;
  else process.env.POSTPLUS_CONFIG_DIR = originalConfig;
  await rm(directory, { recursive: true, force: true });
});
const auth = { apiBaseUrl: 'https://postplus.test', cliSessionToken: 'fixture-session' };
test('research requests have a longer transport budget without changing other hosted requests', async () => {
  const originalTimeout = AbortSignal.timeout;
  const budgets: number[] = [];
  AbortSignal.timeout = (milliseconds) => {
    budgets.push(milliseconds);
    return originalTimeout(milliseconds);
  };
  globalThis.fetch = async () => Response.json({ status: 'completed' });
  try {
    await postHostedJson({ body: {}, pathName: '/api/postplus-cli/hosted/research', skillName: null, context: { auth } });
    await postHostedJson({ body: {}, pathName: '/api/postplus-cli/hosted/capability', skillName: null, context: { auth } });
    await postHostedJson({ body: {}, pathName: '/api/postplus-cli/hosted/research', skillName: null, timeoutMs: 1_000, context: { auth } });
    assert.deepEqual(budgets, [300_000, 120_000, 1_000]);
  } finally {
    AbortSignal.timeout = originalTimeout;
  }
});
const actions = [
  () => fetchHostedAccountStatus(),
  () => fetchHostedRunDetail('run-original'),
  () => fetchHostedRunsList({ status: null, since: null, limit: null, json: true }),
  () => refreshRemoteAuthSession(),
  () => validateRemoteAuth(),
  () => revokeRemoteAuth(),
  () => validateCliSession(auth),
];
test('account and auth failures retain structured facts, correlation and safe nested causes without changing session', async () => {
  const before = await readFile(path.join(directory, 'config.json'), 'utf8');
  globalThis.fetch = async () => Response.json({ error: {
    code: 'service_busy', message: 'Read failed token=secret-value', stage: 'read-status', service: 'postplus-cloud',
    retryable: true, action: 'Check the original task.', operationId: 'op-original', checkpointId: 'checkpoint-original',
    cause: [{ name: 'Error', code: 'ETIMEDOUT', message: 'timeout https://private.test/a?signature=secret-value Cookie: session=private-cookie' }],
    payload: 'private-payload', stack: 'private-stack',
  } }, { status: 503, headers: { 'x-request-id': 'request-original' } });
  for (const action of actions) {
    await assert.rejects(action, error => {
      const fact = toFailureFact(error);
      assert.equal(fact.code, 'service_busy');
      assert.equal(fact.stage, 'read-status');
      assert.equal(fact.retryable, true);
      assert.equal(fact.action, 'Check the original task.');
      assert.equal(fact.httpStatus, 503);
      assert.equal(fact.correlationId, 'request-original');
      assert.equal(fact.operationId, 'op-original');
      assert.equal(fact.checkpointId, 'checkpoint-original');
      const human = formatFailure(fact);
      for (const expected of ['ETIMEDOUT', 'service_busy', 'read-status', '503', 'request-original', 'op-original']) assert.ok(human.includes(expected), human);
      assert.doesNotMatch(JSON.stringify(fact) + human, /secret-value|private-cookie|private-payload|private-stack/);
      return true;
    });
  }
  assert.equal(await readFile(path.join(directory, 'config.json'), 'utf8'), before);
});

test('account errors handle string, empty, invalid and unknown bodies while preserving HTTP evidence', async () => {
  for (const [body, message] of [
    ['{"error":"Service unavailable"}', 'Service unavailable'],
    ['"Service unavailable"', 'Service unavailable'],
    ['', 'no recognized error details'],
    ['{"unknown":"private-payload"}', 'no recognized error details'],
    ['<html>private-payload</html>', 'invalid JSON'],
    ['{"error":', 'invalid JSON'],
  ]) {
    globalThis.fetch = async () => new Response(body, { status: 502, headers: { 'x-correlation-id': 'request-body' } });
    await assert.rejects(fetchHostedAccountStatus, error => {
      const fact = toFailureFact(error);
      assert.ok(fact.message.includes(message!), fact.message);
      assert.equal(fact.httpStatus, 502);
      assert.equal(fact.correlationId, 'request-body');
      assert.doesNotMatch(JSON.stringify(fact), /private-payload|<html>/);
      return true;
    });
  }
});

test('hosted product rejection retains response metadata and sanitized upstream action', async () => {
  globalThis.fetch = async () => Response.json({ error: { code: 'tool_unavailable', message: 'Read unavailable', stage: 'provider-read', retryable: false, sourceOperationId: 'source-original', cause: [{name: 'Error', code: 'ETIMEDOUT', message: 'timeout token=private-token'}], action: 'Inspect original operation token=private-token', operationId: 'op-original' } }, { status: 503, headers: { 'x-request-id': 'hosted-request' } });
  await assert.rejects(() => postHostedJson({ body: {}, pathName: '/api/postplus-cli/hosted/capability', skillName: null, context: { auth } }), error => {
    assert.ok(error instanceof HostedProductRequestError);
    assert.equal(error.productError.httpStatus, 503);
    assert.equal(error.productError.correlationId, 'hosted-request');
    assert.equal(error.productError.code, 'tool_unavailable');
    assert.equal(error.productError.retryable, false);
    assert.match(error.message, /hosted-request/);
    assert.match(error.message, /ETIMEDOUT/);
    assert.equal(error.productError.sourceOperationId, 'source-original');
    assert.doesNotMatch(JSON.stringify(error.productError) + error.message, /private-token/);
    return true;
  });
});

test('real CLI poll text and JSON preserve the original task and output without submitting again', async () => {
  const handle = 'run-$(printf injected)-`pwd`-$HOME';
  const output = path.join(directory, 'result.json');
  const trace = path.join(directory, 'trace.jsonl');
  await writeFile(output, '{"id":"run-original","status":"processing"}\n');
  const original = await readFile(output, 'utf8');
  const stub = `import {appendFileSync} from 'node:fs';
    globalThis.fetch=async(url,init)=>{
      appendFileSync(${JSON.stringify(trace)}, JSON.stringify(JSON.parse(String(init.body)))+'\\n');
      throw new TypeError('fetch failed', {cause:Object.assign(new Error('getaddrinfo failed token=private-token https://private.test/a?sig=private-signature'), {code:'ENOTFOUND'})});
    };`;
  for (const json of [false, true]) {
    const result = spawnSync(process.execPath, ['--import', `data:text/javascript,${encodeURIComponent(stub)}`, 'build/index.js', 'media', 'poll', '--handle', handle, '--wait-seconds', '0', '--output', output, ...(json ? ['--json'] : [])], { encoding: 'utf8', env: { ...process.env, POSTPLUS_CONFIG_DIR: directory }, timeout: 15_000 });
    assert.equal(result.status, 1, result.stderr);
    const view = result.stdout + result.stderr;
    assert.match(view, /ENOTFOUND/);
    assert.match(view, /media-poll/);
    assert.ok(view.includes(handle));
    if (!json) assert.ok(view.includes(`--handle '${handle}'`));
    assert.match(view, /do not resubmit/);
    assert.doesNotMatch(view, /private-token|private-signature/);
    if (json) {
      const report = JSON.parse(result.stdout);
      assert.equal(report.ok, false);
      assert.equal(report.error.runId, handle);
      assert.ok(report.error.action.includes(`--handle '${handle}'`));
    }
    assert.equal(await readFile(output, 'utf8'), original);
  }
  const calls = (await readFile(trace, 'utf8')).trim().split('\n').map(line => JSON.parse(line));
  assert.equal(calls.length, 2);
  assert.ok(calls.every(body => body.operation === 'status' && body.handle === handle && !body.input && !body.quoteConfirmationToken));
});

test('session validation retains its server-registration guidance and handles empty error bodies', async () => {
  globalThis.fetch = async () => Response.json({ code: 'postplus_cli_auth_not_initialized', error: 'Not registered' }, { status: 403 });
  await assert.rejects(() => validateCliSession(auth), error => {
    const fact = toFailureFact(error);
    assert.equal(fact.code, 'postplus_cli_auth_not_initialized');
    assert.equal(fact.httpStatus, 403);
    assert.match(fact.message, /Finish the PostPlus CLI server registration flow/);
    return true;
  });
  for (const body of [null, JSON.stringify('Service unavailable')]) {
    globalThis.fetch = async () => new Response(body, { status: 502 });
    await assert.rejects(() => validateCliSession(auth), error => {
      assert.equal(toFailureFact(error).httpStatus, 502);
      return true;
    });
  }
});

test('account correlation from the payload is retained when the response has no header', async () => {
  globalThis.fetch = async () => Response.json({ error: { code: 'read_failed', message: 'Read failed', correlationId: 'payload-correlation' } }, { status: 503 });
  await assert.rejects(fetchHostedAccountStatus, error => {
    assert.equal(toFailureFact(error).correlationId, 'payload-correlation');
    return true;
  });
});

test('hosted wrapper keeps payload correlation in its shared failure fact without a header', async () => {
  globalThis.fetch = async () => Response.json({ code: 'read_failed', message: 'Read failed', correlationId: 'hosted-payload-correlation' }, { status: 503 });
  await assert.rejects(() => postHostedJson({ body: {}, pathName: '/api/postplus-cli/hosted/capability', skillName: null, context: { auth } }), error => {
    assert.ok(error instanceof HostedProductRequestError);
    assert.equal(error.productError.correlationId, 'hosted-payload-correlation');
    assert.equal(toFailureFact(error).correlationId, 'hosted-payload-correlation');
    return true;
  });
});

test('interrupted hosted status body retains its known response status and correlation', async () => {
  globalThis.fetch = async () => new Response(new ReadableStream({ start(controller) { controller.error(new TypeError('body disconnected')); } }), { status: 200, headers: { 'x-request-id': 'body-request' } });
  await assert.rejects(() => postHostedJson({ body: { capability: 'media-generation', operation: 'status', handle: 'original' }, pathName: '/api/postplus-cli/hosted/capability', skillName: null, context: { auth } }), error => {
    const fact = toFailureFact(error);
    assert.equal(fact.httpStatus, 200);
    assert.equal(fact.correlationId, 'body-request');
    assert.equal(fact.code, 'postplus_cli_cloud_transport_failed');
    return true;
  });
});

test('remote HTTP errors whose messages match CLI argument patterns never classify as postplus_invalid_arguments or suggest --help', () => {
  const remoteCases: Array<{
    status: number;
    stage: string;
    helpCommand: string;
    body: Record<string, unknown>;
    expectedCode: string;
  }> = [
    {
      status: 500,
      stage: 'ads-search',
      helpCommand: 'postplus ads search',
      body: { error: 'ads search index must be rebuilt' },
      expectedCode: 'postplus_cli_failed',
    },
    {
      status: 502,
      stage: 'ads-search',
      helpCommand: 'postplus ads search',
      body: { error: 'Duplicate option for upstream proxy' },
      expectedCode: 'postplus_cli_failed',
    },
    {
      status: 500,
      stage: 'brand-list',
      helpCommand: 'postplus brand list',
      body: { error: 'brand catalog service requires database migration' },
      expectedCode: 'postplus_cli_failed',
    },
    {
      status: 500,
      stage: 'account-read',
      helpCommand: 'postplus account',
      body: { error: 'account ledger must be reconciled before read' },
      expectedCode: 'postplus_cli_failed',
    },
    {
      status: 503,
      stage: 'account-read',
      helpCommand: 'postplus runs list',
      body: { error: 'runs query requires upstream replica' },
      expectedCode: 'postplus_cli_failed',
    },
    {
      status: 500,
      stage: 'ads-search',
      helpCommand: 'postplus ads search',
      body: { code: 'internal_server_error', error: 'ads search index must be rebuilt' },
      expectedCode: 'internal_server_error',
    },
  ];

  for (const entry of remoteCases) {
    const response = Response.json(entry.body, { status: entry.status });
    const err = responseFailure(entry.body, response, { stage: entry.stage });
    const fact = toFailureFact(err, { stage: entry.stage, helpCommand: entry.helpCommand });
    assert.equal(fact.code, entry.expectedCode, JSON.stringify(entry.body));
    assert.notEqual(fact.code, 'postplus_invalid_arguments');
    assert.equal(fact.httpStatus, entry.status);
    assert.equal(fact.service, 'postplus-cloud');
    assert.equal(fact.action, 'Resolve the reported problem, then retry the command.');
    assert.doesNotMatch(fact.action, /--help/u);
  }

  // Direct toFailureFact with httpStatus (even without service: 'postplus-cloud') must not misclassify.
  const directHttpErr = withResponseMetadata(
    new Error('ads search index must be rebuilt'),
    new Response('', { status: 500 }),
  );
  const directHttpFact = toFailureFact(directHttpErr, { stage: 'ads', helpCommand: 'postplus ads search' });
  assert.equal(directHttpFact.code, 'postplus_cli_failed');
  assert.equal(directHttpFact.action, 'Resolve the reported problem, then retry the command.');

  // HostedProductRequestError with code and no userAction must not suggest --help.
  const productErr = withResponseMetadata(
    new HostedProductRequestError(
      {
        code: 'internal_server_error',
        layer: 'search',
        message: 'ads search index must be rebuilt',
        operationId: null,
        userMessageRule: null,
      },
      500,
    ),
    new Response('', { status: 500 }),
  );
  const productFact = toFailureFact(productErr, { stage: 'ads', helpCommand: 'postplus ads search' });
  assert.equal(productFact.code, 'internal_server_error');
  assert.equal(productFact.action, 'Resolve the reported problem, then retry the command.');
});

test('compiled CLI preserves non-argument failure code and action for remote 5xx responses matching argument regex', () => {
  const cases: Array<{
    args: string[];
    status: number;
    body: Record<string, unknown>;
    expectedCode: string;
  }> = [
    {
      args: ['ads', 'search', '--query', 'saas', '--json'],
      status: 500,
      body: { error: 'ads search index must be rebuilt' },
      expectedCode: 'postplus_cli_failed',
    },
    {
      args: ['ads', 'search', '--query', 'saas', '--json'],
      status: 502,
      body: { error: 'Duplicate option for upstream proxy' },
      expectedCode: 'postplus_cli_failed',
    },
    {
      args: ['brand', 'list', '--json'],
      status: 500,
      body: { error: 'brand catalog service requires database migration' },
      expectedCode: 'postplus_cli_failed',
    },
    {
      args: ['account', '--json'],
      status: 500,
      body: { error: 'account ledger must be reconciled before read' },
      expectedCode: 'postplus_cli_failed',
    },
    {
      args: ['runs', 'list', '--json'],
      status: 503,
      body: { error: 'runs query requires upstream replica' },
      expectedCode: 'postplus_cli_failed',
    },
    {
      args: ['ads', 'search', '--query', 'saas', '--json'],
      status: 500,
      body: { code: 'internal_server_error', error: 'ads search index must be rebuilt' },
      expectedCode: 'internal_server_error',
    },
  ];

  for (const testCase of cases) {
    const stub = `globalThis.fetch = async () => Response.json(${JSON.stringify(testCase.body)}, { status: ${testCase.status} });`;
    const result = spawnSync(
      process.execPath,
      ['--import', `data:text/javascript,${encodeURIComponent(stub)}`, 'build/index.js', ...testCase.args],
      {
        encoding: 'utf8',
        env: { ...process.env, HOME: directory, POSTPLUS_CONFIG_DIR: directory },
        timeout: 15_000,
      },
    );
    assert.equal(result.status, 1, `${testCase.args.join(' ')}: ${result.stderr}`);
    assert.equal(result.stderr, '', testCase.args.join(' '));
    const report = JSON.parse(result.stdout);
    assert.equal(report.ok, false, testCase.args.join(' '));
    assert.equal(report.error.code, testCase.expectedCode, testCase.args.join(' '));
    assert.notEqual(report.error.code, 'postplus_invalid_arguments', testCase.args.join(' '));
    assert.equal(report.error.httpStatus, testCase.status, testCase.args.join(' '));
    assert.equal(report.error.service, 'postplus-cloud', testCase.args.join(' '));
    assert.equal(report.error.action, 'Resolve the reported problem, then retry the command.', testCase.args.join(' '));
  }
});

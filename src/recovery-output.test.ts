import { mkdtemp, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { promisify } from 'node:util';
import assert from 'node:assert/strict';
import { execFile, spawn } from 'node:child_process';
import test from 'node:test';

// Exercise real inherited file descriptors in a child process: intercepting
// process.stdout.write cannot catch an installer's inherited stdout.
async function recover(options: { updateExit?: number; restart?: boolean; malformed?: boolean; human?: boolean; newSession?: boolean; notes?: boolean; runtime?: boolean; changed?: boolean } = {}) {
  const source = `
    import { runPostPlusClientUpgradeRecovery } from './src/update-check.ts';
    import { runInteractiveCommand } from './src/command-runner.ts';
    const originalArgs = ['media', 'schema', '--json', 'two words', '& literal'];
    import { writeFailure } from './src/failure-contract.ts';
    try {
    const result = await runPostPlusClientUpgradeRecovery({
      originalArgs,
      payload: { code: 'postplus_client_upgrade_required', compatibility: {
        upgrade: { skills: { required: true }, restartAgentSession: ${options.restart === true} }
      } }
    }, {
      environment: { ...process.env, POSTPLUS_CLIENT_RECOVERY_ATTEMPT: '' },
      runInteractiveCommand: async (command, args, options) => {
        args = args.slice(3);
        const script = args[0] === 'update'
          ? ${JSON.stringify(`console.log(${JSON.stringify(options.malformed ? 'broken JSON' : JSON.stringify((options.updateExit ?? 0) === 0 ? {ok:true, ...(options.changed ? {changed:true} : {}), ...(options.notes ? {releaseNotes:{title:'Marketing Channels', summary:'Plan and publish from one channel workspace.'}} : {}), session:{newSessionRequired:options.newSession === true,action:options.newSession ? 'Start a new agent session before using updated skills.' : null}} : {ok:false,error:{code:options.human?'postplus_requires_human':'postplus_cli_update_failed',stage:'npm-install',service:'npm',correlationId:'fixture-id',retryable:false,message:'Update stopped.',action:'Review the installation.',...(options.runtime ? {component:'node',operation:'update',version:'24.21.0',currentVersion:'24.18.1',targetVersion:'24.21.0',failureStage:'artifact-request',platform:'darwin-arm64',originalUrl:'https://user:password@nodejs.org/dist/node.tar.gz?token=private',failureUrl:'https://cdn.test/node.tar.gz?signature=private',elapsedMs:125,timeoutMs:300000,httpStatus:503} : {}),cause:[{name:'Error',code:'EACCES',message:'npm permission denied'}]}}))}); console.error('installer stderr'); process.exitCode = ${options.updateExit ?? 0};`)}
          : 'process.stdout.write(JSON.stringify({ok:true,args:process.argv.slice(1)}));';
        return runInteractiveCommand(process.execPath, ['-e', script, '--', ...args], options);
      }
    });
    process.exitCode = result.exitCode;
    } catch (error) { writeFailure(error, {json:true}); process.exitCode=1; }
  `;
  return new Promise<{ stdout: string; stderr: string; code: number | null }>((resolve, reject) => {
    const child = spawn(process.execPath, ['--import', 'tsx', '--input-type=module', '-e', source], {
      stdio: ['ignore', 'pipe', 'pipe'],
    });
    let stdout = '';
    let stderr = '';
    child.stdout.on('data', (chunk) => { stdout += chunk; });
    child.stderr.on('data', (chunk) => { stderr += chunk; });
    child.on('error', reject);
    child.on('close', (code) => resolve({ stdout, stderr, code }));
  });
}

test('automatic recovery keeps the complete original JSON stdout parseable', async (t) => {
  const result = await recover();
  assert.equal(result.code, 0, result.stderr);
  assert.deepEqual(JSON.parse(result.stdout), {
    ok: true,
    args: ['media', 'schema', '--json', 'two words', '& literal'],
  });
  assert.equal(result.stderr, '');
  assert.doesNotMatch(result.stderr, /installer (stdout|stderr)|Updated skills need a new agent session/);
  t.diagnostic(`exit=${result.code}; stdout=${JSON.stringify(result.stdout)}`);
});

test('failed maintenance preserves structured npm failure and original cause', async () => {
  const result = await recover({ updateExit: 23 });
  assert.equal(result.code, 1);
  const fact = JSON.parse(result.stdout).error;
  assert.equal(fact.code, 'postplus_cli_update_failed');
  assert.equal(fact.stage, 'npm-install');
  assert.match(fact.action, /Stop automatic recovery/);
  assert.equal(fact.retryable, false);
  assert.equal(fact.correlationId, 'fixture-id');
  assert.ok(fact.cause.some((item: {code: string}) => item.code === 'EACCES'));
  assert.doesNotMatch(result.stderr, /installer stderr/);
});
test('requires-human remains actionable without replay', async () => {
  const result = await recover({updateExit:1, human:true});
  assert.equal(JSON.parse(result.stdout).error.code, 'postplus_requires_human');
  assert.equal(result.code, 1);
});
test('malformed update JSON fails closed without replay', async () => {
  const result = await recover({updateExit:1, malformed:true});
  assert.equal(JSON.parse(result.stdout).error.code, 'postplus_update_response_invalid');
  assert.match(JSON.parse(result.stdout).error.action, /do not run another update/);
  assert.doesNotMatch(JSON.parse(result.stdout).error.action, /postplus update --json/);
  assert.equal(result.code, 1);
});

test('a legacy server restart hint does not interrupt successful update and continuation', async (t) => {
  const result = await recover({ restart: true });
  assert.equal(result.code, 0);
  assert.deepEqual(JSON.parse(result.stdout), {
    ok: true,
    args: ['media', 'schema', '--json', 'two words', '& literal'],
  });
  assert.equal(result.stderr, '');
  t.diagnostic(`exit=${result.code}; stdout=${JSON.stringify(result.stdout)}`);
});


test('a successful update replaces an obsolete session action with current-task continuation', async () => {
  const result = await recover({newSession:true});
  assert.equal(result.code,0);
  assert.equal(JSON.parse(result.stdout).ok,true);
  assert.match(result.stderr, /Read the updated Skill/);
  assert.match(result.stderr, /continue the original task in this conversation/);
  assert.doesNotMatch(result.stderr, /Start a new agent session/);
});
test('malformed successful update fails closed without replay', async () => {
  const result = await recover({malformed:true});
  assert.equal(result.code,1);
  assert.equal(JSON.parse(result.stdout).error.code,'postplus_update_response_invalid');
});


test('real CLI-only update continuation emits a valid success envelope', async (t) => {
  const config = await mkdtemp(join(tmpdir(), 'postplus-cli-only-json-'));
  t.after(() => rm(config, {recursive:true,force:true}));
  const result = await promisify(execFile)(process.execPath, ['build/index.js','update','--json'], {
    env: {...process.env, POSTPLUS_CONFIG_DIR:config, POSTPLUS_CLIENT_RECOVERY_COMPONENTS:'cli', POSTPLUS_CLIENT_RECOVERY_ATTEMPT:'1', POSTPLUS_CLI_UPDATE_CONTINUATION_VERSION:'0.0.0'},
  });
  assert.deepEqual(JSON.parse(result.stdout), {ok:true,command:'update',components:['cli']});
});

test('ordinary failure in a real recovery child returns one stopped JSON envelope', async () => {
  const result = await new Promise<{stdout:string;stderr:string;code:number|null}>((resolve,reject) => {
    const child = spawn(process.execPath, ['build/index.js','doctor','--not-an-option','--json'], {
      env:{...process.env,POSTPLUS_CLIENT_RECOVERY_ATTEMPT:'1'},
      stdio:['ignore','pipe','pipe'],
    });
    let stdout='',stderr='';
    child.stdout.on('data',chunk=>{stdout+=chunk;});
    child.stderr.on('data',chunk=>{stderr+=chunk;});
    child.on('error',reject);
    child.on('close',code=>resolve({stdout,stderr,code}));
  });
  assert.equal(result.code,1,result.stderr);
  const failure=JSON.parse(result.stdout).error;
  assert.match(failure.action,/^Stop automatic recovery/);
  assert.equal(failure.recovery.exhausted,true);
  assert.match(failure.recovery.nextActionAfterUserResolution,/postplus doctor --help/);
  assert.doesNotMatch(failure.action,/Run postplus/);
  assert.equal(failure.retryable,false);
});


test('a hosted product failure after recovery stops without a second action or JSON envelope', async (t) => {
  const config=await mkdtemp(join(tmpdir(),'postplus-recovery-product-'));
  t.after(()=>rm(config,{recursive:true,force:true}));
  const mock=join(config,'mock.mjs');
  await writeFile(join(config,'config.json'),JSON.stringify({accountId:'fixture-account',userId:'fixture-user',cliSessionToken:'fixture',apiBaseUrl:'https://postplus.test'}),{mode:0o600});
  const checkpointPath = join(config, 'checkpoint.json');
  await writeFile(checkpointPath, JSON.stringify({
    schemaVersion: 1,
    accountId: 'fixture-account',
    apiOrigin: 'https://postplus.test',
    capability: 'media-generation',
    operationId: 'original-operation',
    handle: 'run_1',
  }), {mode: 0o600});
  await writeFile(mock, `globalThis.fetch=async()=>Response.json({code:'postplus_cli_fixture_failed',error:'Task failed.',userAction:'Run postplus update.',operationId:'original-operation'},{status:400});`);
  for (const json of [true,false]) {
    await assert.rejects(promisify(execFile)(process.execPath,['--import',mock,'build/index.js','media','poll','--resume-from',checkpointPath,'--output',join(config,'result.json'),...(json?['--json']:[])],{
      env:{...process.env,POSTPLUS_CONFIG_DIR:config,POSTPLUS_API_BASE_URL:'https://postplus.test',POSTPLUS_CLI_SESSION_TOKEN:'fixture',POSTPLUS_CLIENT_RECOVERY_ATTEMPT:'1'},
    }), (error:any) => {
      assert.equal(error.code,1);
      if (json) {
        const failure=JSON.parse(error.stdout).error;
        assert.equal(failure.code,'postplus_cli_fixture_failed');
        assert.equal(failure.operationId,'original-operation');
        assert.equal(failure.recovery.exhausted,true);
        assert.match(failure.recovery.nextActionAfterUserResolution,/postplus media poll --resume-from/);
        assert.doesNotMatch(failure.recovery.nextActionAfterUserResolution,/Run postplus update/);
        assert.equal(failure.userAction,undefined);
        assert.doesNotMatch(failure.action,/Run postplus/);
      } else {
        assert.equal(error.stdout,'');
        assert.equal(error.stderr.trim().split('\n').length,3);
        assert.match(error.stderr,/Diagnostics:/);
        assert.equal((error.stderr.match(/Next:/g) ?? []).length,1);
        assert.match(error.stderr,/Stop automatic recovery/);
      }
      return true;
    });
  }
});

test('automatic update summary reaches the Agent on stderr without mixing into business JSON', async () => {
  const result = await recover({ notes: true });
  assert.equal(result.code, 0);
  assert.equal(JSON.parse(result.stdout).ok, true);
  assert.match(result.stderr, /^PostPlus updated: Marketing Channels\nPlan and publish from one channel workspace\.\n/);
  assert.match(result.stderr, /After a successful update, briefly explain the official release notes/);
});


test('automatic recovery preserves sanitized runtime diagnostics in one final JSON envelope', async () => {
  const result = await recover({ updateExit: 23, runtime: true });
  assert.equal(result.code, 1);
  const fact = JSON.parse(result.stdout).error;
  assert.equal(fact.component, 'node');
  assert.equal(fact.operation, 'update');
  assert.equal(fact.failureStage, 'artifact-request');
  assert.equal(fact.currentVersion, '24.18.1');
  assert.equal(fact.targetVersion, '24.21.0');
  assert.equal(fact.httpStatus, 503);
  assert.equal(fact.elapsedMs, 125);
  assert.equal(fact.timeoutMs, 300000);
  assert.equal(fact.originalUrl, 'https://nodejs.org/dist/node.tar.gz?[redacted]');
  assert.equal(fact.failureUrl, 'https://cdn.test/node.tar.gz?[redacted]');
  assert.equal(fact.recovery.exhausted, true);
  assert.doesNotMatch(result.stdout + result.stderr, /user:password|token=private|signature=private/);
  assert.equal(result.stderr, '');
});


test('changed skills without release notes expose continuation to the Agent on stderr', async () => {
  const result = await recover({ changed: true });
  assert.equal(result.code, 0);
  assert.deepEqual(JSON.parse(result.stdout), {
    ok: true,
    args: ['media', 'schema', '--json', 'two words', '& literal'],
  });
  assert.match(result.stderr, /Read the updated Skill and references needed for the current task/);
  assert.match(result.stderr, /continue the original task in this conversation/);
  assert.doesNotMatch(result.stderr, /Start a new agent session|PostPlus updated:/);
});

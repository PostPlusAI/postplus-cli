#!/usr/bin/env node
import { readFile } from 'node:fs/promises';

import { runAccountCommand } from './account-commands.js';
import { runAdsCommand } from './ads-commands.js';
import { runBoardsCommand } from './boards-commands.js';
import {
  formatAuthRefreshReport,
  refreshRemoteAuth,
  revokeRemoteAuthAndReport,
} from './auth-lifecycle.js';
import { loginWithCloudHandoff } from './auth-login.js';
import {
  formatAuthValidateReport,
  validateRemoteAuth,
} from './auth-validate.js';
import {
  clearAuthState,
  formatAuthStatusReport,
  generateAuthStatusReport,
} from './auth.js';
import { runBrandCommand } from './brand-commands.js';
import {
  PostPlusClientUpgradeRequiredError,
  readCurrentCliVersion,
  writeCurrentCliVersionToLocalConfig,
} from './client-compatibility.js';
import { formatDoctorReport, generateDoctorReport } from './doctor.js';
import {
  PostPlusFailure,
  formatFailure,
  toFailureFact,
  writeFailure,
} from './failure-contract.js';
import { runRunsCommand } from './hosted-account-commands.js';
import { HostedProductRequestError } from './hosted-command-runtime.js';
import { runHostedDomainCommand } from './hosted-domain-commands.js';
import { buildVerbTargetIndex } from './hosted-manifest-index.js';
import { assertConfigFilePermissions } from './local-state.js';
import {
  type PostPlusSkillsInstallScope,
  loadPublicSkillCatalog,
} from './skill-catalog.js';
import { formatSkillDiscovery } from './skill-discovery.js';
import { resolvePostPlusSkillsScope } from './skill-installation.js';
import {
  formatSkillBaselineVerifyReport,
  runPostPlusSkillUninstall,
  runPostPlusSkillUpdate,
  runPostPlusSkillVerify,
} from './skill-management.js';
import { formatStatusReport, generateStatusReport } from './status.js';
import {
  POSTPLUS_CLIENT_RECOVERY_ATTEMPT_ENV,
  clearUpdateCheckCache,
  resolvePostPlusUpdatePlan,
  runCliSelfUpdateIfOutdated,
  runPostPlusClientUpgradeRecovery,
} from './update-check.js';
import { runWorkspaceCommand } from './workspace-commands.js';

const RETIRED_COMMAND_MIGRATIONS: Readonly<Record<string, string>> = {
  'ad-library':
    'Use `postplus ads` (`search`, `similar`, `show`, `taxonomy`, `stats`) instead.',
  research:
    'Use `postplus ads search`, `postplus ads show`, or `postplus ads stats` for Meta Ad Library research.',
  library:
    'Use `postplus brand` (`preview`, `list`, `show`, `save`) for brand context, or `postplus media upload` / `download` for media files.',
  'media-file':
    'Use `postplus media upload` and `postplus media download` instead.',
  channels:
    'Marketing channel integrations and live social scraping were retired in PostPlus CLI v2.0. Use `postplus ads`, `postplus brand`, and `postplus media` instead.',
  studio:
    'Local Studio was removed in PostPlus CLI v2.0. Use `postplus ads`, `postplus brand`, and `postplus media` instead.',
};

function printAuthHelp(): void {
  process.stdout.write(`PostPlus CLI — auth commands
Manage the selected account session. Help does not sign in or change credentials.

Usage:
  postplus auth login [--no-browser]  Sign in with your PostPlus account in a browser
  postplus auth status         Show current auth state (tokens, account, expiry)
  postplus auth validate       Validate the current session against PostPlus Cloud
  postplus auth refresh        Refresh the current session tokens
  postplus auth revoke         Revoke the current session on PostPlus Cloud
  postplus auth logout         Clear local auth state

Options:
  --no-browser  Print the login URL without opening a browser (login only)
  --json        Output results as JSON (status, validate, refresh, revoke, logout)

Examples:
  postplus auth login
  postplus auth status --json

Next: Use postplus auth validate to check the session remotely, or postplus doctor to inspect readiness.
Run \`postplus help\` for all commands.
`);
}

async function printHelp(): Promise<void> {
  // Discovery uses this package only, even when runtime catalog overrides exist.
  const catalog = await loadPublicSkillCatalog(undefined, {});
  process.stdout.write(`PostPlus CLI
${catalog.productBrief?.paragraphs[0] ?? 'Install and maintain PostPlus skills, inspect readiness, and run supported tasks.'}
Start: postplus install → postplus list → describe the result you want to your agent.
Use postplus <command> --help, -h, or postplus help <command> [subcommand].

Usage:
  postplus ads search|similar|show|taxonomy|stats ... [--json] [--output <result.json>]
  postplus boards list|create|show|add|remove ... [--json] [--output <result.json>]
  postplus brand preview|list|show|save ... [--json] [--output <result.json>]
  postplus media schema [--endpoint <endpoint-key>] [--json]
  postplus media generate-image|generate-video <endpoint-key> --<intent/default flags> [--wait] [--json] [--output <result.json>]
  postplus media estimate <endpoint-key> --<same flags> [--json]
  postplus media upload --input-file <path> [--mime <type>] [--skill <skill-id>] [--json] [--output <result.json>]
  postplus media download (--reference <postplus-media://...> | --url <https://...>) --output-file <path> [--skill <skill-id>] [--debug] [--json] [--output <result.json>]
  postplus media poll --handle <run-id> [--wait-seconds <n>] [--poll-interval-seconds <n>] [--debug] [--json] [--output <result.json>]
  postplus account [--json]
  postplus auth login [--no-browser]
  postplus auth refresh|revoke|status|validate|logout [--json]
  postplus workspace status|list|use <workspace-id> [--json]
  postplus runs list [--status <status>] [--since <iso>] [--limit <n>] [--json]
  postplus runs show <run-id> [--json]
  postplus skills verify [--json]
  postplus install [--current-directory]
  postplus update [--current-directory]
  postplus uninstall [--current-directory]
  postplus list [--json]
  postplus status [--skill <skill-id>] [--json]
  postplus doctor [--skill <skill-id>] [--json]
  postplus version
  postplus help

First-time setup:
  postplus install
  postplus list
  Follow the returned session action, then describe the result you want to your agent.
  Sign in with postplus auth login only when the chosen task requests authentication.

To keep Skills inside the current project:
  postplus install --current-directory

Next: Use postplus status for an overview, or postplus doctor after a readiness failure.
`);
}

type DiagnosticCommandOptions = {
  json: boolean;
  skillId?: string;
};

async function runDoctor(options: DiagnosticCommandOptions): Promise<number> {
  const report = await generateDoctorReport({ skillId: options.skillId });

  if (options.json) {
    writeJson(report);
  } else if (!report.requiredOk) {
    const failed = report.checks.find(
      (check) => check.status === 'fail' && check.severity === 'required',
    )!;
    process.stderr.write(
      `${formatFailure(
        failed.failure ??
          toFailureFact(
            new PostPlusFailure(failed.detail, {
              code: 'postplus_readiness_blocked',
              action: failed.fix,
            }),
          ),
      )}\n`,
    );
  } else {
    process.stdout.write(`${formatDoctorReport(report)}\n`);
  }

  return report.requiredOk ? 0 : 1;
}

async function runAuthStatus(json: boolean): Promise<number> {
  const report = await generateAuthStatusReport();

  if (json) {
    writeJson(report);
  } else {
    process.stdout.write(`${formatAuthStatusReport(report)}\n`);
  }

  return report.ok ? 0 : 1;
}

async function runStatus(options: DiagnosticCommandOptions): Promise<number> {
  const report = await generateStatusReport({ skillId: options.skillId });

  if (options.json) {
    writeJson(report);
  } else if (!report.ok) {
    const failed = report.doctor.checks.find(
      (check) => check.status === 'fail' && check.severity === 'required',
    );
    process.stderr.write(
      `${formatFailure(
        failed?.failure ??
          toFailureFact(
            new PostPlusFailure(failed?.detail ?? 'PostPlus is not ready.', {
              code: 'postplus_readiness_blocked',
              action:
                failed?.fix ??
                'Run postplus status --json to identify the blocked component.',
            }),
          ),
      )}\n`,
    );
  } else {
    process.stdout.write(`${formatStatusReport(report)}\n`);
  }

  return report.ok ? 0 : 1;
}

async function runList(json: boolean): Promise<number> {
  const catalog = await loadPublicSkillCatalog();

  if (json) {
    writeJson(catalog);
    return 0;
  }

  process.stdout.write(`${formatSkillDiscovery(catalog)}\n`);

  return 0;
}

async function runVersion(): Promise<number> {
  process.stdout.write(`${await readCurrentCliVersion()}\n`);
  return 0;
}

async function runSkillUpdateCommand(rest: string[]): Promise<number> {
  if (hasSubcommandHelp(rest)) {
    return printSkillMutationHelp('update', rest.includes('--json'));
  }
  const options = parseSkillMutationOptions(rest, 'update');
  const updatePlan = resolvePostPlusUpdatePlan();
  const scope =
    updatePlan.skills && !rest.includes('--current-directory')
      ? await resolvePostPlusSkillsScope()
      : options.scope;

  if (updatePlan.cli) {
    const cliSelfUpdate = await runCliSelfUpdateIfOutdated({
      continuationArgs:
        scope === 'current-directory' && !rest.includes('--current-directory')
          ? [...rest, '--current-directory']
          : rest,
      quiet: updatePlan.implicitRecovery || options.json,
    });

    if (cliSelfUpdate.failure) {
      throw new PostPlusFailure(
        cliSelfUpdate.failure.message,
        cliSelfUpdate.failure,
        {
          cause: new Error(
            `npm installation exited with code ${cliSelfUpdate.exitCode}.`,
          ),
        },
      );
    }
    if (cliSelfUpdate.updateAvailable) {
      return cliSelfUpdate.exitCode ?? 1;
    }
  }

  if (!updatePlan.skills) {
    await writeCurrentCliVersionToLocalConfig();
    await clearUpdateCheckCache();
    if (options.json) {
      writeJson({ ok: true, command: 'update', components: ['cli'] });
    }
    return 0;
  }

  return runPostPlusSkillUpdate(undefined, {
    ...options,
    messageMode: updatePlan.implicitRecovery ? 'implicit' : 'explicit',
    scope,
  });
}

async function runSkillInstallCommand(rest: string[]): Promise<number> {
  if (hasSubcommandHelp(rest)) {
    return printSkillMutationHelp('install', rest.includes('--json'));
  }
  const options = parseSkillMutationOptions(rest, 'install');

  return runPostPlusSkillUpdate(undefined, {
    ...options,
    command: 'install',
    messageMode: 'explicit',
    scope: options.scope,
  });
}

async function runSkillUninstallCommand(rest: string[]): Promise<number> {
  if (hasSubcommandHelp(rest)) {
    return printSkillMutationHelp('uninstall', rest.includes('--json'));
  }
  const options = parseSkillMutationOptions(rest, 'uninstall');

  return runPostPlusSkillUninstall(undefined, {
    ...options,
    scope: options.scope,
  });
}

async function runSkillsCommand(rest: string[]): Promise<number> {
  if (rest[0] === 'verify' && hasSubcommandHelp(rest.slice(1))) {
    return runSkillsCommand(['help']);
  }
  const [subcommand] = rest;

  switch (subcommand) {
    case 'verify': {
      const options = rest.slice(1);
      const unknownOption = options.find((option) => option !== '--json');

      if (unknownOption) {
        throw new Error(`Unknown option for skills verify: ${unknownOption}`);
      }

      const report = await runPostPlusSkillVerify();

      if (options.includes('--json')) {
        writeJson(report);
      } else {
        process.stdout.write(`${formatSkillBaselineVerifyReport(report)}\n`);
      }

      return report.ok ? 0 : 1;
    }
    case 'help':
    case '--help':
    case '-h':
    case undefined:
      process.stdout.write(`PostPlus CLI — skills commands

Usage:
  postplus skills verify [--json]  Check installed public skills against their verified release

Options:
  --json    Output results as JSON
  --help, -h  Show help without verifying files

Examples:
  postplus skills verify
  postplus skills verify --json

Next: Follow the reported action; use postplus install to repair from this CLI's bundled skills.

Install scope:
  postplus install                      Repair global skills from the local bundle
  postplus install --current-directory  Repair current project skills from the local bundle
  postplus update                       Update current project Skills when present, otherwise global
  postplus update --current-directory   Update PostPlus skills in the current directory
  postplus uninstall                    Remove global PostPlus skills
  postplus uninstall --current-directory  Remove PostPlus skills from the current directory

Official skills:
  Install and update replace same-name skills with the bundled release and remove retired PostPlus skills.
  Local edits are overwritten without prompts or backups. Correct content is reused.
`);
      return 0;
    default:
      throw new Error(`Unknown command: skills ${subcommand}`);
  }
}

function writeJson(value: unknown): void {
  process.stdout.write(`${JSON.stringify(value, null, 2)}\n`);
}

function isHelpFlag(value: string): boolean {
  return value === '--help' || value === '-h';
}

function hasSubcommandHelp(args: string[]): boolean {
  return args[0] === 'help' || args.some(isHelpFlag);
}

function hasHelpRequest(args: string[]): boolean {
  const [command, ...rest] = args;
  if (!command || command === 'help' || isHelpFlag(command)) return true;
  if (rest.some(isHelpFlag)) return true;
  if (rest[0] === 'help') return true;
  if (rest[0] && !rest[0].startsWith('-') && rest[1] === 'help') return true;
  if (
    command === 'media' &&
    rest[0] &&
    !rest[0].startsWith('-') &&
    rest[1] &&
    !rest[1].startsWith('-') &&
    rest[2] === 'help'
  ) {
    return true;
  }
  return false;
}

function parseDiagnosticOptions(args: string[]): DiagnosticCommandOptions {
  const options: DiagnosticCommandOptions = {
    json: false,
  };

  for (let index = 0; index < args.length; index += 1) {
    const arg = args[index];

    if (arg === '--json') {
      options.json = true;
      continue;
    }

    if (arg === '--skill') {
      const skillId = args[index + 1];

      if (!skillId || skillId.startsWith('--')) {
        throw new Error('Missing value for --skill.');
      }

      options.skillId = skillId;
      index += 1;
      continue;
    }

    throw new Error(`Unknown option for diagnostics command: ${arg}`);
  }

  return options;
}

function parseSkillMutationOptions(
  args: string[],
  commandName: 'install' | 'update' | 'uninstall',
): { scope: PostPlusSkillsInstallScope; json: boolean } {
  let json = false;
  let scope: PostPlusSkillsInstallScope = 'global';

  for (const arg of args) {
    if (arg === '--json') {
      json = true;
      continue;
    }
    if (arg === '--current-directory') {
      scope = 'current-directory';
      continue;
    }

    throw new Error(`Unknown option for ${commandName}: ${arg}`);
  }

  return { scope, json };
}

async function runAuthLogout(json: boolean): Promise<number> {
  const report = await clearAuthState();
  if (json) {
    writeJson(report);
  } else {
    process.stdout.write(`${formatAuthStatusReport(report)}\n`);
  }
  return 0;
}

async function runAuthRefresh(json: boolean): Promise<number> {
  const report = await refreshRemoteAuth();
  if (json) {
    writeJson(report);
  } else {
    process.stdout.write(`${formatAuthRefreshReport(report)}\n`);
  }
  return report.ok ? 0 : 1;
}

async function runAuthRevoke(json: boolean): Promise<number> {
  const report = await revokeRemoteAuthAndReport();
  if (json) {
    writeJson(report);
  } else {
    process.stdout.write(`${formatAuthStatusReport(report)}\n`);
  }
  return 0;
}

async function runAuthLogin(browser: boolean): Promise<number> {
  const report = await loginWithCloudHandoff({ browser });
  if (report.ok) {
    process.stdout.write('Successfully authenticated.\n');
  }
  return report.ok ? 0 : 1;
}

async function runAuthValidate(json: boolean): Promise<number> {
  const report = await validateRemoteAuth();
  if (json) {
    writeJson(report);
  } else {
    process.stdout.write(`${formatAuthValidateReport(report)}\n`);
  }
  return report.ok ? 0 : 1;
}

async function main(): Promise<void> {
  const manifest = JSON.parse(
    await readFile(new URL('../package.json', import.meta.url), 'utf8'),
  );
  const minimum = /^>=(\d+)\.(\d+)\.(\d+)$/.exec(manifest.engines.node);
  if (!minimum) throw new Error('Invalid CLI Node runtime requirement.');
  const actual = process.versions.node.split('.').map(Number);
  const required = minimum.slice(1).map(Number);
  const difference = actual
    .map((part, index) => part - required[index]!)
    .find((part) => part !== 0);
  if (difference !== undefined && difference < 0)
    throw new Error(
      `PostPlus CLI requires Node.js ${manifest.engines.node}; found ${process.versions.node}. Upgrade Node.js before running this command.`,
    );
  const inputArgs = process.argv.slice(2);
  const args =
    inputArgs[0] === 'help' && inputArgs[1] && !inputArgs[1].startsWith('-')
      ? [...inputArgs.slice(1), '--help']
      : inputArgs;
  const [command, ...rest] = args;

  // Intercept retired top-level commands before config permission checks and
  // before help bypasses so every retired invocation emits the structured error.
  if (command && Object.hasOwn(RETIRED_COMMAND_MIGRATIONS, command)) {
    throw new PostPlusFailure(
      `Command \`postplus ${command}\` has been retired in PostPlus CLI v2.0.`,
      {
        code: 'postplus_cli_command_retired',
        stage: command,
        service: 'cli',
        retryable: false,
        action: RETIRED_COMMAND_MIGRATIONS[command]!,
      },
    );
  }

  // Help and bundled capability discovery do not inspect or mutate account state.
  if (command && command !== 'list' && !hasHelpRequest(args)) {
    await assertConfigFilePermissions();
  }
  const json = rest.includes('--json');

  switch (command) {
    case undefined:
    case '--help':
    case '-h':
      await printHelp();
      process.exitCode = 0;
      return;
    case '--version':
    case '-v':
    case 'version':
      if (hasSubcommandHelp(rest)) {
        process.exitCode = printReadOnlyHelp('version', json);
        return;
      }
      assertOnlyOptions(rest, [], 'version');
      process.exitCode = await runVersion();
      return;
    case 'help': {
      const [helpTopic] = rest;
      if (helpTopic === 'doctor' || helpTopic === 'status') {
        printDiagnosticHelp(helpTopic, json);
      } else if (helpTopic === 'auth') {
        printAuthHelp();
      } else if (helpTopic === 'skills') {
        await runSkillsCommand(['help']);
      } else {
        await printHelp();
      }
      process.exitCode = 0;
      return;
    }
    case 'ads':
      process.exitCode = await runAdsCommand(rest);
      return;
    case 'boards':
      process.exitCode = await runBoardsCommand(rest);
      return;
    case 'brand':
      process.exitCode = await runBrandCommand(rest);
      return;
    case 'account':
      process.exitCode = await runAccountCommand(rest);
      return;
    case 'balance':
      if (!hasSubcommandHelp(rest)) {
        process.stderr.write(
          'Deprecation: `postplus balance` has been replaced by `postplus account`.\n',
        );
      }
      process.exitCode = await runAccountCommand(rest);
      return;
    case 'media':
      process.exitCode = (await runHostedDomainCommand(
        'media',
        rest,
      )) as number;
      return;
    case 'doctor':
      if (hasSubcommandHelp(rest)) {
        process.exitCode = printDiagnosticHelp('doctor', json);
        return;
      }
      process.exitCode = await runDoctor(parseDiagnosticOptions(rest));
      return;
    case 'workspace':
      process.exitCode = await runWorkspaceCommand(rest);
      return;
    case 'runs':
      process.exitCode = await runRunsCommand(rest);
      return;
    case 'skills':
      process.exitCode = await runSkillsCommand(rest);
      return;
    case 'install':
      process.exitCode = await runSkillInstallCommand(rest);
      return;
    case 'update':
      process.exitCode = await runSkillUpdateCommand(rest);
      return;
    case 'uninstall':
      process.exitCode = await runSkillUninstallCommand(rest);
      return;
    case 'list':
      if (hasSubcommandHelp(rest)) {
        process.exitCode = printReadOnlyHelp('list', json);
        return;
      }
      assertOnlyOptions(rest, ['--json'], 'list');
      process.exitCode = await runList(json);
      return;
    case 'status':
      if (hasSubcommandHelp(rest)) {
        process.exitCode = printDiagnosticHelp('status', json);
        return;
      }
      process.exitCode = await runStatus(parseDiagnosticOptions(rest));
      return;
    case 'auth': {
      const [subcommand, ...authRest] = rest;
      if (hasSubcommandHelp(authRest)) {
        if (
          !['login', 'refresh', 'revoke', 'status', 'validate', 'logout'].includes(
            subcommand ?? '',
          )
        ) {
          throw new Error(`Unknown command: auth ${subcommand}`);
        }
        printAuthHelp();
        process.exitCode = 0;
        return;
      }
      if (
        ['refresh', 'revoke', 'status', 'validate', 'logout'].includes(
          subcommand ?? '',
        )
      ) {
        assertOnlyOptions(authRest, ['--json'], `auth ${subcommand}`);
      }
      switch (subcommand) {
        case 'login': {
          if (hasSubcommandHelp(authRest)) {
            printAuthHelp();
            process.exitCode = 0;
            return;
          }
          const unknownOption = authRest.find((arg) => arg !== '--no-browser');
          if (unknownOption !== undefined) {
            throw new Error(`Unknown option for auth login: ${unknownOption}`);
          }
          process.exitCode = await runAuthLogin(
            !authRest.includes('--no-browser'),
          );
          return;
        }
        case 'refresh':
          process.exitCode = await runAuthRefresh(authRest.includes('--json'));
          return;
        case 'revoke':
          process.exitCode = await runAuthRevoke(authRest.includes('--json'));
          return;
        case 'status':
          process.exitCode = await runAuthStatus(authRest.includes('--json'));
          return;
        case 'validate':
          process.exitCode = await runAuthValidate(authRest.includes('--json'));
          return;
        case 'logout':
          process.exitCode = await runAuthLogout(authRest.includes('--json'));
          return;
        case 'help':
        case '--help':
        case '-h':
        case undefined:
          printAuthHelp();
          process.exitCode = 0;
          return;
        default:
          throw new Error(`Unknown command: auth ${subcommand}`);
      }
    }
    default:
      throw new PostPlusFailure(`Unknown command: ${command}`, {
        code: 'postplus_unknown_command',
        stage: 'parse',
        action: 'Run postplus --help.',
      });
  }
}

async function runMainWithRecovery(): Promise<void> {
  try {
    await main();
  } catch (error) {
    if (error instanceof PostPlusClientUpgradeRequiredError) {
      const recovery = await runPostPlusClientUpgradeRecovery({
        originalArgs: error.recoveryArgs ?? process.argv.slice(2),
        payload: error.payload,
      });
      if (
        recovery.exitCode !== 0 &&
        (!recovery.attempted || recovery.updateExitCode !== 0)
      ) {
        throw new PostPlusFailure(
          'PostPlus could not complete the required update.',
          {
            code: 'postplus_client_upgrade_failed',
            stage: 'compatibility-recovery',
            service: 'cli',
            retryable: false,
            action:
              'Stop automatic recovery and report this failure; do not run another update or resubmit the task.',
          },
          { cause: error },
        );
      }
      process.exitCode = recovery.exitCode === 0 ? 0 : 1;
      return;
    }

    throw error;
  }
}

runMainWithRecovery()
  .then(() => {
    if (process.exitCode && process.exitCode !== 0) process.exitCode = 1;
  })
  .catch((error: unknown) => {
    if (
      error instanceof HostedProductRequestError &&
      ['subscription_required', 'postplus_cli_subscription_required'].includes(
        error.productError.code ?? '',
      )
    ) {
      if (process.argv.includes('--json')) {
        process.stdout.write(
          `${JSON.stringify({ error: error.productError }, null, 2)}\n`,
        );
      }
      process.stderr.write(`${error.message}\n`);
      process.exitCode = 1;
      return;
    }
    writeFailure(error, {
      automaticRecovery:
        process.env[POSTPLUS_CLIENT_RECOVERY_ATTEMPT_ENV] === '1',
      json: process.argv.includes('--json'),
      stage: process.argv[2] ?? 'command',
      helpCommand: helpCommandForArgs(process.argv.slice(2)),
    });
    process.exitCode = 1;
  });

function printSkillMutationHelp(command: string, json: boolean): number {
  const help = {
    purpose:
      command === 'install'
        ? 'Install and verify the skills bundled with this CLI.'
        : command === 'update'
          ? 'Update PostPlus CLI and its matching skills.'
          : 'Remove installed PostPlus skills.',
    examples: [`postplus ${command}`, `postplus ${command} --current-directory`],
    next:
      command === 'uninstall'
        ? 'Same-name PostPlus skills are removed without backups, including local edits. Continue in the current conversation; do not use the removed Skills.'
        : 'Same-name skills are replaced with official content without prompts or backups. Correct content is reused. Read the updated Skill and required references after a successful update. Continue the original task in this conversation.',
    command: `postplus ${command}`,
    usage: `postplus ${command} [--current-directory] [--json]`,
    options: {
      '--current-directory': 'Target this project.',
      '--json': 'Return machine-readable output.',
    },
  };
  if (json) process.stdout.write(`${JSON.stringify(help)}\n`);
  else
    process.stdout.write(
      `${help.purpose}\n\nUsage: ${help.usage}\n\nOptions:\n${Object.entries(
        help.options,
      )
        .map(([flag, detail]) => `${flag}  ${detail}`)
        .join('\n')}\n\nExamples:\n${help.examples.join('\n')}\n\nNext: ${help.next}\n`,
    );
  return 0;
}

function printDiagnosticHelp(
  command: 'doctor' | 'status',
  json: boolean,
): number {
  const help = {
    command: `postplus ${command}`,
    purpose:
      command === 'doctor'
        ? 'Check PostPlus readiness and identify blocking problems. Use after a setup or task readiness failure.'
        : 'Show overall PostPlus status: readiness checks, authentication, installed skills, and available updates.',
    usage: `postplus ${command} [--skill <skill-id>] [--json]`,
    options: {
      '--skill <skill-id>':
        'Inspect requirements relevant to a specific released skill.',
      '--json': 'Show the complete structured report.',
      '--help, -h': 'Show help without login, checks, or network requests.',
    },
    checks:
      command === 'doctor'
        ? [
            'Client compatibility',
            'Service configuration',
            'Hosted capabilities',
            'Local dependencies',
            'Authentication',
            'Skill catalog',
          ]
        : [
            'Includes doctor checks, auth state, installed skill content, and update information',
          ],
    examples: [
      `postplus ${command}`,
      `postplus ${command} --skill ad-creative-search --json`,
    ],
    results:
      command === 'doctor'
        ? 'Blocking required checks return exit code 1. Exit code 0 does not guarantee every task-specific capability is ready.'
        : 'Exit code 1 means a reported component needs attention; inspect --json for details.',
    next: 'Follow the reported action, then check again. Verify installed skill content with postplus skills verify.',
    related:
      command === 'doctor'
        ? 'postplus status includes doctor plus auth, installed skills, and update information.'
        : 'postplus doctor focuses on readiness checks and their suggested actions.',
    limits:
      'The command may contact PostPlus services. It does not prove this agent session has loaded skills. Help itself is offline.',
  };
  if (json) process.stdout.write(`${JSON.stringify(help)}\n`);
  else
    process.stdout.write(
      `${help.purpose}\n\nUsage:\n  ${help.usage}\n\nOptions:\n${Object.entries(
        help.options,
      )
        .map(([flag, detail]) => `  ${flag}  ${detail}`)
        .join('\n')}\n\nChecks:\n  ${help.checks.join(', ')}\n\nExamples:\n  ${help.examples.join('\n  ')}\n\nResults:\n  ${help.results}\n\nNext:\n  ${help.next}\n  ${help.related}\n\n${help.limits}\n`,
    );
  return 0;
}

function assertOnlyOptions(
  args: string[],
  allowed: string[],
  command: string,
): void {
  const invalid = args.find((arg) => !allowed.includes(arg));
  if (invalid) throw new Error(`Unknown option for ${command}: ${invalid}`);
}

function printReadOnlyHelp(command: 'list' | 'version', json: boolean): number {
  const help = {
    command: `postplus ${command}`,
    purpose:
      command === 'list'
        ? 'Discover what PostPlus can do, grouped by the task you want to complete.'
        : 'Show the installed CLI version.',
    usage: `postplus ${command}${command === 'list' ? ' [--json]' : ''}`,
    options:
      command === 'list'
        ? '--json: structured output; --help, -h: help'
        : '--help, -h: help',
    examples: [`postplus ${command}`],
    next:
      command === 'list'
        ? 'Describe a task from the examples to your agent. Use postplus list --json for full skill details.'
        : 'Use postplus status for readiness and update information.',
  };
  process.stdout.write(
    json
      ? `${JSON.stringify(help)}\n`
      : `${help.purpose}\nUsage: ${help.usage}\nOptions: ${help.options}\nExamples: ${help.examples.join('\n')}\nNext: ${help.next}\n`,
  );
  return 0;
}

function helpCommandForArgs(args: string[]): string {
  const [command, subcommand, target] =
    args[0] === 'help' ? args.slice(1) : args;
  if (!command || command.startsWith('-')) return 'postplus';
  const parts = ['postplus', command];
  const children: Record<string, string[]> = {
    ads: ['search', 'similar', 'show', 'taxonomy', 'stats'],
    boards: ['list', 'create', 'show', 'add', 'remove'],
    brand: ['preview', 'list', 'show', 'save'],
    account: [],
    media: [
      'schema',
      'poll',
      'estimate',
      'upload',
      'download',
      ...buildVerbTargetIndex('media').keys(),
    ],
    auth: ['login', 'refresh', 'revoke', 'status', 'validate', 'logout'],
    workspace: ['status', 'list', 'use'],
    runs: ['list', 'show'],
    skills: ['verify'],
  };
  if (subcommand && children[command]?.includes(subcommand)) {
    if (/^[a-z][a-z0-9-]*$/.test(subcommand)) parts.push(subcommand);
  }
  if (target && parts.length === 3) {
    const index = command === 'media' ? buildVerbTargetIndex('media') : null;
    const valid =
      subcommand === 'estimate'
        ? [...(index?.values() ?? [])].some((targets) => targets.has(target))
        : index?.get(subcommand!)?.has(target);
    if (valid) parts.push(target);
  }
  return parts.join(' ');
}

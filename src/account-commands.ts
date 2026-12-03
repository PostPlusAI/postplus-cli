import { resolveFreshRemoteAuth } from './auth-session.js';
import { sendAuthedCloudRequest } from './authed-cloud-request.js';
import { readPostPlusCompatibilityError } from './client-compatibility.js';
import {
  readCloudJsonResponse,
  responseFailure,
  withResponseMetadata,
} from './failure-contract.js';
import { clearUpdateCheckCache } from './update-check.js';

const ACCOUNT_REQUEST_TIMEOUT_MS = 30_000;

export type HostedAccountReport = {
  accountId: string;
  accountType: 'personal' | 'team' | null;
  accountName: string | null;
  accountSlug: string | null;
  subscriptionStatus: string | null;
  subscriptionTier: string | null;
  cliAccessGranted: boolean | null;
  accessReason: string | null;
  availableCredits: number;
  reservedCredits: number;
  upgradeUrl: string | null;
  topUpUrl: string | null;
};

function readString(value: unknown): string | null {
  return typeof value === 'string' && value.trim() ? value.trim() : null;
}

function readNumber(value: unknown): number | null {
  return typeof value === 'number' && Number.isFinite(value) ? value : null;
}

function readAccountType(value: unknown): 'personal' | 'team' | null {
  return value === 'personal' || value === 'team' ? value : null;
}

function readSafeHttpUrl(value: unknown): string | null {
  const raw = readString(value);
  if (!raw) return null;
  try {
    const parsed = new URL(raw);
    if (parsed.protocol !== 'https:' && parsed.protocol !== 'http:') return null;
    if (parsed.username || parsed.password) return null;
    return parsed.href;
  } catch {
    return null;
  }
}

export async function fetchHostedAccountStatus(): Promise<HostedAccountReport> {
  const response = await sendAuthedCloudRequest({
    auth: await resolveFreshRemoteAuth(),
    method: 'GET',
    pathName: '/api/postplus-cli/hosted/account',
    retryOn401: () => resolveFreshRemoteAuth({ forceRefresh: true }),
    timeoutMs: ACCOUNT_REQUEST_TIMEOUT_MS,
  });

  const payload = await readCloudJsonResponse(response, 'account-read');

  if (!response.ok) {
    const compatibilityError = readPostPlusCompatibilityError(payload);
    if (compatibilityError) {
      await clearUpdateCheckCache();
      throw withResponseMetadata(compatibilityError, response);
    }
    throw responseFailure(payload, response, { stage: 'account-read' });
  }

  if (!payload || typeof payload !== 'object' || Array.isArray(payload)) {
    throw new Error('PostPlus Cloud returned an invalid account response.');
  }

  const record = payload as Record<string, unknown>;
  const availableCredits =
    readNumber(record.availableCredits) ??
    readNumber(record.topUpCredits) ??
    0;

  return {
    accountId: readString(record.accountId) ?? '',
    accountType: readAccountType(record.accountType),
    accountName: readString(record.accountName),
    accountSlug: readString(record.accountSlug),
    subscriptionStatus: readString(record.subscriptionStatus),
    subscriptionTier: readString(record.subscriptionTier),
    cliAccessGranted:
      typeof record.cliAccessGranted === 'boolean' ? record.cliAccessGranted : null,
    accessReason: readString(record.accessReason),
    availableCredits,
    reservedCredits: readNumber(record.reservedCredits) ?? 0,
    upgradeUrl: readSafeHttpUrl(record.upgradeUrl),
    topUpUrl: readSafeHttpUrl(record.topUpUrl),
  };
}

export function formatHostedAccountReport(report: HostedAccountReport): string {
  const accountLabel = report.accountName
    ? `${report.accountName}${report.accountType ? ` (${report.accountType})` : ''}`
    : (report.accountType ?? report.accountId);
  const subscriptionLabel = report.subscriptionTier
    ? `${report.subscriptionTier}${report.subscriptionStatus ? ` (${report.subscriptionStatus})` : ''}`
    : (report.subscriptionStatus ?? 'none');
  const accessLabel =
    report.cliAccessGranted === true
      ? 'granted'
      : report.cliAccessGranted === false
        ? `restricted${report.accessReason ? ` (${report.accessReason})` : ''}`
        : 'unknown';

  const lines = [
    'PostPlus account',
    '',
    `Account: ${accountLabel}`,
    `Subscription: ${subscriptionLabel}`,
    `CLI/MCP access: ${accessLabel}`,
    `Top-Up available credits: ${report.availableCredits}`,
    `Reserved (in-flight): ${report.reservedCredits} credits`,
  ];

  if (report.upgradeUrl) {
    lines.push(`Upgrade URL: ${report.upgradeUrl}`);
  }
  if (report.topUpUrl) {
    lines.push(`Top-Up URL: ${report.topUpUrl}`);
  }

  return lines.join('\n');
}

export function printAccountHelp(): void {
  process.stdout.write(`Show the selected workspace account, subscription access, and Top-Up credits.

Usage:
  postplus account [--json]

Options:
  --json      Return structured account status and Top-Up credit balances.
  --help, -h  Show help without contacting the service.

Examples:
  postplus account
  postplus account --json

Next:
  Use postplus runs list to inspect recent media generation runs. Running account requires authentication.
`);
}

export async function runAccountCommand(args: string[]): Promise<number> {
  if (args[0] === 'help' || args.some((arg) => arg === '--help' || arg === '-h')) {
    printAccountHelp();
    return 0;
  }

  let json = false;
  for (const arg of args) {
    if (arg === '--json') {
      json = true;
      continue;
    }
    throw new Error(`Unknown option for account: ${arg}`);
  }

  const report = await fetchHostedAccountStatus();

  if (json) {
    process.stdout.write(`${JSON.stringify(report, null, 2)}\n`);
  } else {
    process.stdout.write(`${formatHostedAccountReport(report)}\n`);
  }

  return 0;
}

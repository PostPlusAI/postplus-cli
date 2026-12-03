import { randomUUID } from 'node:crypto';
import { mkdir, readFile, rename, rm, writeFile } from 'node:fs/promises';
import { dirname, resolve } from 'node:path';

import { resolveFreshRemoteAuth } from './auth-session.js';
import { sendAuthedCloudRequest } from './authed-cloud-request.js';
import { readPostPlusCompatibilityError } from './client-compatibility.js';
import {
  PostPlusFailure,
  readCloudJsonResponse,
  responseFailure,
  withResponseMetadata,
} from './failure-contract.js';
import {
  HostedProductRequestError,
  readHostedProductError,
} from './hosted-command-runtime.js';
import { isNetworkFailure, isTlsFailure } from './network-diagnostics.js';
import { clearUpdateCheckCache } from './update-check.js';

const BRAND_DEFAULT_TIMEOUT_MS = 120_000;
const BRAND_PREVIEW_TIMEOUT_MS = 300_000;
const UUID_RE = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/iu;
const ALLOWED_SECTIONS = new Set(['facts', 'voice', 'visual']);

const BRAND_MAIN_HELP = `PostPlus CLI — brand commands
Manage shared team Brand Kit context: preview official websites, list brands,
read versioned brand sections, and save revision-checked updates.

Usage:
  postplus brand preview --url <https://official-website> [--json] [--output <result.json>]
  postplus brand list [--query <text>] [--cursor <uuid>] [--limit <1..48>] [--json] [--output <result.json>]
  postplus brand show <brand-id> [--version <uuid>] [--sections facts,voice,visual] [--json] [--output <result.json>]
  postplus brand save <brand-id> --revision <n> --file <content.json> [--draft] [--json] [--output <result.json>]

Read IDs and revisions before editing. Saving uses expected_revision to prevent
overwriting teammate edits. Help is offline and makes no network requests.
`;

const BRAND_PREVIEW_HELP = `PostPlus CLI — brand preview
Fetch official website context and analysis guide to draft a Brand Kit proposal.

Usage:
  postplus brand preview --url <https://official-website> [--json] [--output <result.json>]
`;

const BRAND_LIST_HELP = `PostPlus CLI — brand list
List Brand Kits accessible in the selected workspace.

Usage:
  postplus brand list [--query <text>] [--cursor <uuid>] [--limit <1..48>] [--json] [--output <result.json>]
`;

const BRAND_SHOW_HELP = `PostPlus CLI — brand show
Inspect a Brand Kit or resolve specific brand sections (facts, voice, visual).

Usage:
  postplus brand show <brand-id> [--version <uuid>] [--sections facts,voice,visual] [--json] [--output <result.json>]
`;

const BRAND_SAVE_HELP = `PostPlus CLI — brand save
Save Brand Kit content with optimistic concurrency (--revision).

Usage:
  postplus brand save <brand-id> --revision <n> --file <content.json> [--draft] [--json] [--output <result.json>]

Default saves and activates as current brand; pass --draft to save a draft version only.
`;

export type ParsedBrandCommand = {
  subcommand: 'preview' | 'list' | 'show' | 'save';
  body: Record<string, unknown>;
  json: boolean;
  output: string | null;
};

function isHelp(value: string | undefined): boolean {
  return value === 'help' || value === '--help' || value === '-h';
}

function isHelpFlag(value: string | undefined): boolean {
  return value === '--help' || value === '-h';
}

function helpForSubcommand(subcommand: string | undefined): string {
  switch (subcommand) {
    case 'preview':
      return BRAND_PREVIEW_HELP;
    case 'list':
      return BRAND_LIST_HELP;
    case 'show':
      return BRAND_SHOW_HELP;
    case 'save':
      return BRAND_SAVE_HELP;
    default:
      return BRAND_MAIN_HELP;
  }
}

function requireFlagValue(args: string[], index: number, flag: string): string {
  const value = args[index + 1];
  if (!value || !value.trim() || value.startsWith('--')) {
    throw new Error(`Missing value for ${flag}.`);
  }
  return value.trim();
}

function assertPublicBrandHttpsUrl(raw: string): string {
  if (raw.length > 2048) {
    throw new Error('--url must be at most 2048 characters.');
  }
  let parsed: URL;
  try {
    parsed = new URL(raw);
  } catch {
    throw new Error('--url must be a valid public HTTPS website.');
  }
  if (
    parsed.protocol !== 'https:' ||
    parsed.username ||
    parsed.password ||
    [...parsed.searchParams.keys()].some((key) =>
      /token|secret|signature|credential|api.?key/iu.test(key),
    )
  ) {
    throw new Error('--url must use HTTPS without userinfo or secret query parameters.');
  }
  return raw;
}

export async function parseBrandCommand(args: string[]): Promise<ParsedBrandCommand> {
  const [subcommand, ...rest] = args;
  if (!['preview', 'list', 'show', 'save'].includes(subcommand ?? '')) {
    throw new Error(`Unknown command: brand ${subcommand ?? ''}`.trim());
  }

  const seen = new Set<string>();
  const positional: string[] = [];
  const values = new Map<string, string>();
  let json = false;
  let draft = false;
  let output: string | null = null;

  for (let i = 0; i < rest.length; i += 1) {
    const arg = rest[i]!;
    if (!arg.startsWith('--')) {
      positional.push(arg);
      continue;
    }
    if (seen.has(arg)) {
      throw new Error(`Duplicate option for brand ${subcommand}: ${arg}.`);
    }
    seen.add(arg);
    if (arg === '--json') {
      json = true;
      continue;
    }
    if (arg === '--draft' && subcommand === 'save') {
      draft = true;
      continue;
    }
    if (arg === '--output') {
      output = requireFlagValue(rest, i, arg);
      i += 1;
      continue;
    }
    const allowedBySubcommand: Record<string, string[]> = {
      preview: ['--url'],
      list: ['--query', '--cursor', '--limit'],
      show: ['--version', '--sections'],
      save: ['--revision', '--file'],
    };
    if (!allowedBySubcommand[subcommand!]!.includes(arg)) {
      throw new Error(`Unknown option for brand ${subcommand}: ${arg}`);
    }
    values.set(arg.slice(2), requireFlagValue(rest, i, arg));
    i += 1;
  }

  if (subcommand === 'preview') {
    if (positional.length > 0) {
      throw new Error(`Unexpected positional argument: ${positional[0]}`);
    }
    const url = values.get('url');
    if (!url) {
      throw new Error('Missing required option --url.');
    }
    return {
      subcommand: 'preview',
      body: {
        action: 'preview_brand_website',
        website: assertPublicBrandHttpsUrl(url),
      },
      json,
      output,
    };
  }

  if (subcommand === 'list') {
    if (positional.length > 0) {
      throw new Error(`Unexpected positional argument: ${positional[0]}`);
    }
    const q = values.get('query');
    if (q !== undefined && q.length > 200) {
      throw new Error('--query must be at most 200 characters.');
    }
    const before = values.get('cursor');
    if (before !== undefined && !UUID_RE.test(before)) {
      throw new Error('--cursor must be a valid UUID.');
    }
    const limitRaw = values.get('limit');
    let limit: number | undefined;
    if (limitRaw !== undefined) {
      if (!/^\d+$/u.test(limitRaw)) {
        throw new Error('--limit must be an integer from 1 to 48.');
      }
      limit = Number(limitRaw);
      if (!Number.isSafeInteger(limit) || limit < 1 || limit > 48) {
        throw new Error('--limit must be an integer from 1 to 48.');
      }
    }
    return {
      subcommand: 'list',
      body: {
        action: 'brands',
        ...(q !== undefined ? { q } : {}),
        ...(before !== undefined ? { before } : {}),
        ...(limit !== undefined ? { limit } : {}),
      },
      json,
      output,
    };
  }

  if (subcommand === 'show') {
    if (positional.length !== 1) {
      throw new Error('postplus brand show requires a <brand-id>.');
    }
    const brandId = positional[0]!;
    if (!UUID_RE.test(brandId)) {
      throw new Error('brand show <brand-id> must be a valid UUID.');
    }
    const versionId = values.get('version');
    if (versionId !== undefined && !UUID_RE.test(versionId)) {
      throw new Error('--version must be a valid UUID.');
    }
    const sectionsRaw = values.get('sections');
    let sections: string[] | undefined;
    if (sectionsRaw !== undefined) {
      const parsed = sectionsRaw.split(',').map((s) => s.trim()).filter(Boolean);
      const unique = [...new Set(parsed)];
      if (unique.length === 0 || unique.length > 3 || unique.some((s) => !ALLOWED_SECTIONS.has(s))) {
        throw new Error('--sections must be a comma-separated subset of: facts, voice, visual.');
      }
      sections = unique;
    }

    return {
      subcommand: 'show',
      body: sections
        ? {
            action: 'resolve_brand',
            brand_id: brandId,
            ...(versionId ? { version_id: versionId } : {}),
            sections,
          }
        : {
            action: 'brand',
            brand_id: brandId,
            ...(versionId ? { version_id: versionId } : {}),
          },
      json,
      output,
    };
  }

  // subcommand === 'save'
  if (positional.length !== 1) {
    throw new Error('postplus brand save requires a <brand-id>.');
  }
  const brandId = positional[0]!;
  if (!UUID_RE.test(brandId)) {
    throw new Error('brand save <brand-id> must be a valid UUID.');
  }
  const revisionRaw = values.get('revision');
  if (revisionRaw === undefined) {
    throw new Error('Missing required option --revision.');
  }
  if (!/^\d+$/u.test(revisionRaw)) {
    throw new Error('--revision must be a non-negative integer.');
  }
  const expectedRevision = Number(revisionRaw);
  if (!Number.isSafeInteger(expectedRevision) || expectedRevision < 0) {
    throw new Error('--revision must be a non-negative integer.');
  }
  const filePath = values.get('file');
  if (!filePath) {
    throw new Error('Missing required option --file.');
  }
  let content: unknown;
  try {
    content = JSON.parse(await readFile(filePath, 'utf8')) as unknown;
  } catch (error) {
    throw new Error(
      error instanceof Error
        ? `Failed to read JSON file ${filePath}: ${error.message}`
        : `Failed to read JSON file ${filePath}.`,
    );
  }
  if (!content || typeof content !== 'object' || Array.isArray(content)) {
    throw new Error('--file must contain a JSON object of Brand Kit content.');
  }

  return {
    subcommand: 'save',
    body: {
      action: draft ? 'save_brand' : 'save_current_brand',
      brand_id: brandId,
      expected_revision: expectedRevision,
      content,
    },
    json,
    output,
  };
}

export function formatBrandListReport(payload: unknown): string {
  if (!payload || typeof payload !== 'object' || Array.isArray(payload)) {
    return 'PostPlus Brands\n\nNo brands payload returned.';
  }
  const record = payload as Record<string, unknown>;
  const brands = Array.isArray(record.brands)
    ? record.brands
    : Array.isArray(record.items)
      ? record.items
      : [];
  const lines = ['PostPlus Brands', '', `Brands: ${brands.length}`];
  for (const entry of brands) {
    if (!entry || typeof entry !== 'object' || Array.isArray(entry)) continue;
    const item = entry as Record<string, unknown>;
    const id = typeof item.id === 'string' ? item.id : typeof item.brand_id === 'string' ? item.brand_id : 'unknown';
    const name = typeof item.name === 'string' ? item.name : 'Unnamed brand';
    const revision = typeof item.revision === 'number' ? ` rev=${item.revision}` : '';
    lines.push(`- ${id}  ${name}${revision}`);
  }
  return lines.join('\n');
}

export function formatBrandDetailReport(payload: unknown): string {
  if (!payload || typeof payload !== 'object' || Array.isArray(payload)) {
    return 'PostPlus Brand\n\nNo brand payload returned.';
  }
  const record = payload as Record<string, unknown>;
  const brand =
    record.brand && typeof record.brand === 'object' && !Array.isArray(record.brand)
      ? (record.brand as Record<string, unknown>)
      : record;
  const id = typeof brand.id === 'string' ? brand.id : typeof brand.brand_id === 'string' ? brand.brand_id : 'unknown';
  const name = typeof brand.name === 'string' ? brand.name : 'Unnamed brand';
  const lines = [`PostPlus Brand ${id}`, '', `Name: ${name}`];
  if (typeof brand.revision === 'number') {
    lines.push(`Revision: ${brand.revision}`);
  }
  if (typeof brand.website === 'string' && brand.website) {
    lines.push(`Website: ${brand.website}`);
  }
  return lines.join('\n');
}

export function formatBrandPreviewReport(payload: unknown): string {
  if (!payload || typeof payload !== 'object' || Array.isArray(payload)) {
    return 'PostPlus Brand Website Preview\n\nNo preview payload returned.';
  }
  const record = payload as Record<string, unknown>;
  const ctx =
    record.website_context && typeof record.website_context === 'object' && !Array.isArray(record.website_context)
      ? (record.website_context as Record<string, unknown>)
      : record;
  const lines = ['PostPlus Brand Website Preview', ''];
  if (typeof ctx.website === 'string') lines.push(`Website: ${ctx.website}`);
  if (typeof ctx.title === 'string') lines.push(`Title: ${ctx.title}`);
  lines.push('Use `--json` to inspect full `website_context` and `analysis_guide`.');
  return lines.join('\n');
}

export function formatBrandSaveReport(payload: unknown): string {
  if (!payload || typeof payload !== 'object' || Array.isArray(payload)) {
    return 'PostPlus Brand Saved';
  }
  const record = payload as Record<string, unknown>;
  const brand =
    record.brand && typeof record.brand === 'object' && !Array.isArray(record.brand)
      ? (record.brand as Record<string, unknown>)
      : record;
  const id = typeof brand.id === 'string' ? brand.id : typeof brand.brand_id === 'string' ? brand.brand_id : 'unknown';
  const revision = typeof brand.revision === 'number' ? brand.revision : null;
  return [
    'PostPlus Brand Saved',
    '',
    `Brand ID: ${id}`,
    ...(revision !== null ? [`Revision: ${revision}`] : []),
  ].join('\n');
}

async function writeAtomicOutputFile(outputPath: string, text: string): Promise<void> {
  const destination = resolve(outputPath);
  await mkdir(dirname(destination), { recursive: true });
  const temporary = `${destination}.${randomUUID()}.tmp`;
  try {
    await writeFile(temporary, text, { flag: 'wx', mode: 0o600 });
    await rename(temporary, destination);
  } finally {
    await rm(temporary, { force: true });
  }
}

export async function runBrandCommand(args: string[]): Promise<number> {
  const [subcommand, ...rest] = args;
  if (args.length === 0 || isHelp(subcommand)) {
    process.stdout.write(BRAND_MAIN_HELP);
    return 0;
  }
  if (
    ['preview', 'list', 'show', 'save'].includes(subcommand ?? '') &&
    (rest[0] === 'help' || rest.some((arg) => isHelpFlag(arg)))
  ) {
    process.stdout.write(helpForSubcommand(subcommand));
    return 0;
  }

  const command = await parseBrandCommand(args);
  const timeoutMs =
    command.subcommand === 'preview' ? BRAND_PREVIEW_TIMEOUT_MS : BRAND_DEFAULT_TIMEOUT_MS;

  let response: Response;
  try {
    response = await sendAuthedCloudRequest({
      auth: await resolveFreshRemoteAuth(),
      method: 'POST',
      pathName: '/api/postplus-cli/library',
      body: command.body,
      timeoutMs,
      retryOn401: () => resolveFreshRemoteAuth({ forceRefresh: true }),
    });
  } catch (error) {
    if (command.subcommand === 'save' && (isNetworkFailure(error) || isTlsFailure(error))) {
      throw new PostPlusFailure(
        'Brand save response could not be confirmed due to a network or TLS failure.',
        {
          code: 'postplus_cli_cloud_transport_failed',
          stage: 'brand-save',
          service: 'network',
          retryable: true,
          action:
            'Read the original brand ID. Retry the exact same request and revision; do not create a replacement brand.',
        },
        { cause: error },
      );
    }
    throw error;
  }

  const payload = await readCloudJsonResponse(response, `brand-${command.subcommand}`);

  if (!response.ok) {
    const compatibilityError = readPostPlusCompatibilityError(payload);
    if (compatibilityError) {
      await clearUpdateCheckCache();
      throw withResponseMetadata(compatibilityError, response);
    }
    const productError = readHostedProductError(payload);
    if (productError.code) {
      productError.httpStatus = response.status;
      const err = new HostedProductRequestError(productError, response.status);
      if (
        productError.userAction &&
        typeof productError.userAction === 'object' &&
        !('action' in err && (err as { action?: unknown }).action)
      ) {
        Object.assign(err, {
          action: `${productError.userAction.label}: ${productError.userAction.url}`,
        });
      }
      throw withResponseMetadata(err, response);
    }
    throw responseFailure(payload, response, {
      stage: `brand-${command.subcommand}`,
    });
  }

  if (!payload || typeof payload !== 'object') {
    throw withResponseMetadata(
      new PostPlusFailure('PostPlus Cloud returned an invalid brand response.', {
        code: 'postplus_cli_invalid_response',
        stage: `brand-${command.subcommand}`,
        service: 'postplus-cloud',
        retryable: false,
        action: 'Retry the command or report the correlation ID if the issue persists.',
      }),
      response,
    );
  }

  const jsonText = `${JSON.stringify(payload, null, 2)}\n`;
  if (command.output) {
    await writeAtomicOutputFile(command.output, jsonText);
  }

  if (command.json) {
    process.stdout.write(jsonText);
  } else {
    const formatted =
      command.subcommand === 'preview'
        ? formatBrandPreviewReport(payload)
        : command.subcommand === 'list'
          ? formatBrandListReport(payload)
          : command.subcommand === 'show'
            ? formatBrandDetailReport(payload)
            : formatBrandSaveReport(payload);
    process.stdout.write(`${formatted}\n`);
  }

  return 0;
}

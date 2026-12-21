import { writeAtomicOutputFile } from './ads-commands.js';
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
import { clearUpdateCheckCache } from './update-check.js';

const BOARDS_REQUEST_TIMEOUT_MS = 30_000;
const BOARDS_API_PATH = '/api/ad-library/boards';
const BOARD_NAME_MAX_LENGTH = 48;
const BOARD_DESCRIPTION_MAX_LENGTH = 240;
const UUID_RE = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/iu;
const DIGITS_RE = /^[0-9]+$/u;
const ERROR_CODE_RE = /^[a-z0-9_]+$/u;

const BOARDS_SUBCOMMANDS = ['list', 'create', 'show', 'add', 'remove'] as const;
export type BoardsSubcommand = (typeof BOARDS_SUBCOMMANDS)[number];

const BOARDS_MAIN_HELP = `PostPlus CLI — boards commands
Manage workspace Swipe Boards: list boards, create a board, inspect saved ads,
and pin or remove ads from a board.

Usage:
  postplus boards list [--json] [--output <result.json>]
  postplus boards create <name> [--description <text>] [--private] [--json] [--output <result.json>]
  postplus boards show <board-id> [--json] [--output <result.json>]
  postplus boards add <board-id> <archive-id> [--version <uuid>] [--json] [--output <result.json>]
  postplus boards remove <board-id> <archive-id> [--json] [--output <result.json>]

Run \`postplus boards <subcommand> --help\` for subcommand flags.
Help is offline and does not inspect auth or contact PostPlus Cloud.
`;

const BOARDS_LIST_HELP = `PostPlus CLI — boards list
List Swipe Boards accessible in the authenticated workspace.

Usage:
  postplus boards list [--json] [--output <result.json>]
`;

const BOARDS_CREATE_HELP = `PostPlus CLI — boards create
Create a new Swipe Board in the authenticated workspace.

Usage:
  postplus boards create <name> [--description <text>] [--private] [--json] [--output <result.json>]

Options:
  --description <text>  Optional board description (max ${BOARD_DESCRIPTION_MAX_LENGTH} characters)
  --private             Make the board private (visible only to its creator)
  --json                Output raw JSON response
  --output <file>       Write JSON response atomically to a file

<name> must be 1 to ${BOARD_NAME_MAX_LENGTH} characters.
`;

const BOARDS_SHOW_HELP = `PostPlus CLI — boards show
Inspect a single Swipe Board and its saved ad creatives.

Usage:
  postplus boards show <board-id> [--json] [--output <result.json>]

<board-id> must be a valid board UUID.
`;

const BOARDS_ADD_HELP = `PostPlus CLI — boards add
Save (pin) an ad creative to a Swipe Board.

Usage:
  postplus boards add <board-id> <archive-id> [--version <uuid>] [--json] [--output <result.json>]

Options:
  --version <uuid>  Optional carousel slot asset_version_id UUID to pin
  --json            Output raw JSON response
  --output <file>   Write JSON response atomically to a file
`;

const BOARDS_REMOVE_HELP = `PostPlus CLI — boards remove
Remove a saved ad creative from a Swipe Board.

Usage:
  postplus boards remove <board-id> <archive-id> [--json] [--output <result.json>]
`;

export type ParsedBoardsListCommand = {
  subcommand: 'list';
  method: 'GET';
  path: string;
  json: boolean;
  output: string | null;
};

export type ParsedBoardsCreateCommand = {
  subcommand: 'create';
  method: 'POST';
  path: string;
  body: {
    action: 'create';
    name: string;
    description?: string;
    is_private?: boolean;
  };
  json: boolean;
  output: string | null;
};

export type ParsedBoardsShowCommand = {
  subcommand: 'show';
  method: 'GET';
  path: string;
  json: boolean;
  output: string | null;
};

export type ParsedBoardsAddCommand = {
  subcommand: 'add';
  method: 'POST';
  path: string;
  body: {
    action: 'save_ad';
    board_id: string;
    archive_id: string;
    asset_version_id?: string;
  };
  json: boolean;
  output: string | null;
};

export type ParsedBoardsRemoveCommand = {
  subcommand: 'remove';
  method: 'POST';
  path: string;
  body: {
    action: 'remove_ad';
    board_id: string;
    archive_id: string;
  };
  json: boolean;
  output: string | null;
};

export type ParsedBoardsCommand =
  | ParsedBoardsListCommand
  | ParsedBoardsCreateCommand
  | ParsedBoardsShowCommand
  | ParsedBoardsAddCommand
  | ParsedBoardsRemoveCommand;

function isHelp(value: string | undefined): boolean {
  return value === 'help' || value === '--help' || value === '-h';
}

function isHelpFlag(value: string | undefined): boolean {
  return value === '--help' || value === '-h';
}

function isBoardsSubcommand(value: string | undefined): value is BoardsSubcommand {
  return (BOARDS_SUBCOMMANDS as readonly string[]).includes(value ?? '');
}

function helpForSubcommand(subcommand: string | undefined): string {
  switch (subcommand) {
    case 'list':
      return BOARDS_LIST_HELP;
    case 'create':
      return BOARDS_CREATE_HELP;
    case 'show':
      return BOARDS_SHOW_HELP;
    case 'add':
      return BOARDS_ADD_HELP;
    case 'remove':
      return BOARDS_REMOVE_HELP;
    default:
      return BOARDS_MAIN_HELP;
  }
}

function requireFlagValue(args: string[], index: number, flag: string): string {
  const value = args[index + 1];
  if (!value || !value.trim() || value.startsWith('--')) {
    throw new Error(`Missing value for ${flag}.`);
  }
  return value.trim();
}

export function parseBoardsCommand(args: string[]): ParsedBoardsCommand {
  const [subcommand, ...rest] = args;
  if (!isBoardsSubcommand(subcommand)) {
    throw new Error(`Unknown command: boards ${subcommand ?? ''}`.trim());
  }

  const seen = new Set<string>();
  const positional: string[] = [];
  let description: string | undefined;
  let isPrivate = false;
  let versionId: string | undefined;
  let json = false;
  let output: string | null = null;

  for (let i = 0; i < rest.length; i += 1) {
    const arg = rest[i]!;
    if (!arg.startsWith('--')) {
      positional.push(arg);
      continue;
    }
    if (seen.has(arg)) {
      throw new Error(`Duplicate option for boards ${subcommand}: ${arg}.`);
    }
    if (arg === '--json') {
      seen.add(arg);
      json = true;
      continue;
    }
    if (arg === '--output') {
      seen.add(arg);
      output = requireFlagValue(rest, i, arg);
      i += 1;
      continue;
    }
    if (subcommand === 'create' && arg === '--description') {
      seen.add(arg);
      const value = requireFlagValue(rest, i, arg);
      if (value.length > BOARD_DESCRIPTION_MAX_LENGTH) {
        throw new Error(`--description must be at most ${BOARD_DESCRIPTION_MAX_LENGTH} characters.`);
      }
      description = value;
      i += 1;
      continue;
    }
    if (subcommand === 'create' && arg === '--private') {
      seen.add(arg);
      isPrivate = true;
      continue;
    }
    if (subcommand === 'add' && arg === '--version') {
      seen.add(arg);
      const value = requireFlagValue(rest, i, arg);
      if (!UUID_RE.test(value)) {
        throw new Error('--version must be a valid UUID.');
      }
      versionId = value;
      i += 1;
      continue;
    }
    throw new Error(`Unknown option for boards ${subcommand}: ${arg}`);
  }

  if (subcommand === 'list') {
    if (positional.length > 0) {
      throw new Error(`Unexpected positional argument: ${positional[0]}`);
    }
    return {
      subcommand: 'list',
      method: 'GET',
      path: BOARDS_API_PATH,
      json,
      output,
    };
  }

  if (subcommand === 'create') {
    if (positional.length === 0) {
      throw new Error('postplus boards create requires a <name>.');
    }
    if (positional.length > 1) {
      throw new Error(`Unexpected positional argument: ${positional[1]}`);
    }
    const name = positional[0]!.trim();
    if (!name) {
      throw new Error('boards create <name> must not be empty.');
    }
    if (name.length > BOARD_NAME_MAX_LENGTH) {
      throw new Error(`boards create <name> must be at most ${BOARD_NAME_MAX_LENGTH} characters.`);
    }
    return {
      subcommand: 'create',
      method: 'POST',
      path: BOARDS_API_PATH,
      body: {
        action: 'create',
        name,
        ...(description !== undefined ? { description } : {}),
        ...(isPrivate ? { is_private: true } : {}),
      },
      json,
      output,
    };
  }

  if (subcommand === 'show') {
    if (positional.length === 0) {
      throw new Error('postplus boards show requires a <board-id>.');
    }
    if (positional.length > 1) {
      throw new Error(`Unexpected positional argument: ${positional[1]}`);
    }
    const boardId = positional[0]!.trim();
    if (!UUID_RE.test(boardId)) {
      throw new Error('boards show <board-id> must be a valid UUID.');
    }
    const params = new URLSearchParams({ board_id: boardId });
    return {
      subcommand: 'show',
      method: 'GET',
      path: `${BOARDS_API_PATH}?${params.toString()}`,
      json,
      output,
    };
  }

  // subcommand === 'add' | 'remove'
  if (positional.length === 0) {
    throw new Error(`postplus boards ${subcommand} requires <board-id> <archive-id>.`);
  }
  if (positional.length === 1) {
    throw new Error(`postplus boards ${subcommand} requires an <archive-id>.`);
  }
  if (positional.length > 2) {
    throw new Error(`Unexpected positional argument: ${positional[2]}`);
  }

  const boardId = positional[0]!.trim();
  const archiveId = positional[1]!.trim();
  if (!UUID_RE.test(boardId)) {
    throw new Error(`boards ${subcommand} <board-id> must be a valid UUID.`);
  }
  if (!DIGITS_RE.test(archiveId)) {
    throw new Error(`boards ${subcommand} <archive-id> must contain only digits.`);
  }

  if (subcommand === 'add') {
    return {
      subcommand: 'add',
      method: 'POST',
      path: BOARDS_API_PATH,
      body: {
        action: 'save_ad',
        board_id: boardId,
        archive_id: archiveId,
        ...(versionId !== undefined ? { asset_version_id: versionId } : {}),
      },
      json,
      output,
    };
  }

  return {
    subcommand: 'remove',
    method: 'POST',
    path: BOARDS_API_PATH,
    body: {
      action: 'remove_ad',
      board_id: boardId,
      archive_id: archiveId,
    },
    json,
    output,
  };
}

function formatBoardItemSummary(item: Record<string, unknown>, index: number): string {
  const archiveId = typeof item.archive_id === 'string' ? item.archive_id : 'unknown';
  const brands = Array.isArray(item.brand_names)
    ? item.brand_names.filter((v): v is string => typeof v === 'string').join(', ')
    : '';
  const media = typeof item.media_kind === 'string' ? item.media_kind : 'unknown';
  const status = typeof item.delivery_status === 'string' ? item.delivery_status : 'unknown';
  const activeDays = typeof item.active_days === 'number' ? `${item.active_days}d` : 'n/a';
  const headline =
    typeof item.headline === 'string' && item.headline.trim()
      ? item.headline.trim().slice(0, 100)
      : typeof item.body === 'string' && item.body.trim()
        ? item.body.trim().slice(0, 100)
        : '(no copy)';
  return `${index + 1}. [${archiveId}] ${brands || 'Unknown brand'} | ${media} | ${status} | active_days=${activeDays} | ${headline}`;
}

export function formatBoardsListReport(payload: unknown): string {
  if (!payload || typeof payload !== 'object' || Array.isArray(payload)) {
    return 'PostPlus Swipe Boards\n\nNo boards payload returned.';
  }
  const record = payload as Record<string, unknown>;
  const boards = Array.isArray(record.boards) ? record.boards : [];
  const totalSaved =
    typeof record.total_saved_count === 'number' ? record.total_saved_count : null;
  const lines = ['PostPlus Swipe Boards', ''];
  lines.push(
    totalSaved !== null
      ? `Boards: ${boards.length} | Total saved ads: ${totalSaved}`
      : `Boards: ${boards.length}`,
  );
  lines.push('');
  if (boards.length === 0) {
    lines.push('No boards found in this workspace.');
    return lines.join('\n');
  }
  boards.forEach((entry, index) => {
    if (!entry || typeof entry !== 'object' || Array.isArray(entry)) return;
    const board = entry as Record<string, unknown>;
    const id = typeof board.id === 'string' ? board.id : 'unknown';
    const name = typeof board.name === 'string' ? board.name : 'Untitled';
    const visibility = board.is_private === true ? ' (private)' : '';
    const itemCount =
      typeof board.item_count === 'number'
        ? board.item_count
        : Array.isArray(board.items)
          ? board.items.length
          : 0;
    const desc =
      typeof board.description === 'string' && board.description.trim()
        ? ` | ${board.description.trim().slice(0, 80)}`
        : '';
    lines.push(`${index + 1}. [${id}] ${name}${visibility} | items=${itemCount}${desc}`);
  });
  return lines.join('\n');
}

export function formatBoardDetailReport(
  payload: unknown,
  heading = 'PostPlus Board',
): string {
  if (!payload || typeof payload !== 'object' || Array.isArray(payload)) {
    return `${heading}\n\nNo board payload returned.`;
  }
  const record = payload as Record<string, unknown>;
  const board =
    record.board && typeof record.board === 'object' && !Array.isArray(record.board)
      ? (record.board as Record<string, unknown>)
      : null;
  if (!board) {
    return `${heading}\n\nNo board details returned.`;
  }

  const id = typeof board.id === 'string' ? board.id : 'unknown';
  const name = typeof board.name === 'string' ? board.name : 'Untitled';
  const items = Array.isArray(board.items) ? board.items : [];
  const itemCount = typeof board.item_count === 'number' ? board.item_count : items.length;
  const lines = [
    `${heading}: ${name}`,
    '',
    `ID: ${id}`,
    `Visibility: ${board.is_private === true ? 'private' : 'workspace'}`,
    `Items: ${itemCount}`,
  ];
  if (typeof board.description === 'string' && board.description.trim()) {
    lines.push(`Description: ${board.description.trim()}`);
  }
  if (board.share && typeof board.share === 'object' && !Array.isArray(board.share)) {
    const share = board.share as Record<string, unknown>;
    if (share.share_enabled === true && typeof share.share_url === 'string' && share.share_url) {
      lines.push(`Share URL: ${share.share_url}`);
    }
  }
  lines.push('');
  if (items.length === 0) {
    lines.push('No saved ads in this board yet.');
  } else {
    items.forEach((entry, index) => {
      if (entry && typeof entry === 'object' && !Array.isArray(entry)) {
        lines.push(formatBoardItemSummary(entry as Record<string, unknown>, index));
      }
    });
  }
  return lines.join('\n');
}

export async function runBoardsCommand(args: string[]): Promise<number> {
  const [subcommand, ...rest] = args;
  if (args.length === 0 || isHelp(subcommand)) {
    process.stdout.write(BOARDS_MAIN_HELP);
    return 0;
  }
  if (
    isBoardsSubcommand(subcommand) &&
    (rest[0] === 'help' || rest.some((arg) => isHelpFlag(arg)))
  ) {
    process.stdout.write(helpForSubcommand(subcommand));
    return 0;
  }

  const command = parseBoardsCommand(args);
  const response = await sendAuthedCloudRequest({
    auth: await resolveFreshRemoteAuth(),
    method: command.method,
    pathName: command.path,
    ...(command.method === 'POST' ? { body: command.body } : {}),
    retryOn401: () => resolveFreshRemoteAuth({ forceRefresh: true }),
    timeoutMs: BOARDS_REQUEST_TIMEOUT_MS,
  });

  const rawPayload = await readCloudJsonResponse(response, `boards-${command.subcommand}`);

  if (!response.ok) {
    const compatibilityError = readPostPlusCompatibilityError(rawPayload);
    if (compatibilityError) {
      await clearUpdateCheckCache();
      throw withResponseMetadata(compatibilityError, response);
    }
    const productError = readHostedProductError(rawPayload);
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
    if (rawPayload && typeof rawPayload === 'object' && !Array.isArray(rawPayload)) {
      const record = rawPayload as Record<string, unknown>;
      if (
        typeof record.error === 'string' &&
        ERROR_CODE_RE.test(record.error) &&
        typeof record.message === 'string' &&
        record.message.trim()
      ) {
        throw withResponseMetadata(
          new PostPlusFailure(record.message.trim(), {
            code: record.error,
            stage: `boards-${command.subcommand}`,
            service: 'postplus-cloud',
            retryable: response.status >= 500 || response.status === 429,
          }),
          response,
        );
      }
    }
    throw responseFailure(rawPayload, response, {
      stage: `boards-${command.subcommand}`,
    });
  }

  if (!rawPayload || typeof rawPayload !== 'object' || Array.isArray(rawPayload)) {
    throw withResponseMetadata(
      new PostPlusFailure('PostPlus Cloud returned an invalid boards response.', {
        code: 'postplus_cli_invalid_response',
        stage: `boards-${command.subcommand}`,
        service: 'postplus-cloud',
        retryable: false,
        action: 'Retry the command or report the correlation ID if the issue persists.',
      }),
      response,
    );
  }

  const jsonText = `${JSON.stringify(rawPayload, null, 2)}\n`;
  if (command.output) {
    await writeAtomicOutputFile(command.output, jsonText);
  }

  if (command.json) {
    process.stdout.write(jsonText);
  } else {
    const record = rawPayload as Record<string, unknown>;
    const formatted =
      command.subcommand === 'list'
        ? formatBoardsListReport(rawPayload)
        : command.subcommand === 'show'
          ? formatBoardDetailReport(rawPayload, 'PostPlus Board')
          : command.subcommand === 'create'
            ? formatBoardDetailReport(rawPayload, 'Created Board')
            : command.subcommand === 'add'
              ? formatBoardDetailReport(
                  rawPayload,
                  record.added === false
                    ? 'Board Updated (already saved)'
                    : 'Board Updated (saved ad)',
                )
              : formatBoardDetailReport(rawPayload, 'Board Updated (removed ad)');
    process.stdout.write(`${formatted}\n`);
  }

  return 0;
}

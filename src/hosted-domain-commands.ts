import { toFailureFact, PostPlusFailure } from './failure-contract.js';
import { createHash, randomUUID } from 'node:crypto';
import { readFile, stat } from 'node:fs/promises';
import path from 'node:path';

import { resolveFreshRemoteAuth } from './auth-session.js';
import { PostPlusClientUpgradeRequiredError } from './client-compatibility.js';
import { readLocalConfig } from './local-state.js';

import { HOSTED_MEDIA_REFERENCE_URI_PREFIX } from './generated/hosted-field-validation-core.generated.js';
import {
  HostedProductRequestError,
  type HostedRequestContext,
  assertSuccessfulMediaTerminal,
  dispatchHostedCommand,
  isTerminalRunStatus,
  pollHostedRunUntilSettled,
  postHostedJson,
  readHostedUploadOutput,
  readMediaPollRun,
  readMediaRunResult,
  shellQuoteArg,
  writeResult,
} from './hosted-command-runtime.js';
import {
  assertMediaUrlFieldSchemes,
  assertModelledFieldValuesInRange,
  assertNoUnknownModelledFields,
} from './hosted-field-validation.js';
import {
  type HostedDomain,
  type ManifestEndpoint,
  type ManifestField,
  type ResolvedVerbTarget,
  buildVerbTargetIndex,
  capabilityEndpointsWithFlag,
} from './hosted-manifest-index.js';
import {
  type LocalMediaFile,
  inferMediaMimeType,
  resolveManifestMediaInputs,
} from './hosted-media-input.js';
import {
  HostedMediaDownloadError,
  type HostedMediaTransferProgress,
  type MediaFileFingerprint,
  type SignedHostedUpload,
  createMediaFileFingerprint,
  downloadHostedMediaFile,
  resumeHostedMediaUpload,
  uploadHostedMediaFile,
} from './hosted-media-transfer.js';
import { requireHostedBaseUrl } from './hosted-release.js';
import { buildHostedRequestSchemaReport } from './hosted-request-schemas.js';
import {
  acknowledgeMediaRunCheckpoint,
  bindMediaCheckpointUpgradeRecovery,
  buildCheckpointResume,
  prepareMediaRunCheckpoint,
  readMediaRunCheckpoint,
} from './media-run-checkpoint.js';
import { fetchVideoDownloadResponse, inspectVideoFile } from './media-video-file.js';
import {
  fetchWithNetworkDiagnostics,
  isNetworkFailure,
} from './network-diagnostics.js';

export type { HostedRequestContext } from './hosted-command-runtime.js';

// Manifest-driven verb grammar index (SSOT projected from apps/web +
// public-skill-metadata via the generated manifest, bridged for generate-image
// and generate-video).
const MEDIA_VERB_ENDPOINTS = buildVerbTargetIndex('media');

const RETIRED_MEDIA_VERBS: Readonly<Record<string, string>> = {
  create:
    'Use `postplus media generate-image <endpoint-key>` or `postplus media generate-video <endpoint-key>` instead.',
  analyze:
    'Media analysis was retired in PostPlus CLI v2.0. Use `postplus media generate-image`, `postplus media generate-video`, `postplus media upload`, or `postplus media download`.',
  transcribe:
    'Audio and video transcription were retired in PostPlus CLI v2.0. Use `postplus media generate-image` or `postplus media generate-video`.',
  prepare:
    'Local media preparation was retired in PostPlus CLI v2.0. Use `postplus media upload` or pass local paths directly to `postplus media generate-image` / `generate-video`.',
};

type ParsedFlags = {
  values: Map<string, string>;
  booleans: Set<string>;
  booleanValues: Map<string, boolean>;
  arrays: Map<string, string[]>;
};

async function resolveRequestBody(
  context: HostedRequestContext | undefined,
  flags: ParsedFlags,
): Promise<{ body: unknown; errorInputLabel: string }> {
  if (context) {
    if (context.requestJson === undefined) {
      throw new Error('This hosted command requires a requestJson body.');
    }
    return { body: context.requestJson, errorInputLabel: 'requestJson' };
  }
  const requestPath = requireFlag(flags, 'request');
  return {
    body: await readJsonFile(requestPath),
    errorInputLabel: requestPath,
  };
}

export async function runHostedDomainCommand(
  domain: HostedDomain,
  args: string[],
  context?: HostedRequestContext,
): Promise<number | unknown> {
  const [subcommand, ...rest] = args;

  if (subcommand && Object.hasOwn(RETIRED_MEDIA_VERBS, subcommand)) {
    throw new PostPlusFailure(
      `Command \`postplus media ${subcommand}\` has been retired in PostPlus CLI v2.0.`,
      {
        code: 'postplus_cli_command_retired',
        stage: 'media',
        service: 'cli',
        retryable: false,
        action: RETIRED_MEDIA_VERBS[subcommand]!,
      },
    );
  }

  if (subcommand === 'schema') {
    return runHostedSchema(domain, rest, context);
  }

  if (subcommand === 'poll') {
    return runMediaPoll(rest, context);
  }

  if (subcommand === 'estimate') {
    return runMediaEstimate(rest, context);
  }

  if (subcommand === 'upload') {
    if (rest[0] === 'help' || rest.some(isHelpFlag)) {
      printMediaUploadDownloadHelp();
      return 0;
    }
    return runMediaUpload(rest, context);
  }

  if (subcommand === 'download') {
    if (rest[0] === 'help' || rest.some(isHelpFlag)) {
      printMediaUploadDownloadHelp();
      return 0;
    }
    return runMediaDownload(rest, context);
  }

  if (subcommand && MEDIA_VERB_ENDPOINTS.has(subcommand)) {
    return runMediaVerb(subcommand, rest, context);
  }

  if (subcommand !== undefined && !isHelp(subcommand)) {
    throw new Error(`Unknown command: ${domain} ${subcommand}`);
  }
  printDomainVerbHelp();
  return 0;
}

async function runMediaVerb(
  verb: string,
  args: string[],
  context: HostedRequestContext | undefined,
): Promise<number | unknown> {
  const targets = MEDIA_VERB_ENDPOINTS.get(verb);
  if (!targets) {
    throw new Error(`Unknown media verb ${verb}.`);
  }

  const [targetKey, ...rest] = args;
  if (
    (args[0] === 'help' || args.some(isHelpFlag)) &&
    (!targetKey || isHelp(targetKey) || targetKey.startsWith('-'))
  ) {
    printDomainVerbHelp();
    return 0;
  }
  if (!targetKey || targetKey.startsWith('--')) {
    throw new Error(
      `postplus media ${verb} requires a target key. Run \`postplus media schema --json\` to list targets.`,
    );
  }

  const resolved = targets.get(targetKey);
  if (!resolved) {
    const siblingVerb = verb === 'generate-image' ? 'generate-video' : 'generate-image';
    const siblingHint = MEDIA_VERB_ENDPOINTS.get(siblingVerb)?.has(targetKey)
      ? ` Use \`postplus media ${siblingVerb} ${targetKey}\` instead.`
      : '';
    throw new Error(
      `Unknown ${verb} target ${targetKey}.${siblingHint} Valid: ${[...targets.keys()].join(', ')}.`,
    );
  }

  if (rest[0] === 'help' || rest.some(isHelpFlag)) {
    printMediaEndpointHelp('media', verb, targetKey, resolved);
    return 0;
  }

  if (resolved.surface === 'request-json') {
    return runMediaVerbRequestJson({
      args: rest,
      endpointKey: targetKey,
      resolved,
      verb,
      context,
    });
  }

  return runMediaVerbFlags({
    args: rest,
    endpointKey: targetKey,
    resolved,
    verb,
    context,
  });
}

async function runMediaVerbFlags(args: {
  args: string[];
  endpointKey: string;
  resolved: ResolvedVerbTarget;
  verb: string;
  context: HostedRequestContext | undefined;
}): Promise<number | unknown> {
  const { endpointKey, resolved, verb, context } = args;
  const endpoint = requireResolvedEndpoint(resolved, verb, endpointKey);
  const fields = endpoint.fields;
  const flagToField = new Map<string, ManifestField>();
  const booleanKeys = new Set<string>(['json', 'wait']);
  const arrayKeys = new Set<string>();

  for (const field of fields) {
    if (!field.flag) {
      continue;
    }
    const key = field.flag.replace(/^--/u, '');
    flagToField.set(key, field);
    if (field.type === 'boolean') {
      booleanKeys.add(key);
    }
    if (field.repeatable) {
      arrayKeys.add(key);
    }
  }

  const flags = parseFlags(args.args, booleanKeys, arrayKeys);
  const outputPath = flags.values.get('output') ?? null;
  const controlKeys = new Set([
    'hosted-operation-id',
    'json',
    'output',
    'skill',
    'wait',
    'wait-seconds',
    'poll-interval-seconds',
  ]);

  for (const key of [
    ...flags.values.keys(),
    ...flags.booleans,
    ...flags.arrays.keys(),
  ]) {
    if (!flagToField.has(key) && !controlKeys.has(key)) {
      const siblings = capabilityEndpointsWithFlag(
        resolved.capability,
        `--${key}`,
      ).filter((siblingKey) => siblingKey !== endpointKey);
      throw new Error(
        siblings.length > 0
          ? `Unknown option for media ${verb}: --${key}. Endpoint ${endpointKey} does not accept it; it is supported by: ${siblings.join(', ')}.`
          : `Unknown option for media ${verb}: --${key}.`,
      );
    }
  }

  let input = buildMediaVerbInput({
    endpointKey,
    fields,
    flags,
    verb,
  });

  assertModelledFieldValuesInRange(endpointKey, fields, input);
  input = await resolveManifestMediaInputs({
    endpointKey,
    fields,
    request: input,
    stage: context
      ? null
      : ({ file, operationId }) =>
          stageHostedMediaFile({
            file,
            operationId,
            skillName: flags.values.get('skill') ?? resolved.skill,
          }),
  });
  assertMediaUrlFieldSchemes(endpointKey, fields, input);

  return submitMediaGenerationRequest({
    capability: resolved.capability,
    endpointKey,
    errorInputLabel: `media-${verb}-${endpointKey}`,
    input,
    json: flags.booleans.has('json'),
    operationId:
      flags.values.get('hosted-operation-id') ??
      `postplus-cli:media:${resolved.capability}:request:${randomUUID()}`,
    outputPath,
    skillName: flags.values.get('skill') ?? resolved.skill,
    context,
    wait: resolveHostedSubmitWaitOption(flags),
  });
}

async function runMediaVerbRequestJson(args: {
  args: string[];
  endpointKey: string;
  resolved: ResolvedVerbTarget;
  verb: string;
  context: HostedRequestContext | undefined;
}): Promise<number | unknown> {
  const { endpointKey, resolved, verb, context } = args;
  const endpoint = requireResolvedEndpoint(resolved, verb, endpointKey);
  const flags = parseFlags(args.args, new Set(['json', 'wait']));
  const allowedKeys = new Set([
    'hosted-operation-id',
    'json',
    'output',
    'request',
    'skill',
    'wait',
    'wait-seconds',
    'poll-interval-seconds',
  ]);
  for (const key of [...flags.values.keys(), ...flags.booleans]) {
    if (!allowedKeys.has(key)) {
      throw new Error(`Unknown option for media ${verb}: --${key}.`);
    }
  }

  const outputPath = flags.values.get('output') ?? null;
  const { body: raw, errorInputLabel } = await resolveRequestBody(
    context,
    flags,
  );
  if (!raw || typeof raw !== 'object' || Array.isArray(raw)) {
    throw new Error(
      `media ${verb} ${endpointKey} --request must be a JSON object of media-generation input.`,
    );
  }
  let input = raw as Record<string, unknown>;

  assertNoUnknownModelledFields(endpointKey, endpoint.fields, input);

  for (const field of endpoint.fields) {
    if (field.class === 'runner-managed' && Object.hasOwn(input, field.name)) {
      throw new Error(
        `media ${verb} ${endpointKey} input must not include runner-managed field "${field.name}"; the CLI mints or derives it.`,
      );
    }
  }

  assertModelledFieldValuesInRange(endpointKey, endpoint.fields, input);
  input = await resolveManifestMediaInputs({
    endpointKey,
    fields: endpoint.fields,
    request: input,
    stage: context
      ? null
      : ({ file, operationId }) =>
          stageHostedMediaFile({
            file,
            operationId,
            skillName: flags.values.get('skill') ?? resolved.skill,
          }),
  });
  assertMediaUrlFieldSchemes(endpointKey, endpoint.fields, input);

  return submitMediaGenerationRequest({
    capability: resolved.capability,
    endpointKey,
    errorInputLabel,
    input,
    json: flags.booleans.has('json'),
    operationId:
      flags.values.get('hosted-operation-id') ??
      `postplus-cli:media:${resolved.capability}:request:${randomUUID()}`,
    outputPath,
    skillName: flags.values.get('skill') ?? resolved.skill,
    context,
    wait: resolveHostedSubmitWaitOption(flags),
  });
}

function requireResolvedEndpoint(
  resolved: ResolvedVerbTarget,
  verb: string,
  endpointKey: string,
): ManifestEndpoint {
  if (!resolved.endpoint) {
    throw new Error(
      `media ${verb} ${endpointKey} resolved to a non-endpoint target; this verb requires a media-generation endpoint.`,
    );
  }
  return resolved.endpoint;
}

function inferUploadMimeType(filePath: string): string {
  return inferMediaMimeType(filePath) ?? 'application/octet-stream';
}

export async function postHostedCapabilityEnvelope(input: {
  body: Record<string, unknown>;
  context: HostedRequestContext;
}): Promise<unknown> {
  return postHostedJson({
    body: input.body,
    context: input.context,
    pathName: '/api/postplus-cli/hosted/capability',
    skillName: null,
  });
}

async function runMediaUpload(
  args: string[],
  context: HostedRequestContext | undefined,
): Promise<number | unknown> {
  const flags = parseFlags(args, new Set(['json']));
  const allowedKeys = new Set([
    'hosted-operation-id',
    'input-file',
    'json',
    'mime',
    'output',
    'skill',
  ]);
  for (const key of [...flags.values.keys(), ...flags.booleans]) {
    if (!allowedKeys.has(key)) {
      throw new Error(`Unknown option for media upload: --${key}.`);
    }
  }

  const inputFile = requireFlag(flags, 'input-file');
  const absolutePath = path.resolve(inputFile);
  const fileStat = await stat(absolutePath);
  if (!fileStat.isFile()) {
    throw new Error(`media upload source is not a file: ${absolutePath}`);
  }
  const mimeType =
    flags.values.get('mime') ?? inferUploadMimeType(absolutePath);
  const fingerprint = await createMediaFileFingerprint(absolutePath);
  const outputPath = flags.values.get('output') ?? null;
  const hostedOperationId = flags.values.get('hosted-operation-id') ?? null;

  const body = {
    capability: 'media-file',
    operation: 'create-upload-url',
    file: {
      fingerprint,
      mimeType,
      name: path.basename(absolutePath),
      sizeBytes: fileStat.size,
    },
    operationId:
      hostedOperationId ??
      `postplus-cli:media-file:create-upload-url:${randomUUID()}`,
  };

  const complete = async (payload: unknown, reference: string) => {
    await registerUploadedLibraryFile({
      reference,
      name: body.file.name,
      mimeType: body.file.mimeType,
      sha256: fingerprint.contentSha256,
      skillName: flags.values.get('skill') ?? null,
      context,
    });
    return buildDurableUploadResult(payload, reference);
  };
  return dispatchHostedCommand(
    {
      request: async () => {
        const owner = await resolveTransferOwner(context);
        if (!context) {
          const recovered = await resumeHostedMediaUpload({
            owner,
            absolutePath,
            fingerprint,
            operationId: body.operationId,
            options: { onProgress: createTransferProgressReporter() },
          });
          if (recovered) {
            if (recovered.reusedCompleted) {
              await verifyCompletedMediaReference({
                mediaReference: recovered.mediaReference,
                fingerprint,
                operationId: body.operationId,
                skillName: flags.values.get('skill') ?? null,
                context,
              });
            }
            process.stderr.write(
              recovered.reusedCompleted
                ? 'The original upload is already complete; no bytes transferred.\n'
                : 'The original upload session was recovered without requesting a new signature.\n',
            );
            return complete({ output: {} }, recovered.mediaReference);
          }
        }
        const signedAt = Date.now();
        const payload = await postHostedJson({
          body,
          pathName: '/api/postplus-cli/hosted/capability',
          skillName: flags.values.get('skill') ?? null,
          context,
        });
        const output = readHostedUploadOutput(payload);
        const completedReference = readCompletedUploadReference(
          output,
          fingerprint.sizeBytes,
        );
        if (completedReference) return complete(payload, completedReference);
        const signedUpload = readSignedUpload(output);
        const mediaReference = readMediaReferenceValue(output);
        const transfer = await uploadHostedMediaFile({
          mediaReference,
          owner,
          signedAt,
          absolutePath,
          fingerprint,
          operationId: body.operationId,
          options: {
            persistCheckpoint: !context,
            onProgress: context ? undefined : createTransferProgressReporter(),
          },
          signedUpload,
        }).catch((error: unknown) => {
          if (!context) {
            const resumeArgs = [
              'media',
              'upload',
              '--input-file',
              absolutePath,
              '--mime',
              mimeType,
              '--hosted-operation-id',
              body.operationId,
              ...(outputPath ? ['--output', outputPath] : []),
              ...(flags.values.get('skill')
                ? ['--skill', flags.values.get('skill')!]
                : []),
              ...(flags.booleans.has('json') ? ['--json'] : []),
            ];
            process.stderr.write(
              `Resume the original upload: postplus ${resumeArgs.map(shellQuoteArg).join(' ')}\n`,
            );
          }
          throw error;
        });

        if (transfer.reusedCompleted) {
          await verifyCompletedMediaReference({
            mediaReference: transfer.mediaReference,
            fingerprint,
            operationId: body.operationId,
            skillName: flags.values.get('skill') ?? null,
            context,
          });
          if (!context) {
            process.stderr.write(
              'The original upload is already complete; no bytes transferred.\n',
            );
          }
        }
        return complete(payload, transfer.mediaReference);
      },
      errorInputLabel: inputFile,
      json: flags.booleans.has('json'),
      outputPath,
    },
    context,
  );
}

async function runMediaDownload(
  args: string[],
  context: HostedRequestContext | undefined,
): Promise<number | unknown> {
  const flags = parseFlags(args, new Set(['debug', 'json', 'restart']));
  const allowedKeys = new Set([
    'hosted-operation-id',
    'debug',
    'json',
    'output',
    'output-file',
    'reference',
    'restart',
    'skill',
    'url',
  ]);
  for (const key of [...flags.values.keys(), ...flags.booleans]) {
    if (!allowedKeys.has(key)) {
      throw new Error(`Unknown option for media download: --${key}.`);
    }
  }

  const reference = flags.values.get('reference') ?? null;
  const directUrl = flags.values.get('url') ?? null;
  if ((reference === null) === (directUrl === null)) {
    throw new Error(
      'media download requires exactly one of --reference <postplus-media://...> or --url <https://...>.',
    );
  }
  if (
    reference !== null &&
    !reference.startsWith(HOSTED_MEDIA_REFERENCE_URI_PREFIX)
  ) {
    throw new Error(
      'media download --reference requires a saved PostPlus media reference (postplus-media://...).',
    );
  }
  if (directUrl !== null && !/^https:\/\//iu.test(directUrl)) {
    throw new Error('media download --url must be a remote HTTPS URL.');
  }
  const outputFile = requireFlag(flags, 'output-file');
  const absoluteOutput = path.resolve(outputFile);
  const outputPath = flags.values.get('output') ?? null;
  const hostedOperationId = flags.values.get('hosted-operation-id') ?? null;
  const debug = flags.booleans.has('debug');
  const restart = flags.booleans.has('restart');
  const downloadOperationId =
    hostedOperationId ??
    `postplus-cli:media-file:download:${createHash('sha256')
      .update(`${reference ?? directUrl}\n${absoluteOutput}`)
      .digest('hex')}`;
  const checkpointId = createHash('sha256')
    .update(`${downloadOperationId}\n${absoluteOutput}`)
    .digest('hex');

  return dispatchHostedCommand(
    {
      request: async () => {
        let downloadUrl = directUrl;
        if (reference !== null) {
          const cloudBaseUrl =
            context?.auth.apiBaseUrl ?? (await requireHostedBaseUrl());
          let payload: unknown;

          try {
            payload = await postHostedJson({
              body: {
                capability: 'media-file',
                operation: 'create-read-url',
                file: { mediaReference: reference },
                operationId: `postplus-cli:media-file:create-read-url:${downloadOperationId}`,
              },
              pathName: '/api/postplus-cli/hosted/capability',
              skillName: flags.values.get('skill') ?? null,
              context,
              debug,
            });
          } catch (error) {
            if (!isNetworkFailure(error)) {
              throw error;
            }

            throw new HostedMediaDownloadError({
              cause: error,
              checkpointId,
              code: 'source_rejected',
              resumeAvailable: false,
              retryable: true,
              stage: 'resolve-read-url',
              targetUrl: cloudBaseUrl,
              totalBytes: null,
              transferredBytes: 0,
              userAction: 'Retry the same command to resolve a fresh read URL.',
            });
          }

          const output = readHostedUploadOutput(payload);
          const signedUrl = output.signedUrl;
          if (typeof signedUrl !== 'string' || !signedUrl.trim()) {
            throw new Error(
              'Hosted media create-read-url response is missing signedUrl.',
            );
          }
          downloadUrl = signedUrl.trim();
        }
        const sizeBytes = await downloadHostedMediaFile({
          absoluteOutput,
          debug,
          operationId: downloadOperationId,
          sourceIdentity: reference ?? directUrl!,
          validate: /\.(?:mp4|mov|m4v|webm)$/iu.test(absoluteOutput)
            ? async (filePath) => {
                await inspectVideoFile(filePath);
              }
            : undefined,
          options: {
            persistCheckpoint: !context,
            onProgress: context ? undefined : createTransferProgressReporter(),
          },
          request: async (url, init) => {
            const request = (target: string, signal: AbortSignal) =>
              fetchWithNetworkDiagnostics(target, { ...init, signal }, {
                debug,
                label: 'media-download',
                redirectPolicy: 'follow-https',
              });
            return /\.(?:mp4|mov|m4v|webm)$/iu.test(absoluteOutput)
              ? (await fetchVideoDownloadResponse(url, init.signal!, request))
                  .response
              : request(url, init.signal!);
          },
          restart,
          url: downloadUrl as string,
        });
        return {
          output: {
            downloadedTo: absoluteOutput,
            sizeBytes,
            source: reference ?? 'https-url',
          },
        };
      },
      errorInputLabel: reference ?? (directUrl as string),
      json: flags.booleans.has('json'),
      outputPath,
    },
    context,
  );
}

function readSignedUpload(output: Record<string, unknown>): SignedHostedUpload {
  const signedUpload = output.signedUpload;
  if (
    !signedUpload ||
    typeof signedUpload !== 'object' ||
    Array.isArray(signedUpload)
  ) {
    throw new Error('Hosted media upload response is missing signedUpload.');
  }
  const record = signedUpload as Record<string, unknown>;
  if (typeof record.url !== 'string' || !record.url.trim()) {
    throw new Error('Hosted media upload signedUpload.url must be a string.');
  }
  if (record.method !== 'PUT' && record.method !== 'TUS') {
    throw new Error(
      `Unsupported hosted media signed upload method: ${String(record.method)}.`,
    );
  }
  const requiredHeaders: Record<string, string> = {};
  if (
    record.requiredHeaders &&
    typeof record.requiredHeaders === 'object' &&
    !Array.isArray(record.requiredHeaders)
  ) {
    for (const [key, value] of Object.entries(
      record.requiredHeaders as Record<string, unknown>,
    )) {
      if (typeof value !== 'string') {
        throw new Error(
          `Hosted media upload signedUpload.requiredHeaders.${key} must be a string.`,
        );
      }
      requiredHeaders[key] = value;
    }
  }
  if (record.method === 'PUT') {
    return { method: 'PUT', requiredHeaders, url: record.url.trim() };
  }
  const chunkSizeBytes = Number(record.chunkSizeBytes);
  const expiresInSeconds = Number(record.expiresInSeconds);
  if (!Number.isSafeInteger(chunkSizeBytes) || chunkSizeBytes <= 0) {
    throw new Error(
      'Hosted media TUS signed upload chunkSizeBytes must be a positive integer.',
    );
  }
  if (!Number.isSafeInteger(expiresInSeconds) || expiresInSeconds <= 0) {
    throw new Error(
      'Hosted media TUS signed upload expiresInSeconds must be a positive integer.',
    );
  }
  const metadata: Record<string, string> = {};
  if (
    record.metadata &&
    typeof record.metadata === 'object' &&
    !Array.isArray(record.metadata)
  ) {
    for (const [key, value] of Object.entries(
      record.metadata as Record<string, unknown>,
    )) {
      if (typeof value !== 'string') {
        throw new Error(
          `Hosted media TUS signed upload metadata.${key} must be a string.`,
        );
      }
      metadata[key] = value;
    }
  }
  return {
    chunkSizeBytes,
    expiresInSeconds,
    metadata,
    method: 'TUS',
    requiredHeaders,
    url: record.url.trim(),
  };
}

function readMediaReferenceValue(output: Record<string, unknown>): string {
  const mediaReference = output.mediaReference;
  if (
    typeof mediaReference !== 'string' ||
    !mediaReference.startsWith(HOSTED_MEDIA_REFERENCE_URI_PREFIX)
  ) {
    throw new Error(
      `Hosted media upload response is missing the persistent ${HOSTED_MEDIA_REFERENCE_URI_PREFIX} mediaReference.`,
    );
  }
  return mediaReference;
}

async function stageHostedMediaFile(input: {
  file: LocalMediaFile;
  operationId: string;
  skillName: string;
}): Promise<string> {
  const reference = await transferHostedMediaFile(input);
  await registerUploadedLibraryFile({
    reference,
    name: input.file.name,
    mimeType: input.file.mimeType,
    sha256: toMediaFileFingerprint(input.file).contentSha256,
    skillName: input.skillName,
  });
  return reference;
}

async function registerUploadedLibraryFile(input: {
  reference: string;
  name: string;
  mimeType: string;
  sha256: string;
  skillName: string | null;
  context?: HostedRequestContext;
}) {
  const parsed = new URL(input.reference);
  if (parsed.protocol !== 'postplus-media:' || parsed.hostname !== 'uploads') {
    throw new Error('Expected an original PostPlus upload reference.');
  }
  const storage_path = parsed.pathname
    .slice(1)
    .split('/')
    .map((part) => decodeURIComponent(part))
    .join('/');
  try {
    await postHostedJson({
      pathName: '/api/postplus-cli/library',
      skillName: input.skillName,
      context: input.context,
      body: {
        action: 'register_upload',
        storage_path,
        name: input.name,
        mime_type: input.mimeType,
        sha256: input.sha256,
      },
    });
  } catch (error) {
    if (
      !input.context &&
      (!(error instanceof HostedProductRequestError) ||
        !error.httpStatus ||
        error.httpStatus >= 500)
    ) {
      process.stderr.write(
        `The original file was transferred (${input.reference}); library confirmation is incomplete. Retry \`postplus media upload\` with the same file without re-uploading bytes.\n`,
      );
    }
    throw error;
  }
}

async function transferHostedMediaFile(input: {
  file: LocalMediaFile;
  operationId: string;
  skillName: string;
}): Promise<string> {
  const owner = await resolveTransferOwner(undefined);
  const recovered = await resumeHostedMediaUpload({
    owner,
    absolutePath: input.file.absolutePath,
    fingerprint: toMediaFileFingerprint(input.file),
    operationId: input.operationId,
    options: { onProgress: createTransferProgressReporter() },
  });
  if (recovered) {
    if (recovered.reusedCompleted) {
      await verifyCompletedMediaReference({
        mediaReference: recovered.mediaReference,
        fingerprint: toMediaFileFingerprint(input.file),
        operationId: input.operationId,
        skillName: input.skillName,
      });
    }
    process.stderr.write(
      recovered.reusedCompleted
        ? 'The original upload is already complete; no bytes transferred.\n'
        : 'The original upload session was recovered without requesting a new signature.\n',
    );
    return recovered.mediaReference;
  }
  const signedAt = Date.now();
  const payload = await postHostedJson({
    body: {
      capability: 'media-file',
      operation: 'create-upload-url',
      file: {
        fingerprint: toMediaFileFingerprint(input.file),
        mimeType: input.file.mimeType,
        name: input.file.name,
        sizeBytes: input.file.sizeBytes,
      },
      operationId: input.operationId,
    },
    pathName: '/api/postplus-cli/hosted/capability',
    skillName: input.skillName,
  });
  const output = readHostedUploadOutput(payload);
  const completedReference = readCompletedUploadReference(
    output,
    input.file.sizeBytes,
  );
  if (completedReference) return completedReference;
  const transfer = await uploadHostedMediaFile({
    mediaReference: readMediaReferenceValue(output),
    owner,
    signedAt,
    absolutePath: input.file.absolutePath,
    fingerprint: toMediaFileFingerprint(input.file),
    operationId: input.operationId,
    options: { onProgress: createTransferProgressReporter() },
    signedUpload: readSignedUpload(output),
  });
  if (transfer.reusedCompleted) {
    await verifyCompletedMediaReference({
      mediaReference: transfer.mediaReference,
      fingerprint: toMediaFileFingerprint(input.file),
      operationId: input.operationId,
      skillName: input.skillName,
    });
  }
  if (transfer.reusedCompleted) {
    process.stderr.write(
      'The original upload is already complete; no bytes transferred.\n',
    );
  }
  return transfer.mediaReference;
}

function readCompletedUploadReference(
  output: Record<string, unknown>,
  sizeBytes: number,
): string | null {
  if (output.status !== 'complete') return null;
  if (output.signedUpload !== undefined || output.sizeBytes !== sizeBytes) {
    throw new Error('Verified upload response does not match the original file.');
  }
  return readMediaReferenceValue(output);
}

async function verifyCompletedMediaReference(input: {
  mediaReference: string;
  fingerprint: MediaFileFingerprint;
  operationId: string;
  skillName: string | null;
  context?: HostedRequestContext;
}): Promise<void> {
  const result = await postHostedJson({
    body: {
      capability: 'media-file',
      operation: 'create-read-url',
      file: { mediaReference: input.mediaReference },
      operationId: `postplus-cli:media-file:verify-completed:${input.operationId}`,
    },
    pathName: '/api/postplus-cli/hosted/capability',
    skillName: input.skillName,
    context: input.context,
  });
  const output = readHostedUploadOutput(result);
  const signedUrl = output.signedUrl;
  if (output.mediaReference !== input.mediaReference) {
    throw new Error(
      'Completed media reference validation failed: create-read-url returned a different media reference. Retry after confirming the original upload.',
    );
  }
  if (typeof signedUrl !== 'string' || !signedUrl.trim()) {
    throw new Error(
      'Completed media reference validation failed: create-read-url returned no signed URL. Retry after confirming the original upload.',
    );
  }
  let url: URL;
  try {
    url = new URL(signedUrl);
  } catch {
    throw new Error(
      'Completed media reference validation failed: create-read-url returned an invalid URL. Retry after confirming the original upload.',
    );
  }
  const loopback =
    url.hostname === 'localhost' ||
    url.hostname === '127.0.0.1' ||
    url.hostname === '[::1]';
  if (
    (url.protocol !== 'https:' && !(url.protocol === 'http:' && loopback)) ||
    url.username ||
    url.password ||
    url.hash
  ) {
    throw new Error(
      'Completed media reference validation failed: the signed URL must use HTTPS (or loopback HTTP) without credentials or a fragment. Retry after confirming the original upload.',
    );
  }
  let response: Response;
  try {
    response = await fetchWithNetworkDiagnostics(
      url,
      {
        method: 'HEAD',
        signal: AbortSignal.timeout(10_000),
      },
      { label: 'media-completed-validation', redirectPolicy: 'error' },
    );
  } catch (cause) {
    throw new Error(
      'Completed media reference could not be verified with a read-only HEAD request because of a network or timeout failure. This check can be retried; confirm the original upload before starting another operation.',
      { cause },
    );
  }
  if (!response.ok) {
    void response.body?.cancel().catch(() => {});
    throw new Error(
      `Completed media reference validation failed: HEAD returned HTTP ${response.status}. Retry after confirming the original upload.`,
    );
  }
  const contentLength = response.headers.get('content-length');
  if (
    contentLength !== null &&
    Number(contentLength) !== input.fingerprint.sizeBytes
  ) {
    void response.body?.cancel().catch(() => {});
    throw new Error(
      `Completed media reference validation failed: remote size ${contentLength} does not match local size ${input.fingerprint.sizeBytes}. Retry after confirming the original upload.`,
    );
  }
  void response.body?.cancel().catch(() => {});
}

function buildDurableUploadResult(
  payload: unknown,
  mediaReference: string,
): unknown {
  if (!payload || typeof payload !== 'object' || Array.isArray(payload)) {
    throw new Error(
      'Hosted media create-upload-url response is invalid; cannot return the storage handoff.',
    );
  }
  return {
    ...(payload as Record<string, unknown>),
    output: {
      mediaReference,
    },
  };
}

function printMediaUploadDownloadHelp(): void {
  process.stdout.write(`PostPlus CLI - media upload / download

Most media generation commands accept local paths directly through role flags such as
--reference-image or --reference-video. Use \`media upload\` when you intentionally
want to pre-stage a file for reuse, or \`media download\` to fetch a completed output.

Usage:
  postplus media upload --input-file <path> [--mime <type>] [--skill <skill-id>] [--json] [--output <result.json>]
  postplus media download (--reference <postplus-media://...> | --url <https://...>) --output-file <path> [--restart] [--skill <skill-id>] [--debug] [--json] [--output <result.json>]

Examples:
  postplus media upload --input-file ./reference.png --json
  postplus media download --reference <postplus-media://...> --output-file ./result.mp4

Next:
  Reuse the returned media reference as an input, or inspect the downloaded artifact.
  --help, -h shows help without reading files or transferring media.
`);
}

const HOSTED_MEDIA_CREATE_REQUEST_TIMEOUT_MS = 14 * 60_000;

async function submitMediaGenerationRequest(params: {
  capability: string;
  endpointKey: string;
  errorInputLabel: string;
  input: Record<string, unknown>;
  json: boolean;
  operationId: string;
  outputPath: string | null;
  skillName: string;
  context: HostedRequestContext | undefined;
  wait: { pollIntervalMs: number; waitBudgetMs: number } | null;
}): Promise<number | unknown> {
  const body = {
    capability: params.capability,
    endpointKey: params.endpointKey,
    input: params.input,
    operation: 'request',
    operationId: params.operationId,
  };
  const checkpoint = await prepareMediaRunCheckpoint(
    'media-generation',
    params.operationId,
    params.outputPath,
    params.context,
    {
      endpointKey: params.endpointKey,
      input: params.input,
      skillName: params.skillName,
    },
  );
  let accepted = false;

  return dispatchHostedCommand(
    {
      request: async () => {
        if (checkpoint) {
          checkpoint.record.generationSubmissionAttempted = true;
          await writeResult(checkpoint.record, checkpoint.filePath, false);
        }
        const submitted = await postHostedJson({
          body,
          pathName: '/api/postplus-cli/hosted/capability',
          skillName: params.skillName,
          context: params.context,
          timeoutMs: HOSTED_MEDIA_CREATE_REQUEST_TIMEOUT_MS,
        });
        const run = readMediaPollRun(submitted);
        accepted = run.id !== null;
        await acknowledgeMediaRunCheckpoint(checkpoint, run.id);
        if (
          !params.wait ||
          !run.status ||
          isTerminalRunStatus(run.status) ||
          readMediaRunResult(submitted).error?.submissionOutcome === 'unknown'
        ) {
          return assertSuccessfulMediaTerminal(submitted);
        }
        if (!run.id) {
          throw new Error(
            `Media submit returned non-terminal status ${run.status} without a resumable run handle.`,
          );
        }
        return assertSuccessfulMediaTerminal(
          await pollHostedRunUntilSettled({
            retryTransientErrors: true,
            pollIntervalMs: params.wait.pollIntervalMs,
            pollOnce: (timeoutMs) =>
              postHostedJson({
                timeoutMs,
                body: {
                  capability: 'media-generation',
                  handle: run.id,
                  operation: 'status',
                  operationId: `postplus-cli:media:media-generation:status:${randomUUID()}`,
                },
                pathName: '/api/postplus-cli/hosted/capability',
                skillName: null,
                context: params.context,
              }),
            readStatus: (payload) => readMediaPollRun(payload).status,
            stopWaiting: (payload) =>
              readMediaRunResult(payload).error?.submissionOutcome === 'unknown',
            waitBudgetMs: params.wait.waitBudgetMs,
          }),
        );
      },
      errorInputLabel: params.errorInputLabel,
      json: params.json,
      outputPath: params.outputPath,
      preserveOutputOnProductError: () => accepted,
      preservedOutputRecovery: () =>
        checkpoint
          ? `Check the same operation; do not resubmit: ${checkpoint.resumeCommand}`
          : null,
      asyncResume: (payload) =>
        extractMediaPollResume(payload, params.outputPath),
    },
    params.context,
  ).catch((error: unknown) =>
    bindMediaCheckpointUpgradeRecovery(
      error,
      accepted ? checkpoint : null,
      params.outputPath,
      params.json,
    ),
  );
}

const HOSTED_RUN_DEFAULT_WAIT_SECONDS = 45;
const HOSTED_SUBMIT_DEFAULT_WAIT_SECONDS = 600;
const HOSTED_RUN_MAX_WAIT_SECONDS = 600;
const HOSTED_RUN_DEFAULT_INTERVAL_SECONDS = 8;
const HOSTED_RUN_MAX_INTERVAL_SECONDS = 60;

async function runMediaPoll(
  args: string[],
  context: HostedRequestContext | undefined,
): Promise<number | unknown> {
  if (args[0] === 'help' || args.some(isHelpFlag)) {
    printDomainVerbHelp();
    return 0;
  }
  const flags = parseFlags(args, new Set(['debug', 'json']));
  const resumePath = flags.values.get('resume-from');
  if (
    resumePath &&
    (flags.values.has('handle') || flags.values.has('capability'))
  ) {
    throw new Error(
      '--resume-from cannot be combined with --handle or --capability.',
    );
  }
  const checkpoint = resumePath
    ? await readMediaRunCheckpoint(resumePath, context)
    : null;
  let handle =
    checkpoint?.handle ?? (checkpoint ? null : requireFlag(flags, 'handle'));
  const capability =
    checkpoint?.capability ??
    flags.values.get('capability') ??
    'media-generation';
  if (capability !== 'media-generation') {
    throw new Error('--capability must be media-generation.');
  }
  const outputPath = flags.values.get('output') ?? null;
  if (
    resumePath &&
    outputPath &&
    path.resolve(resumePath) === path.resolve(outputPath)
  ) {
    throw new Error(
      'The result output must not replace the media recovery checkpoint.',
    );
  }
  const { pollIntervalMs, waitBudgetMs } = resolveHostedRunWaitFlags(flags);
  let terminalObserved = false;

  let resumedSubmission = false;
  const pollOnce = async (timeoutMs?: number): Promise<unknown> => {
    try {
      const payload = await postHostedJson({
        timeoutMs,
        body: {
          capability,
          ...(handle
            ? { handle }
            : { sourceOperationId: checkpoint!.operationId }),
          operation: 'status',
          operationId: `postplus-cli:media:${capability}:status:${randomUUID()}`,
        },
        pathName: '/api/postplus-cli/hosted/capability',
        skillName: null,
        context,
        debug: flags.booleans.has('debug'),
      });
      const recoveredHandle = readMediaPollRun(payload).id;
      if (
        recoveredHandle &&
        checkpoint &&
        resumePath &&
        checkpoint.handle !== recoveredHandle
      ) {
        handle = recoveredHandle;
        await acknowledgeMediaRunCheckpoint(
          {
            record: checkpoint,
            filePath: resumePath,
            resumeCommand: buildCheckpointResume(resumePath, outputPath),
          },
          recoveredHandle,
        );
      }
      return payload;
    } catch (error) {
      if (
        handle ||
        resumedSubmission ||
        !checkpoint?.generationRequest ||
        !resumePath ||
        !(error instanceof HostedProductRequestError) ||
        error.httpStatus !== 404 ||
        error.productError.code !== 'postplus_cli_hosted_async_run_not_found'
      ) {
        throw error;
      }
      resumedSubmission = true;
      checkpoint.generationSubmissionAttempted = true;
      await writeResult(checkpoint, resumePath, false);
      const saved = checkpoint.generationRequest;
      const payload = await postHostedJson({
        body: {
          capability: 'media-generation',
          operation: 'request',
          operationId: checkpoint.operationId,
          endpointKey: saved.endpointKey,
          input: saved.input,
        },
        pathName: '/api/postplus-cli/hosted/capability',
        skillName: saved.skillName,
        context,
        timeoutMs: HOSTED_MEDIA_CREATE_REQUEST_TIMEOUT_MS,
        debug: flags.booleans.has('debug'),
      });
      const recoveredHandle = readMediaPollRun(payload).id;
      if (recoveredHandle) {
        handle = recoveredHandle;
        await acknowledgeMediaRunCheckpoint(
          {
            record: checkpoint,
            filePath: resumePath,
            resumeCommand: buildCheckpointResume(resumePath, outputPath),
          },
          recoveredHandle,
        );
      }
      return payload;
    }
  };

  return dispatchHostedCommand(
    {
      request: async () => {
        const settled = await pollHostedRunUntilSettled({
          retryTransientErrors: true,
          pollIntervalMs,
          pollOnce,
          readStatus: (payload) => readMediaPollRun(payload).status,
          stopWaiting: (payload) =>
            readMediaRunResult(payload).error?.submissionOutcome === 'unknown',
          waitBudgetMs,
        }).catch((error: unknown) => {
          if (
            !(error instanceof Error) ||
            !('code' in error) ||
            error.code !== 'postplus_cli_cloud_transport_failed'
          ) {
            throw error;
          }
          const fact = toFailureFact(error);
          throw new PostPlusFailure(
            error.message,
            {
              ...fact,
              stage: 'media-poll',
              ...(handle ? { runId: handle } : {}),
              ...(checkpoint ? { sourceOperationId: checkpoint.operationId } : {}),
              action: `Check the same operation; do not resubmit. ${fact.action} Then ${
                resumePath
                  ? buildCheckpointResume(resumePath, outputPath)
                  : `postplus media poll --handle ${shellQuoteArg(handle!)}`
              }`,
            },
            { cause: error },
          );
        });
        const status = readMediaPollRun(settled).status;
        terminalObserved = status !== null && isTerminalRunStatus(status);
        return assertSuccessfulMediaTerminal(settled);
      },
      errorInputLabel: 'media-poll-handle',
      json: flags.booleans.has('json'),
      outputPath,
      preserveOutputOnProductError: true,
      preservedOutputRecovery: resumePath
        ? () =>
            `${terminalObserved ? 'Task record' : 'Check the same operation; do not resubmit'}: ${buildCheckpointResume(resumePath, outputPath)}`
        : () =>
            `${terminalObserved ? 'Task record' : 'Check the same operation; do not resubmit'}: postplus media poll --handle ${shellQuoteArg(handle!)}`,
    },
    context,
  );
}

function resolveHostedRunWaitFlags(flags: ParsedFlags): {
  pollIntervalMs: number;
  waitBudgetMs: number;
} {
  return {
    pollIntervalMs: resolvePositiveSecondsFlag(flags, 'poll-interval-seconds', {
      allowZero: false,
      defaultSeconds: HOSTED_RUN_DEFAULT_INTERVAL_SECONDS,
      maxSeconds: HOSTED_RUN_MAX_INTERVAL_SECONDS,
    }),
    waitBudgetMs: resolvePositiveSecondsFlag(flags, 'wait-seconds', {
      allowZero: true,
      defaultSeconds: HOSTED_RUN_DEFAULT_WAIT_SECONDS,
      maxSeconds: HOSTED_RUN_MAX_WAIT_SECONDS,
    }),
  };
}

function resolveHostedSubmitWaitFlags(flags: ParsedFlags): {
  pollIntervalMs: number;
  waitBudgetMs: number;
} {
  return {
    pollIntervalMs: resolvePositiveSecondsFlag(flags, 'poll-interval-seconds', {
      allowZero: false,
      defaultSeconds: HOSTED_RUN_DEFAULT_INTERVAL_SECONDS,
      maxSeconds: HOSTED_RUN_MAX_INTERVAL_SECONDS,
    }),
    waitBudgetMs: resolvePositiveSecondsFlag(flags, 'wait-seconds', {
      allowZero: true,
      defaultSeconds: HOSTED_SUBMIT_DEFAULT_WAIT_SECONDS,
      maxSeconds: HOSTED_RUN_MAX_WAIT_SECONDS,
    }),
  };
}

function resolveHostedSubmitWaitOption(
  flags: ParsedFlags,
): { pollIntervalMs: number; waitBudgetMs: number } | null {
  const wait = flags.booleans.has('wait');
  if (
    !wait &&
    (flags.values.has('wait-seconds') ||
      flags.values.has('poll-interval-seconds'))
  ) {
    throw new Error(
      '--wait-seconds and --poll-interval-seconds require --wait on a media submit.',
    );
  }
  return wait ? resolveHostedSubmitWaitFlags(flags) : null;
}

function resolvePositiveSecondsFlag(
  flags: ParsedFlags,
  key: string,
  domain: { allowZero: boolean; defaultSeconds: number; maxSeconds: number },
): number {
  const raw = flags.values.get(key);
  if (raw === undefined) {
    return domain.defaultSeconds * 1000;
  }
  const seconds = Number(raw);
  const minimum = domain.allowZero ? 0 : Number.MIN_VALUE;
  const milliseconds = Math.round(seconds * 1000);
  if (
    !Number.isFinite(seconds) ||
    seconds < minimum ||
    seconds > domain.maxSeconds ||
    (!domain.allowZero && milliseconds === 0)
  ) {
    throw new Error(
      `--${key} must be a number between ${domain.allowZero ? 0 : '0 (exclusive)'} and ${domain.maxSeconds}.`,
    );
  }
  return milliseconds;
}

function findMediaGenerationEndpointTarget(
  endpointKey: string,
): ResolvedVerbTarget | null {
  for (const targets of MEDIA_VERB_ENDPOINTS.values()) {
    const resolved = targets.get(endpointKey);
    if (resolved && resolved.endpoint) {
      return resolved;
    }
  }
  return null;
}

async function runMediaEstimate(
  args: string[],
  context: HostedRequestContext | undefined,
): Promise<number | unknown> {
  const [endpointKey, ...rest] = args;
  if (
    (args[0] === 'help' || args.some(isHelpFlag)) &&
    (!endpointKey || isHelp(endpointKey) || endpointKey.startsWith('-'))
  ) {
    printDomainVerbHelp();
    return 0;
  }
  if (!endpointKey || endpointKey.startsWith('--')) {
    throw new Error(
      'postplus media estimate requires an endpoint key. Run `postplus media schema --json` to list endpoints.',
    );
  }

  const resolved = findMediaGenerationEndpointTarget(endpointKey);
  if (!resolved) {
    throw new Error(
      `Unknown media estimate endpoint ${endpointKey}. Run \`postplus media schema --json\` to list media-generation endpoints.`,
    );
  }

  if (rest[0] === 'help' || rest.some(isHelpFlag)) {
    process.stdout.write(
      `PostPlus CLI - media estimate ${endpointKey}\n\n  Read-only PostPlus credit estimate. Takes the same public inputs as the matching media submit command for ${endpointKey}.\n  Usage:\n    postplus media estimate ${endpointKey} ${resolved.surface === 'flags' ? '--<role-or-intent flags>' : '--request <input.json>'} [--json] [--output <result.json>]\n\n  Examples:\n    postplus media schema --endpoint ${endpointKey} --json\n\n  Next:\n    Supply the matching submit inputs to estimate credits; approve spending separately before submitting.\n`,
    );
    return 0;
  }

  const endpoint = requireResolvedEndpoint(resolved, 'estimate', endpointKey);

  const built =
    resolved.surface === 'flags'
      ? buildEstimateFlagsInput(endpoint, endpointKey, rest)
      : await buildEstimateRequestJsonInput(
          endpoint,
          endpointKey,
          rest,
          context,
        );
  let input = built.input;

  assertModelledFieldValuesInRange(endpointKey, endpoint.fields, input);
  input = await resolveManifestMediaInputs({
    endpointKey,
    fields: endpoint.fields,
    request: input,
    stage: context
      ? null
      : ({ file, operationId }) =>
          stageHostedMediaFile({
            file,
            operationId,
            skillName: built.skillName ?? resolved.skill,
          }),
  });
  assertMediaUrlFieldSchemes(endpointKey, endpoint.fields, input);

  return dispatchHostedCommand(
    {
      request: () =>
        postHostedJson({
          body: {
            capability: 'media-generation',
            endpointKey,
            input,
          },
          pathName: '/api/postplus-cli/hosted/estimate',
          skillName: built.skillName ?? resolved.skill,
          context,
        }),
      errorInputLabel: built.errorInputLabel,
      json: built.json,
      outputPath: built.outputPath,
    },
    context,
  );
}

function buildEstimateFlagsInput(
  endpoint: ManifestEndpoint,
  endpointKey: string,
  args: string[],
): {
  input: Record<string, unknown>;
  json: boolean;
  outputPath: string | null;
  errorInputLabel: string;
  skillName: string | undefined;
} {
  const fields = endpoint.fields;
  const flagToField = new Map<string, ManifestField>();
  const booleanKeys = new Set<string>(['json']);
  const arrayKeys = new Set<string>();

  for (const field of fields) {
    if (!field.flag) {
      continue;
    }
    const key = field.flag.replace(/^--/u, '');
    flagToField.set(key, field);
    if (field.type === 'boolean') {
      booleanKeys.add(key);
    }
    if (field.repeatable) {
      arrayKeys.add(key);
    }
  }

  const flags = parseFlags(args, booleanKeys, arrayKeys);
  const controlKeys = new Set(['json', 'output', 'skill']);

  for (const key of [
    ...flags.values.keys(),
    ...flags.booleans,
    ...flags.arrays.keys(),
  ]) {
    if (!flagToField.has(key) && !controlKeys.has(key)) {
      throw new Error(`Unknown option for media estimate: --${key}.`);
    }
  }

  const input = buildMediaVerbInput({
    endpointKey,
    fields,
    flags,
    verb: 'estimate',
  });

  return {
    input,
    json: flags.booleans.has('json'),
    outputPath: flags.values.get('output') ?? null,
    errorInputLabel: `media-estimate-${endpointKey}`,
    skillName: flags.values.get('skill'),
  };
}

async function buildEstimateRequestJsonInput(
  endpoint: ManifestEndpoint,
  endpointKey: string,
  args: string[],
  context: HostedRequestContext | undefined,
): Promise<{
  input: Record<string, unknown>;
  json: boolean;
  outputPath: string | null;
  errorInputLabel: string;
  skillName: string | undefined;
}> {
  const flags = parseFlags(args, new Set(['json']));
  const allowedKeys = new Set(['json', 'output', 'request', 'skill']);
  for (const key of [...flags.values.keys(), ...flags.booleans]) {
    if (!allowedKeys.has(key)) {
      throw new Error(`Unknown option for media estimate: --${key}.`);
    }
  }

  const { body: raw, errorInputLabel } = await resolveRequestBody(
    context,
    flags,
  );
  if (!raw || typeof raw !== 'object' || Array.isArray(raw)) {
    throw new Error(
      `media estimate ${endpointKey} --request must be a JSON object of media-generation input.`,
    );
  }
  const input = raw as Record<string, unknown>;

  for (const field of endpoint.fields) {
    if (field.class === 'runner-managed' && Object.hasOwn(input, field.name)) {
      throw new Error(
        `media estimate ${endpointKey} input must not include runner-managed field "${field.name}"; the CLI mints or derives it.`,
      );
    }
  }

  return {
    input,
    json: flags.booleans.has('json'),
    outputPath: flags.values.get('output') ?? null,
    errorInputLabel,
    skillName: flags.values.get('skill'),
  };
}

function buildMediaVerbInput(input: {
  endpointKey: string;
  fields: readonly ManifestField[];
  flags: ParsedFlags;
  verb: string;
}): Record<string, unknown> {
  const record: Record<string, unknown> = {};

  for (const field of input.fields) {
    if (field.class === 'runner-managed' || !field.flag) {
      continue;
    }

    const key = field.flag.replace(/^--/u, '');

    if (field.repeatable) {
      const list = input.flags.arrays.get(key) ?? [];
      if (list.length === 0) {
        if (field.required) {
          throw new Error(
            `Missing required option --${key} for media ${input.verb} ${input.endpointKey}.`,
          );
        }
        continue;
      }
      record[field.name] = list;
      continue;
    }

    if (field.type === 'boolean') {
      const explicit = input.flags.booleanValues.get(key);
      if (explicit !== undefined) {
        record[field.name] = explicit;
      } else if (typeof field.default === 'boolean') {
        record[field.name] = field.default;
      }
      continue;
    }

    const raw = input.flags.values.get(key);

    if (raw === undefined) {
      if (field.class === 'default' && field.default !== undefined) {
        record[field.name] = field.default;
      } else if (field.required) {
        throw new Error(
          `Missing required option --${key} for media ${input.verb} ${input.endpointKey}.`,
        );
      }
      continue;
    }

    if (field.type === 'number') {
      const parsed = Number(raw);
      const modelledNonPositive =
        field.enumValues?.includes(String(parsed)) === true ||
        field.specialValues?.includes(parsed) === true;
      if (!Number.isFinite(parsed) || (parsed <= 0 && !modelledNonPositive)) {
        throw new Error(`--${key} must be a positive number.`);
      }
      record[field.name] = parsed;
    } else {
      record[field.name] = raw;
    }
  }

  return record;
}

async function runHostedSchema(
  domain: HostedDomain,
  args: string[],
  context: HostedRequestContext | undefined,
): Promise<number | unknown> {
  if (args[0] === 'help' || args.some(isHelpFlag)) {
    printDomainVerbHelp();
    return 0;
  }
  const flags = parseFlags(args, new Set(['json']));
  const allowedFlags = new Set(['endpoint']);

  for (const key of flags.values.keys()) {
    if (!allowedFlags.has(key)) {
      throw new Error(`Unknown option for ${domain} schema: --${key}.`);
    }
  }

  const report = buildHostedRequestSchemaReport({
    domain,
    endpointKey: flags.values.get('endpoint') ?? null,
  });

  if (context) {
    return report;
  }

  writeJson(report);
  return 0;
}

function extractMediaPollResume(
  payload: unknown,
  outputPath: string | null,
): string | null {
  const { id, status } = readMediaPollRun(payload);
  if (!id) {
    return null;
  }
  if (status && isTerminalRunStatus(status)) {
    return null;
  }
  return `postplus media poll --handle ${shellQuoteArg(id)}${
    outputPath ? ` --output ${shellQuoteArg(outputPath)}` : ''
  }`;
}

async function readJsonFile(filePath: string): Promise<unknown> {
  try {
    return JSON.parse(await readFile(filePath, 'utf8')) as unknown;
  } catch (error) {
    throw new Error(
      error instanceof Error
        ? `Failed to read JSON file ${filePath}: ${error.message}`
        : `Failed to read JSON file ${filePath}.`,
    );
  }
}

function parseFlags(
  args: string[],
  booleanFlags: Set<string>,
  arrayFlags: Set<string> = new Set(),
): ParsedFlags {
  const values = new Map<string, string>();
  const booleans = new Set<string>();
  const booleanValues = new Map<string, boolean>();
  const arrays = new Map<string, string[]>();

  for (let index = 0; index < args.length; index += 1) {
    const arg = args[index];
    if (!arg.startsWith('--')) {
      throw new Error(`Unexpected positional argument: ${arg}`);
    }
    const key = arg.slice(2);
    if (booleanFlags.has(key)) {
      const next = args[index + 1];
      if (next === 'true' || next === 'false') {
        booleanValues.set(key, next === 'true');
        if (next === 'true') {
          booleans.add(key);
        } else {
          booleans.delete(key);
        }
        index += 1;
        continue;
      }
      booleans.add(key);
      booleanValues.set(key, true);
      continue;
    }
    const value = args[index + 1];
    if (!value || value.startsWith('--')) {
      throw new Error(`Missing value for --${key}.`);
    }
    if (arrayFlags.has(key)) {
      const list = arrays.get(key) ?? [];
      list.push(value);
      arrays.set(key, list);
    } else {
      values.set(key, value);
    }
    index += 1;
  }

  return { arrays, booleanValues, booleans, values };
}

function requireFlag(flags: ParsedFlags, key: string): string {
  const value = flags.values.get(key);
  if (!value) {
    throw new Error(`Missing required option --${key}.`);
  }
  return value;
}

function isHelp(value: string): boolean {
  return value === 'help' || value === '--help' || value === '-h';
}

function isHelpFlag(value: string): boolean {
  return value === '--help' || value === '-h';
}

function printDomainVerbHelp(): void {
  const verbUsage =
    [...MEDIA_VERB_ENDPOINTS.keys()]
      .sort()
      .map(
        (verb) =>
          `  postplus media ${verb} <endpoint-key> --<intent/default flags> [--wait] [--json] [--output <result.json>]\n`,
      )
      .join('') +
    '  postplus media estimate <endpoint-key> --<same flags as matching submit verb> [--json]\n' +
    '  postplus media upload --input-file <path> [--mime <type>] [--skill <skill-id>] [--json] [--output <result.json>]\n' +
    '  postplus media download (--reference <postplus-media://...> | --url <https://...>) --output-file <path> [--restart] [--skill <skill-id>] [--debug] [--json] [--output <result.json>]\n' +
    '  postplus media poll --handle <run-id> [--wait-seconds <n>] [--poll-interval-seconds <n>] [--debug] [--json] [--output <result-file>]\n' +
    '  postplus media poll --resume-from <checkpoint.json> [--wait-seconds <n>] [--output <result-file>]\n' +
    '    (poll waits in-command: re-checks every 8s until terminal or the 45s default budget ends; --wait-seconds 0 = single check)\n';

  process.stdout.write(`PostPlus CLI - media commands

Usage:
${verbUsage}  postplus media schema [--endpoint <endpoint-key>] [--json]

Generate images or Seedance 2.5 videos (uses Top-Up credits), estimate credits,
stage/download media files, and poll existing generation runs.

Examples:
  postplus media schema --json
  postplus media generate-image image-gpt-image-2-text --prompt "..." --wait --json
  postplus media poll --handle <run-id> --json

Next:
  Inspect the selected endpoint help before executing it.
  --help, -h shows local help without authentication or business requests.
`);
}

function printMediaEndpointHelp(
  domain: 'media',
  verb: string,
  targetKey: string,
  resolved: ResolvedVerbTarget,
): void {
  if (!resolved.endpoint) {
    throw new Error(
      `media ${verb} ${targetKey} resolved to a non-endpoint target.`,
    );
  }

  const fields = resolved.endpoint.fields;
  const isFlagsSurface = resolved.surface === 'flags';
  const intent = fields.filter((field) => field.class === 'intent');
  const defaulted = fields.filter((field) => field.class === 'default');
  const managed = fields.filter((field) => field.class === 'runner-managed');

  const lines: string[] = [
    `PostPlus CLI - ${domain} ${verb} ${targetKey}`,
    '',
    `  Surface: ${resolved.surface}`,
    '  Usage:',
    isFlagsSurface
      ? `    postplus ${domain} ${verb} ${targetKey} ${formatFlagsUsage(fields)} [--wait] [--json] [--output <result.json>]`
      : `    postplus ${domain} ${verb} ${targetKey} --request <input.json> [--wait] [--json] [--output <result.json>]`,
    '',
  ];

  appendFieldGroup(
    lines,
    'Intent (you must / may write):',
    intent,
    isFlagsSurface,
  );
  appendFieldGroup(
    lines,
    'Default (manifest-defaulted; write only to deviate):',
    defaulted,
    isFlagsSurface,
  );

  if (managed.length > 0) {
    lines.push('  Runner-managed (minted by the CLI; never an input):');
    for (const field of managed) {
      const derived = field.derivedFrom
        ? ` (derived from ${field.derivedFrom})`
        : '';
      lines.push(`    ${field.name}${derived}`);
    }
  }

  lines.push(
    '',
    '  Examples:',
    `    postplus media schema --endpoint ${targetKey} --json`,
    `    postplus media ${verb} ${targetKey} ${isFlagsSurface ? formatFlagsUsage(fields) : '--request <input.json>'} --json`,
    '',
    '  Next:',
    '    Supply the required inputs and review the credit estimate before submitting.',
  );
  process.stdout.write(`${lines.join('\n')}\n`);
}

function formatFlagsUsage(fields: readonly ManifestField[]): string {
  const parts: string[] = [];
  for (const field of fields) {
    if (field.class === 'runner-managed' || !field.flag) {
      continue;
    }
    const token =
      field.type === 'boolean'
        ? `${field.flag} [true|false]`
        : `${field.flag} <${field.name}>`;
    parts.push(field.required ? token : `[${token}]`);
  }
  return parts.join(' ');
}

function appendFieldGroup(
  lines: string[],
  title: string,
  fields: readonly ManifestField[],
  isFlagsSurface: boolean,
): void {
  if (fields.length === 0) {
    return;
  }
  lines.push(`  ${title}`);
  for (const field of fields) {
    const label =
      isFlagsSurface && field.flag ? field.flag : `(json) ${field.name}`;
    lines.push(`    ${label}${formatFieldDetail(field)}`);
  }
  lines.push('');
}

function formatFieldDetail(field: ManifestField): string {
  const detail: string[] = [
    field.type === 'media-url'
      ? `${field.mediaKind ?? 'media'} input${field.repeatable ? '[]' : ''}: local path | HTTPS | PostPlus media reference | data URI`
      : field.repeatable
        ? `${field.type}[]`
        : field.type,
    field.required ? 'required' : 'optional',
  ];
  if (field.enumValues && field.enumValues.length > 0) {
    detail.push(`one of {${field.enumValues.join(', ')}}`);
  } else if (field.min !== undefined || field.max !== undefined) {
    detail.push(
      `range ${field.min ?? '-'}..${field.max ?? '-'}${
        field.specialValues?.length
          ? ` or {${field.specialValues.join(', ')}}`
          : ''
      }`,
    );
  }
  if (
    field.repeatable &&
    (field.minItems !== undefined || field.maxItems !== undefined)
  ) {
    detail.push(`items ${field.minItems ?? 0}..${field.maxItems ?? '∞'}`);
  }
  if (field.default !== undefined) {
    detail.push(`default ${String(field.default)}`);
  }
  return `  [${detail.join('; ')}]`;
}

function writeJson(value: unknown): void {
  process.stdout.write(`${JSON.stringify(value, null, 2)}\n`);
}

function toMediaFileFingerprint(file: LocalMediaFile): MediaFileFingerprint {
  return {
    contentSha256: file.contentSha256,
    mtimeMs: file.mtimeMs,
    sizeBytes: file.sizeBytes,
  };
}

function createTransferProgressReporter() {
  let lastReportedAt = 0;
  let lastReportedBytes = -1;
  return (progress: HostedMediaTransferProgress) => {
    const now = Date.now();
    const isTerminal =
      progress.totalBytes !== null &&
      progress.transferredBytes >= progress.totalBytes;
    if (
      !progress.userAction &&
      !isTerminal &&
      now - lastReportedAt < 1_000 &&
      progress.transferredBytes - lastReportedBytes < 1024 * 1024
    ) {
      return;
    }
    const suffix = progress.userAction ? `; ${progress.userAction}` : '';
    process.stderr.write(
      `PostPlus media transfer: stage=${progress.stage} bytes=${progress.transferredBytes}/${progress.totalBytes ?? 'unknown'} attempt=${progress.attempt}${suffix}\n`,
    );
    lastReportedAt = now;
    lastReportedBytes = progress.transferredBytes;
  };
}

async function resolveTransferOwner(context: HostedRequestContext | undefined) {
  if (context) return `library:${new URL(context.auth.apiBaseUrl).origin}`;
  const auth = await resolveFreshRemoteAuth();
  const config = await readLocalConfig();
  const accountId = config?.accountId ?? config?.userId;
  if (!accountId) {
    throw new Error('Run postplus auth login to establish the media upload account.');
  }
  return JSON.stringify([new URL(auth.apiBaseUrl).origin, accountId]);
}

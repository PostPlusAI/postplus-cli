import {
  type HostedDomain,
  type ManifestField,
  type MediaGenerationBinding,
  findMediaGenerationBinding,
  manifestTargetKeys,
} from './hosted-manifest-index.js';

type HostedSchemaDomain = HostedDomain;

type FieldContract = {
  name: string;
  kind: 'intent' | 'default' | 'runner-managed';
  flag: string | null;
  type: 'string' | 'number' | 'boolean' | 'media-url';
  mediaKind?: 'image' | 'video' | 'audio';
  required: boolean;
  repeatable?: boolean;
  minItems?: number;
  maxItems?: number;
  enumValues?: readonly string[];
  min?: number;
  max?: number;
  specialValues?: readonly number[];
  canonicalize?: 'lowercase' | 'image-resolution-tier';
  default?: string | number | boolean;
  derivedFrom?: string;
  integer?: boolean;
  format?: 'url';
  description?: string;
};

type EndpointExample = {
  command: string;
  request: Record<string, unknown>;
  estimate: string;
};

type EndpointContract = {
  endpointKey: string;
  fields: FieldContract[];
  example?: EndpointExample;
};

type HostedRequestSchemaReport = {
  schemaVersion: 1;
  domain: HostedSchemaDomain;
  command: string;
  description: string;
  endpointKeys?: string[];
  selectedEndpointKey?: string;
  notes: string[];
  schemas: Array<{
    id: string;
    description: string;
    required: string[];
    jsonSchema: Record<string, unknown>;
  }>;
  endpoints?: EndpointContract[];
};

const JSON_OBJECT_SCHEMA = {
  additionalProperties: true,
  type: 'object',
} as const;

const OPERATION_ID_SCHEMA = {
  description: 'Stable idempotency key for this logical operation.',
  minLength: 1,
  type: 'string',
} as const;

function toFieldContract(field: ManifestField): FieldContract {
  const contract: FieldContract = {
    name: field.name,
    kind: field.class,
    flag: field.flag,
    type: field.type,
    required: field.required,
  };
  if (field.repeatable) {
    contract.repeatable = true;
  }
  if (field.mediaKind) {
    contract.mediaKind = field.mediaKind;
  }
  if (field.minItems !== undefined) {
    contract.minItems = field.minItems;
  }
  if (field.maxItems !== undefined) {
    contract.maxItems = field.maxItems;
  }
  if (field.enumValues) {
    contract.enumValues = field.enumValues;
  }
  if (field.min !== undefined) {
    contract.min = field.min;
  }
  if (field.max !== undefined) {
    contract.max = field.max;
  }
  if (field.specialValues) {
    contract.specialValues = field.specialValues;
  }
  if (field.canonicalize) {
    contract.canonicalize = field.canonicalize;
  }
  if (field.default !== undefined) {
    contract.default = field.default;
  }
  if (field.derivedFrom) {
    contract.derivedFrom = field.derivedFrom;
  }
  if (field.integer) {
    contract.integer = true;
  }
  if (field.format) {
    contract.format = field.format;
  }
  if (field.description) {
    contract.description = field.description;
  }
  return contract;
}

function toEndpointContract(binding: MediaGenerationBinding): EndpointContract {
  return {
    endpointKey: binding.endpoint.endpointKey,
    fields: binding.endpoint.fields.map(toFieldContract),
    example: synthesizeEndpointExample(binding),
  };
}

function synthesizeEndpointExample(
  binding: MediaGenerationBinding,
): EndpointExample {
  const exampleFields = binding.endpoint.fields.filter(
    (field) =>
      field.class !== 'runner-managed' &&
      (field.required || field.name === 'prompt'),
  );

  const request: Record<string, unknown> = {};
  for (const field of exampleFields) {
    request[field.name] = exampleValueForField(field);
  }

  const base = `postplus media ${binding.verb} ${binding.endpoint.endpointKey}`;
  const command =
    binding.surface === 'flags'
      ? [base, ...exampleFields.map(formatExampleFlag)].join(' ')
      : `${base} --request request.json`;

  const estimate =
    binding.surface === 'flags'
      ? `postplus media estimate ${binding.endpoint.endpointKey} ${exampleFields
          .map(formatExampleFlag)
          .join(' ')} --json`
      : `postplus media estimate ${binding.endpoint.endpointKey} --request request.json --json`;

  return { command, request, estimate };
}

function exampleValueForField(field: ManifestField): unknown {
  const scalar = exampleScalarForField(field);
  return field.repeatable ? [scalar] : scalar;
}

function exampleScalarForField(field: ManifestField): unknown {
  if (field.enumValues && field.enumValues.length > 0) {
    return field.enumValues[0];
  }
  if (field.default !== undefined) {
    return field.default;
  }
  switch (field.type) {
    case 'number':
      if (field.min !== undefined) {
        return field.min;
      }
      return field.max !== undefined ? Math.min(field.max, 1) : 1;
    case 'boolean':
      return true;
    case 'media-url':
      return `./input.${field.mediaKind === 'audio' ? 'mp3' : field.mediaKind === 'video' ? 'mp4' : 'png'}`;
    default:
      return `<${field.name}>`;
  }
}

function formatExampleFlag(field: ManifestField): string {
  const flag = field.flag ?? `--${field.name}`;
  if (field.type === 'boolean') {
    return flag;
  }
  const scalar = exampleScalarForField(field);
  return `${flag} ${formatFlagValue(scalar)}`;
}

function formatFlagValue(value: unknown): string {
  const text = String(value);
  return /\s/u.test(text) ? `"${text}"` : text;
}

export function buildHostedRequestSchemaReport(input: {
  domain: HostedSchemaDomain;
  endpointKey?: string | null;
}): HostedRequestSchemaReport {
  return buildMediaSchemaReport(input.endpointKey ?? null);
}

function buildMediaSchemaReport(
  endpointKey: string | null,
): HostedRequestSchemaReport {
  const endpointKeys = manifestTargetKeys('media', 'media-generation');

  if (endpointKey && !endpointKeys.includes(endpointKey)) {
    throw new Error(
      `Unknown media endpoint ${endpointKey}. Known endpoints: ${endpointKeys.join(', ')}`,
    );
  }

  const endpoints = endpointKey
    ? [toEndpointContract(requireMediaBinding(endpointKey))]
    : endpointKeys.map((key) => toEndpointContract(requireMediaBinding(key)));

  return {
    schemaVersion: 1,
    domain: 'media',
    command:
      'postplus media generate-image|generate-video <endpoint-key> --<role/intent flags> [--wait] --output <result.json>',
    description: 'Manifest-driven contracts for hosted media generation commands.',
    endpointKeys,
    selectedEndpointKey: endpointKey ?? undefined,
    notes: [
      'Each media endpoint exposes only supported role and intent flags. Omit optional flags to use the published defaults.',
      'Media role flags accept a local file path directly; the CLI stages local bytes before the single hosted submit.',
      'PostPlus handles operation identity and Top-Up credit safeguards before execution.',
      'Run `postplus media generate-image <endpoint-key> --help` or `postplus media generate-video <endpoint-key> --help` for a single endpoint flag/enum/default breakdown.',
      'Each endpoint contract carries a copy-pasteable example (required fields ∪ prompt, enums at their first value) under example.command / example.request.',
      'Estimate PostPlus credits before submitting: example.estimate (or `postplus media estimate <endpoint-key> …`).',
    ],
    schemas: [
      {
        id: 'media-generation.request',
        description: 'Submit an async image or video generation job.',
        required: ['capability', 'operation', 'endpointKey', 'input'],
        jsonSchema: {
          additionalProperties: false,
          properties: {
            capability: { const: 'media-generation' },
            endpointKey: {
              enum: endpointKeys,
              type: 'string',
            },
            input: JSON_OBJECT_SCHEMA,
            operation: { const: 'request' },
            operationId: OPERATION_ID_SCHEMA,
          },
          required: ['capability', 'operation', 'endpointKey', 'input'],
          type: 'object',
        },
      },
    ],
    endpoints,
  };
}

function requireMediaBinding(endpointKey: string): MediaGenerationBinding {
  const binding = findMediaGenerationBinding(endpointKey);
  if (!binding) {
    throw new Error(
      `hosted-request-schemas: ${endpointKey} is not a modelled media-generation endpoint.`,
    );
  }
  return binding;
}

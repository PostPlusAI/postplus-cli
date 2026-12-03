// Single typed reader over the generated hosted execution manifest (the SSOT
// projected from apps/web + public-skill-metadata). The CLI verb/flag grammar,
// the schema report, and the per-endpoint `--help` all index the manifest through
// this module so the discovery surface never hand-maintains a mirror of enum sets,
// defaults, or the intent/default/runner-managed field classification.
import { HOSTED_EXECUTION_MANIFESTS } from './generated/hosted-execution-manifest.generated.js';

export type HostedDomain = 'media';

export type ManifestFieldClass = 'intent' | 'default' | 'runner-managed';

export type ManifestField = {
  name: string;
  class: ManifestFieldClass;
  flag: string | null;
  type: 'string' | 'number' | 'boolean' | 'media-url';
  mediaKind?: 'image' | 'video' | 'audio';
  repeatable?: boolean;
  minItems?: number;
  maxItems?: number;
  enumValues?: readonly string[];
  min?: number;
  max?: number;
  specialValues?: readonly number[];
  // How a string value is normalized before the early enum check compares it against
  // enumValues (issue #475). Projected verbatim from the Web EnvelopeFieldSpec hint —
  // the single source both the Web validator and this CLI early validator read — so
  // the two sides can never drift on casing. See hosted-field-validation.ts.
  canonicalize?: 'lowercase' | 'image-resolution-tier';
  default?: string | number | boolean;
  required: boolean;
  derivedFrom?: string;
  integer?: boolean;
  format?: 'url';
  description?: string;
};

export type ManifestEndpoint = {
  endpointKey: string;
  fields: readonly ManifestField[];
};

export type ManifestEntry = {
  skill: string;
  mode?: 'cli-runner';
  surface: 'flags' | 'request-json';
  verb: string;
  domain: HostedDomain;
  capability: string;
  effect?: 'read' | 'spend' | 'write' | 'destructive';
  endpointKeys?: readonly string[];
  endpoints?: readonly ManifestEndpoint[];
};

type RawManifestEntry = {
  skill: string;
  mode?: 'cli-runner';
  surface: 'flags' | 'request-json';
  verb: string;
  domain: string;
  capability: string;
  effect?: 'read' | 'spend' | 'write' | 'destructive';
  endpointKeys?: readonly string[];
  endpoints?: readonly ManifestEndpoint[];
};

const HOSTED_EXECUTION_MANIFEST_INDEX: Readonly<
  Record<string, readonly RawManifestEntry[]>
> = HOSTED_EXECUTION_MANIFESTS;

export type ResolvedVerbTarget = {
  skill: string;
  capability: string;
  surface: 'flags' | 'request-json';
  endpoint?: ManifestEndpoint;
};

function isV2MediaEndpointKey(endpointKey: string): boolean {
  return endpointKey.startsWith('image-') || endpointKey.startsWith('video-');
}

function normalizeMediaGenerationVerb(verb: string, endpointKey: string): string {
  if (verb === 'create') {
    if (endpointKey.startsWith('image-')) return 'generate-image';
    if (endpointKey.startsWith('video-')) return 'generate-video';
  }
  return verb;
}

export function allManifestEntries(): ManifestEntry[] {
  const entries: ManifestEntry[] = [];
  for (const raw of Object.values(HOSTED_EXECUTION_MANIFEST_INDEX).flat()) {
    if (raw.domain !== 'media' || raw.capability !== 'media-generation') {
      continue;
    }
    const endpoints = (raw.endpoints ?? []).filter((endpoint) =>
      isV2MediaEndpointKey(endpoint.endpointKey),
    );
    if (endpoints.length === 0) {
      continue;
    }
    entries.push({
      skill: raw.skill,
      ...(raw.mode ? { mode: raw.mode } : {}),
      surface: raw.surface,
      verb: raw.verb,
      domain: 'media',
      capability: raw.capability,
      ...(raw.effect ? { effect: raw.effect } : {}),
      endpointKeys: endpoints.map((endpoint) => endpoint.endpointKey),
      endpoints,
    });
  }
  return entries;
}

// Verb -> targetKey -> resolved target for the media domain.
// Dual-manifest verb bridge: resolves both native `generate-image`/`generate-video`
// manifest verbs and pre-M5 `create` partitioned by `image-*` / `video-*`.
export function buildVerbTargetIndex(
  domain: HostedDomain,
): Map<string, Map<string, ResolvedVerbTarget>> {
  const index = new Map<string, Map<string, ResolvedVerbTarget>>();

  for (const entry of allManifestEntries()) {
    if (entry.domain !== domain) {
      continue;
    }

    const base = {
      skill: entry.skill,
      capability: entry.capability,
      surface: entry.surface,
    } as const;

    for (const endpoint of entry.endpoints ?? []) {
      const verb = normalizeMediaGenerationVerb(entry.verb, endpoint.endpointKey);
      let targets = index.get(verb);
      if (!targets) {
        targets = new Map<string, ResolvedVerbTarget>();
        index.set(verb, targets);
      }
      targets.set(endpoint.endpointKey, { ...base, endpoint });
    }
  }

  return index;
}

// Sorted unique target keys for one domain, optionally narrowed to a capability.
export function manifestTargetKeys(
  domain: HostedDomain,
  capability?: string,
): string[] {
  const keys = new Set<string>();

  for (const entry of allManifestEntries()) {
    if (entry.domain !== domain) {
      continue;
    }
    if (capability && entry.capability !== capability) {
      continue;
    }

    for (const endpoint of entry.endpoints ?? []) {
      keys.add(endpoint.endpointKey);
    }
  }

  return [...keys].sort();
}

// Sorted endpoint keys of the given capability whose manifest fields expose the
// given flag.
export function capabilityEndpointsWithFlag(
  capability: string,
  flag: string,
): string[] {
  const keys = new Set<string>();
  for (const entry of allManifestEntries()) {
    if (entry.capability !== capability) {
      continue;
    }
    for (const endpoint of entry.endpoints ?? []) {
      if (endpoint.fields.some((field) => field.flag === flag)) {
        keys.add(endpoint.endpointKey);
      }
    }
  }
  return [...keys].sort();
}

export function findMediaEndpoint(
  endpointKey: string,
): ManifestEndpoint | null {
  return findMediaGenerationBinding(endpointKey)?.endpoint ?? null;
}

export type MediaGenerationBinding = {
  verb: string;
  surface: 'flags' | 'request-json';
  endpoint: ManifestEndpoint;
};

export function findMediaGenerationBinding(
  endpointKey: string,
): MediaGenerationBinding | null {
  for (const entry of allManifestEntries()) {
    if (entry.domain !== 'media' || entry.capability !== 'media-generation') {
      continue;
    }
    for (const endpoint of entry.endpoints ?? []) {
      if (endpoint.endpointKey === endpointKey) {
        return {
          verb: normalizeMediaGenerationVerb(entry.verb, endpoint.endpointKey),
          surface: entry.surface,
          endpoint,
        };
      }
    }
  }
  return null;
}

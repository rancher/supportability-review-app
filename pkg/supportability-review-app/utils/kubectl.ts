// kubectl_get, kubectl_logs and kubectl_api_resources: read-only kubectl-style
// reads through Rancher's cluster proxy. kubectl_get is the data source of the
// live digest and an LLM tool; kubectl_logs reads pod logs; kubectl_api_resources
// lists the cluster's core resources and CRDs from discovery. Resource
// resolution comes from the cluster's discovery cache, secrets are denied, and
// kubectl_get's output is shaped for the model (YAML or a table, with the noisy
// fields removed and env values masked).
//
// The browser session cookie is what lets the Rancher proxy call the cluster
// API: the same path the Extension uses for the Engine settings ConfigMap.

// worker-loader replaces this module with a Worker constructor; TypeScript sees
// only the raw worker script, which has no exports.
// @ts-expect-error TS2306: worker-loader turns this script into a module
import GrepWorker from '../workers/web-worker.grep.js';

export type KubectlGetArgs = {
  /** Resource to read: plural, singular or short name, optional `.group` suffix */
  resource: string;
  namespace?: string;
  name?: string;
  labelSelector?: string;
  fieldSelector?: string;
  /** Default 200, capped at 500 */
  limit?: number;
  /** "yaml" returns stripped YAML; anything else returns the API server's Table text */
  output?: 'yaml' | 'table';
  /** Regular expression applied to the formatted lines */
  grep?: string;
};

export type KubectlLogsArgs = {
  namespace: string;
  pod: string;
  container?: string;
  /** Default 200, capped at 500 */
  tailLines?: number;
  /** Only return logs newer than this many seconds */
  sinceSeconds?: number;
  /** Read the previous, terminated instance of the container */
  previous?: boolean;
  /** Regular expression applied to the formatted lines */
  grep?: string;
};

export type KubectlApiResourcesArgs = {
  /** Regular expression applied to the formatted lines */
  grep?: string;
};

export type ResourceDescriptor = {
  /** Empty for the core group */
  group?: string;
  version: string;
  plural: string;
  singularName?: string;
  namespaced: boolean;
  kind: string;
  shortNames: string[];
  verbs: string[];
};

export const ACCEPT_JSON = 'application/json';
export const ACCEPT_TABLE = 'application/json;as=Table;v=v1;g=meta.k8s.io, application/json';
const ACCEPT_LOG = 'text/plain, */*';

// Secrets are never returned to the model.
const DENY = new Set(['secrets']);

// The contents of these are returned to the model only after the user has seen
// them and allowed it. A table shows no contents, so it needs no approval.
const NEEDS_APPROVAL = new Set(['configmaps']);

export type KubectlApprovalRequest = {
  clusterId: string;
  kind: string;
  namespace: string;
  name: string;
  /** The whole object as YAML, for the user to judge */
  text: string;
};

/** Asks the user; false means declined, and a rejection means the answer was aborted */
// eslint-disable-next-line no-unused-vars
export type KubectlApprover = (request: KubectlApprovalRequest) => Promise<boolean>;

const DEFAULT_LIMIT = 200;
const MAX_LIMIT = 500;
const DEFAULT_LOG_TAIL_LINES = 200;
const MAX_LOG_TAIL_LINES = 500;
const MAX_OUTPUT_CHARS = 20_000;
const GREP_TIMEOUT_MS = 1000;
const REQUEST_TIMEOUT_MS = 30_000;
const DISCOVERY_TIMEOUT_MS = 15_000;

// What a kubectl read failed on; digest generation distinguishes an unknown
// resource (a CRD that is not installed is simply absent) from a real error.
export class KubectlError extends Error {
  code: string;

  constructor(code: string, message: string) {
    super(message);
    this.name = 'KubectlError';
    this.code = code;
  }
}

type ApiGroup = {
  name: string;
  preferredVersion?: { version?: string };
  versions?: { version?: string }[];
};

const coreResourceCache = new Map<string, Promise<ResourceDescriptor[]>>();
const groupListCache = new Map<string, Promise<ApiGroup[]>>();
const groupResourceCache = new Map<string, Promise<ResourceDescriptor[]>>();

function cached<T>(cache: Map<string, Promise<T>>, key: string, loader: () => Promise<T>): Promise<T> {
  const existing = cache.get(key);

  if (existing) {
    return existing;
  }
  const promise = loader().catch((err) => {
    // A failed discovery must not stay cached, or the next call also fails.
    cache.delete(key);
    throw err;
  });

  cache.set(key, promise);

  return promise;
}

async function fetchWithTimeout(
  url: string,
  init: RequestInit,
  timeoutMs: number,
  signal?: AbortSignal
): Promise<Response> {
  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(), timeoutMs);
  const onAbort = () => controller.abort();

  if (signal) {
    if (signal.aborted) {
      controller.abort();
    } else {
      signal.addEventListener('abort', onAbort, { once: true });
    }
  }

  try {
    return await fetch(url, { ...init, signal: controller.signal });
  } catch (err: any) {
    if (controller.signal.aborted) {
      const reason = signal?.aborted ? 'request was cancelled' : `request timed out after ${timeoutMs}ms`;

      throw new KubectlError('request', reason);
    }
    throw new KubectlError('request', err?.message || String(err));
  } finally {
    clearTimeout(timer);
    if (signal) {
      signal.removeEventListener('abort', onAbort);
    }
  }
}

async function discoveryGet(clusterId: string, path: string, signal?: AbortSignal): Promise<any> {
  const url = `/k8s/clusters/${encodeURIComponent(clusterId)}${path}`;
  const response = await fetchWithTimeout(
    url,
    { headers: { Accept: ACCEPT_JSON }, credentials: 'same-origin' },
    DISCOVERY_TIMEOUT_MS,
    signal
  );

  if (!response.ok) {
    const body = await response.text().catch(() => '');

    throw new KubectlError('discovery', `${response.status} ${body}`);
  }

  return response.json();
}

function descriptorOf(raw: any, group: string | undefined, version: string): ResourceDescriptor {
  return {
    group,
    version,
    plural: String(raw.name || ''),
    singularName: raw.singularName ? String(raw.singularName) : undefined,
    namespaced: !!raw.namespaced,
    kind: String(raw.kind || ''),
    shortNames: Array.isArray(raw.shortNames) ? raw.shortNames.map(String) : [],
    verbs: Array.isArray(raw.verbs) ? raw.verbs.map(String) : []
  };
}

function resourcesFromList(body: any, group: string | undefined, version: string): ResourceDescriptor[] {
  const resources = Array.isArray(body?.resources) ? body.resources : [];

  // Subresources such as pods/status are not get-able as top-level resources.
  return resources
    .filter((raw: any) => raw && typeof raw.name === 'string' && !raw.name.includes('/'))
    .map((raw: any) => descriptorOf(raw, group, version));
}

function loadCoreResources(clusterId: string, signal?: AbortSignal): Promise<ResourceDescriptor[]> {
  return cached(coreResourceCache, clusterId, async () => {
    const body = await discoveryGet(clusterId, '/api/v1', signal);

    return resourcesFromList(body, undefined, 'v1');
  });
}

function loadGroupList(clusterId: string, signal?: AbortSignal): Promise<ApiGroup[]> {
  return cached(groupListCache, clusterId, async () => {
    const body = await discoveryGet(clusterId, '/apis', signal);
    const groups = Array.isArray(body?.groups) ? body.groups : [];

    return groups
      .filter((g: any) => g && typeof g.name === 'string')
      .map((g: any) => ({
        name: g.name,
        preferredVersion: g.preferredVersion,
        versions: Array.isArray(g.versions) ? g.versions : []
      }));
  });
}

function preferredVersionOf(group: ApiGroup): string | undefined {
  return group.preferredVersion?.version || group.versions?.[0]?.version;
}

function loadGroupResources(
  clusterId: string,
  group: string,
  version: string,
  signal?: AbortSignal
): Promise<ResourceDescriptor[]> {
  const key = `${clusterId}|${group}|${version}`;

  return cached(groupResourceCache, key, async () => {
    const body = await discoveryGet(
      clusterId,
      `/apis/${encodeURIComponent(group)}/${encodeURIComponent(version)}`,
      signal
    );

    return resourcesFromList(body, group, version);
  });
}

type ParsedResourceRef = { name: string; group?: string; version?: string };

// Accepts `pods`, `deploy.apps`, `deployments.apps`, `apps/deployments` and
// `apps/v1/deployments`.
function parseResourceRef(raw: string): ParsedResourceRef | null {
  const value = String(raw ?? '')
    .trim()
    .toLowerCase();

  if (!value) {
    return null;
  }
  if (value.includes('/')) {
    const parts = value.split('/').filter(Boolean);

    if (parts.length === 2) {
      return { group: parts[0], name: parts[1] };
    }
    if (parts.length === 3) {
      return { group: parts[0], version: parts[1], name: parts[2] };
    }

    return null;
  }
  const dot = value.indexOf('.');

  if (dot > 0 && dot < value.length - 1) {
    return { name: value.slice(0, dot), group: value.slice(dot + 1) };
  }

  return { name: value };
}

function matchesResource(resource: ResourceDescriptor, name: string): boolean {
  const candidates = [resource.plural, resource.singularName || '', resource.kind.toLowerCase(), ...resource.shortNames]
    .filter(Boolean)
    .map((candidate) => candidate.toLowerCase());

  return candidates.includes(name);
}

async function resolveExplicit(
  clusterId: string,
  parsed: ParsedResourceRef,
  signal?: AbortSignal
): Promise<ResourceDescriptor | null> {
  const groups = await loadGroupList(clusterId, signal);
  const group = groups.find((g) => g.name.toLowerCase() === parsed.group);

  if (!group) {
    return null;
  }
  const version = parsed.version || preferredVersionOf(group);

  if (!version) {
    return null;
  }
  const resources = await loadGroupResources(clusterId, group.name, version, signal);

  return resources.find((resource) => matchesResource(resource, parsed.name)) || null;
}

// Resolves a resource name through the discovery cache. null means the cluster
// has no such resource; discovery failures throw so the caller can tell a
// missing CRD from an unreachable cluster.
export async function resolveResource(
  clusterId: string,
  resource: string,
  signal?: AbortSignal
): Promise<ResourceDescriptor | null> {
  const id = String(clusterId ?? '').trim();

  if (!id) {
    throw new KubectlError('invalid', 'clusterId is required');
  }
  const parsed = parseResourceRef(resource);

  if (!parsed) {
    return null;
  }
  if (parsed.group) {
    return resolveExplicit(id, parsed, signal);
  }

  const core = await loadCoreResources(id, signal);
  const hit = core.find((resource) => matchesResource(resource, parsed.name));

  if (hit) {
    return hit;
  }

  // A bare name that is not a core resource: search the preferred version of
  // every group, skipping groups whose discovery API is unavailable.
  const groups = await loadGroupList(id, signal);
  const settled = await Promise.allSettled(
    groups.map((group) => {
      const version = preferredVersionOf(group);

      return version ? loadGroupResources(id, group.name, version, signal) : Promise.resolve([]);
    })
  );

  for (const result of settled) {
    if (result.status === 'fulfilled') {
      const found = result.value.find((resource) => matchesResource(resource, parsed.name));

      if (found) {
        return found;
      }
    }
  }

  return null;
}

function clusterApiRoot(clusterId: string, resource: ResourceDescriptor): string {
  const root =
    `/k8s/clusters/${encodeURIComponent(clusterId)}` +
    (resource.group
      ? `/apis/${encodeURIComponent(resource.group)}/${encodeURIComponent(resource.version)}`
      : `/api/${encodeURIComponent(resource.version)}`);

  return root;
}

function resourceListPath(clusterId: string, resource: ResourceDescriptor, namespace?: string): string {
  const root = clusterApiRoot(clusterId, resource);
  const ns = resource.namespaced && namespace ? `/namespaces/${encodeURIComponent(namespace)}` : '';

  return `${root}${ns}/${encodeURIComponent(resource.plural)}`;
}

function normalizeLimit(limit?: number): number {
  const value = typeof limit === 'number' ? limit : DEFAULT_LIMIT;

  if (!Number.isFinite(value)) {
    return DEFAULT_LIMIT;
  }

  return Math.max(1, Math.min(Math.floor(value), MAX_LIMIT));
}

function normalizeTailLines(tailLines?: number): number {
  const value = typeof tailLines === 'number' ? tailLines : DEFAULT_LOG_TAIL_LINES;

  if (!Number.isFinite(value)) {
    return DEFAULT_LOG_TAIL_LINES;
  }

  return Math.max(1, Math.min(Math.floor(value), MAX_LOG_TAIL_LINES));
}

function normalizeSinceSeconds(sinceSeconds?: number): number | undefined {
  if (typeof sinceSeconds !== 'number' || !Number.isFinite(sinceSeconds)) {
    return undefined;
  }
  const value = Math.floor(sinceSeconds);

  return value >= 1 ? value : undefined;
}

function requestUrl(clusterId: string, resource: ResourceDescriptor, args: KubectlGetArgs): string {
  const path = resourceListPath(clusterId, resource, args.namespace);
  const name = args.name ? `/${encodeURIComponent(args.name)}` : '';
  const query = new URLSearchParams();

  if (args.labelSelector) {
    query.set('labelSelector', args.labelSelector);
  }
  if (args.fieldSelector) {
    query.set('fieldSelector', args.fieldSelector);
  }
  query.set('limit', String(normalizeLimit(args.limit)));

  return `${path}${name}?${query.toString()}`;
}

export type KubectlRequestResult = {
  descriptor: ResourceDescriptor;
  /** The list path without query, used as the base of digest refs */
  path: string;
  data: any;
};

// Reads one resource as raw JSON. kubectlGet formats it for a person or model;
// digest generation reads the same JSON to evaluate its rules. Unknown
// resources and denied kinds are KubectlError codes, not empty responses.
export async function requestKubectlResource(
  clusterId: string,
  args: KubectlGetArgs,
  accept = ACCEPT_JSON,
  signal?: AbortSignal
): Promise<KubectlRequestResult> {
  const id = String(clusterId ?? '').trim();

  if (!id) {
    throw new KubectlError('invalid', 'clusterId is required');
  }
  const resource = await resolveResource(id, args.resource, signal);

  if (!resource) {
    throw new KubectlError('unknown_resource', `unknown resource "${args.resource}"`);
  }
  if (DENY.has(resource.plural)) {
    throw new KubectlError('denied', `can't get ${resource.plural}`);
  }
  if (resource.namespaced && args.name && !args.namespace) {
    throw new KubectlError('invalid', `namespace is required to get ${resource.plural}/${args.name}`);
  }

  const path = resourceListPath(id, resource, args.namespace);
  const url = requestUrl(id, resource, args);
  const response = await fetchWithTimeout(
    url,
    { headers: { Accept: accept }, credentials: 'same-origin' },
    REQUEST_TIMEOUT_MS,
    signal
  );

  if (!response.ok) {
    const body = await response.text().catch(() => '');

    throw new KubectlError('http', `${response.status} ${body}`);
  }

  let data: any;

  try {
    data = await response.json();
  } catch (err: any) {
    throw new KubectlError('invalid_json', `unreadable cluster response: ${err?.message || String(err)}`);
  }

  return { descriptor: resource, path, data };
}

// Removes the noisy metadata and masks container env values from the JSON an
// API returns, so YAML output carries only what is useful for diagnosis.
export function stripNoise(value: any): any {
  return clean(value);
}

function cleanMetadata(metadata: any): any {
  const out: Record<string, any> = {};

  for (const [key, raw] of Object.entries(metadata)) {
    if (key === 'managedFields') {
      continue;
    }
    if (key === 'annotations' && raw && typeof raw === 'object') {
      const annotations = clean(raw);

      delete annotations['kubectl.kubernetes.io/last-applied-configuration'];
      if (!Object.keys(annotations).length) {
        continue;
      }
      out[key] = annotations;
      continue;
    }
    out[key] = clean(raw);
  }

  return out;
}

function clean(value: any): any {
  if (Array.isArray(value)) {
    return value.map(clean);
  }
  if (!value || typeof value !== 'object') {
    return value;
  }

  const out: Record<string, any> = {};

  for (const [key, raw] of Object.entries(value)) {
    if (key === 'metadata' && raw && typeof raw === 'object') {
      out[key] = cleanMetadata(raw);
      continue;
    }
    if (key === 'env' && Array.isArray(raw)) {
      out[key] = raw.map((entry) => {
        const cleaned = clean(entry);

        if (cleaned && typeof cleaned === 'object' && Object.prototype.hasOwnProperty.call(cleaned, 'value')) {
          cleaned.value = '***';
        }

        return cleaned;
      });
      continue;
    }
    out[key] = clean(raw);
  }

  return out;
}

const YAML_SCALAR_SAFE = /^[A-Za-z0-9._/@+\- ]+$/;
const YAML_KEY_SAFE = /^[A-Za-z0-9._/@-]+$/;
const YAML_INDICATOR = /^[-?:,[\]{}#&*!|>'"%@`]/;
const YAML_RESERVED =
  /^(?:null|Null|NULL|true|True|TRUE|false|False|FALSE|yes|Yes|YES|no|No|NO|on|On|ON|off|Off|OFF|~)$/;
const YAML_NUMBER = /^[-+]?(?:\d+\.?\d*|\.\d+)(?:[eE][-+]?\d+)?$/;

function yamlString(value: string): string {
  if (!value) {
    return '""';
  }
  if (
    YAML_SCALAR_SAFE.test(value) &&
    !YAML_INDICATOR.test(value) &&
    !YAML_RESERVED.test(value) &&
    !YAML_NUMBER.test(value) &&
    !/^\s|\s$/.test(value) &&
    !/:(\s|$)/.test(value) &&
    !/\s#/.test(value)
  ) {
    return value;
  }

  return JSON.stringify(value);
}

function yamlKey(key: string): string {
  if (YAML_KEY_SAFE.test(key) && !YAML_RESERVED.test(key) && !YAML_NUMBER.test(key)) {
    return key;
  }

  return JSON.stringify(key);
}

function scalarText(value: any): string {
  if (typeof value === 'string') {
    return yamlString(value);
  }
  if (typeof value === 'number') {
    return Number.isFinite(value) ? String(value) : 'null';
  }
  if (typeof value === 'boolean') {
    return value ? 'true' : 'false';
  }

  return 'null';
}

function renderYaml(value: any, indent: number): string[] {
  const pad = ' '.repeat(indent);

  if (value === null || value === undefined) {
    return [`${pad}null`];
  }
  if (Array.isArray(value)) {
    if (!value.length) {
      return [`${pad}[]`];
    }
    const lines: string[] = [];

    for (const item of value) {
      if (item !== null && typeof item === 'object' && !Array.isArray(item)) {
        const child = renderYaml(item, indent + 2);

        if (!child.length || (child.length === 1 && child[0].trim() === '{}')) {
          lines.push(`${pad}- {}`);
        } else {
          lines.push(`${pad}- ${child[0].trimStart()}`, ...child.slice(1));
        }
      } else if (Array.isArray(item)) {
        lines.push(`${pad}-`, ...renderYaml(item, indent + 2));
      } else {
        lines.push(`${pad}- ${scalarText(item)}`);
      }
    }

    return lines;
  }
  if (typeof value === 'object') {
    const keys = Object.keys(value);

    if (!keys.length) {
      return [`${pad}{}`];
    }
    const lines: string[] = [];

    for (const key of keys) {
      const child = value[key];
      const name = yamlKey(key);

      if (child !== null && typeof child === 'object') {
        if (Array.isArray(child) && !child.length) {
          lines.push(`${pad}${name}: []`);
        } else if (!Array.isArray(child) && !Object.keys(child).length) {
          lines.push(`${pad}${name}: {}`);
        } else {
          lines.push(`${pad}${name}:`);
          lines.push(...renderYaml(child, indent + 2));
        }
      } else {
        lines.push(`${pad}${name}: ${scalarText(child)}`);
      }
    }

    return lines;
  }

  return [`${pad}${scalarText(value)}`];
}

// A small deterministic YAML emitter for the JSON shapes kube API returns.
export function toYaml(value: any): string {
  return renderYaml(value, 0).join('\n');
}

function cellText(cell: any): string {
  if (cell === null || cell === undefined) {
    return '';
  }
  if (Array.isArray(cell)) {
    return cell.map(cellText).join(', ');
  }
  if (typeof cell === 'object') {
    return JSON.stringify(cell);
  }

  return String(cell).replace(/[\r\n\t]+/g, ' ');
}

function tableFromItems(items: any[]): string {
  const hasNamespace = items.some((item) => item?.metadata?.namespace);
  const columns = hasNamespace ? ['NAMESPACE', 'NAME'] : ['NAME'];
  const rows = items.map((item) => {
    const cells = [String(item?.metadata?.name ?? '')];

    if (hasNamespace) {
      cells.unshift(String(item?.metadata?.namespace ?? ''));
    }

    return cells;
  });
  const lines = [columns.join('  ')];

  for (const row of rows) {
    lines.push(row.join('  '));
  }
  if (!items.length) {
    lines.push('No resources found.');
  }

  return lines.join('\n');
}

function formatTable(columns: string[], rows: string[][]): string {
  const widths = columns.map((name: string, index: number) =>
    Math.max(name.length, ...rows.map((row: string[]) => (row[index] ?? '').length))
  );
  const formatRow = (cells: string[]) =>
    cells
      .map((cell: string, index: number) => cell.padEnd(widths[index]))
      .join('  ')
      .trimEnd();
  const lines = [formatRow(columns)];

  for (const row of rows) {
    lines.push(formatRow(row));
  }

  return lines.join('\n');
}

// Turns an API Table response into the readable table kubectl-style output.
export function tableToText(value: any): string {
  if (!value || typeof value !== 'object') {
    return String(value ?? '');
  }
  if (Array.isArray(value.columnDefinitions)) {
    const definitions = value.columnDefinitions.filter((column: any) => column && typeof column.name === 'string');
    const zeroPriority = definitions.filter((column: any) => column.priority === undefined || column.priority === 0);
    const columns = zeroPriority.length ? zeroPriority : definitions;
    const rowsRaw = Array.isArray(value.rows) ? value.rows : [];

    if (!columns.length) {
      return Array.isArray(value.items) ? tableFromItems(value.items) : toYaml(value);
    }
    const header = columns.map((column: any) => String(column.name));
    const rows = rowsRaw.map((row: any) => {
      const cells = Array.isArray(row?.cells) ? row.cells : [];

      return columns.map((_: any, index: number) => cellText(cells[index]));
    });
    const text = formatTable(header, rows);

    if (!rows.length) {
      return `${text}\nNo resources found.`;
    }

    return text;
  }
  if (Array.isArray(value.items)) {
    return tableFromItems(value.items);
  }

  return toYaml(value);
}

export function truncate(text: string, limit = MAX_OUTPUT_CHARS): string {
  if (text.length <= limit) {
    return text;
  }
  const omitted = text.length - limit;

  return `${text.slice(0, limit)}\n... [truncated: ${omitted} characters omitted]`;
}

// Logs keep their end: the newest lines are the ones that explain a failure.
export function truncateStart(text: string, limit = MAX_OUTPUT_CHARS): string {
  if (text.length <= limit) {
    return text;
  }
  let start = text.length - limit;
  const lineEnd = text.indexOf('\n', start - 1);

  // Start at a whole line, unless the kept part is one long line
  if (lineEnd >= 0 && lineEnd < text.length - 1) {
    start = lineEnd + 1;
  }

  return `[truncated: ${start} earlier characters omitted] ...\n${text.slice(start)}`;
}

// Says that a list stopped at the limit, so a partial list is not taken for the
// whole one. Empty when the list is complete.
export function partialListNotice(data: any, grepped = false): string {
  const metadata = data?.metadata;

  if (!metadata?.continue) {
    return '';
  }
  // The API server leaves the count out when a selector is used
  const remaining = typeof metadata.remainingItemCount === 'number' ? `${metadata.remainingItemCount} more` : 'more';

  return (
    `\n... [partial list: ${remaining} items exist beyond the limit` +
    `${grepped ? ' and were not searched by grep' : ''}; ` +
    'narrow with namespace, labelSelector or fieldSelector, or raise limit]'
  );
}

function grepLines(text: string, pattern: string): Promise<string> {
  return new Promise((resolve, reject) => {
    const worker = new GrepWorker();
    const finish = (fn: () => void) => {
      clearTimeout(timer);
      worker.terminate();
      fn();
    };
    const timer = setTimeout(() => {
      finish(() => reject(new KubectlError('grep', `grep timed out after ${GREP_TIMEOUT_MS}ms`)));
    }, GREP_TIMEOUT_MS);

    worker.onmessage = (event: MessageEvent) => {
      const data = event.data;

      finish(() => {
        if (data?.error) {
          reject(new KubectlError('grep', `invalid grep pattern: ${data.error}`));
        } else {
          resolve(typeof data?.lines === 'string' ? data.lines : '');
        }
      });
    };
    worker.onerror = (event: ErrorEvent) => {
      finish(() => reject(new KubectlError('grep', event.message || 'grep worker failed')));
    };
    worker.postMessage({ text, pattern });
  });
}

function toolErrorText(err: any): string {
  const message = err instanceof KubectlError ? err.message : err?.message || String(err);

  return `error: ${message}`;
}

// The kubectl_get entry point: it always returns text. Failures are
// returned as `error: ...` so an LLM tool call can read the reason and try
// another selector or resource instead of aborting the answer. Without an
// approver, the contents that need an approval are refused.
export async function kubectlGet(
  clusterId: string,
  args: KubectlGetArgs,
  signal?: AbortSignal,
  approve?: KubectlApprover
): Promise<string> {
  try {
    const accept = args.output === 'yaml' ? ACCEPT_JSON : ACCEPT_TABLE;
    const { descriptor, data } = await requestKubectlResource(clusterId, args, accept, signal);

    let text = args.output === 'yaml' ? toYaml(stripNoise(data)) : tableToText(data);

    // An answer that is not a Table is formatted with its contents as well
    if (NEEDS_APPROVAL.has(descriptor.plural) && (args.output === 'yaml' || !data?.columnDefinitions?.length)) {
      // One object at a time, so the user can allow one and decline another
      if (!args.name || !args.namespace) {
        throw new KubectlError(
          'invalid',
          `${descriptor.plural} can only be read as yaml one at a time: list them as a table, then pass namespace and name`
        );
      }
      const { namespace, name } = args;

      // Before grep: the approval covers the whole object, whatever part is read
      if (!approve || !(await approve({ clusterId, kind: descriptor.kind, namespace, name, text }))) {
        throw new KubectlError(
          'declined',
          `the user declined to share ${descriptor.kind} ${namespace}/${name}; do not request it again`
        );
      }
    }

    if (args.grep) {
      text = await grepLines(text, args.grep);
    }

    // After grep and truncate, which would drop it
    return truncate(text) + partialListNotice(data, !!args.grep);
  } catch (err: any) {
    return toolErrorText(err);
  }
}

// kubectl_logs reads the log stream of one pod through the cluster proxy.
// tailLines defaults to 200 and is capped at 500 so a call cannot pull an
// unbounded log, and failures keep the `error: ...` shape of kubectl_get.
export async function kubectlLogs(clusterId: string, args: KubectlLogsArgs, signal?: AbortSignal): Promise<string> {
  try {
    const id = String(clusterId ?? '').trim();

    if (!id) {
      throw new KubectlError('invalid', 'clusterId is required');
    }
    const namespace = String(args.namespace ?? '').trim();

    if (!namespace) {
      throw new KubectlError('invalid', 'namespace is required');
    }
    const pod = String(args.pod ?? '').trim();

    if (!pod) {
      throw new KubectlError('invalid', 'pod is required');
    }
    const container = typeof args.container === 'string' ? args.container.trim() : '';
    const query = new URLSearchParams();

    query.set('tailLines', String(normalizeTailLines(args.tailLines)));
    if (container) {
      query.set('container', container);
    }
    const sinceSeconds = normalizeSinceSeconds(args.sinceSeconds);

    if (sinceSeconds !== undefined) {
      query.set('sinceSeconds', String(sinceSeconds));
    }
    if (args.previous) {
      query.set('previous', 'true');
    }
    const url =
      `/k8s/clusters/${encodeURIComponent(id)}/api/v1/namespaces/${encodeURIComponent(namespace)}` +
      `/pods/${encodeURIComponent(pod)}/log?${query.toString()}`;
    const response = await fetchWithTimeout(
      url,
      { headers: { Accept: ACCEPT_LOG }, credentials: 'same-origin' },
      REQUEST_TIMEOUT_MS,
      signal
    );

    if (!response.ok) {
      const body = await response.text().catch(() => '');

      throw new KubectlError('http', `${response.status} ${body}`);
    }
    let text: string;

    try {
      text = await response.text();
    } catch (err: any) {
      throw new KubectlError('request', err?.message || String(err));
    }
    if (args.grep) {
      text = await grepLines(text, args.grep);
    }

    return truncateStart(text);
  } catch (err: any) {
    return toolErrorText(err);
  }
}

function resourceRef(resource: ResourceDescriptor): string {
  return resource.group ? `${resource.group}/${resource.version}/${resource.plural}` : resource.plural;
}

// Loads core resources and the preferred version of every API group. A group
// whose discovery API fails is skipped, the same way resolveResource does.
async function loadPreferredResources(clusterId: string, signal?: AbortSignal): Promise<ResourceDescriptor[]> {
  const [core, groups] = await Promise.all([loadCoreResources(clusterId, signal), loadGroupList(clusterId, signal)]);
  const settled = await Promise.allSettled(
    groups.map((group) => {
      const version = preferredVersionOf(group);

      return version ? loadGroupResources(clusterId, group.name, version, signal) : Promise.resolve([]);
    })
  );

  if (signal?.aborted) {
    throw new KubectlError('request', 'request was cancelled');
  }
  const resources = core.slice();

  for (const result of settled) {
    if (result.status === 'fulfilled') {
      resources.push(...result.value);
    }
  }

  return resources;
}

function apiResourceTable(resources: ResourceDescriptor[]): string {
  const entries = resources.map((resource) => ({ resource, ref: resourceRef(resource) }));

  entries.sort((a, b) => {
    const pluralA = a.resource.plural.toLowerCase();
    const pluralB = b.resource.plural.toLowerCase();

    if (pluralA !== pluralB) {
      return pluralA < pluralB ? -1 : 1;
    }

    return a.ref < b.ref ? -1 : a.ref > b.ref ? 1 : 0;
  });
  const columns = ['RESOURCE', 'SHORTNAMES', 'NAMESPACED', 'KIND'];
  const rows = entries.map(({ resource, ref }) => [
    ref,
    resource.shortNames.join(', '),
    resource.namespaced ? 'true' : 'false',
    resource.kind || ''
  ]);

  return formatTable(columns, rows);
}

// kubectl_api_resources lists the cluster's API resources (core resources and
// CRDs) so the model can find a resource name to pass to kubectl_get. The
// RESOURCE column is a reference kubectl_get accepts directly.
export async function kubectlApiResources(
  clusterId: string,
  args: KubectlApiResourcesArgs,
  signal?: AbortSignal
): Promise<string> {
  try {
    const id = String(clusterId ?? '').trim();

    if (!id) {
      throw new KubectlError('invalid', 'clusterId is required');
    }
    const resources = await loadPreferredResources(id, signal);
    let text = apiResourceTable(resources);

    if (args.grep) {
      text = await grepLines(text, args.grep);
    }

    return truncate(text);
  } catch (err: any) {
    return toolErrorText(err);
  }
}

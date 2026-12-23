// The Health & Compliance Engine settings, kept in a ConfigMap next to the operator so
// they are shared by every user and survive the browser (and so a schedule run by the
// operator can read them later).

const NAMESPACE = 'sr-operator-system';
const NAME = 'sr-health-engine-settings';
// Written by the operator only: what it does with the settings
const STATUS_NAME = 'sr-health-engine-status';
// Chart-owned deployment fact: the effective default Ollama endpoint. Charts
// that predate the downstream Ollama support do not have it.
const OLLAMA_CONFIG_NAME = 'sr-chat-ollama-config';
const CONFIGMAPS_URL = `/k8s/clusters/local/api/v1/namespaces/${NAMESPACE}/configmaps`;

// The values of the schedule key that the operator knows. Nothing written means Manual Only.
export const SCHEDULE_DAILY = 'daily';
export const SCHEDULE_WEEKLY = 'weekly';
export const SCHEDULE_MANUAL = 'manual';
export const SCHEDULES = [SCHEDULE_DAILY, SCHEDULE_WEEKLY, SCHEDULE_MANUAL];

// The time (HH:MM, UTC) of the daily and weekly runs, and the day of the weekly runs.
// Nothing written means 02:00 UTC on Sundays, as before they could be chosen.
export const DEFAULT_SCHEDULE_TIME = '02:00';
export const DEFAULT_SCHEDULE_DAY = 'sunday';
// The times offered: every 10 minutes. The operator follows any HH:MM; these are
// what the selector offers.
export const SCHEDULE_TIMES = Array.from(
  { length: 144 },
  (_, i) => `${String(Math.floor(i / 6)).padStart(2, '0')}:${String((i % 6) * 10).padStart(2, '0')}`
);
export const SCHEDULE_DAYS = ['sunday', 'monday', 'tuesday', 'wednesday', 'thursday', 'friday', 'saturday'];

// The namespace sonobuoy runs in when nothing else is set.
export const DEFAULT_SONOBUOY_NAMESPACE = 'sonobuoy';

// The chat's two settings (§6.8 of the chat API design): an unset key means
// the Ollama the operator's chart deploys and the model of its image. The
// Extension calls Ollama from the browser through the Rancher service proxy;
// the chart's sr-chat-ollama-config ConfigMap carries the default endpoint in
// use (the downstream proxy path when Ollama is deployed downstream, or the
// local proxy path in the fallback mode). DEFAULT_AI_OLLAMA_URL is the fallback
// for charts that predate the ConfigMap; the chat UI compares a configured
// endpoint against the resolved default to tell the user a non-default endpoint
// is in use (§5.1, §7).
export const DEFAULT_AI_OLLAMA_CLUSTER_ID = 'local';
export const DEFAULT_AI_OLLAMA_NAMESPACE = 'sr-operator-system';
export const DEFAULT_AI_OLLAMA_SERVICE = 'sr-chat-ollama';
export const DEFAULT_AI_OLLAMA_PORT = 11434;
export const DEFAULT_AI_MODEL = 'gemma-4-e4b-it';

// The Rancher service-proxy endpoint of a Service is built from these parts:
// /k8s/clusters/<clusterId>/api/v1/namespaces/<namespace>/services/http:<service>:<port>/proxy
export type OllamaProxyEndpointParts = {
  clusterId: string;
  namespace: string;
  service: string;
  port: number;
};

export const DEFAULT_OLLAMA_PROXY_ENDPOINT_PARTS: OllamaProxyEndpointParts = {
  clusterId: DEFAULT_AI_OLLAMA_CLUSTER_ID,
  namespace: DEFAULT_AI_OLLAMA_NAMESPACE,
  service: DEFAULT_AI_OLLAMA_SERVICE,
  port: DEFAULT_AI_OLLAMA_PORT
};

// The proxy path of a Service as the Extension sends it, without /v1/ appended.
export function buildOllamaProxyEndpoint(parts: OllamaProxyEndpointParts): string {
  const clusterId = encodeURIComponent(String(parts.clusterId ?? '').trim());
  const namespace = encodeURIComponent(String(parts.namespace ?? '').trim());
  const service = encodeURIComponent(String(parts.service ?? '').trim());

  return `/k8s/clusters/${clusterId}/api/v1/namespaces/${namespace}/services/http:${service}:${parts.port}/proxy`;
}

const OLLAMA_PROXY_ENDPOINT_PATTERN =
  /^\/k8s\/clusters\/([^/]+)\/api\/v1\/namespaces\/([^/]+)\/services\/http:([^/:]+):(\d+)\/proxy$/;

// Parses a Rancher service-proxy endpoint back into the fields the chat settings
// panel edits; null when the endpoint is not that path (for example an external
// URL configured before the fields existed).
export function parseOllamaProxyEndpoint(value?: string): OllamaProxyEndpointParts | null {
  const endpoint = String(value ?? '')
    .trim()
    .replace(/\/+$/, '');
  const match = OLLAMA_PROXY_ENDPOINT_PATTERN.exec(endpoint);

  if (!match) {
    return null;
  }

  const port = Number(match[4]);
  if (!Number.isInteger(port) || port < 1 || port > 65535) {
    return null;
  }

  return { clusterId: match[1], namespace: match[2], service: match[3], port };
}

const DNS_1123_LABEL = /^[a-z0-9]([-a-z0-9]*[a-z0-9])?$/;
const DNS_1035_LABEL = /^[a-z]([-a-z0-9]*[a-z0-9])?$/;

// Whether the four fields make a Service proxy path a general user can use: a
// cluster, a namespace DNS label, a Service DNS label and a port 1-65535.
export function isValidOllamaProxyEndpointParts(parts: OllamaProxyEndpointParts): boolean {
  const clusterId = String(parts.clusterId ?? '').trim();
  const namespace = String(parts.namespace ?? '').trim();
  const service = String(parts.service ?? '').trim();
  const port = Number(parts.port);

  return (
    !!clusterId &&
    !clusterId.includes('/') &&
    !clusterId.includes(':') &&
    namespace.length <= 63 &&
    DNS_1123_LABEL.test(namespace) &&
    service.length <= 63 &&
    DNS_1035_LABEL.test(service) &&
    Number.isInteger(port) &&
    port >= 1 &&
    port <= 65535
  );
}

export const DEFAULT_AI_OLLAMA_URL = buildOllamaProxyEndpoint(DEFAULT_OLLAMA_PROXY_ENDPOINT_PARTS);

// The Vertex AI relay of the chat backend. It takes the same requests as Ollama
// and adds the Google credentials in the cluster. Which provider answers follows
// from the endpoint alone, so there is no second setting to disagree with it.
export const VERTEX_AI_ENDPOINT = buildOllamaProxyEndpoint({
  clusterId: 'local',
  namespace: NAMESPACE,
  service: 'sr-chat-backend',
  port: 80
});

export const PROVIDER_OLLAMA = 'ollama';
export const PROVIDER_VERTEX_AI = 'vertexAI';

// Whether questions sent to this endpoint leave for Google.
export function isVertexAIEndpoint(value?: string): boolean {
  return normalizeOllamaEndpoint(value) === VERTEX_AI_ENDPOINT;
}

// Trim an endpoint setting and drop trailing slashes so path joins do not
// double up; an unset value is the default endpoint.
export function normalizeOllamaEndpoint(value?: string): string {
  const endpoint = String(value ?? '').trim() || DEFAULT_AI_OLLAMA_URL;

  return endpoint.replace(/\/+$/, '');
}

// A corev1.Toleration, as the Tolerations component builds them.
export type Toleration = {
  key?: string;
  operator?: string;
  value?: string;
  effect?: string;
  tolerationSeconds?: number;
};

export type HealthSettings = {
  /** The clusters to collect from; empty means every cluster */
  collectClusters: string[];
  /**
   * When the operator runs the health check: one of SCHEDULES, or a value written by
   * someone else that the operator does not know, kept as it is so it can be shown
   */
  schedule: string;
  /** HH:MM in UTC; the operator also accepts other minutes than the ones offered */
  scheduleTime: string;
  /** One of SCHEDULE_DAYS, for the weekly schedule */
  scheduleDay: string;
  /** The proxies the collectors reach Rancher and the registries through; empty means none */
  httpProxy: string;
  httpsProxy: string;
  noProxy: string;
  /** The namespace sonobuoy runs in */
  sonobuoyNamespace: string;
  /** Tolerations of the collector and analyzer pods; empty means none */
  tolerations: Toleration[];
  /** Let sonobuoy run privileged, to collect from SELinux enabled nodes */
  enablePrivileged: boolean;
  /** Obfuscate customer data in the collected bundle */
  enableDataObfuscation: boolean;
  /** The OpenAI-compatible endpoint the browser sends questions and digests to; empty resolves to the chart's default endpoint */
  aiOllamaUrl: string;
  /** The model the chat asks; the default when unset */
  aiModel: string;
};

export const DEFAULT_HEALTH_SETTINGS: HealthSettings = {
  collectClusters: [],
  schedule: SCHEDULE_MANUAL,
  scheduleTime: DEFAULT_SCHEDULE_TIME,
  scheduleDay: DEFAULT_SCHEDULE_DAY,
  httpProxy: '',
  httpsProxy: '',
  noProxy: '',
  sonobuoyNamespace: DEFAULT_SONOBUOY_NAMESPACE,
  tolerations: [],
  enablePrivileged: false,
  enableDataObfuscation: false,
  aiOllamaUrl: '',
  aiModel: DEFAULT_AI_MODEL
};

// What the operator reports in the status ConfigMap; every value is a string, empty when unset
export type HealthStatus = {
  /** The schedule the operator follows; the value as written when it does not know it */
  schedule: string;
  /** The time and day it follows; empty when the schedule does not use them, as written when wrong */
  scheduleTime: string;
  scheduleDay: string;
  /** Why the operator does not follow the schedule */
  scheduleError: string;
  /** RFC 3339; empty for Manual Only or with a scheduleError */
  nextScheduledRun: string;
  lastScheduledRun: string;
  lastScheduledRunBundle: string;
  /** Why the last scheduled run was skipped */
  lastScheduledRunMessage: string;
  /** 'ok' or 'failed': whether the clusters can upload their results through the Rancher URL */
  routeCheck: string;
  routeCheckTime: string;
  routeCheckMessage: string;
};

const STATUS_KEYS: (keyof HealthStatus)[] = [
  'schedule',
  'scheduleTime',
  'scheduleDay',
  'scheduleError',
  'nextScheduledRun',
  'lastScheduledRun',
  'lastScheduledRunBundle',
  'lastScheduledRunMessage',
  'routeCheck',
  'routeCheckTime',
  'routeCheckMessage'
];

function isNotFound(err: any): boolean {
  return err?._status === 404 || err?.status === 404 || err?.response?.status === 404;
}

function parseClusters(value: unknown): string[] {
  try {
    const parsed = JSON.parse(String(value ?? '[]'));

    return Array.isArray(parsed) ? parsed.filter((c) => typeof c === 'string') : [];
  } catch {
    return [];
  }
}

// The operator trims the values, and reads nothing as the default
function parseValue(value: unknown, defaultValue: string): string {
  return String(value ?? '').trim() || defaultValue;
}

// "true" / "false"; anything else (a hand-written value, garbage) is the default
function parseBool(value: unknown, defaultValue: boolean): boolean {
  const v = String(value ?? '')
    .trim()
    .toLowerCase();

  if (!v) {
    return defaultValue;
  }

  return v === 'true' || v === '1';
}

// The corev1.Toleration[] of the tolerations key; a JSON that is not an array
// (or absent) means no tolerations, as in the operator
function parseTolerations(value: unknown): Toleration[] {
  try {
    const parsed = JSON.parse(String(value ?? '[]'));

    return Array.isArray(parsed) ? parsed : [];
  } catch {
    return [];
  }
}

// What the operator reports in the status when it follows `settings`: the time and day
// only when the schedule uses them
export function expectedScheduleStatus(settings: HealthSettings) {
  const timed = settings.schedule === SCHEDULE_DAILY || settings.schedule === SCHEDULE_WEEKLY;

  return {
    schedule: settings.schedule,
    scheduleTime: timed ? settings.scheduleTime : '',
    scheduleDay: settings.schedule === SCHEDULE_WEEKLY ? settings.scheduleDay : ''
  };
}

async function readConfigMap(dispatch: any, name = NAME): Promise<any | null> {
  try {
    return await dispatch(
      'management/request',
      { url: `${CONFIGMAPS_URL}/${name}`, redirectUnauthorized: false },
      { root: true }
    );
  } catch (err) {
    if (isNotFound(err)) {
      return null;
    }
    throw err;
  }
}

// Reads the endpoint fields from the chart ConfigMap, falling back to parsing
// the endpoint string of charts that predate the structured keys.
function partsFromChartConfigMap(cm: any): OllamaProxyEndpointParts | null {
  const data = cm?.data;

  if (!data) {
    return null;
  }

  const clusterId = String(data.clusterId ?? '').trim();
  const namespace = String(data.namespace ?? '').trim();
  const service = String(data.service ?? '').trim();
  const portText = String(data.port ?? '').trim();
  const port = Number(portText);

  if (clusterId && namespace && service && portText && Number.isInteger(port) && port >= 1 && port <= 65535) {
    return { clusterId, namespace, service, port };
  }

  return parseOllamaProxyEndpoint(data.endpoint);
}

// The default Ollama endpoint parts the chart deploys: the downstream cluster's
// proxy parts when ollama.targetClusterId is set, or the local proxy parts in
// the fallback mode. A chart older than sr-chat-ollama-config (its endpoint
// string is parsed), or a read the user cannot make, falls back to the static
// local parts.
export async function loadOllamaEndpointDefaults(dispatch: any): Promise<OllamaProxyEndpointParts> {
  try {
    const cm = await readConfigMap(dispatch, OLLAMA_CONFIG_NAME);

    return partsFromChartConfigMap(cm) || { ...DEFAULT_OLLAMA_PROXY_ENDPOINT_PARTS };
  } catch (err) {
    console.error('Failed to read the Ollama endpoint defaults:', err);

    return { ...DEFAULT_OLLAMA_PROXY_ENDPOINT_PARTS };
  }
}

// The defaults when nothing has been saved yet; endpointDefault is the chart's
// default endpoint in use.
export async function loadHealthSettings(
  dispatch: any,
  endpointDefault = DEFAULT_AI_OLLAMA_URL
): Promise<HealthSettings> {
  const cm = await readConfigMap(dispatch);

  if (!cm) {
    return { ...DEFAULT_HEALTH_SETTINGS, aiOllamaUrl: endpointDefault };
  }

  return {
    collectClusters: parseClusters(cm.data?.collectClusters),
    schedule: parseValue(cm.data?.schedule, SCHEDULE_MANUAL),
    scheduleTime: parseValue(cm.data?.scheduleTime, DEFAULT_SCHEDULE_TIME),
    scheduleDay: parseValue(cm.data?.scheduleDay, DEFAULT_SCHEDULE_DAY),
    httpProxy: parseValue(cm.data?.httpProxy, ''),
    httpsProxy: parseValue(cm.data?.httpsProxy, ''),
    noProxy: parseValue(cm.data?.noProxy, ''),
    sonobuoyNamespace: parseValue(cm.data?.sonobuoyNamespace, DEFAULT_SONOBUOY_NAMESPACE),
    tolerations: parseTolerations(cm.data?.tolerations),
    enablePrivileged: parseBool(cm.data?.enablePrivileged, false),
    enableDataObfuscation: parseBool(cm.data?.enableDataObfuscation, false),
    aiOllamaUrl: parseValue(cm.data?.aiOllamaUrl, endpointDefault),
    aiModel: parseValue(cm.data?.aiModel, DEFAULT_AI_MODEL)
  };
}

// null when the operator has not written it yet (it has not started, or is a version
// without the scheduler)
export async function loadHealthStatus(dispatch: any): Promise<HealthStatus | null> {
  const cm = await readConfigMap(dispatch, STATUS_NAME);

  if (!cm) {
    return null;
  }

  return Object.fromEntries(STATUS_KEYS.map((k) => [k, String(cm.data?.[k] ?? '')])) as HealthStatus;
}

// Writes only the keys given in `settings` with a JSON merge patch, so the other keys of
// the ConfigMap (such as those written by kubectl or a later version) are kept, and two
// saves of different keys don't conflict.
export async function saveHealthSettings(dispatch: any, settings: Partial<HealthSettings>): Promise<void> {
  const data: Record<string, string> = {};

  if (settings.collectClusters) {
    data.collectClusters = JSON.stringify(settings.collectClusters);
  }
  for (const key of ['schedule', 'scheduleTime', 'scheduleDay'] as const) {
    if (settings[key] !== undefined) {
      data[key] = settings[key] as string;
    }
  }
  for (const key of ['httpProxy', 'httpsProxy', 'noProxy', 'sonobuoyNamespace', 'aiOllamaUrl', 'aiModel'] as const) {
    if (settings[key] !== undefined) {
      data[key] = settings[key] as string;
    }
  }
  if (settings.tolerations) {
    data.tolerations = JSON.stringify(settings.tolerations);
  }
  for (const key of ['enablePrivileged', 'enableDataObfuscation'] as const) {
    if (settings[key] !== undefined) {
      data[key] = String(settings[key]);
    }
  }
  if (!Object.keys(data).length) {
    return;
  }

  const cm = await readConfigMap(dispatch);

  if (cm) {
    await dispatch(
      'management/request',
      {
        url: `${CONFIGMAPS_URL}/${NAME}`,
        method: 'patch',
        headers: { 'content-type': 'application/merge-patch+json' },
        data: { data }
      },
      { root: true }
    );
  } else {
    await dispatch(
      'management/request',
      {
        url: CONFIGMAPS_URL,
        method: 'post',
        data: { apiVersion: 'v1', kind: 'ConfigMap', metadata: { name: NAME, namespace: NAMESPACE }, data }
      },
      { root: true }
    );
  }
}

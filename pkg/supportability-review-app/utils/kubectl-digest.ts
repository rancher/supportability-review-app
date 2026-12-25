// Builds the Liz digest from live cluster data read through kubectl_get's
// transport (utils/kubectl.ts), without the Health & Compliance Engine and its
// bundle store. The digest keeps the error vocabulary and selection contract the
// prompt already expects; the rules below evaluate one resource list each, the
// same one-resource-one-predicate shape the bundle detector uses.
//
// Fetch failures become FetchFailed digest errors instead of silence: a cluster
// the user cannot read must not be mistaken for a healthy one.

import { ChatDigest, ChatDigestCluster, ChatDigestError, ChatDigestRancher, SupportState } from './chat';
import { ArgComparison, checkControlPlaneArgs, CONTROL_PLANE_SELECTOR } from './control-plane-args';
import type { HelperData, OsMatrix } from './helper-data';
import {
  EOL_CRITICAL_DAYS,
  EOL_WARNING_DAYS,
  harvesterLifecycle,
  kubernetesLifecycle,
  LifecycleDates,
  providerFor,
  rancherLifecycle
} from './k8s-lifecycle';
import { kubernetesSupport, rancherPatchVersion } from './k8s-support';
import { checkNodeOs, OS_PROVIDER_LABELS } from './os-support';
import { ACCEPT_JSON, KubectlError, KubectlGetArgs, requestKubectlResource } from './kubectl';

export type KubectlDigestClusterInput = {
  id: string;
  /** Display name shown to the user; tools still receive the id */
  name?: string;
  /** Fallback Kubernetes version from the management cluster when nodes cannot be read */
  k8sVersion?: string;
  /** The provider of the management cluster, which tells hosted clusters and Harvester apart, i.e. `eks` */
  provider?: string;
};

/** The helper data the lifecycle and support rules judge by */
export const DIGEST_HELPER_DATA = [
  'eom-eol',
  'rancher2k8s',
  'rke2-rancher-os-matrix',
  'k3s-rancher-os-matrix'
] as const;

// What the lifecycle and support rules need besides the clusters
export type DigestReferenceInput = {
  /** What the operator serves; data that could not be read is left out */
  data: Partial<HelperData>;
  /** Why data is left out of `data`, by its name */
  errors?: Record<string, string>;
  /** The running Rancher version, i.e. `v2.13.1` */
  rancherVersion?: string;
};

export const KUBECTL_DETECTOR_VERSION = 'kubectl-1';

// Errors cite E1..En; the live digest has no run behind it.
const LIVE_RUN_ID = 'live';

export const HARVESTER_PROVIDER = 'harvester';

const ERROR_CAP = 500;
const SAMPLE_CAP = 3;
const REF_CAP = 32;
const FIELD_MAX = 240;
const SAMPLE_LINE_MAX = 200;
const DIGEST_TARGET_BYTES = 512 << 10;
const DIGEST_MAX_BYTES = 1 << 20;
const CERT_SOON_MS = 30 * 24 * 60 * 60 * 1000;
const LIST_LIMIT = 500;
const DIGEST_CLUSTER_CONCURRENCY = 3;

const CERT_EVENT_REASON = 'CertificateExpirationWarning';
const CERT_EVENT_FIELD_SELECTOR = `reason=${CERT_EVENT_REASON}`;
const ISO_TIMESTAMP = /\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}(?:\.\d+)?(?:Z|[+-]\d{2}:\d{2})/g;
const CERT_FILE = /([^\s:]+\/[^\s:]+):\s*certificate/;

type Severity = 'critical' | 'error' | 'warning';

const SEVERITY_RANK: Record<Severity, number> = { critical: 0, error: 1, warning: 2 };

// Every pattern emitted by the live digest maps to its component word.
const COMPONENTS: Record<string, string> = {
  NodeNotReady: 'k8s-node',
  NodeDiskPressure: 'k8s-node',
  NodeMemoryPressure: 'k8s-node',
  NodePIDPressure: 'k8s-node',
  NodeUnschedulable: 'k8s-node',
  DeploymentUnavailable: 'k8s-workload',
  DaemonSetUnavailable: 'k8s-workload',
  PodCrashLoopBackOff: 'k8s-workload',
  PodImagePullError: 'k8s-workload',
  PodCreateContainerError: 'k8s-workload',
  PodPending: 'k8s-workload',
  PodFailed: 'k8s-workload',
  PvcNotBound: 'k8s-storage',
  LonghornVolumeDegraded: 'longhorn',
  ClusterAgentNotReady: 'rancher',
  RancherNodeNotReady: 'rancher',
  FleetBundleNotApplied: 'rancher',
  RancherBackupFailed: 'rancher',
  CertExpired: 'cert',
  CertExpiringSoon: 'cert',
  KubernetesEol: 'lifecycle',
  KubernetesEolSoon: 'lifecycle',
  KubernetesEom: 'lifecycle',
  HarvesterEol: 'lifecycle',
  HarvesterEolSoon: 'lifecycle',
  HarvesterEom: 'lifecycle',
  RancherEol: 'lifecycle',
  RancherEolSoon: 'lifecycle',
  RancherEom: 'lifecycle',
  KubernetesUnsupported: 'support-matrix',
  NodeOsUnsupported: 'support-matrix',
  ApiServerAnonymousAuth: 'control-plane',
  ClusterCidrMismatch: 'control-plane',
  ServiceCidrMismatch: 'control-plane',
  FetchFailed: 'detector',
  MoreErrors: 'detector'
};

type Observation = {
  cluster: string;
  component: string;
  namespace: string;
  node: string;
  severity: Severity;
  pattern: string;
  firstSeen: string;
  lastSeen: string;
  sample: string;
  ref: string;
};

type RuleContext = {
  clusterId: string;
  generatedAt: string;
  observations: Observation[];
};

// Same rules the bundle detector applies before the digest is written: strip
// control characters, cut every field, and keep bare IPs out of samples.
function sanitize(value: string): string {
  let out = '';

  for (const ch of String(value ?? '')) {
    const code = ch.charCodeAt(0);

    out += code < 0x20 || code === 0x7f ? ' ' : ch;
  }

  return out;
}

function cut(value: string, max = FIELD_MAX): string {
  const text = sanitize(value);

  return text.length <= max ? text : text.slice(0, max);
}

const IPV4 = /\d{1,3}\.\d{1,3}\.\d{1,3}\.\d{1,3}/g;
const IPV6 = /[0-9a-f]{1,4}(:[0-9a-f]{0,4}){4,}/gi;

function maskIPs(value: string): string {
  return String(value ?? '')
    .replace(IPV6, 'x:x:x:x:x:x:x:x')
    .replace(IPV4, 'x.x.x.x');
}

function parseTimeMs(value?: string): number | null {
  const ms = Date.parse(String(value ?? ''));

  return Number.isNaN(ms) ? null : ms;
}

function isoOr(value: string | undefined, fallback: string): string {
  const ms = parseTimeMs(value);

  return ms === null ? fallback : new Date(ms).toISOString();
}

function str(value: any): string {
  return String(value ?? '');
}

function num(value: any): number {
  return typeof value === 'number' && Number.isFinite(value) ? value : 0;
}

function compareText(a: string, b: string): number {
  return a < b ? -1 : a > b ? 1 : 0;
}

function condOf(conds: any, type: string): any | null {
  if (!Array.isArray(conds)) {
    return null;
  }

  return conds.find((cond) => cond?.type === type) || null;
}

function condLine(cond: any): string {
  const type = str(cond?.type);
  const status = str(cond?.status);
  let line = `${type}=${status}`;

  if (cond?.reason) {
    line += ` reason=${str(cond.reason)}`;
  }
  if (cond?.message) {
    line += ` message=${cut(str(cond.message), 120)}`;
  }

  return line;
}

function apiRef(path: string, pointer: string): string {
  return pointer ? `${path}#${pointer}` : path;
}

function addObservation(
  observations: Observation[],
  clusterId: string,
  generatedAt: string,
  pattern: string,
  severity: Severity,
  namespace: string | undefined,
  node: string | undefined,
  sample: string,
  ref: string,
  firstSeen?: string,
  lastSeen?: string
): void {
  observations.push({
    cluster: clusterId,
    component: COMPONENTS[pattern] || 'detector',
    namespace: str(namespace),
    node: str(node),
    severity,
    pattern,
    firstSeen: isoOr(firstSeen, generatedAt),
    lastSeen: isoOr(lastSeen, generatedAt),
    sample: cut(maskIPs(sample), SAMPLE_LINE_MAX),
    ref: ref ? cut(ref) : ''
  });
}

// --- Resource rules -------------------------------------------------------

function applyNodes(ctx: RuleContext, items: any[], path: string): { k8sVersion?: string; nodeCount: number } {
  let version: string | undefined;

  items.forEach((item, i) => {
    const status = item?.status;
    const name = str(item?.metadata?.name);

    if (!version && status?.nodeInfo?.kubeletVersion) {
      version = str(status.nodeInfo.kubeletVersion);
    }
    if (item?.spec?.unschedulable) {
      addObservation(
        ctx.observations,
        ctx.clusterId,
        ctx.generatedAt,
        'NodeUnschedulable',
        'warning',
        undefined,
        name,
        `${name} spec.unschedulable=true`,
        apiRef(path, `/items/${i}/spec/unschedulable`),
        ctx.generatedAt,
        ctx.generatedAt
      );
    }
    if (!status) {
      return;
    }
    const conditions = Array.isArray(status.conditions) ? status.conditions : [];

    conditions.forEach((cond: any, j: number) => {
      const type = str(cond?.type);
      const condStatus = str(cond?.status);
      let pattern = '';
      let severity: Severity = 'warning';

      switch (type) {
        case 'Ready':
          if (condStatus === 'False') {
            pattern = 'NodeNotReady';
            severity = 'critical';
          }
          break;
        case 'DiskPressure':
          if (condStatus === 'True') {
            pattern = 'NodeDiskPressure';
            severity = 'error';
          }
          break;
        case 'MemoryPressure':
          if (condStatus === 'True') {
            pattern = 'NodeMemoryPressure';
            severity = 'error';
          }
          break;
        case 'PIDPressure':
          if (condStatus === 'True') {
            pattern = 'NodePIDPressure';
            severity = 'error';
          }
          break;
        default:
          break;
      }
      if (!pattern) {
        return;
      }
      addObservation(
        ctx.observations,
        ctx.clusterId,
        ctx.generatedAt,
        pattern,
        severity,
        undefined,
        name,
        condLine(cond),
        apiRef(path, `/items/${i}/status/conditions/${j}`),
        cond?.lastTransitionTime,
        cond?.lastHeartbeatTime
      );
    });
  });

  return { k8sVersion: version, nodeCount: items.length };
}

function applyDeployments(ctx: RuleContext, items: any[], path: string): void {
  items.forEach((item, i) => {
    const spec = item?.spec;
    const status = item?.status;

    if (!spec || !status) {
      return;
    }
    const want = typeof spec.replicas === 'number' ? spec.replicas : 1;
    const available = num(status.availableReplicas);

    if (available >= want) {
      return;
    }
    const namespace = str(item?.metadata?.namespace);
    const name = str(item?.metadata?.name);
    const cond = condOf(status.conditions, 'Available') || condOf(status.conditions, 'Progressing');
    const firstSeen = cond ? isoOr(cond.lastTransitionTime || cond.lastUpdateTime, ctx.generatedAt) : ctx.generatedAt;
    const lastSeen = cond
      ? isoOr(cond.lastUpdateTime || cond.lastTransitionTime || cond.lastHeartbeatTime, ctx.generatedAt)
      : ctx.generatedAt;

    addObservation(
      ctx.observations,
      ctx.clusterId,
      ctx.generatedAt,
      'DeploymentUnavailable',
      'error',
      namespace,
      undefined,
      `${namespace}/${name} available=${available} want=${want}`,
      apiRef(path, `/items/${i}/status/availableReplicas`),
      firstSeen,
      lastSeen
    );
  });
}

function applyDaemonSets(ctx: RuleContext, items: any[], path: string): void {
  items.forEach((item, i) => {
    const status = item?.status;

    if (!status) {
      return;
    }
    const ready = num(status.numberReady);
    const want = num(status.desiredNumberScheduled);

    if (ready >= want) {
      return;
    }
    const namespace = str(item?.metadata?.namespace);
    const name = str(item?.metadata?.name);

    addObservation(
      ctx.observations,
      ctx.clusterId,
      ctx.generatedAt,
      'DaemonSetUnavailable',
      'error',
      namespace,
      undefined,
      `${namespace}/${name} ready=${ready} want=${want}`,
      apiRef(path, `/items/${i}/status/numberReady`),
      ctx.generatedAt,
      ctx.generatedAt
    );
  });
}

function applyPods(ctx: RuleContext, items: any[], path: string): void {
  items.forEach((item, i) => {
    const status = item?.status;

    if (!status) {
      return;
    }
    const namespace = str(item?.metadata?.namespace);
    const name = str(item?.metadata?.name);
    const nodeName = str(item?.spec?.nodeName);
    const phase = str(status.phase);
    const firstSeen = isoOr(status.startTime, ctx.generatedAt);
    const lastSeen = ctx.generatedAt;

    if (phase === 'Pending') {
      addObservation(
        ctx.observations,
        ctx.clusterId,
        ctx.generatedAt,
        'PodPending',
        'warning',
        namespace,
        nodeName,
        `${namespace}/${name} phase=Pending`,
        apiRef(path, `/items/${i}/status/phase`),
        firstSeen,
        lastSeen
      );
    } else if (phase === 'Failed') {
      addObservation(
        ctx.observations,
        ctx.clusterId,
        ctx.generatedAt,
        'PodFailed',
        'error',
        namespace,
        nodeName,
        `${namespace}/${name} phase=Failed${status.reason ? ` reason=${str(status.reason)}` : ''}`,
        apiRef(path, `/items/${i}/status/phase`),
        firstSeen,
        lastSeen
      );
    }

    const statusArrays = [
      { key: 'initContainerStatuses', items: status.initContainerStatuses },
      { key: 'containerStatuses', items: status.containerStatuses }
    ];

    for (const array of statusArrays) {
      if (!Array.isArray(array.items)) {
        continue;
      }
      array.items.forEach((container: any, j: number) => {
        const reason = str(container?.state?.waiting?.reason);
        let pattern = '';
        const severity: Severity = 'error';

        switch (reason) {
          case 'CrashLoopBackOff':
            pattern = 'PodCrashLoopBackOff';
            break;
          case 'ImagePullBackOff':
          case 'ErrImagePull':
          case 'InvalidImageName':
          case 'ErrImageNeverPull':
            pattern = 'PodImagePullError';
            break;
          case 'CreateContainerConfigError':
          case 'CreateContainerError':
          case 'RunContainerError':
            pattern = 'PodCreateContainerError';
            break;
          default:
            break;
        }
        if (!pattern) {
          return;
        }
        const restarts = num(container?.restartCount);
        const message = str(container?.state?.waiting?.message);
        const sample =
          `${namespace}/${name} container=${str(container?.name)} waiting=${reason} restarts=${restarts}` +
          (message ? ` message=${cut(message, 120)}` : '');

        addObservation(
          ctx.observations,
          ctx.clusterId,
          ctx.generatedAt,
          pattern,
          severity,
          namespace,
          nodeName,
          sample,
          apiRef(path, `/items/${i}/status/${array.key}/${j}/state/waiting/reason`),
          firstSeen,
          lastSeen
        );
      });
    }
  });
}

function applyPersistentVolumeClaims(ctx: RuleContext, items: any[], path: string): void {
  items.forEach((item, i) => {
    const status = item?.status;
    const phase = str(status?.phase);

    if (!status || !phase || phase === 'Bound') {
      return;
    }
    const namespace = str(item?.metadata?.namespace);
    const name = str(item?.metadata?.name);

    addObservation(
      ctx.observations,
      ctx.clusterId,
      ctx.generatedAt,
      'PvcNotBound',
      'warning',
      namespace,
      undefined,
      `${namespace}/${name} phase=${phase}`,
      apiRef(path, `/items/${i}/status/phase`),
      ctx.generatedAt,
      ctx.generatedAt
    );
  });
}

function applyLonghornVolumes(ctx: RuleContext, items: any[], path: string): void {
  items.forEach((item, i) => {
    const status = item?.status;
    const robustness = str(status?.robustness);

    if (!status || !robustness || robustness === 'healthy') {
      return;
    }
    const namespace = str(item?.metadata?.namespace);
    const name = str(item?.metadata?.name);

    addObservation(
      ctx.observations,
      ctx.clusterId,
      ctx.generatedAt,
      'LonghornVolumeDegraded',
      'error',
      namespace,
      undefined,
      `${namespace}/${name} robustness=${robustness} state=${str(status.state)}`,
      apiRef(path, `/items/${i}/status/robustness`),
      ctx.generatedAt,
      ctx.generatedAt
    );
  });
}

function certWarning(message: string): { expiry: string; filename?: string } | undefined {
  let bestMs: number | undefined;
  let bestExpiry: string | undefined;
  let bestFilename: string | undefined;

  for (const line of String(message ?? '').split('\n')) {
    if (!line.includes('expire')) {
      continue;
    }
    const stamps = line.match(ISO_TIMESTAMP);

    if (!stamps) {
      continue;
    }
    const expiry = stamps[stamps.length - 1];
    const ms = Date.parse(expiry);

    if (Number.isNaN(ms)) {
      continue;
    }
    if (bestMs === undefined || ms < bestMs) {
      bestMs = ms;
      bestExpiry = expiry;
      bestFilename = CERT_FILE.exec(line)?.[1];
    }
  }

  if (bestMs === undefined || !bestExpiry) {
    return undefined;
  }

  return { expiry: bestExpiry, filename: bestFilename };
}

function applyCertEvents(ctx: RuleContext, items: any[], path: string): void {
  const generatedMs = parseTimeMs(ctx.generatedAt) ?? Date.now();

  items.forEach((event, i) => {
    if (str(event?.reason) !== CERT_EVENT_REASON) {
      return;
    }
    const warning = certWarning(str(event?.message));

    if (!warning) {
      return;
    }
    const expiryMs = parseTimeMs(warning.expiry);

    if (expiryMs === null) {
      return;
    }
    const filename = warning.filename || 'certificate';
    const nodeName = str(event?.involvedObject?.name);
    const sample = `${filename} NotAfter=${warning.expiry}`;
    const ref = apiRef(path, `/items/${i}/message`);

    if (expiryMs < generatedMs) {
      addObservation(
        ctx.observations,
        ctx.clusterId,
        ctx.generatedAt,
        'CertExpired',
        'critical',
        undefined,
        nodeName,
        sample,
        ref,
        warning.expiry,
        ctx.generatedAt
      );
    } else if (expiryMs < generatedMs + CERT_SOON_MS) {
      addObservation(
        ctx.observations,
        ctx.clusterId,
        ctx.generatedAt,
        'CertExpiringSoon',
        'warning',
        undefined,
        nodeName,
        sample,
        ref,
        ctx.generatedAt,
        ctx.generatedAt
      );
    }
  });
}

function applyManagementClusters(ctx: RuleContext, items: any[], path: string): void {
  items.forEach((item, i) => {
    const status = item?.status;

    if (!status) {
      return;
    }
    const cond = condOf(status.conditions, 'Ready');

    if (cond && cond.status === 'True') {
      return;
    }
    const name = str(item?.metadata?.name);
    const line = cond ? condLine(cond) : 'no Ready condition';

    addObservation(
      ctx.observations,
      ctx.clusterId,
      ctx.generatedAt,
      'ClusterAgentNotReady',
      'error',
      undefined,
      undefined,
      `cluster ${name} ${line}`,
      apiRef(path, `/items/${i}/status/conditions`),
      cond ? isoOr(cond.lastUpdateTime || cond.lastTransitionTime, ctx.generatedAt) : ctx.generatedAt,
      ctx.generatedAt
    );
  });
}

function applyManagementNodes(ctx: RuleContext, items: any[], path: string): void {
  items.forEach((item, i) => {
    const status = item?.status;

    if (!status) {
      return;
    }
    const cond = condOf(status.conditions, 'Ready');

    if (cond && cond.status === 'True') {
      return;
    }
    const name = str(item?.metadata?.name);
    const line = cond ? condLine(cond) : 'no Ready condition';

    addObservation(
      ctx.observations,
      ctx.clusterId,
      ctx.generatedAt,
      'RancherNodeNotReady',
      'error',
      undefined,
      name,
      line,
      apiRef(path, `/items/${i}/status/conditions`),
      cond ? isoOr(cond.lastTransitionTime || cond.lastUpdateTime, ctx.generatedAt) : ctx.generatedAt,
      ctx.generatedAt
    );
  });
}

function applyBundleDeployments(ctx: RuleContext, items: any[], path: string): void {
  items.forEach((item, i) => {
    const status = item?.status;

    if (!status) {
      return;
    }
    const cond = condOf(status.conditions, 'Deployed');

    if (cond && cond.status === 'True') {
      return;
    }
    const namespace = str(item?.metadata?.namespace);
    const name = str(item?.metadata?.name);
    const line = cond ? condLine(cond) : 'no Deployed condition';

    addObservation(
      ctx.observations,
      ctx.clusterId,
      ctx.generatedAt,
      'FleetBundleNotApplied',
      'warning',
      namespace,
      undefined,
      `${namespace}/${name} ${line}`,
      apiRef(path, `/items/${i}/status/conditions`),
      cond ? isoOr(cond.lastUpdateTime || cond.lastTransitionTime, ctx.generatedAt) : ctx.generatedAt,
      ctx.generatedAt
    );
  });
}

function applyBackups(ctx: RuleContext, items: any[], path: string): void {
  items.forEach((item, i) => {
    const status = item?.status;

    if (!status) {
      return;
    }
    const ready = condOf(status.conditions, 'Ready');
    const stalled = condOf(status.conditions, 'Stalled');
    const failedReady = ready && ready.status === 'False';
    const stalledTrue = stalled && stalled.status === 'True';

    if (!failedReady && !stalledTrue) {
      return;
    }
    const name = str(item?.metadata?.name);
    let line = `backup ${name}`;

    if (ready) {
      line += ` ${condLine(ready)}`;
    }
    if (stalledTrue) {
      line += ' Stalled=True';
    }

    addObservation(
      ctx.observations,
      ctx.clusterId,
      ctx.generatedAt,
      'RancherBackupFailed',
      'error',
      undefined,
      undefined,
      line,
      apiRef(path, `/items/${i}/status/conditions`),
      ready ? isoOr(ready.lastTransitionTime || ready.lastUpdateTime, ctx.generatedAt) : ctx.generatedAt,
      ctx.generatedAt
    );
  });
}

// --- Lifecycle rules ------------------------------------------------------

// Rancher itself is not a resource of a listed cluster; it runs on local.
const RANCHER_CLUSTER_ID = 'local';

// One finding at most: an end of life makes the end of maintenance before it moot.
function applyLifecycle(
  ctx: RuleContext,
  product: 'Kubernetes' | 'Rancher' | 'Harvester',
  version: string,
  lifecycle: LifecycleDates | undefined
): void {
  const { eom, daysToEom, eol, daysToEol } = lifecycle || {};
  const add = (pattern: string, severity: Severity, detail: string, since?: string) =>
    addObservation(
      ctx.observations,
      ctx.clusterId,
      ctx.generatedAt,
      `${product}${pattern}`,
      severity,
      undefined,
      undefined,
      `${product} ${version} ${detail}`,
      '',
      since,
      ctx.generatedAt
    );

  if (daysToEol !== undefined && daysToEol < 0) {
    add('Eol', 'critical', `reached end of life on ${eol}`, eol);
  } else if (daysToEol !== undefined && daysToEol <= EOL_WARNING_DAYS) {
    add(
      'EolSoon',
      daysToEol <= EOL_CRITICAL_DAYS ? 'critical' : 'warning',
      `reaches end of life on ${eol}, ${daysToEol} days left`
    );
  } else if (daysToEom !== undefined && daysToEom < 0) {
    add('Eom', 'warning', `reached end of maintenance on ${eom}${eol ? `, end of life on ${eol}` : ''}`, eom);
  }
}

function lifecycleDates(lifecycle: LifecycleDates | undefined): { eom?: string; eol?: string } {
  return {
    ...(lifecycle?.eom ? { eom: lifecycle.eom } : {}),
    ...(lifecycle?.eol ? { eol: lifecycle.eol } : {})
  };
}

function addUnsupported(ctx: RuleContext, pattern: string, sample: string): void {
  addObservation(
    ctx.observations,
    ctx.clusterId,
    ctx.generatedAt,
    pattern,
    'warning',
    undefined,
    undefined,
    sample,
    ''
  );
}

// The nodes report `Harvester v1.9.1` as their OS. In the middle of an upgrade they
// differ, and the oldest version is the one the cluster still has to leave.
function harvesterVersion(nodes: any[] | undefined): string | undefined {
  const versions = (nodes || [])
    .map((node) => str(node?.status?.nodeInfo?.osImage).match(/^Harvester (v\S+)/)?.[1])
    .filter((version): version is string => !!version);

  return versions.sort((a, b) => a.localeCompare(b, 'en', { numeric: true }))[0];
}

// Whether the running Rancher release supports the Kubernetes version and the
// node operating systems. `nodes` is undefined when they could not be read.
function applySupport(
  ctx: RuleContext,
  input: KubectlDigestClusterInput,
  version: string,
  nodes: any[] | undefined,
  reference: DigestReferenceInput
): ChatDigestCluster['rancherSupport'] {
  const k8s = kubernetesSupport(
    { kubernetesVersionRaw: version, status: { provider: input.provider } },
    reference.rancherVersion,
    reference.data.rancher2k8s || {}
  );
  const range = k8s.range ? `${k8s.range.min} to ${k8s.range.max}` : undefined;

  if (k8s.state === 'unsupported') {
    addUnsupported(
      ctx,
      'KubernetesUnsupported',
      `Kubernetes ${version} is not supported by Rancher ${k8s.rancher}, which supports ${range}`
    );
  }

  return {
    kubernetes: k8s.state,
    ...(range ? { kubernetesRange: range } : {}),
    nodeOs: applyNodeOs(ctx, version, nodes, reference)
  };
}

function applyNodeOs(
  ctx: RuleContext,
  version: string,
  nodes: any[] | undefined,
  reference: DigestReferenceInput
): SupportState {
  const provider = providerFor(version);
  const rancher = rancherPatchVersion(reference.rancherVersion);
  const matrices: Record<string, OsMatrix | undefined> = {
    rke2: reference.data['rke2-rancher-os-matrix'],
    k3s: reference.data['k3s-rancher-os-matrix']
  };
  const supported = rancher ? matrices[provider]?.[rancher] : undefined;

  if (!supported || !nodes?.length) {
    return 'unknown';
  }
  const { unsupported, unknown } = checkNodeOs(nodes, supported);

  // The node names come last: a long list is what gets cut
  for (const { name, release, nodeNames } of unsupported) {
    const supports = supported[name] ? `supports ${supported[name].join(', ')}` : `does not support ${name}`;

    addUnsupported(
      ctx,
      'NodeOsUnsupported',
      `${name} ${release} on ${nodeNames.length} node(s): Rancher ${rancher} with ${OS_PROVIDER_LABELS[provider]} ${supports}; nodes ${nodeNames.join(', ')}`
    );
  }
  if (unsupported.length) {
    return 'unsupported';
  }

  return unknown.length ? 'unknown' : 'supported';
}

// Judges the Rancher release, and reports reference data that could not be
// read so that a missing finding is not taken for a supported version.
function collectRancher(
  input: DigestReferenceInput,
  generatedAt: string
): { rancher?: ChatDigestRancher; observations: Observation[] } {
  const observations: Observation[] = [];
  const ctx: RuleContext = { clusterId: RANCHER_CLUSTER_ID, generatedAt, observations };
  const version = str(input.rancherVersion).trim();
  const fetchFailed = (sample: string) =>
    addObservation(
      observations,
      ctx.clusterId,
      generatedAt,
      'FetchFailed',
      'warning',
      undefined,
      undefined,
      sample,
      ''
    );

  // One sample per reason: they usually fail together, and samples are capped
  const missing = new Map<string, string[]>();

  for (const name of DIGEST_HELPER_DATA) {
    if (!input.data[name]) {
      const reason = input.errors?.[name] || 'not available';

      missing.set(reason, [...(missing.get(reason) || []), name]);
    }
  }
  missing.forEach((names, reason) => fetchFailed(`${names.join(', ')}: ${reason}`));
  if (!version) {
    fetchFailed('Rancher version: not available');

    return { observations };
  }
  const lifecycle = rancherLifecycle(version, input.data['eom-eol'] || {});

  applyLifecycle(ctx, 'Rancher', version, lifecycle);

  return { rancher: { version: cut(version), ...lifecycleDates(lifecycle) }, observations };
}

// --- Control plane rules --------------------------------------------------

const ARG_GROUP_CAP = 3;
const ARG_POD_CAP = 2;

// Names the pods instead of the values: samples have their IPs masked, so two
// CIDRs would read the same.
function addArgMismatch(ctx: RuleContext, pattern: string, arg: string, comparison: ArgComparison, path: string): void {
  if (comparison.state !== 'mismatch') {
    return;
  }
  const groups = comparison.groups.slice(0, ARG_GROUP_CAP).map(({ pods }) => {
    const more = pods.length - ARG_POD_CAP;

    return pods.slice(0, ARG_POD_CAP).join(', ') + (more > 0 ? ` and ${more} more` : '');
  });

  addObservation(
    ctx.observations,
    ctx.clusterId,
    ctx.generatedAt,
    pattern,
    'error',
    CONTROL_PLANE_NAMESPACE,
    undefined,
    `--${arg} has ${comparison.groups.length} different values: ${groups.join(' / ')}`,
    path
  );
}

// `pods` is undefined when they were not or could not be read.
function applyControlPlane(
  ctx: RuleContext,
  version: string,
  pods: any[] | undefined,
  path: string
): ChatDigestCluster['controlPlaneArgs'] {
  if (!pods || providerFor(version) !== 'rke2') {
    return { anonymousAuth: 'unknown', clusterCidr: 'unknown', serviceCidr: 'unknown' };
  }
  const check = checkControlPlaneArgs(pods);
  for (const { pod, node, index, explicit } of check.anonymousPods) {
    addObservation(
      ctx.observations,
      ctx.clusterId,
      ctx.generatedAt,
      'ApiServerAnonymousAuth',
      'warning',
      CONTROL_PLANE_NAMESPACE,
      node,
      `${pod} accepts anonymous requests: --anonymous-auth ${explicit ? 'is true' : 'is not set and defaults to true'}`,
      apiRef(path, `/items/${index}/spec/containers`)
    );
  }
  addArgMismatch(ctx, 'ClusterCidrMismatch', 'cluster-cidr', check.clusterCidr, path);
  addArgMismatch(ctx, 'ServiceCidrMismatch', 'service-cluster-ip-range', check.serviceCidr, path);

  return {
    anonymousAuth: check.anonymousAuth,
    clusterCidr: check.clusterCidr.state,
    serviceCidr: check.serviceCidr.state
  };
}

type SourceDefinition = {
  key: string;
  args: KubectlGetArgs;
  optional: boolean;
};

const REQUIRED_SOURCES: SourceDefinition[] = [
  { key: 'nodes', args: { resource: 'nodes', limit: LIST_LIMIT }, optional: false },
  { key: 'deployments', args: { resource: 'deployments.apps', limit: LIST_LIMIT }, optional: false },
  { key: 'daemonsets', args: { resource: 'daemonsets.apps', limit: LIST_LIMIT }, optional: false },
  { key: 'pods', args: { resource: 'pods', limit: LIST_LIMIT }, optional: false },
  { key: 'pvcs', args: { resource: 'persistentvolumeclaims', limit: LIST_LIMIT }, optional: false },
  {
    key: 'events',
    args: {
      resource: 'events',
      limit: LIST_LIMIT,
      fieldSelector: CERT_EVENT_FIELD_SELECTOR
    },
    optional: false
  },
  // Optional CRDs may not exist on every cluster; a missing one is simply absent.
  { key: 'volumes', args: { resource: 'volumes.longhorn.io', limit: LIST_LIMIT }, optional: true }
];

const CONTROL_PLANE_NAMESPACE = 'kube-system';

// Read apart from the other pods, whose list may be cut before these.
const CONTROL_PLANE_SOURCE: SourceDefinition = {
  key: 'controlPlane',
  args: {
    resource: 'pods',
    namespace: CONTROL_PLANE_NAMESPACE,
    labelSelector: CONTROL_PLANE_SELECTOR,
    limit: LIST_LIMIT
  },
  optional: false
};

// Rancher's own resources live on the upstream cluster only.
const RANCHER_SOURCES: SourceDefinition[] = [
  { key: 'mgmtClusters', args: { resource: 'clusters.management.cattle.io', limit: LIST_LIMIT }, optional: true },
  { key: 'mgmtNodes', args: { resource: 'nodes.management.cattle.io', limit: LIST_LIMIT }, optional: true },
  {
    key: 'bundleDeployments',
    args: { resource: 'bundledeployments.fleet.cattle.io', limit: LIST_LIMIT },
    optional: true
  },
  { key: 'backups', args: { resource: 'backups.resources.cattle.io', limit: LIST_LIMIT }, optional: true }
];

type SourceOutcome = { ok: true; items: any[]; path: string } | { ok: false; error: string; unknown: boolean };

async function fetchList(clusterId: string, args: KubectlGetArgs, signal?: AbortSignal): Promise<SourceOutcome> {
  try {
    const result = await requestKubectlResource(clusterId, args, ACCEPT_JSON, signal);

    if (!Array.isArray(result.data?.items)) {
      return { ok: false, error: 'response has no items', unknown: false };
    }

    return { ok: true, items: result.data.items, path: result.path };
  } catch (err: any) {
    const code = err instanceof KubectlError ? err.code : '';
    const message = err instanceof KubectlError ? err.message : err?.message || String(err);

    return { ok: false, error: message, unknown: code === 'unknown_resource' };
  }
}

function applySourceRule(
  ctx: RuleContext,
  key: string,
  items: any[],
  path: string
): { k8sVersion?: string; nodeCount?: number } {
  switch (key) {
    case 'nodes':
      return applyNodes(ctx, items, path);
    case 'deployments':
      applyDeployments(ctx, items, path);
      break;
    case 'daemonsets':
      applyDaemonSets(ctx, items, path);
      break;
    case 'pods':
      applyPods(ctx, items, path);
      break;
    case 'pvcs':
      applyPersistentVolumeClaims(ctx, items, path);
      break;
    case 'events':
      applyCertEvents(ctx, items, path);
      break;
    case 'volumes':
      applyLonghornVolumes(ctx, items, path);
      break;
    case 'mgmtClusters':
      applyManagementClusters(ctx, items, path);
      break;
    case 'mgmtNodes':
      applyManagementNodes(ctx, items, path);
      break;
    case 'bundleDeployments':
      applyBundleDeployments(ctx, items, path);
      break;
    case 'backups':
      applyBackups(ctx, items, path);
      break;
    default:
      break;
  }

  return {};
}

async function collectCluster(
  input: KubectlDigestClusterInput,
  reference: DigestReferenceInput,
  generatedAt: string,
  signal?: AbortSignal
): Promise<{ cluster: ChatDigestCluster; observations: Observation[] }> {
  const clusterId = str(input.id).trim();
  const fallbackVersion = str(input.k8sVersion);
  // Keep the optional Longhorn source last in REQUIRED_SOURCES; local adds the
  // Rancher CR sources after it, and RKE2 its control plane pods.
  const sources = [
    ...REQUIRED_SOURCES,
    ...(clusterId === 'local' ? RANCHER_SOURCES : []),
    ...(!fallbackVersion || providerFor(fallbackVersion) === 'rke2' ? [CONTROL_PLANE_SOURCE] : [])
  ];
  const outcomes = await Promise.all(sources.map((source) => fetchList(clusterId, source.args, signal)));
  const observations: Observation[] = [];
  const ctx: RuleContext = { clusterId, generatedAt, observations };
  let version = fallbackVersion;
  // Stays undefined when the nodes cannot be read: 0 would be a false fact
  let nodeCount: number | undefined;
  let nodes: any[] | undefined;
  let controlPlane: { items: any[]; path: string } | undefined;

  outcomes.forEach((outcome, index) => {
    const source = sources[index];

    if (!outcome.ok) {
      if (outcome.unknown && source.optional) {
        return;
      }

      addObservation(
        observations,
        clusterId,
        generatedAt,
        'FetchFailed',
        'warning',
        undefined,
        undefined,
        `${source.args.resource}: ${outcome.error}`,
        '',
        generatedAt,
        generatedAt
      );

      return;
    }
    const meta = applySourceRule(ctx, source.key, outcome.items, outcome.path);

    if (source.key === 'nodes') {
      version = meta.k8sVersion || fallbackVersion;
      nodeCount = meta.nodeCount ?? outcome.items.length;
      nodes = outcome.items;
    } else if (source.key === CONTROL_PLANE_SOURCE.key) {
      controlPlane = outcome;
    }
  });

  const eomEol = reference.data['eom-eol'] || {};
  let harvester: ChatDigestCluster['harvester'];
  let lifecycle: LifecycleDates | undefined;
  let rancherSupport: ChatDigestCluster['rancherSupport'] = { kubernetes: 'unknown', nodeOs: 'unknown' };

  // Its RKE2 and OS are part of the appliance: the dates and the support matrix of
  // the standalone products do not apply to them.
  if (input.provider === HARVESTER_PROVIDER) {
    const running = harvesterVersion(nodes);
    const dates = running ? harvesterLifecycle(running, eomEol) : undefined;

    harvester = { ...(running ? { version: cut(running) } : {}), ...lifecycleDates(dates) };
    applyLifecycle(ctx, 'Harvester', running || '', dates);
  } else {
    lifecycle = kubernetesLifecycle(version, eomEol);
    applyLifecycle(ctx, 'Kubernetes', version, lifecycle);
    rancherSupport = applySupport(ctx, input, version, nodes, reference);
  }

  const cluster: ChatDigestCluster = {
    id: cut(clusterId),
    k8sVersion: cut(version),
    ...lifecycleDates(lifecycle),
    ...(harvester ? { harvester } : {}),
    rancherSupport,
    controlPlaneArgs: applyControlPlane(ctx, version, controlPlane?.items, controlPlane?.path || '')
  };

  if (nodeCount !== undefined) {
    cluster.nodeCount = nodeCount;
  }
  const name = str(input.name).trim();

  if (name) {
    cluster.name = cut(name);
  }

  return { cluster, observations };
}

// --- Aggregation, sorting and caps ----------------------------------------

type ErrorAggregation = {
  base: Observation;
  count: number;
  firstMs: number;
  lastMs: number;
  firstSeen: string;
  lastSeen: string;
  samples: string[];
  refs: string[];
};

function aggregateObservations(observations: Observation[]): ChatDigestError[] {
  const byKey = new Map<string, ErrorAggregation>();
  const order: string[] = [];

  for (const obs of observations) {
    const key = [obs.cluster, obs.component, obs.pattern, obs.namespace, obs.node].join('\u0000');
    const firstMs = parseTimeMs(obs.firstSeen);
    const lastMs = parseTimeMs(obs.lastSeen);
    let aggregate = byKey.get(key);

    if (!aggregate) {
      aggregate = {
        base: obs,
        count: 0,
        firstMs: firstMs === null ? 0 : firstMs,
        lastMs: lastMs === null ? 0 : lastMs,
        firstSeen: obs.firstSeen,
        lastSeen: obs.lastSeen,
        samples: [],
        refs: []
      };
      byKey.set(key, aggregate);
      order.push(key);
    }
    aggregate.count++;

    const first = firstMs === null ? aggregate.firstMs : firstMs;
    const last = lastMs === null ? aggregate.lastMs : lastMs;

    if (first < aggregate.firstMs) {
      aggregate.firstMs = first;
      aggregate.firstSeen = obs.firstSeen;
    }
    if (last > aggregate.lastMs) {
      aggregate.lastMs = last;
      aggregate.lastSeen = obs.lastSeen;
    }
    if (aggregate.samples.length < SAMPLE_CAP && obs.sample) {
      aggregate.samples.push(cut(obs.sample, SAMPLE_LINE_MAX));
    }
    if (aggregate.refs.length < REF_CAP && obs.ref) {
      aggregate.refs.push(cut(obs.ref));
    }
  }

  const errors: ChatDigestError[] = [];

  for (const key of order) {
    const aggregate = byKey.get(key);

    if (!aggregate) {
      continue;
    }
    const base = aggregate.base;
    const error: ChatDigestError = {
      id: '',
      cluster: cut(base.cluster),
      component: base.component,
      severity: base.severity,
      pattern: base.pattern,
      count: aggregate.count,
      firstSeen: aggregate.firstSeen,
      lastSeen: aggregate.lastSeen,
      sample: aggregate.samples,
      refs: aggregate.refs
    };

    if (base.namespace) {
      error.namespace = cut(base.namespace);
    }
    if (base.node) {
      error.node = cut(base.node);
    }

    errors.push(error);
  }

  return errors;
}

function sortErrors(errors: ChatDigestError[]): void {
  errors.sort((a, b) => {
    const ra = SEVERITY_RANK[a.severity as Severity] ?? 3;
    const rb = SEVERITY_RANK[b.severity as Severity] ?? 3;

    if (ra !== rb) {
      return ra - rb;
    }
    const ta = parseTimeMs(a.lastSeen) ?? 0;
    const tb = parseTimeMs(b.lastSeen) ?? 0;

    if (ta !== tb) {
      return tb - ta;
    }

    return (
      compareText(a.cluster, b.cluster) ||
      compareText(a.pattern, b.pattern) ||
      compareText(a.namespace || '', b.namespace || '') ||
      compareText(a.node || '', b.node || '')
    );
  });
}

function capErrors(errors: ChatDigestError[], limit: number): ChatDigestError[] {
  if (errors.length <= limit) {
    return errors;
  }
  const kept = errors.slice(0, limit);
  const dropped = errors.slice(limit);
  const samples: string[] = [];
  const more: ChatDigestError = {
    id: '',
    cluster: '',
    component: 'detector',
    severity: 'warning',
    pattern: 'MoreErrors',
    count: dropped.length,
    firstSeen: dropped[0].firstSeen,
    lastSeen: dropped[0].lastSeen,
    sample: samples,
    refs: []
  };

  for (const error of dropped) {
    const firstMs = parseTimeMs(error.firstSeen);
    const lastMs = parseTimeMs(error.lastSeen);
    const moreFirst = parseTimeMs(more.firstSeen);
    const moreLast = parseTimeMs(more.lastSeen);

    if (firstMs !== null && (moreFirst === null || firstMs < moreFirst)) {
      more.firstSeen = error.firstSeen;
    }
    if (lastMs !== null && (moreLast === null || lastMs > moreLast)) {
      more.lastSeen = error.lastSeen;
    }
    if (samples.length < SAMPLE_CAP) {
      samples.push(cut(`${error.pattern} in ${error.cluster || '-'}`, SAMPLE_LINE_MAX));
    }
  }

  return [...kept, more];
}

function byteLength(value: string): number {
  return new TextEncoder().encode(value).length;
}

function fitDigest(digest: ChatDigest, errors: ChatDigestError[]): ChatDigestError[] {
  let limit = ERROR_CAP;

  while (true) {
    const kept = capErrors(errors, limit);

    digest.errors = kept;

    const bytes = byteLength(JSON.stringify(digest));

    if (bytes <= DIGEST_MAX_BYTES || limit === 0) {
      if (bytes > DIGEST_TARGET_BYTES) {
        console.warn(`[SR] the live digest is over its ${DIGEST_TARGET_BYTES} byte goal at ${bytes} bytes`);
      }

      return kept;
    }
    limit = Math.floor(limit / 2);
  }
}

function idErrors(errors: ChatDigestError[]): ChatDigestError[] {
  errors.forEach((error, index) => {
    error.id = `E${index + 1}`;
  });

  return errors;
}

// eslint-disable-next-line no-unused-vars
type MapRunner<T, R> = (value: T) => Promise<R>;

async function mapLimited<T, R>(items: T[], concurrency: number, fn: MapRunner<T, R>): Promise<R[]> {
  const results: R[] = new Array(items.length);
  let next = 0;
  const workers = Math.max(1, Math.min(concurrency, items.length));

  const run = async () => {
    while (true) {
      const index = next++;

      if (index >= items.length) {
        return;
      }
      results[index] = await fn(items[index]);
    }
  };

  await Promise.all(Array.from({ length: workers }, run));

  return results;
}

// Reads every cluster in `clusters` and returns the live digest. Per-source
// failures become FetchFailed errors; the digest itself is always produced.
export async function buildKubectlDigest(
  clusters: KubectlDigestClusterInput[],
  reference: DigestReferenceInput,
  signal?: AbortSignal
): Promise<ChatDigest> {
  if (signal?.aborted) {
    throw new KubectlError('cancelled', 'digest generation was cancelled');
  }

  const generatedAt = new Date().toISOString();
  const inputs = new Map<string, KubectlDigestClusterInput>();

  for (const input of clusters || []) {
    const id = str(input?.id).trim();

    if (id && !inputs.has(id)) {
      inputs.set(id, { ...input, id });
    }
  }

  const ids = [...inputs.keys()].sort();
  const results = await mapLimited(ids, DIGEST_CLUSTER_CONCURRENCY, (id) =>
    collectCluster(inputs.get(id) as KubectlDigestClusterInput, reference, generatedAt, signal)
  );

  if (signal?.aborted) {
    throw new KubectlError('cancelled', 'digest generation was cancelled');
  }

  const { rancher, observations } = collectRancher(reference, generatedAt);
  const clusterEntries: ChatDigestCluster[] = [];

  for (const result of results) {
    clusterEntries.push(result.cluster);
    observations.push(...result.observations);
  }

  const errors = aggregateObservations(observations);

  sortErrors(errors);

  const digest: ChatDigest = {
    runId: LIVE_RUN_ID,
    generatedAt,
    ...(rancher ? { rancher } : {}),
    clusters: clusterEntries,
    errors: [],
    detectorVersion: KUBECTL_DETECTOR_VERSION
  };

  digest.errors = idErrors(fitDigest(digest, errors));

  return digest;
}

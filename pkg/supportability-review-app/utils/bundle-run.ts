// The run that collects the log bundles of the selected nodes, and saves them on the PC or
// uploads them to a support case. The Log Downloads page and the case dialog of Liz start it.

import { reactive } from 'vue';
import { MAX_ATTACHMENT_BYTES, attachFile } from './case-attachment';
import {
  collectNodeBundles,
  getLogDownloadsSettings,
  hasNotificationCenter,
  t as translate,
  uploadProgress
} from './support-bundle';
import type { BundleProgressState, CollectorScope } from './support-bundle';

export const ALL_NODES = '__all__';
export const DEFAULT_DAYS = 7;
export const MAX_DAYS = 365;
export const DEFAULT_OBFUSCATE = true;

export interface NodeRun {
  node: string;
  scopeLabel: string;
  state: BundleProgressState;
  message: string;
  progress: number;
  filename?: string | null;
  // The bundle whose upload failed, to try again without collecting
  file?: File | null;
}

export interface BundleRunState {
  running: boolean;
  cancelling: boolean;
  clusterId: string | null;
  nodeName: string | null;
  days: number;
  obfuscate: boolean;
  // Set when the bundles go to a support case instead of the PC
  caseNumber: string | null;
  // Started from the case dialog of Liz, so that the Liz page shows it as well
  fromLiz: boolean;
  runs: NodeRun[];
}

// What to collect
export interface BundleTarget {
  cluster: any;
  // The value of the node select: a node, or ALL_NODES
  nodeName: string;
  nodes: any[];
  days: number;
  obfuscate: boolean;
}

// The settings and the run in progress live at module scope, outside the
// components. A run keeps going when the page is navigated away from
// (leaving only destroys the component, not the async work), so reopening the
// page shows the settings it was started with and its progress, Download stays
// disabled until the run finishes, and Cancel can stop a run that was started
// before the page was reopened. A browser reload still resets it.
export const bundleRun: BundleRunState = reactive({
  running: false,
  cancelling: false,
  clusterId: null,
  nodeName: null,
  days: DEFAULT_DAYS,
  obfuscate: DEFAULT_OBFUSCATE,
  caseNumber: null,
  fromLiz: false,
  runs: []
});

// Not part of the reactive state: the pages only need to know running /
// cancelling, and abort() works without being tracked.
let controller: AbortController | null = null;

// Takes the result of an upload run in words, also after each retry
// eslint-disable-next-line no-unused-vars
type ResultReporter = (text: string) => void;
let reportResult: ResultReporter | null = null;

function reportUploadResult(ctx: any): void {
  const { runs, caseNumber: number } = bundleRun;

  if (!reportResult || !runs.length) {
    return;
  }
  const attached = runs.filter((r) => r.state === 'success').length;
  const args = { number, attached, total: runs.length };

  if (attached === runs.length) {
    reportResult(translate(ctx, 'sr.liz.case.bundles.allAttached', args));

    return;
  }
  const missing = runs.filter((r) => r.state !== 'success').map((r) => `- ${r.node}: ${r.message}`);

  reportResult([translate(ctx, 'sr.liz.case.bundles.someAttached', args), '', ...missing].join('\n'));
}

export function isReady(node: any): boolean {
  return (node.status?.conditions || []).some((c: any) => c.type === 'Ready' && c.status === 'True');
}

function isControlPlane(node: any): boolean {
  const labels = node.metadata?.labels || {};

  return (
    labels['node-role.kubernetes.io/control-plane'] === 'true' || labels['node-role.kubernetes.io/master'] === 'true'
  );
}

function nodeRoles(node: any): string[] {
  const labels = node.metadata?.labels || {};
  const roles = [];

  if (isControlPlane(node)) {
    roles.push('roleControlPlane');
  }
  if (labels['node-role.kubernetes.io/etcd'] === 'true') {
    roles.push('roleEtcd');
  }
  if (labels['node-role.kubernetes.io/worker'] === 'true' || !roles.length) {
    roles.push('roleWorker');
  }

  return roles;
}

// Pass (...args) => this.t(...args): the t of a component needs its `this`.
// eslint-disable-next-line no-unused-vars
type Translate = (key: string, args?: Record<string, any>) => string;

export interface SelectOption {
  value: string;
  label: string;
}

export function clusterOptions(clusters: any[], t: Translate): SelectOption[] {
  return clusters.map((c) => ({
    value: c.id,
    label: t('sr.logDownloads.clusterOption', {
      name: c.nameDisplay,
      provider: c.provisionerDisplay,
      version: c.kubernetesVersion
    })
  }));
}

export function nodeOptions(nodes: any[], t: Translate): SelectOption[] {
  if (!nodes.length) {
    return [];
  }

  return [
    {
      value: ALL_NODES,
      label: t('sr.logDownloads.allNodes', { ready: nodes.filter(isReady).length, total: nodes.length })
    },
    ...nodes.map((n) => ({
      value: n.metadata.name,
      label: t('sr.logDownloads.nodeOption', {
        name: n.metadata.name,
        roles: nodeRoles(n)
          .map((r) => t(`sr.logDownloads.${r}`))
          .join(' + '),
        status: t(isReady(n) ? 'sr.logDownloads.ready' : 'sr.logDownloads.notReady')
      })
    }))
  ];
}

export function targetLabel(cluster: any, nodeName: string | null, t: Translate): string {
  if (!cluster || !nodeName) {
    return '';
  }

  return t('sr.logDownloads.target', {
    cluster: cluster.nameDisplay,
    node: nodeName === ALL_NODES ? t('sr.logDownloads.allNodesShort') : nodeName
  });
}

// The number of days that will be used, whatever is in the input
export function validDays(days: unknown): number {
  return Math.min(MAX_DAYS, Math.max(1, Math.floor(Number(days)) || DEFAULT_DAYS));
}

// The nodes of a cluster a bundle can be collected from
export async function loadNodes(store: any, clusterId: string): Promise<any[]> {
  const res = await store.dispatch('management/request', {
    url: `/k8s/clusters/${encodeURIComponent(clusterId)}/v1/nodes`
  });

  // The collector runs a bash script, so it can only be scheduled on Linux nodes.
  return (res?.data || [])
    .filter((n: any) => n.metadata?.labels?.['kubernetes.io/os'] !== 'windows')
    .sort((a: any, b: any) => a.metadata.name.localeCompare(b.metadata.name));
}

export function canRetryUpload(): boolean {
  return !bundleRun.running && bundleRun.runs.some((r) => r.file);
}

// Collects the bundles and saves them on the PC, or uploads them when there is a case number.
// `ctx` is storeContext(): the run outlives the page that starts it. Does nothing when a run is
// in progress already; ask bundleRun.running before.
export async function startBundleRun(
  ctx: any,
  target: BundleTarget,
  {
    caseNumber = null,
    fromLiz = false,
    onResult = null
  }: { caseNumber?: string | null; fromLiz?: boolean; onResult?: ResultReporter | null } = {}
): Promise<void> {
  if (bundleRun.running) {
    return;
  }

  const { cluster, nodeName, days, obfuscate } = target;
  const nodes = [...target.nodes];

  // With several nodes targeted, collect the cluster information once
  // instead of repeating it in every bundle: the designated node (a ready
  // control-plane node if there is one) collects both scopes (-C -N), and
  // every other node collects node information only (-N). No node's own
  // information is lost, and the cluster information appears exactly once.
  let clusterScopeNode: any = null;

  if (nodes.length > 1) {
    const controlPlanes = nodes.filter(isControlPlane);

    clusterScopeNode = controlPlanes.find(isReady) || nodes.find(isReady) || controlPlanes[0] || nodes[0];
  }

  const scopeFor = (node: any): CollectorScope => (!clusterScopeNode || node === clusterScopeNode ? 'both' : 'node');

  const scopeLabelKeys: Record<CollectorScope, string> = {
    cluster: 'sr.logDownloads.scopeCluster',
    node: 'sr.logDownloads.scopeNode',
    both: 'sr.logDownloads.scopeBoth'
  };

  bundleRun.clusterId = cluster.id;
  bundleRun.nodeName = nodeName;
  bundleRun.days = days;
  bundleRun.obfuscate = obfuscate;
  bundleRun.running = true;
  bundleRun.cancelling = false;
  bundleRun.caseNumber = caseNumber;
  bundleRun.fromLiz = fromLiz;
  reportResult = onResult;
  controller = new AbortController();
  const { signal } = controller;

  bundleRun.runs = nodes.map((node) => ({
    node: node.metadata.name,
    scopeLabel: translate(ctx, scopeLabelKeys[scopeFor(node)]),
    state: 'running',
    message: translate(ctx, 'sr.supportBundle.phaseStarting'),
    progress: 0,
    filename: null
  }));

  try {
    const { registry, concurrency } = await getLogDownloadsSettings(ctx);

    await collectNodeBundles(
      ctx,
      cluster,
      nodes.map((node) => ({ nodeName: node.metadata.name, scope: scopeFor(node) })),
      days,
      registry,
      {
        notify: hasNotificationCenter(ctx),
        obfuscate,
        signal,
        concurrency,
        upload: caseNumber
          ? {
              caseNumber,
              send: async (i, file, onSent) => {
                if (file.size > MAX_ATTACHMENT_BYTES) {
                  throw new Error(translate(ctx, 'sr.supportBundle.uploadTooLarge'));
                }
                try {
                  await attachFile(caseNumber, file, { signal, onProgress: onSent });
                } catch (err) {
                  if (!signal.aborted) {
                    bundleRun.runs[i] = { ...bundleRun.runs[i], file };
                  }
                  throw err;
                }
              }
            }
          : undefined,
        onProgress: (i, p) => {
          bundleRun.runs[i] = { ...bundleRun.runs[i], ...p };
        }
      }
    );
  } finally {
    bundleRun.running = false;
    bundleRun.cancelling = false;
    controller = null;
    reportUploadResult(ctx);
  }
}

// Sends the bundles again whose upload failed, one after the other.
export async function retryBundleUpload(ctx: any): Promise<void> {
  const { caseNumber, runs } = bundleRun;

  if (!canRetryUpload() || !caseNumber) {
    return;
  }

  const update = (i: number, change: Partial<NodeRun>) => {
    runs[i] = { ...runs[i], ...change };
  };
  const failed = runs.flatMap(({ file }, i) => (file ? [{ i, file }] : []));

  bundleRun.running = true;
  bundleRun.cancelling = false;
  controller = new AbortController();
  const { signal } = controller;
  const show = (i: number, file: File, sent: number) => {
    const { progress, message } = uploadProgress(ctx, caseNumber, sent, file.size);

    update(i, { state: 'running', progress, message });
  };

  failed.forEach(({ i, file }) => show(i, file, 0));

  for (const { i, file } of failed) {
    try {
      await attachFile(caseNumber, file, { signal, onProgress: (sent) => show(i, file, sent) });
      update(i, {
        state: 'success',
        progress: 100,
        message: translate(ctx, 'sr.supportBundle.uploaded', { filename: file.name, number: caseNumber }),
        file: null
      });
    } catch (err: any) {
      // Still there after a cancel as well: the bundle has already been collected
      update(i, {
        state: signal.aborted ? 'cancelled' : 'error',
        message: signal.aborted
          ? translate(ctx, 'sr.supportBundle.uploadCancelled')
          : translate(ctx, 'sr.supportBundle.failed', { error: err?.message || String(err) })
      });
    }
  }
  bundleRun.running = false;
  bundleRun.cancelling = false;
  controller = null;
  reportUploadResult(ctx);
}

// Stops every node of the current run: each collect notices the abort
// between its steps, and its cleanup deletes the collector pod, which also
// ends the collection script on the node. The rows settle as cancelled (or
// stay success where the bundle already arrived), and running clears when the
// last collect finishes its cleanup.
export function cancelBundleRun(): void {
  if (!bundleRun.running || bundleRun.cancelling) {
    return;
  }

  bundleRun.cancelling = true;
  controller?.abort();
}

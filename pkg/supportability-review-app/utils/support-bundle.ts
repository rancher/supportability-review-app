import { CATALOG } from '@shell/config/types';
import { NotificationLevel } from '@shell/types/notifications';
import Socket, { EVENT_DISCONNECTED, EVENT_MESSAGE, EVENT_CONNECT_ERROR } from '@shell/utils/socket';
import { addParam, addParams } from '@shell/utils/url';
import { base64Decode } from '@shell/utils/crypto';
import { SR_CHARTS } from '../config/types';
import { rancherVersion } from './upgrade-warnings';

const jsyaml = require('js-yaml');

const LOG_COLLECTOR_IMAGE = 'rancherlabs/swiss-army-knife';
const LOG_COLLECTOR_NAMESPACE = 'cattle-system';
const LOG_COLLECTOR_CONTAINER = 'log-collector';

const HOST_MOUNT_PATH = '/host';

const BUNDLE_STORAGE_LIMIT = '16Gi';
const BUNDLE_VOLUME_NAME = 'bundle';
const BUNDLE_HOST_PATH = '/tmp/sr-bundle';
const BUNDLE_MOUNT_PATH = `${HOST_MOUNT_PATH}${BUNDLE_HOST_PATH}`;

const BLOB_FOLD_BYTES = 64 * 1024 * 1024;

// Max nodes downloading their bundles at the same time in one Log Downloads
// run. Collection itself runs on all nodes in parallel; this limits only the
// download streams. The operator chart value logDownloads.concurrency overrides
// it.
export const DEFAULT_LOG_DOWNLOADS_CONCURRENCY = 2;

// What the collector script should gather on the node:
// - 'cluster': cluster information only (-C): k8s objects, pod logs via the
//   kube-apiserver, Rancher CRDs. Only meaningful once per cluster, on a
//   server/control-plane node.
// - 'node': node information only (-N): OS, container runtime, local logs,
//   certificates, etcd. Meant to run on every node.
// - 'both': no flag, the script default; both scopes in one bundle.
export type CollectorScope = 'both' | 'cluster' | 'node';

const SCOPE_FLAGS: Record<CollectorScope, string> = {
  both: '',
  cluster: ' -C',
  node: ' -N'
};

// Thrown internally when a run is cancelled, so the collect can tell a
// cancellation apart from a real failure (and skip the completed/success path).
export class BundleCancelledError extends Error {
  constructor() {
    super('cancelled');
    this.name = 'BundleCancelledError';
  }
}

export function isBundleCancelled(err: any): boolean {
  return err instanceof BundleCancelledError || err?.name === 'BundleCancelledError';
}

function checkCancelled(signal?: AbortSignal): void {
  if (signal?.aborted) {
    throw new BundleCancelledError();
  }
}

function logCollectorPodSpec(
  nodeName: string,
  podName: string,
  days: number,
  registry: string,
  obfuscate: boolean,
  scope: CollectorScope
): any {
  const image = registry ? `${registry}/${LOG_COLLECTOR_IMAGE}` : LOG_COLLECTOR_IMAGE;

  return {
    apiVersion: 'v1',
    kind: 'Pod',
    metadata: { name: podName, namespace: LOG_COLLECTOR_NAMESPACE },
    spec: {
      nodeName,
      hostNetwork: true,
      hostPID: true,
      hostIPC: true,
      restartPolicy: 'Never',
      tolerations: [{ operator: 'Exists' }],
      volumes: [
        { name: 'host-root', hostPath: { path: '/' } },
        { name: BUNDLE_VOLUME_NAME, emptyDir: { sizeLimit: BUNDLE_STORAGE_LIMIT } }
      ],
      containers: [
        {
          name: LOG_COLLECTOR_CONTAINER,
          image,
          command: [
            'bash',
            '-c',
            `rancher2_logs_collector.sh -D -s ${days}${obfuscate ? ' -o' : ''}${SCOPE_FLAGS[scope]} -d ${BUNDLE_HOST_PATH}`
          ],
          resources: {
            requests: { 'ephemeral-storage': '1Gi', memory: '250Mi' },
            limits: { 'ephemeral-storage': BUNDLE_STORAGE_LIMIT, memory: '1Gi' }
          },
          volumeMounts: [
            { name: 'host-root', mountPath: HOST_MOUNT_PATH },
            { name: BUNDLE_VOLUME_NAME, mountPath: BUNDLE_MOUNT_PATH }
          ]
        }
      ]
    }
  };
}

async function getOperatorApp(model: any): Promise<any | null> {
  const apps = await model.$dispatch('management/findAll', { type: CATALOG.APP, opt: { force: true } }, { root: true });
  const app = apps?.find((item: any) => item.id.includes(SR_CHARTS.OPERATOR) && !item.id.includes(SR_CHARTS.CRD));

  if (!app) {
    return null;
  }

  await app.fetchValues(true);

  return app;
}

function parseConcurrency(raw: any): number {
  const concurrency = Math.floor(Number(raw));

  return Number.isFinite(concurrency) && concurrency >= 1 ? concurrency : DEFAULT_LOG_DOWNLOADS_CONCURRENCY;
}

export interface LogDownloadsSettings {
  registry: string;
  concurrency: number;
}

// Registry and node-download concurrency, read from the operator chart's values
// (user values win over the chart defaults). `concurrency` comes from
// logDownloads.concurrency: the chart's default is 2, and 2 is also the fallback
// when the chart carries no such value.
export async function getLogDownloadsSettings(model: any): Promise<LogDownloadsSettings> {
  try {
    const app = await getOperatorApp(model);

    if (!app) {
      return { registry: '', concurrency: DEFAULT_LOG_DOWNLOADS_CONCURRENCY };
    }

    const userValues = app.values || {};
    const chartValues = app.chartValues || {};
    const registry = userValues.global?.cattle?.systemDefaultRegistry || userValues.global?.systemDefaultRegistry || '';
    const raw = userValues.logDownloads?.concurrency ?? chartValues.logDownloads?.concurrency;

    return { registry, concurrency: parseConcurrency(raw) };
  } catch (err) {
    console.error('[SR] log downloads settings lookup failed:', err);

    return { registry: '', concurrency: DEFAULT_LOG_DOWNLOADS_CONCURRENCY };
  }
}

function podUrl(clusterId: string, id: string): string {
  return `/k8s/clusters/${encodeURIComponent(clusterId)}/v1/pods/${id}`;
}

// Resolves to null while the pod doesn't exist (404).
async function getPod(model: any, url: string): Promise<any | null> {
  try {
    return await model.$dispatch('request', { url });
  } catch (err: any) {
    if ((err?.status || err?._status) === 404) {
      return null;
    }
    throw err;
  }
}

async function fetchPodLog(model: any, pod: any): Promise<string> {
  const url = addParams(`${pod.links.view}/log`, { container: LOG_COLLECTOR_CONTAINER });
  const res = await model.$dispatch('request', { url, responseType: 'text' });

  return typeof res?.data === 'string' ? res.data : '';
}

async function waitForTarball(
  model: any,
  url: string,
  pod: any,
  timeoutMs = 900000,
  signal?: AbortSignal
): Promise<string | null> {
  const start = Date.now();
  let seen = 0;
  let consecutiveLogFailures = 0;
  const MAX_CONSECUTIVE_LOG_FAILURES = 5;
  let consecutiveStatusFailures = 0;
  const MAX_CONSECUTIVE_STATUS_FAILURES = 5;

  while (Date.now() - start < timeoutMs) {
    // checked first, so an in-flight cancel wins over a fetch error it causes
    checkCancelled(signal);
    let log = '';
    try {
      log = await fetchPodLog(model, pod);
      consecutiveLogFailures = 0;
    } catch {
      consecutiveLogFailures++;
      if (consecutiveLogFailures >= MAX_CONSECUTIVE_LOG_FAILURES) {
        throw new Error(`Lost contact with pod ${pod.id} logs (node may be unreachable)`);
      }
    }
    if (log.length > seen) {
      console.log('[SR][collector]', log.slice(seen).trimEnd());
      seen = log.length;
    }
    const match = log.match(/\/host(\/\S+\.tar\.gz)/);
    if (match) {
      return `/host${match[1]}`;
    }

    let freshPod: any;
    try {
      // A failed log fetch above is ambiguous (container not started yet vs. pod
      // gone), so confirm the pod itself still exists before continuing to poll.
      freshPod = await getPod(model, url);
      consecutiveStatusFailures = 0;
    } catch (err: any) {
      consecutiveStatusFailures++;
      if (consecutiveStatusFailures >= MAX_CONSECUTIVE_STATUS_FAILURES) {
        throw new Error(`Lost contact with pod ${pod.id}: ${err?.message || err?._statusText || String(err)}`, {
          cause: err
        });
      }
    }
    if (freshPod === null) {
      throw new Error(`Pod ${pod.id} no longer exists`);
    }
    if (freshPod?.status?.phase && freshPod.status.phase !== 'Running') {
      // restartPolicy is Never, so once the container leaves Running without
      // having printed a tarball path, it never will. Exceeding the storage limit
      // shows up here as an eviction, so pass the reason on.
      const reason = freshPod.status.reason
        ? `: ${freshPod.status.reason} ${freshPod.status.message || ''}`.trim()
        : '';

      throw new Error(`Pod ${pod.id} exited with phase ${freshPod.status.phase} before producing a tarball${reason}`);
    }

    await new Promise((resolve) => setTimeout(resolve, 5000));
  }
  return null;
}

function execCollect(pod: any, command: string[], signal?: AbortSignal): Promise<Blob> {
  return new Promise((resolve, reject) => {
    if (signal?.aborted) {
      reject(new BundleCancelledError());
      return;
    }
    const base = pod?.links?.view;
    if (!base) {
      reject(new Error('pod has no exec (links.view) endpoint'));
      return;
    }

    // addParams' QueryParams type only allows string values, so pass the flags as
    // strings. `command` is repeated once per argument, which addParam handles.
    const url = addParam(
      addParams(`${base.replace(/^http/, 'ws')}/exec`, {
        container: LOG_COLLECTOR_CONTAINER,
        stdout: '1',
        stdin: '0',
        stderr: '1',
        tty: '0'
      }),
      'command',
      command
    );

    const socket = new Socket(url, false, 0, 'base64.channel.k8s.io');
    let parts: BlobPart[] = [];
    let pending = 0;

    socket.addEventListener(EVENT_MESSAGE, (e: any) => {
      const channel = e.detail.data.substr(0, 1);
      const payload = e.detail.data.substr(1);
      if (`${channel}` === '1') {
        // stdout: each frame's payload is base64 of raw bytes -> decode to bytes
        const bin = atob(payload);
        const bytes = new Uint8Array(bin.length);
        for (let i = 0; i < bin.length; i++) {
          bytes[i] = bin.charCodeAt(i);
        }
        parts.push(bytes);
        pending += bytes.length;
        if (pending >= BLOB_FOLD_BYTES) {
          parts = [new Blob(parts)];
          pending = 0;
        }
      } else if (`${channel}` === '2') {
        console.warn('[SR][collector:stderr]', base64Decode(payload));
      } else if (`${channel}` === '3') {
        console.log('[SR][collector:status]', base64Decode(payload));
      }
    });
    let settled = false;
    const finish = (fn: () => void) => {
      if (settled) {
        return;
      }
      settled = true;
      fn();
    };

    socket.addEventListener(EVENT_DISCONNECTED, () => {
      // A cancel closes the socket through the abort listener below; the same
      // event also fires when cat exits on its own, so tell the two apart here
      // — resolving a truncated Blob on cancel would save a broken tarball.
      if (signal?.aborted) {
        finish(() => reject(new BundleCancelledError()));
      } else {
        finish(() => resolve(new Blob(parts, { type: 'application/gzip' })));
      }
    });
    socket.addEventListener(EVENT_CONNECT_ERROR, (e: any) => {
      if (signal?.aborted) {
        finish(() => reject(new BundleCancelledError()));
      } else {
        finish(() => reject(e));
      }
    });

    if (signal) {
      signal.addEventListener(
        'abort',
        () => {
          // Closing the exec stream also kills the `cat` on the node; the pod
          // deletion in the collect's finally stops the collector itself.
          // The no-op callback only satisfies disconnect()'s typed signature;
          // disconnecting is what closes the stream.
          finish(() => reject(new BundleCancelledError()));
          socket.disconnect(() => {});
        },
        { once: true }
      );
    }

    socket.connect();
  });
}

// Reads the tarball and checks that all of it arrived: a connection that breaks looks the same
// as a cat that is done. The path is only printed once the tarball is complete, so its size no
// longer changes.
async function readTarball(model: any, pod: any, path: string, signal?: AbortSignal): Promise<Blob> {
  const output = (await (await execCollect(pod, ['stat', '-c', '%s', path], signal)).text()).trim();

  // The line break is not checked, so a size that was cut off only leads to the error below.
  if (!/^[1-9]\d*$/.test(output)) {
    throw new Error(t(model, 'sr.supportBundle.sizeUnknown'));
  }
  const size = Number(output);
  const data = await execCollect(pod, ['cat', path], signal);

  if (data.size !== size) {
    console.error(`[SR] incomplete tarball from ${pod.id}: ${data.size} of ${size} bytes`);
    throw new Error(t(model, 'sr.supportBundle.incomplete', { received: data.size, size }));
  }

  return data;
}

function buildFilename(tarballPath: string, nodeName: string): string {
  const original = tarballPath.split('/').pop() || '';
  // The script tags the archive with -cluster (or -node) when it collects only
  // one scope. Keep the -cluster marker on the downloaded name so the single
  // cluster-wide bundle of a multi-node run is recognizable.
  const scopeTag = /-cluster-\d{4}-/.test(original) ? '-cluster' : '';
  const timestamp = original.match(/-(\d{4}-\d{2}-\d{2}_\d{2}_\d{2}_\d{2}\.tar\.gz)$/);

  return timestamp ? `${nodeName}${scopeTag}-${timestamp[1]}` : original || `${nodeName}.tar.gz`;
}

function downloadBlob(blob: Blob, filename: string): void {
  const url = URL.createObjectURL(blob);
  const a = document.createElement('a');
  a.href = url;
  a.download = filename;
  document.body.appendChild(a);
  a.click();
  a.remove();
  URL.revokeObjectURL(url);
}

const PHASE_PROGRESS = {
  starting: 5,
  startingPod: 15,
  collecting: 50,
  downloading: 85,
  uploading: 90
};

export function t(model: any, key: string, args?: Record<string, any>): string {
  return model.$rootGetters['i18n/t'](key, args);
}

// Tracks one row in the Notification Center per node so progress stays visible
// (and survives page navigation) instead of blocking the UI with a modal.
async function notifyTask(model: any, id: string, title: string, message: string, progress: number): Promise<void> {
  await model.$dispatch(
    'notifications/add',
    {
      id,
      title,
      message,
      level: NotificationLevel.Task,
      progress
    },
    { root: true }
  );
}

async function updateTask(model: any, id: string, message: string, progress: number): Promise<void> {
  await model.$dispatch('notifications/update', { id, message, progress }, { root: true });
}

async function removeAddTask(
  model: any,
  completed: boolean,
  id: string,
  title: string,
  message: string
): Promise<void> {
  await model.$dispatch('notifications/remove', id, { root: true });
  const notification = completed
    ? { id, title, message, level: NotificationLevel.Success, progress: 100 }
    : { id, title, message, level: NotificationLevel.Error };
  await model.$dispatch('notifications/add', notification, { root: true });
}

async function completeTask(model: any, id: string, title: string, message: string): Promise<void> {
  await removeAddTask(model, true, id, title, message);
}

async function failTask(model: any, id: string, title: string, message: string): Promise<void> {
  await removeAddTask(model, false, id, title, message);
}

// A cancel is not an error, so it lands as a plain info notification instead
// of the red one failTask would show.
async function cancelTask(model: any, id: string, title: string, message: string): Promise<void> {
  await model.$dispatch('notifications/remove', id, { root: true });
  await model.$dispatch('notifications/add', { id, title, message, level: NotificationLevel.Info }, { root: true });
}

async function waitForPodRunning(model: any, url: string, timeoutMs = 120000, signal?: AbortSignal): Promise<any> {
  const start = Date.now();
  while (Date.now() - start < timeoutMs) {
    checkCancelled(signal);
    // null (404) until the Pod is registered by the API — keep polling
    const pod = await getPod(model, url);
    if (pod?.status?.phase === 'Running') {
      return pod;
    }
    await new Promise((resolve) => setTimeout(resolve, 2000));
  }
  return null;
}

export type BundleProgressState = 'queued' | 'running' | 'success' | 'error' | 'cancelled';

export interface BundleProgress {
  state: BundleProgressState;
  message: string;
  // Omitted to keep the progress the last report set (a cancel stops where it
  // stopped, instead of pretending the bar reached an end)
  progress?: number;
  filename?: string;
}

export interface DownloadSlotGate {
  // Resolves to the release function for one download slot: call it when the
  // download stream is done. Rejects with BundleCancelledError if the signal
  // aborts while waiting for a slot. `label` only names the node in the log.
  // eslint-disable-next-line no-unused-vars
  acquire(signal?: AbortSignal, onQueued?: () => Promise<void>, label?: string): Promise<() => void>;
}

interface DownloadSlotWaiter {
  signal?: AbortSignal;
  label?: string;
  onAbort?: () => void;
  // eslint-disable-next-line no-unused-vars
  resolve: (release: () => void) => void;
  // eslint-disable-next-line no-unused-vars
  reject: (err: any) => void;
}

// Limits how many bundle downloads stream at the same time. Waiters queue FIFO
// and are dropped when their signal aborts, so a cancel never waits for an
// active download to finish. `onQueued` is called only when the acquire has to
// wait for a slot, so the caller can report the queued phase before blocking.
export function createDownloadGate(slots: number): DownloadSlotGate {
  const waiters: DownloadSlotWaiter[] = [];
  let active = 0;

  const log = (label: string | undefined, message: string): void => {
    console.log(`[SR][download-gate] ${new Date().toISOString()} ${label || 'node'}: ${message}`);
  };

  const makeRelease = (label?: string): (() => void) => {
    let released = false;

    return () => {
      if (released) {
        return;
      }

      released = true;
      active--;
      log(label, `released slot (active ${active}/${slots})`);
      drain();
    };
  };

  function drain(): void {
    while (active < slots && waiters.length > 0) {
      const waiter = waiters.shift() as DownloadSlotWaiter;

      if (waiter.onAbort) {
        waiter.signal?.removeEventListener('abort', waiter.onAbort);
      }

      if (waiter.signal?.aborted) {
        waiter.reject(new BundleCancelledError());
        continue;
      }

      active++;
      log(waiter.label, `acquired slot after queue wait (active ${active}/${slots})`);
      waiter.resolve(makeRelease(waiter.label));
    }
  }

  return {
    async acquire(signal?: AbortSignal, onQueued?: () => Promise<void>, label?: string): Promise<() => void> {
      if (signal?.aborted) {
        throw new BundleCancelledError();
      }

      if (active < slots) {
        active++;
        log(label, `acquired slot (active ${active}/${slots})`);

        return makeRelease(label);
      }

      log(label, `queued (active ${active}/${slots})`);

      await onQueued?.();

      if (signal?.aborted) {
        throw new BundleCancelledError();
      }

      if (active < slots) {
        active++;
        log(label, `acquired slot after queue wait (active ${active}/${slots})`);

        return makeRelease(label);
      }

      return new Promise((resolve, reject) => {
        const waiter: DownloadSlotWaiter = { signal, label, resolve, reject };
        const onAbort = () => {
          const index = waiters.indexOf(waiter);

          if (index >= 0) {
            waiters.splice(index, 1);
          }

          reject(new BundleCancelledError());
        };

        waiter.onAbort = onAbort;
        signal?.addEventListener('abort', onAbort, { once: true });
        waiters.push(waiter);
      });
    }
  };
}

// Sends a collected bundle to a support case instead of saving it on the PC.
export interface BundleUpload {
  caseNumber: string;
  // `index` is the one of the node in the targets, `onSent` takes the number of bytes that arrived
  // eslint-disable-next-line no-unused-vars
  send: (index: number, file: File, onSent: (sent: number) => void) => Promise<void>;
}

export interface CollectBundleOptions {
  // Show progress in the Rancher Notification Center (Rancher 2.12+)
  notify?: boolean;
  // Called on every phase change, e.g. to render progress inline on a page
  // eslint-disable-next-line no-unused-vars
  onProgress?: (progress: BundleProgress) => void;
  // Pass -o to the collector to obfuscate IP addresses in the bundle
  obfuscate?: boolean;
  // Pass -C / -N to limit what the collector gathers on this node (see CollectorScope)
  scope?: CollectorScope;
  // Aborting stops the run between phases, and the collector pod is deleted
  // either way, so the collection on the node stops too. No download happens.
  signal?: AbortSignal;
  // Limits how many bundle downloads stream at once across nodes. Collection
  // itself is not limited; waits for a slot report 'queued' in the meantime.
  downloadGate?: DownloadSlotGate;
  // Upload the bundle instead of saving it. The download slot is kept until it has arrived, so
  // that only a few bundles are in the memory of the browser at once.
  upload?: BundleUpload;
  // The index of the node, for upload.send
  index?: number;
}

// The progress of an upload, which fills the rest of the bar after the bundle has been collected.
export function uploadProgress(
  ctx: any,
  caseNumber: string,
  sent: number,
  size: number
): { percent: number; progress: number; message: string } {
  const percent = size ? Math.floor((sent / size) * 100) : 0;

  return {
    percent,
    progress: PHASE_PROGRESS.uploading + Math.floor((percent * (100 - PHASE_PROGRESS.uploading)) / 100),
    message: t(ctx, 'sr.supportBundle.phaseUploading', { number: caseNumber, percent })
  };
}

// Collects a support bundle from one node of `cluster` (a management.cattle.io.cluster
// model) and saves it on the PC, or uploads it to a support case. `ctx` is
// anything with $dispatch and $rootGetters: a resource model, or storeContext() for a page.
export async function collectNodeBundle(
  ctx: any,
  cluster: any,
  nodeName: string,
  logDays: number,
  imageRegistry: string,
  opts: CollectBundleOptions = {}
): Promise<void> {
  const {
    notify = true,
    onProgress,
    obfuscate = false,
    scope = 'both',
    signal,
    downloadGate,
    upload,
    index = 0
  } = opts;
  const podName = `log-collector-${nodeName}-${Math.random().toString(36).slice(2, 7)}`;
  const podId = `${LOG_COLLECTOR_NAMESPACE}/${podName}`;
  const title = t(ctx, 'sr.supportBundle.taskTitle', { node: nodeName });
  const url = podUrl(cluster?.id, podId);
  let created = false;

  const report = async (message: string, progress: number, first = false): Promise<void> => {
    onProgress?.({ state: 'running', message, progress });
    if (notify) {
      await (first ? notifyTask(ctx, podName, title, message, progress) : updateTask(ctx, podName, message, progress));
    }
  };

  // A node waiting for a download slot is queued: the row shows the queued
  // state, and the Notification Center task keeps the collecting progress with
  // the queued message.
  const reportQueued = async (message: string, progress: number): Promise<void> => {
    onProgress?.({ state: 'queued', message, progress });
    if (notify) {
      await updateTask(ctx, podName, message, progress);
    }
  };

  const sendBundle = async (file: File, { caseNumber, send }: BundleUpload): Promise<void> => {
    let shown = -1;
    const show = (sent: number) => {
      const { percent, progress, message } = uploadProgress(ctx, caseNumber, sent, file.size);

      // Thousands of parts, but only a new percentage is worth showing. 100 is shown as success.
      if (percent !== shown && percent < 100) {
        shown = percent;
        report(message, progress).catch((e) => console.warn('[SR] could not show the upload progress:', e));
      }
    };

    show(0);
    try {
      await send(index, file, show);
    } catch (err) {
      checkCancelled(signal);
      throw err;
    }
  };

  await report(t(ctx, 'sr.supportBundle.phaseStarting'), PHASE_PROGRESS.starting, true);

  try {
    checkCancelled(signal);
    console.log(`[SR] creating log collector pod ${podId} on node ${nodeName} (cluster ${cluster?.id})`);
    await cluster.doAction('apply', {
      yaml: jsyaml.dump(logCollectorPodSpec(nodeName, podName, logDays, imageRegistry, obfuscate, scope)),
      defaultNamespace: LOG_COLLECTOR_NAMESPACE
    });
    created = true;

    await report(t(ctx, 'sr.supportBundle.phaseStartingPod'), PHASE_PROGRESS.startingPod);
    const pod = await waitForPodRunning(ctx, url, 120000, signal);
    if (!pod) {
      throw new Error(`Pod did not reach Running state in time: ${podId}`);
    }

    console.log(`[SR] collecting; waiting for the tarball path in the pod log for node ${nodeName}...`);
    await report(t(ctx, 'sr.supportBundle.phaseCollecting'), PHASE_PROGRESS.collecting);
    const tarballPath = await waitForTarball(ctx, url, pod, 900000, signal);
    if (!tarballPath) {
      throw new Error(`Collector did not report a tarball in time for node ${nodeName}`);
    }

    console.log(`[SR] downloading tarball from pod for node ${nodeName}:`, tarballPath);

    let releaseDownloadSlot: (() => void) | undefined;

    try {
      if (downloadGate) {
        releaseDownloadSlot = await downloadGate.acquire(
          signal,
          async () => {
            console.log(`[SR] waiting for a download slot for node ${nodeName}...`);
            await reportQueued(t(ctx, 'sr.supportBundle.phaseQueued'), PHASE_PROGRESS.collecting);
          },
          nodeName
        );
      }

      await report(
        t(ctx, upload ? 'sr.supportBundle.phaseReceiving' : 'sr.supportBundle.phaseDownloading'),
        PHASE_PROGRESS.downloading
      );
      const data = await readTarball(ctx, pod, tarballPath, signal);
      const filename = buildFilename(tarballPath, nodeName);

      if (upload) {
        await sendBundle(new File([data], filename), upload);
      } else {
        downloadBlob(data, filename);
      }
      releaseDownloadSlot?.();
      releaseDownloadSlot = undefined;
      console.log(`[SR] ${upload ? 'uploaded' : 'downloaded'} ${filename} (${data.size} bytes)`);

      const message = upload
        ? t(ctx, 'sr.supportBundle.uploaded', { filename, number: upload.caseNumber })
        : t(ctx, 'sr.supportBundle.completed', { filename });
      onProgress?.({ state: 'success', message, progress: 100, filename });
      if (notify) {
        await completeTask(ctx, podName, title, message);
      }
    } finally {
      releaseDownloadSlot?.();
    }
  } catch (err: any) {
    if (isBundleCancelled(err)) {
      console.log(`[SR] support bundle collection cancelled for node ${nodeName}`);
      const message = t(ctx, upload ? 'sr.supportBundle.uploadCancelled' : 'sr.supportBundle.cancelled');
      onProgress?.({ state: 'cancelled', message });
      if (notify) {
        await cancelTask(ctx, podName, title, message);
      }
    } else {
      console.error(`[SR] support bundle collection failed for node ${nodeName}:`, err);
      const message = t(ctx, 'sr.supportBundle.failed', { error: err?.message || String(err) });
      onProgress?.({ state: 'error', message, progress: 100 });
      if (notify) {
        await failTask(ctx, podName, title, message);
      }
    }
  } finally {
    if (created) {
      try {
        console.log('[SR] deleting log collector pod:', podId);
        await ctx.$dispatch('request', { url, method: 'delete' });
      } catch (e) {
        console.error('[SR] failed to delete log collector pod:', podId, e);
      }
    }
  }
}

export interface NodeBundleTarget {
  nodeName: string;
  scope: CollectorScope;
}

export interface CollectNodeBundlesOptions {
  // Show progress in the Rancher Notification Center (Rancher 2.12+)
  notify?: boolean;
  // Pass -o to the collector to obfuscate IP addresses in the bundle
  obfuscate?: boolean;
  // Aborting stops every node between phases; collector pods are deleted
  // either way, so collection on the nodes stops too. No download happens.
  signal?: AbortSignal;
  // Max nodes downloading their bundles at the same time. Collection itself
  // runs on all nodes in parallel. Defaults to DEFAULT_LOG_DOWNLOADS_CONCURRENCY.
  concurrency?: number;
  // Upload the bundles to a support case instead of saving them on the PC
  upload?: BundleUpload;
  // Called for every phase change of a node, with its index in targets. A node
  // waiting for a download slot reports 'queued' first, after its collection has
  // finished.
  // eslint-disable-next-line no-unused-vars
  onProgress?: (index: number, progress: BundleProgress) => void;
}

// Collects bundles for several nodes of `cluster`. Collection on every node
// runs concurrently; only the bundle downloads (their exec streams) are limited
// to `concurrency` at a time, and nodes waiting for a download slot report
// 'queued' until one frees up. The queue wait sits outside the collector's own
// timeout, which starts when the node's pod is created.
export async function collectNodeBundles(
  ctx: any,
  cluster: any,
  targets: NodeBundleTarget[],
  logDays: number,
  imageRegistry: string,
  opts: CollectNodeBundlesOptions = {}
): Promise<void> {
  const { notify = true, obfuscate = false, signal, concurrency, upload, onProgress } = opts;
  const downloadGate = createDownloadGate(parseConcurrency(concurrency));

  await Promise.all(
    targets.map((target, index) =>
      collectNodeBundle(ctx, cluster, target.nodeName, logDays, imageRegistry, {
        notify,
        obfuscate,
        scope: target.scope,
        signal,
        downloadGate,
        upload,
        index,
        onProgress: (p) => onProgress?.(index, p)
      })
    )
  );
}

// Adapts the root Vuex store to the $dispatch/$rootGetters interface the
// collector uses on resource models, so pages can call collectNodeBundle().
export function storeContext(store: any): any {
  return {
    $rootGetters: store.getters,
    $dispatch: (action: string, payload: any, opts?: { root?: boolean }) =>
      store.dispatch(opts?.root ? action : `management/${action}`, payload)
  };
}

export function hasNotificationCenter(resource: any): boolean {
  const parsed = rancherVersion(resource.$rootGetters).match(/^v?(\d+)\.(\d+)/);

  if (!parsed) {
    return true;
  }

  const [major, minor] = parsed.slice(1).map(Number);

  return major > 2 || (major === 2 && minor >= 12);
}

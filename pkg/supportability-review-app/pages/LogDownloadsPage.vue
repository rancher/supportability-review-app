<script>
import { reactive } from 'vue';
import { MANAGEMENT } from '@shell/config/types';
import Loading from '@shell/components/Loading';
import LabeledSelect from '@shell/components/form/LabeledSelect';
import { LabeledInput } from '@components/Form/LabeledInput';
import { Checkbox } from '@components/Form/Checkbox';
import { Banner } from '@components/Banner';
import CaseUploadDialog from '../components/CaseUploadDialog';
import {
  collectNodeBundles,
  getLogDownloadsSettings,
  hasNotificationCenter,
  storeContext,
  t as translate,
  uploadProgress
} from '../utils/support-bundle';
import { MAX_ATTACHMENT_BYTES, attachFile } from '../utils/case-attachment';

const ALL_NODES = '__all__';
const DEFAULT_DAYS = 7;
const MAX_DAYS = 365;
const DEFAULT_OBFUSCATE = true;

// The settings and the run in progress live at module scope, outside the
// component. A download keeps running when the page is navigated away from
// (leaving only destroys the component, not the async work), so reopening the
// page shows the settings it was started with and its progress, Download stays
// disabled until the run finishes, and Cancel can stop a run that was started
// before the page was reopened. A browser reload still resets it.
const pageState = reactive({
  running: false,
  cancelling: false,
  clusterId: null,
  nodeName: null,
  days: DEFAULT_DAYS,
  obfuscate: DEFAULT_OBFUSCATE,
  // Set when the bundles go to a support case instead of the PC
  caseNumber: null,
  // A run whose upload failed keeps its bundle in `file`, to try again without collecting
  runs: []
});

// Not part of the reactive state: the page only needs to know running /
// cancelling, and abort() works without being tracked.
let controller = null;

function isReady(node) {
  return (node.status?.conditions || []).some((c) => c.type === 'Ready' && c.status === 'True');
}

function isControlPlane(node) {
  const labels = node.metadata?.labels || {};

  return (
    labels['node-role.kubernetes.io/control-plane'] === 'true' || labels['node-role.kubernetes.io/master'] === 'true'
  );
}

function nodeRoles(node) {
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

export default {
  name: 'LogDownloadsPage',

  components: { Loading, LabeledSelect, LabeledInput, Checkbox, Banner, CaseUploadDialog },

  data() {
    return {
      pageState,
      showUpload: false,
      clusters: [],
      nodes: [],
      nodesLoading: false,
      nodesError: null,
      // guards against a slow node list overwriting the one for a newer selection
      nodesRequest: 0
    };
  },

  async fetch() {
    const clusters = await this.$store.dispatch('management/findAll', { type: MANAGEMENT.CLUSTER });

    this.clusters = (clusters || []).filter((c) => c.state === 'active');

    const requested = this.$route.query?.cluster;
    const keepFailed = this.canRetryUpload && (!requested || requested === pageState.clusterId);

    if (pageState.running || keepFailed) {
      // Reopened while a download started before leaving the page is still
      // running, or a failed upload can be tried again: keep its
      // selection, settings and progress, just refresh the node list so the
      // node select shows labels instead of the bare value.
      if (pageState.clusterId) {
        this.loadNodes(pageState.clusterId, { defaultNode: false });
      }

      return;
    }

    const initial =
      (requested && this.clusters.find((c) => c.id === requested)) ||
      this.clusters.find((c) => c.isLocal) ||
      this.clusters[0];

    if (initial) {
      this.selectCluster(initial.id);
    }
  },

  computed: {
    ctx() {
      return storeContext(this.$store);
    },

    notify() {
      return hasNotificationCenter(this.ctx);
    },

    cluster() {
      return this.clusters.find((c) => c.id === pageState.clusterId);
    },

    clusterOptions() {
      return this.clusters.map((c) => ({
        value: c.id,
        label: this.t('sr.logDownloads.clusterOption', {
          name: c.nameDisplay,
          provider: c.provisionerDisplay,
          version: c.kubernetesVersion
        })
      }));
    },

    nodeOptions() {
      if (!this.nodes.length) {
        return [];
      }

      const ready = this.nodes.filter(isReady).length;
      const options = [
        {
          value: ALL_NODES,
          label: this.t('sr.logDownloads.allNodes', { ready, total: this.nodes.length })
        }
      ];

      this.nodes.forEach((n) => {
        const name = n.metadata.name;

        options.push({
          value: name,
          label: this.t('sr.logDownloads.nodeOption', {
            name,
            roles: nodeRoles(n)
              .map((r) => this.t(`sr.logDownloads.${r}`))
              .join(' + '),
            status: this.t(isReady(n) ? 'sr.logDownloads.ready' : 'sr.logDownloads.notReady')
          })
        });
      });

      return options;
    },

    targetNodes() {
      if (pageState.nodeName === ALL_NODES) {
        return this.nodes;
      }

      return pageState.nodeName
        ? [this.nodes.find((n) => n.metadata.name === pageState.nodeName) || { metadata: { name: pageState.nodeName } }]
        : [];
    },

    targetLabel() {
      if (!this.cluster || !pageState.nodeName) {
        return '';
      }

      return this.t('sr.logDownloads.target', {
        cluster: this.cluster.nameDisplay,
        node: pageState.nodeName === ALL_NODES ? this.t('sr.logDownloads.allNodesShort') : pageState.nodeName
      });
    },

    finished() {
      return (
        pageState.runs.length > 0 &&
        pageState.runs.every((r) => r.state === 'success' || r.state === 'error' || r.state === 'cancelled')
      );
    },

    canRetryUpload() {
      return !pageState.running && pageState.runs.some((r) => r.file);
    },

    // The number of days that will be used, whatever is in the input
    days() {
      return Math.min(MAX_DAYS, Math.max(1, Math.floor(Number(pageState.days)) || DEFAULT_DAYS));
    },

    canDownload() {
      return !pageState.running && !!this.cluster && this.targetNodes.length > 0;
    },

    // Static: cluster and node are always preselected, so every step is shown as done.
    steps() {
      return ['sr.logDownloads.stepCluster', 'sr.logDownloads.stepNode', 'sr.logDownloads.stepDownload'];
    }
  },

  methods: {
    selectCluster(id) {
      if (pageState.running) {
        return;
      }

      pageState.clusterId = id;
      pageState.nodeName = null;
      this.nodes = [];
      this.nodesError = null;
      pageState.runs = [];

      this.loadNodes(id);
    },

    async loadNodes(id, { defaultNode = true } = {}) {
      if (!id) {
        return;
      }

      const request = ++this.nodesRequest;

      this.nodesLoading = true;
      try {
        const res = await this.$store.dispatch('management/request', {
          url: `/k8s/clusters/${encodeURIComponent(id)}/v1/nodes`
        });

        if (request !== this.nodesRequest) {
          return;
        }

        // The collector runs a bash script, so it can only be scheduled on Linux nodes.
        this.nodes = (res?.data || [])
          .filter((n) => n.metadata?.labels?.['kubernetes.io/os'] !== 'windows')
          .sort((a, b) => a.metadata.name.localeCompare(b.metadata.name));

        if (defaultNode && !pageState.running) {
          pageState.nodeName = this.nodes.length ? ALL_NODES : null;
        }
      } catch (err) {
        if (request === this.nodesRequest) {
          this.nodesError = err?.message || err?._statusText || String(err);
        }
      } finally {
        if (request === this.nodesRequest) {
          this.nodesLoading = false;
        }
      }
    },

    selectNode(name) {
      if (pageState.running) {
        return;
      }

      pageState.nodeName = name;
      pageState.runs = [];
    },

    reset() {
      const initial = this.clusters.find((c) => c.isLocal) || this.clusters[0];

      pageState.days = DEFAULT_DAYS;
      pageState.obfuscate = DEFAULT_OBFUSCATE;
      this.selectCluster(initial?.id || null);
    },

    download() {
      return this.collect(null);
    },

    upload(caseNumber) {
      this.showUpload = false;

      return this.collect(caseNumber);
    },

    // Collects the bundles and saves them on the PC, or uploads them when there is a case number.
    async collect(caseNumber) {
      if (!this.canDownload) {
        return;
      }

      const days = this.days;
      const cluster = this.cluster;
      const nodes = [...this.targetNodes];
      // The run outlives this component when the page is navigated away
      // from, so it must not touch the instance once started.
      const ctx = this.ctx;
      const notify = this.notify;
      const obfuscate = pageState.obfuscate;

      // With several nodes targeted, collect the cluster information once
      // instead of repeating it in every bundle: the designated node (a ready
      // control-plane node if there is one) collects both scopes (-C -N), and
      // every other node collects node information only (-N). No node's own
      // information is lost, and the cluster information appears exactly once.
      let clusterScopeNode = null;

      if (nodes.length > 1) {
        const controlPlanes = nodes.filter(isControlPlane);

        clusterScopeNode = controlPlanes.find(isReady) || nodes.find(isReady) || controlPlanes[0] || nodes[0];
      }

      const scopeFor = (node) => (!clusterScopeNode || node === clusterScopeNode ? 'both' : 'node');

      const scopeLabelKeys = {
        cluster: 'sr.logDownloads.scopeCluster',
        node: 'sr.logDownloads.scopeNode',
        both: 'sr.logDownloads.scopeBoth'
      };

      pageState.days = days;
      pageState.running = true;
      pageState.cancelling = false;
      pageState.caseNumber = caseNumber;
      controller = new AbortController();
      const { signal } = controller;
      pageState.runs = nodes.map((node) => ({
        node: node.metadata.name,
        scopeLabel: this.t(scopeLabelKeys[scopeFor(node)]),
        state: 'running',
        message: this.t('sr.supportBundle.phaseStarting'),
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
            notify,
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
                        pageState.runs[i] = { ...pageState.runs[i], file };
                      }
                      throw err;
                    }
                  }
                }
              : undefined,
            onProgress: (i, p) => {
              pageState.runs[i] = { ...pageState.runs[i], ...p };
            }
          }
        );
      } finally {
        pageState.running = false;
        pageState.cancelling = false;
        controller = null;
      }
    },

    // Sends the bundles again whose upload failed, one after the other. Like collect(), it must
    // not touch the instance once started.
    async retryUpload() {
      if (!this.canRetryUpload) {
        return;
      }

      const ctx = this.ctx;
      const { caseNumber, runs } = pageState;
      const update = (i, change) => {
        runs[i] = { ...runs[i], ...change };
      };
      const failed = runs.map((run, i) => ({ i, file: run.file })).filter(({ file }) => file);

      pageState.running = true;
      pageState.cancelling = false;
      controller = new AbortController();
      const { signal } = controller;
      const show = (i, file, sent) => {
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
        } catch (err) {
          // Still there after a cancel as well: the bundle has already been collected
          update(i, {
            state: signal.aborted ? 'cancelled' : 'error',
            message: signal.aborted
              ? translate(ctx, 'sr.supportBundle.uploadCancelled')
              : translate(ctx, 'sr.supportBundle.failed', { error: err?.message || String(err) })
          });
        }
      }
      pageState.running = false;
      pageState.cancelling = false;
      controller = null;
    },

    // Stops every run of the current download: each collect notices the abort
    // between its steps, and its cleanup deletes the collector pod, which also
    // ends the collection script on the node. Nothing is downloaded. The rows
    // settle as cancelled (or stay success where the bundle already arrived),
    // and running clears when the last collect finishes its cleanup.
    cancel() {
      if (!pageState.running || pageState.cancelling) {
        return;
      }

      pageState.cancelling = true;
      controller?.abort();
    }
  }
};
</script>

<template>
  <Loading v-if="$fetchState.pending" />
  <div v-else class="sr-log-downloads">
    <div class="header">
      <h1>{{ t('sr.logDownloads.title') }}</h1>
    </div>

    <Banner color="info" class="sr-banner">
      <span>{{ t('sr.logDownloads.banner') }}</span>
    </Banner>
    <Banner v-if="!notify" color="warning" class="sr-banner">
      <span>{{ t('sr.logDownloads.noNotificationCenter') }}</span>
    </Banner>

    <div class="wizard">
      <div class="stepper">
        <div v-for="(step, i) in steps" :key="step" class="step done">
          <span class="step-num">{{ i + 1 }}</span>
          <span>{{ t(step) }}</span>
        </div>
      </div>

      <div class="body">
        <div class="field">
          <LabeledSelect
            :value="pageState.clusterId"
            :options="clusterOptions"
            :label="t('sr.logDownloads.clusterLabel')"
            :disabled="pageState.running"
            :searchable="true"
            required
            data-testid="sr-log-downloads-cluster"
            @update:value="selectCluster" />
          <p class="hint">{{ t('sr.logDownloads.clusterHint') }}</p>
        </div>

        <div class="field">
          <LabeledSelect
            :value="pageState.nodeName"
            :options="nodeOptions"
            :label="t('sr.logDownloads.nodeLabel')"
            :loading="nodesLoading"
            :disabled="pageState.running || !cluster"
            :searchable="true"
            required
            data-testid="sr-log-downloads-node"
            @update:value="selectNode" />
          <p v-if="nodesError" class="hint text-error">
            {{ t('sr.logDownloads.nodesLoadFailed', { error: nodesError }) }}
          </p>
          <p v-else-if="cluster && !nodesLoading && !nodes.length" class="hint text-warning">
            {{ t('sr.logDownloads.noNodes') }}
          </p>
          <p v-else class="hint">{{ t('sr.logDownloads.nodeHint') }}</p>
        </div>

        <div class="field days">
          <LabeledInput
            v-model:value.number="pageState.days"
            type="number"
            min="1"
            max="365"
            :disabled="pageState.running"
            :label="t('sr.supportBundle.daysLabel')" />
          <Checkbox
            v-model:value="pageState.obfuscate"
            class="mt-10"
            :disabled="pageState.running"
            :label="t('sr.logDownloads.obfuscateLabel')" />
        </div>

        <div v-if="pageState.runs.length" class="status-box" :class="{ done: finished }">
          <strong v-if="pageState.caseNumber" data-testid="sr-log-downloads-case">
            {{ t('sr.logDownloads.caseNumber', { number: pageState.caseNumber }) }}
          </strong>
          <div v-for="run in pageState.runs" :key="run.node" class="status-row">
            <div class="status-title">
              <span>
                <i v-if="run.state === 'running'" class="icon icon-spinner icon-spin text-info" />
                <i v-else-if="run.state === 'queued'" class="icon icon-pause text-muted" />
                <i v-else-if="run.state === 'success'" class="icon icon-checkmark text-success" />
                <i v-else-if="run.state === 'error'" class="icon icon-error text-error" />
                <i v-else class="icon icon-x text-muted" />
                <strong>{{ run.node }}</strong>
                <span class="scope-tag">{{ run.scopeLabel }}</span>
              </span>
              <span class="pct">{{ run.progress }}%</span>
            </div>
            <div class="progress-track">
              <div class="progress-fill" :class="run.state" :style="{ width: `${run.progress}%` }" />
            </div>
            <div class="status-detail" :class="{ 'text-error': run.state === 'error' }">{{ run.message }}</div>
          </div>
        </div>
      </div>

      <div class="footer">
        <div class="target">{{ targetLabel }}</div>
        <div class="buttons">
          <button
            v-if="canRetryUpload"
            type="button"
            class="btn role-secondary"
            data-testid="sr-log-downloads-retry-upload"
            @click="retryUpload">
            {{ t('sr.logDownloads.retryUpload') }}
          </button>
          <button
            type="button"
            class="btn role-secondary"
            :disabled="!canDownload"
            data-testid="sr-log-downloads-upload"
            @click="showUpload = true">
            <i class="icon icon-upload" />
            {{ t('sr.logDownloads.upload') }}
          </button>
          <button type="button" class="btn role-secondary" :disabled="pageState.running" @click="reset">
            {{ t('sr.logDownloads.reset') }}
          </button>
          <button
            v-if="pageState.running"
            type="button"
            class="btn btn-cancel"
            :disabled="pageState.cancelling"
            data-testid="sr-log-downloads-cancel"
            @click="cancel">
            <i v-if="pageState.cancelling" class="icon icon-spinner icon-spin" />
            {{ t(pageState.cancelling ? 'sr.logDownloads.cancelling' : 'sr.logDownloads.cancel') }}
          </button>
          <button
            type="button"
            class="btn role-primary"
            :disabled="!canDownload"
            data-testid="sr-log-downloads-download"
            @click="download">
            <i class="icon icon-download" />
            {{ t('sr.logDownloads.download') }}
          </button>
        </div>
      </div>
    </div>

    <CaseUploadDialog
      v-if="showUpload"
      :target-label="targetLabel"
      :days="days"
      @close="showUpload = false"
      @start="upload" />
  </div>
</template>

<style lang="scss" scoped>
$wizard-width: 780px;

.sr-log-downloads {
  .header {
    margin-bottom: 20px;
  }

  .sr-banner {
    max-width: $wizard-width;
  }
}

.wizard {
  max-width: $wizard-width;
  border: 1px solid var(--border);
  border-radius: var(--border-radius);
  background-color: var(--body-bg);
  overflow: hidden;
}

.stepper {
  display: flex;
  background-color: var(--sortable-table-header-bg, var(--box-bg));
  border-bottom: 1px solid var(--border);

  .step {
    flex: 1;
    display: flex;
    align-items: center;
    gap: 10px;
    padding: 14px 20px;
    color: var(--muted);
    border-bottom: 3px solid transparent;

    &.done {
      color: var(--success);
      border-bottom-color: var(--success);
    }
  }

  .step-num {
    display: inline-flex;
    flex-shrink: 0;
    align-items: center;
    justify-content: center;
    width: 22px;
    height: 22px;
    border-radius: 50%;
    font-size: 12px;
    font-weight: bold;
    background-color: var(--border);
    color: var(--muted);
  }

  .step.done .step-num {
    background-color: var(--success);
    color: var(--success-text, var(--primary-text));
  }
}

.body {
  padding: 28px 30px;

  .field {
    margin-bottom: 24px;

    &.days {
      max-width: 300px;
    }
  }

  .hint {
    margin-top: 6px;
    font-size: 12px;
    color: var(--muted);

    &.text-error {
      color: var(--error);
    }

    &.text-warning {
      color: var(--warning);
    }
  }
}

.status-box {
  padding: 16px;
  border: 1px solid var(--border);
  border-radius: var(--border-radius);
  background-color: var(--box-bg);

  .status-row + .status-row {
    margin-top: 16px;
  }

  .status-title {
    display: flex;
    justify-content: space-between;
    align-items: center;

    .icon {
      margin-right: 6px;
    }

    .scope-tag {
      margin-left: 8px;
      font-size: 11px;
      color: var(--muted);
      border: 1px solid var(--border);
      border-radius: 3px;
      padding: 0 6px;
    }
  }

  .pct,
  .status-detail {
    font-family: monospace;
    font-size: 12px;
    color: var(--muted);
  }

  .status-detail.text-error {
    color: var(--error);
  }

  .progress-track {
    height: 6px;
    margin: 8px 0;
    border-radius: 3px;
    background-color: var(--border);
    overflow: hidden;
  }

  .progress-fill {
    height: 100%;
    background-color: var(--primary);
    transition: width 0.3s ease;

    &.success {
      background-color: var(--success);
    }

    &.error {
      background-color: var(--error);
    }

    &.cancelled {
      background-color: var(--muted);
    }
  }
}

.footer {
  display: flex;
  flex-wrap: wrap;
  justify-content: space-between;
  align-items: center;
  gap: 12px;
  padding: 16px 30px;
  border-top: 1px solid var(--border);
  background-color: var(--box-bg);

  .target {
    font-family: monospace;
    font-size: 12px;
    color: var(--muted);
  }

  .buttons {
    display: flex;
    gap: 10px;

    // role-primary is Rancher green, so the cancel button takes the theme's
    // blue --info instead (an explicit stop, not the main action)
    .btn-cancel {
      background-color: var(--info);
      color: var(--info-text, var(--lightest));

      &:hover,
      &:focus,
      &.focused {
        color: var(--info-text, var(--lightest));
        filter: brightness(0.9);
      }

      &:disabled {
        background-color: var(--info);
        color: var(--info-text, var(--lightest));
        opacity: 0.5;
      }
    }
  }
}
</style>

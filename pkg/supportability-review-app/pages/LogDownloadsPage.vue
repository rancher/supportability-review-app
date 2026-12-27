<script>
import { MANAGEMENT } from '@shell/config/types';
import Loading from '@shell/components/Loading';
import LabeledSelect from '@shell/components/form/LabeledSelect';
import { LabeledInput } from '@components/Form/LabeledInput';
import { Checkbox } from '@components/Form/Checkbox';
import { Banner } from '@components/Banner';
import CaseUploadDialog from '../components/CaseUploadDialog';
import {
  ALL_NODES,
  DEFAULT_DAYS,
  DEFAULT_OBFUSCATE,
  bundleRun,
  canRetryUpload,
  cancelBundleRun,
  clusterOptions,
  loadNodes,
  nodeOptions,
  retryBundleUpload,
  startBundleRun,
  targetLabel,
  validDays
} from '../utils/bundle-run';
import { hasNotificationCenter, storeContext } from '../utils/support-bundle';

export default {
  name: 'LogDownloadsPage',

  components: { Loading, LabeledSelect, LabeledInput, Checkbox, Banner, CaseUploadDialog },

  data() {
    return {
      // Shared with the run, which goes on without the page (utils/bundle-run.ts)
      pageState: bundleRun,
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
    const keepFailed = this.canRetryUpload && (!requested || requested === bundleRun.clusterId);

    if (bundleRun.running || keepFailed) {
      // Reopened while a download started before leaving the page is still
      // running, or a failed upload can be tried again: keep its
      // selection, settings and progress, just refresh the node list so the
      // node select shows labels instead of the bare value.
      if (bundleRun.clusterId) {
        this.loadNodes(bundleRun.clusterId, { defaultNode: false });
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
      return this.clusters.find((c) => c.id === bundleRun.clusterId);
    },

    clusterOptions() {
      return clusterOptions(this.clusters, (...args) => this.t(...args));
    },

    nodeOptions() {
      return nodeOptions(this.nodes, (...args) => this.t(...args));
    },

    targetNodes() {
      if (bundleRun.nodeName === ALL_NODES) {
        return this.nodes;
      }

      return bundleRun.nodeName
        ? [this.nodes.find((n) => n.metadata.name === bundleRun.nodeName) || { metadata: { name: bundleRun.nodeName } }]
        : [];
    },

    targetLabel() {
      return targetLabel(this.cluster, bundleRun.nodeName, (...args) => this.t(...args));
    },

    finished() {
      return (
        bundleRun.runs.length > 0 &&
        bundleRun.runs.every((r) => r.state === 'success' || r.state === 'error' || r.state === 'cancelled')
      );
    },

    canRetryUpload() {
      return canRetryUpload();
    },

    days() {
      return validDays(bundleRun.days);
    },

    canDownload() {
      return !bundleRun.running && !!this.cluster && this.targetNodes.length > 0;
    },

    // Static: cluster and node are always preselected, so every step is shown as done.
    steps() {
      return ['sr.logDownloads.stepCluster', 'sr.logDownloads.stepNode', 'sr.logDownloads.stepDownload'];
    }
  },

  methods: {
    selectCluster(id) {
      if (bundleRun.running) {
        return;
      }

      bundleRun.clusterId = id;
      bundleRun.nodeName = null;
      this.nodes = [];
      this.nodesError = null;
      bundleRun.runs = [];

      this.loadNodes(id);
    },

    async loadNodes(id, { defaultNode = true } = {}) {
      if (!id) {
        return;
      }

      const request = ++this.nodesRequest;

      this.nodesLoading = true;
      try {
        const nodes = await loadNodes(this.$store, id);

        if (request !== this.nodesRequest) {
          return;
        }

        this.nodes = nodes;

        if (defaultNode && !bundleRun.running) {
          bundleRun.nodeName = this.nodes.length ? ALL_NODES : null;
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
      if (bundleRun.running) {
        return;
      }

      bundleRun.nodeName = name;
      bundleRun.runs = [];
    },

    reset() {
      const initial = this.clusters.find((c) => c.isLocal) || this.clusters[0];

      bundleRun.days = DEFAULT_DAYS;
      bundleRun.obfuscate = DEFAULT_OBFUSCATE;
      this.selectCluster(initial?.id || null);
    },

    download() {
      return this.collect(null);
    },

    upload(caseNumber) {
      this.showUpload = false;

      return this.collect(caseNumber);
    },

    async collect(caseNumber) {
      if (!this.canDownload) {
        return;
      }

      await startBundleRun(
        this.ctx,
        {
          cluster: this.cluster,
          nodeName: bundleRun.nodeName,
          nodes: this.targetNodes,
          days: this.days,
          obfuscate: bundleRun.obfuscate
        },
        { caseNumber }
      );
    },

    retryUpload() {
      return retryBundleUpload(this.ctx);
    },

    cancel() {
      cancelBundleRun();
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

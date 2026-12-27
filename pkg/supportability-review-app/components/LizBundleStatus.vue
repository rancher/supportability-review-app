<script>
import { bundleRun, canRetryUpload, cancelBundleRun, retryBundleUpload } from '../utils/bundle-run';
import { storeContext } from '../utils/support-bundle';

// What becomes of the log bundles the user chose to attach to a case created on the Liz page.
export default {
  name: 'LizBundleStatus',

  data() {
    return { run: bundleRun };
  },

  computed: {
    canRetry() {
      return canRetryUpload();
    }
  },

  methods: {
    cancel() {
      cancelBundleRun();
    },

    retry() {
      return retryBundleUpload(storeContext(this.$store));
    },

    dismiss() {
      if (!bundleRun.running) {
        bundleRun.runs = [];
      }
    }
  }
};
</script>

<template>
  <div v-if="run.fromLiz && run.runs.length" class="liz-bundles" data-testid="sr-liz-bundles">
    <div class="liz-bundles-header">
      <strong>{{ t('sr.liz.case.bundles.title', { number: run.caseNumber }) }}</strong>
      <div class="liz-bundles-actions">
        <button
          v-if="run.running"
          type="button"
          class="btn role-secondary btn-sm"
          :disabled="run.cancelling"
          data-testid="sr-liz-bundles-cancel"
          @click="cancel">
          {{ t(run.cancelling ? 'sr.logDownloads.cancelling' : 'sr.logDownloads.cancel') }}
        </button>
        <template v-else>
          <button
            v-if="canRetry"
            type="button"
            class="btn role-secondary btn-sm"
            data-testid="sr-liz-bundles-retry"
            @click="retry">
            {{ t('sr.logDownloads.retryUpload') }}
          </button>
          <button type="button" class="btn role-secondary btn-sm" data-testid="sr-liz-bundles-dismiss" @click="dismiss">
            {{ t('sr.liz.case.close') }}
          </button>
        </template>
      </div>
    </div>
    <div v-if="run.running" class="liz-bundles-note">{{ t('sr.liz.case.bundles.keepOpen') }}</div>
    <div v-for="node in run.runs" :key="node.node" class="liz-bundles-node">
      <i v-if="node.state === 'running'" class="icon icon-spinner icon-spin text-info" />
      <i v-else-if="node.state === 'queued'" class="icon icon-pause text-muted" />
      <i v-else-if="node.state === 'success'" class="icon icon-checkmark text-success" />
      <i v-else-if="node.state === 'error'" class="icon icon-error text-error" />
      <i v-else class="icon icon-x text-muted" />
      <strong>{{ node.node }}</strong>
      <span :class="{ 'text-error': node.state === 'error' }">{{ node.message }}</span>
    </div>
  </div>
</template>

<style lang="scss" scoped>
.liz-bundles {
  max-height: 200px;
  padding: 10px 20px;
  overflow-y: auto;
  border-bottom: 1px solid var(--border);
  font-size: 13px;

  .liz-bundles-header {
    display: flex;
    justify-content: space-between;
    align-items: center;
  }

  .liz-bundles-actions {
    display: flex;
    gap: 8px;
  }

  .liz-bundles-note {
    color: var(--muted);
  }

  .liz-bundles-node {
    display: flex;
    align-items: baseline;
    gap: 6px;
    margin-top: 6px;
    overflow-wrap: anywhere;
  }
}
</style>

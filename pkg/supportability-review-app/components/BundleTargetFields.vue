<script>
import { MANAGEMENT } from '@shell/config/types';
import LabeledSelect from '@shell/components/form/LabeledSelect';
import { LabeledInput } from '@components/Form/LabeledInput';
import { Checkbox } from '@components/Form/Checkbox';
import {
  ALL_NODES,
  DEFAULT_DAYS,
  DEFAULT_OBFUSCATE,
  MAX_DAYS,
  clusterOptions,
  loadNodes,
  nodeOptions,
  validDays
} from '../utils/bundle-run';

// The fields that say which log bundles to collect. The clusters must be in the store already.
export default {
  name: 'BundleTargetFields',

  components: { LabeledSelect, LabeledInput, Checkbox },

  // update:target: a BundleTarget, or null while the selection is not complete
  emits: ['update:target'],

  data() {
    return {
      clusterId: null,
      nodeName: null,
      days: DEFAULT_DAYS,
      obfuscate: DEFAULT_OBFUSCATE,
      nodes: [],
      nodesLoading: false,
      nodesError: null,
      // guards against a slow node list overwriting the one for a newer selection
      nodesRequest: 0
    };
  },

  computed: {
    clusters() {
      return (this.$store.getters['management/all'](MANAGEMENT.CLUSTER) || []).filter((c) => c.state === 'active');
    },

    cluster() {
      return this.clusters.find((c) => c.id === this.clusterId);
    },

    clusterOptions() {
      return clusterOptions(this.clusters, (...args) => this.t(...args));
    },

    nodeOptions() {
      return nodeOptions(this.nodes, (...args) => this.t(...args));
    },

    target() {
      const nodes =
        this.nodeName === ALL_NODES ? this.nodes : this.nodes.filter((n) => n.metadata.name === this.nodeName);

      if (!this.cluster || !nodes.length) {
        return null;
      }

      return {
        cluster: this.cluster,
        nodeName: this.nodeName,
        nodes,
        days: validDays(this.days),
        obfuscate: this.obfuscate
      };
    }
  },

  watch: {
    target: {
      handler(target) {
        this.$emit('update:target', target);
      },
      immediate: true
    }
  },

  created() {
    // With several clusters the user chooses: the problem can be in any of them
    if (this.clusters.length === 1) {
      this.selectCluster(this.clusters[0].id);
    }
  },

  methods: {
    async selectCluster(id) {
      const request = ++this.nodesRequest;

      this.clusterId = id;
      this.nodeName = null;
      this.nodes = [];
      this.nodesError = null;
      this.nodesLoading = true;
      try {
        const nodes = await loadNodes(this.$store, id);

        if (request === this.nodesRequest) {
          this.nodes = nodes;
          this.nodeName = nodes.length ? ALL_NODES : null;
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
    }
  },

  MAX_DAYS
};
</script>

<template>
  <div class="bundle-target">
    <LabeledSelect
      :value="clusterId"
      :options="clusterOptions"
      :label="t('sr.logDownloads.clusterLabel')"
      :searchable="true"
      required
      data-testid="sr-bundle-target-cluster"
      @update:value="selectCluster" />
    <LabeledSelect
      v-model:value="nodeName"
      :options="nodeOptions"
      :label="t('sr.logDownloads.nodeLabel')"
      :loading="nodesLoading"
      :disabled="!cluster"
      :searchable="true"
      required
      data-testid="sr-bundle-target-node" />
    <div v-if="nodesError" class="text-error">
      {{ t('sr.logDownloads.nodesLoadFailed', { error: nodesError }, true) }}
    </div>
    <div v-else-if="cluster && !nodesLoading && !nodes.length" class="text-warning">
      {{ t('sr.logDownloads.noNodes') }}
    </div>
    <LabeledInput
      v-model:value.number="days"
      type="number"
      min="1"
      :max="$options.MAX_DAYS"
      :label="t('sr.supportBundle.daysLabel')"
      data-testid="sr-bundle-target-days" />
    <Checkbox v-model:value="obfuscate" :label="t('sr.logDownloads.obfuscateLabel')" />
  </div>
</template>

<style lang="scss" scoped>
.bundle-target {
  display: flex;
  flex-direction: column;
  gap: 10px;
}
</style>

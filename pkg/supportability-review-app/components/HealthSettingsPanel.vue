<script>
import { Banner } from '@components/Banner';
import { Checkbox } from '@components/Form/Checkbox';
import LabeledSelect from '@shell/components/form/LabeledSelect.vue';

// Wait this long after the last change before saving, so picking several clusters in
// a row saves once
const SAVE_DELAY_MS = 800;

// The Settings panel of the Health & Compliance Engine. Edits a copy of `value` and,
// with no Save button, emits `change` with it shortly after every valid change; the
// page stores it and reports back through `saveStatus`.
export default {
  name: 'HealthSettingsPanel',

  components: {
    Banner,
    Checkbox,
    LabeledSelect
  },

  props: {
    value: {
      type: Object,
      required: true
    },
    clusterOptions: {
      type: Array,
      default: () => []
    },
    // Non-Prime installations can only collect from the local cluster
    isPrime: {
      type: Boolean,
      default: true
    },
    // null, 'saving', 'saved' or 'error'
    saveStatus: {
      type: String,
      default: null
    },
    saveError: {
      type: String,
      default: null
    }
  },

  emits: ['change', 'close'],

  data() {
    const collectClusters = [...(this.value.collectClusters || [])];

    return {
      collectAll: !collectClusters.length,
      collectClusters,
      timer: null
    };
  },

  computed: {
    isValid() {
      return !this.isPrime || this.collectAll || this.collectClusters.length > 0;
    },

    // A change waiting for SAVE_DELAY_MS is shown as saving as well
    status() {
      return this.timer ? 'saving' : this.saveStatus;
    }
  },

  watch: {
    collectAll() {
      this.scheduleSave();
    },
    collectClusters: {
      handler() {
        this.scheduleSave();
      },
      deep: true
    }
  },

  // Closing the panel right after a change still saves it
  beforeUnmount() {
    if (this.timer) {
      this.flush();
    }
  },

  methods: {
    scheduleSave() {
      clearTimeout(this.timer);
      this.timer = null;

      // An empty selection is not saved; the last valid one stays in use
      if (!this.isPrime || !this.isValid) {
        return;
      }

      this.timer = setTimeout(this.flush, SAVE_DELAY_MS);
    },

    flush() {
      clearTimeout(this.timer);
      this.timer = null;
      this.$emit('change', { collectClusters: this.collectAll ? [] : [...this.collectClusters] });
    }
  }
};
</script>

<template>
  <div class="sr-health-settings" data-testid="sr-health-engine-settings">
    <div class="title">
      <h2>{{ t('sr.healthEngine.settings.title') }}</h2>
      <span v-if="status === 'saving'" class="status" data-testid="sr-health-engine-settings-status">
        <i class="icon icon-spinner icon-spin" />
        {{ t('sr.healthEngine.settings.saving') }}
      </span>
      <span v-else-if="status === 'saved'" class="status saved" data-testid="sr-health-engine-settings-status">
        <i class="icon icon-checkmark" />
        {{ t('sr.healthEngine.settings.saved') }}
      </span>
    </div>

    <div class="field">
      <h4>{{ t('sr.healthEngine.settings.clusters') }}</h4>
      <Checkbox
        v-model:value="collectAll"
        class="mb-10"
        :disabled="!isPrime"
        :label="t('sr.healthEngine.settings.allClusters')" />
      <LabeledSelect
        v-if="!collectAll"
        v-model:value="collectClusters"
        :multiple="true"
        :taggable="false"
        :searchable="true"
        :options="clusterOptions"
        :disabled="!isPrime"
        :label="t('sr.menuLabels.collectClusters')"
        :placeholder="t('sr.menuLabels.collectClustersPlaceholder')" />
      <div class="hint">{{ t('sr.healthEngine.settings.clustersHint') }}</div>
      <Banner v-if="!isPrime" color="info">
        <div v-clean-html="t('sr.menuLabels.forCommunityUser0', {}, true)" />
      </Banner>
      <Banner v-else-if="!isValid" color="error">
        {{ t('sr.healthEngine.settings.clustersRequired') }}
      </Banner>
      <Banner v-if="status === 'error'" color="error">
        {{ t('sr.healthEngine.settings.saveFailed', { error: saveError || '' }) }}
      </Banner>
    </div>

    <div class="buttons">
      <button
        type="button"
        class="btn role-secondary"
        data-testid="sr-health-engine-settings-close"
        @click="$emit('close')">
        {{ t('generic.close') }}
      </button>
    </div>
  </div>
</template>

<style lang="scss" scoped>
.sr-health-settings {
  margin-bottom: 20px;
  padding: 20px;
  border: 1px solid var(--border);
  border-radius: var(--border-radius);
  background-color: var(--box-bg);

  .title {
    display: flex;
    align-items: center;
    gap: 12px;
    margin-bottom: 20px;

    h2 {
      margin: 0;
      font-size: 16px;
    }
  }

  .status {
    font-size: 12px;
    color: var(--muted);

    &.saved {
      color: var(--success);
    }
  }

  .field {
    max-width: 600px;
  }

  .hint {
    margin: 6px 0 10px;
    font-size: 12px;
    color: var(--muted);
  }

  .buttons {
    display: flex;
    justify-content: flex-end;
    margin-top: 10px;
    padding-top: 20px;
    border-top: 1px solid var(--border);
  }
}
</style>

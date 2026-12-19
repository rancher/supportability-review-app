<script>
import { Banner } from '@components/Banner';
import LabeledInput from '@components/Form/LabeledInput/LabeledInput.vue';
import LabeledSelect from '@shell/components/form/LabeledSelect.vue';
import { DEFAULT_AI_MODEL, DEFAULT_AI_OLLAMA_URL, normalizeOllamaEndpoint } from '../utils/health-settings';

// The two chat settings of §6.8 of the chat API design live in the same Engine
// Settings ConfigMap as everything else on this page; only their edit form lives
// here. The Extension reads the endpoint and model from the settings, and probes
// the endpoint from the browser. The default endpoint is the chart's
// sr-chat-ollama-config value, passed from the page.
// The keys go through the page's saveHealthSettings, like HealthSettingsPanel does.

// Adds `value` as it is when it is not one of `options`, so an endpoint the
// browser probes (or a hand-written model name) is shown until another is picked
function withValue(options, value) {
  return options.some((o) => o.value === value) ? options : [...options, { label: value, value }];
}

// Wait this long after the last change before saving, like the Engine settings panel
const SAVE_DELAY_MS = 800;

export default {
  name: 'LizSettingsPanel',

  components: {
    Banner,
    LabeledInput,
    LabeledSelect
  },

  props: {
    value: {
      type: Object,
      required: true
    },
    // The chart's default endpoint in use (§6.8): the endpoint input compares
    // against it to show the external-endpoint warning, and shows it as the
    // placeholder. Falls back to the static local endpoint for older charts.
    defaultEndpoint: {
      type: String,
      default: DEFAULT_AI_OLLAMA_URL
    },
    // The models the browser probe listed for the endpoint in use (§5.1): the
    // combo's suggestions. null while the endpoint is unreachable, when the
    // model is a plain text input instead (§6.8).
    models: {
      type: Array,
      default: null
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
    return {
      aiOllamaUrl: this.value.aiOllamaUrl || this.defaultEndpoint,
      aiModel: this.value.aiModel || DEFAULT_AI_MODEL,
      // The keys changed since the last `change`
      dirty: {},
      timer: null
    };
  },

  computed: {
    // A change waiting for SAVE_DELAY_MS is shown as saving as well
    status() {
      return this.timer ? 'saving' : this.saveStatus;
    },

    // Suggestions, not an allow list (§6.8): the endpoint is what is asked,
    // whatever name is typed
    modelOptions() {
      return withValue(
        (this.models || []).map((value) => ({ label: value, value })),
        this.aiModel
      );
    },

    // What the endpoint is used for, shown wherever it is not the default
    isDefaultEndpoint() {
      return normalizeOllamaEndpoint(this.aiOllamaUrl) === normalizeOllamaEndpoint(this.defaultEndpoint);
    }
  },

  watch: {
    aiOllamaUrl() {
      this.changed('aiOllamaUrl');
    },
    aiModel() {
      this.changed('aiModel');
    }
  },

  // Closing the panel right after a change still saves it
  beforeUnmount() {
    if (this.timer) {
      this.flush();
    }
  },

  methods: {
    changed(key) {
      this.dirty = { ...this.dirty, [key]: true };
      this.scheduleSave();
    },

    changes() {
      const out = {};

      for (const key of ['aiOllamaUrl', 'aiModel']) {
        if (this.dirty[key]) {
          out[key] = this[key].trim();
        }
      }

      return out;
    },

    scheduleSave() {
      clearTimeout(this.timer);
      this.timer = null;

      if (Object.keys(this.changes()).length) {
        this.timer = setTimeout(this.flush, SAVE_DELAY_MS);
      }
    },

    flush() {
      const changes = this.changes();

      clearTimeout(this.timer);
      this.timer = null;
      this.dirty = {};
      this.$emit('change', changes);
    }
  },

  // For the template's placeholders (the Options API only sees what is on the
  // component, the way HealthEnginePage exposes SEVERITIES)
  DEFAULT_AI_MODEL
};
</script>

<template>
  <div class="liz-settings" data-testid="sr-liz-settings">
    <div class="title">
      <h2>{{ t('sr.liz.settings.title') }}</h2>
      <span v-if="status === 'saving'" class="status" data-testid="sr-liz-settings-status">
        <i class="icon icon-spinner icon-spin" />
        {{ t('sr.liz.settings.saving') }}
      </span>
      <span v-else-if="status === 'saved'" class="status saved" data-testid="sr-liz-settings-status">
        <i class="icon icon-checkmark" />
        {{ t('sr.liz.settings.saved') }}
      </span>
    </div>

    <div class="field">
      <LabeledInput
        v-model:value="aiOllamaUrl"
        :maxlength="256"
        :label="t('sr.liz.settings.endpoint')"
        :placeholder="defaultEndpoint"
        data-testid="sr-liz-settings-endpoint" />
      <div class="hint">{{ t('sr.liz.settings.endpointHint') }}</div>
      <Banner v-if="!isDefaultEndpoint" color="warning" data-testid="sr-liz-settings-external-warning">
        {{ t('sr.liz.egress.externalWarning', { endpoint: aiOllamaUrl }, true) }}
      </Banner>
    </div>

    <div class="field">
      <LabeledSelect
        v-if="models"
        v-model:value="aiModel"
        :options="modelOptions"
        :taggable="true"
        :searchable="true"
        :label="t('sr.liz.settings.model')"
        data-testid="sr-liz-settings-model" />
      <LabeledInput
        v-else
        v-model:value="aiModel"
        :maxlength="128"
        :label="t('sr.liz.settings.model')"
        :placeholder="$options.DEFAULT_AI_MODEL"
        data-testid="sr-liz-settings-model" />
      <div class="hint">{{ models ? t('sr.liz.settings.modelHintListed') : t('sr.liz.settings.modelHint') }}</div>
    </div>

    <Banner v-if="status === 'error'" color="error">
      {{ t('sr.liz.settings.saveFailed', { error: saveError || '' }, true) }}
    </Banner>

    <div class="buttons">
      <button type="button" class="btn role-secondary" data-testid="sr-liz-settings-close" @click="$emit('close')">
        {{ t('generic.close') }}
      </button>
    </div>
  </div>
</template>

<style lang="scss" scoped>
.liz-settings {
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

    & + .field {
      margin-top: 20px;
    }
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

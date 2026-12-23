<script>
import { Banner } from '@components/Banner';
import LabeledInput from '@components/Form/LabeledInput/LabeledInput.vue';
import LabeledSelect from '@shell/components/form/LabeledSelect.vue';
import {
  DEFAULT_AI_MODEL,
  DEFAULT_OLLAMA_PROXY_ENDPOINT_PARTS,
  PROVIDER_OLLAMA,
  PROVIDER_VERTEX_AI,
  VERTEX_AI_ENDPOINT,
  buildOllamaProxyEndpoint,
  isVertexAIEndpoint,
  isValidOllamaProxyEndpointParts,
  normalizeOllamaEndpoint,
  parseOllamaProxyEndpoint
} from '../utils/health-settings';

// The two chat settings of §6.8 of the chat API design live in the same Engine
// Settings ConfigMap as everything else on this page; only their edit form lives
// here. The Extension reads the endpoint and model from the settings, and probes
// the endpoint from the browser. The endpoint is edited as the four parts of a
// Rancher service-proxy path (cluster, namespace, Service name, port); the
// chart's sr-chat-ollama-config supplies the default parts.
// Choosing Vertex AI as the provider stores the chat backend's relay as the
// endpoint; its model and credentials belong to the chart, so nothing else is
// edited for it.
// The keys go through the page's saveHealthSettings, like HealthSettingsPanel does.

// Adds `value` as it is when it is not one of `options`, so a namespace written
// by someone else stays selectable until another is picked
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
    // The chart's default endpoint parts in use (§6.8): the fields start from
    // them and compare their assembled endpoint against them. Falls back to the
    // static local parts for older charts.
    defaultEndpointParts: {
      type: Object,
      default: () => ({ ...DEFAULT_OLLAMA_PROXY_ENDPOINT_PARTS })
    },
    // All Rancher clusters by ID to display name; the cluster combo offers only
    // the downstream clusters and keeps a configured downstream cluster
    // selectable if it is no longer in the list. `local` is not a downstream
    // cluster, so it is never offered
    clusterNames: {
      type: Object,
      default: () => ({})
    },
    // The models the browser probe listed for the endpoint in use (§5.1): the
    // combo offers exactly these models. null while the endpoint is unreachable,
    // when the model is a plain text input instead (§6.8).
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
    const isVertexAI = isVertexAIEndpoint(this.value.aiOllamaUrl);
    // The fields are for Ollama only, so they never start from the relay
    const parsed = isVertexAI ? null : parseOllamaProxyEndpoint(this.value.aiOllamaUrl);
    const parts = parsed || this.defaultEndpointParts;
    // `local` is the chart's local fallback, not a downstream cluster: the fields
    // cannot edit it as a downstream endpoint, so it starts as no cluster selected
    const clusterId = parts.clusterId === 'local' ? '' : parts.clusterId;
    const configuredAiModel = String(this.value.aiModel || DEFAULT_AI_MODEL).trim() || DEFAULT_AI_MODEL;
    const reportedModels = Array.isArray(this.models) ? this.models : null;
    // The combo shows only the models `/v1/models` reported. A configured or
    // default model absent from that list is not displayed as a selection; the
    // plain input still shows it when the endpoint is unreachable.
    const modelSelection = reportedModels && reportedModels.includes(configuredAiModel) ? configuredAiModel : '';

    return {
      provider: isVertexAI ? PROVIDER_VERTEX_AI : PROVIDER_OLLAMA,
      // What switching back to Ollama restores; empty is the chart's default
      ollamaUrl: isVertexAI ? '' : String(this.value.aiOllamaUrl ?? ''),
      clusterId,
      namespace: parts.namespace,
      service: parts.service,
      port: parts.port,
      aiModel: configuredAiModel,
      modelSelection,
      // Namespaces loaded from the selected cluster for the namespace combo
      namespaceNames: [],
      namespaceLoading: false,
      namespaceError: null,
      namespaceRequest: 0,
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

    isVertexAI() {
      return this.provider === PROVIDER_VERTEX_AI;
    },

    providerOptions() {
      return [
        { label: this.t('sr.liz.settings.providerOllama'), value: PROVIDER_OLLAMA },
        { label: this.t('sr.liz.settings.providerVertexAI'), value: PROVIDER_VERTEX_AI }
      ];
    },

    // The endpoint's models only; unlike namespaces, the configured/default model
    // is not appended when the endpoint does not report it. The combo stays
    // taggable, so a model outside the list can still be typed (§6.8)
    modelOptions() {
      return (this.models || []).map((value) => ({ label: value, value }));
    },

    defaultEndpoint() {
      return buildOllamaProxyEndpoint(this.defaultEndpointParts);
    },

    endpointParts() {
      return {
        clusterId: String(this.clusterId ?? '').trim(),
        namespace: String(this.namespace ?? '').trim(),
        service: String(this.service ?? '').trim(),
        port: Number(this.port)
      };
    },

    isValidFields() {
      return isValidOllamaProxyEndpointParts(this.endpointParts);
    },

    ollamaEndpoint() {
      return buildOllamaProxyEndpoint(this.endpointParts);
    },

    // What the endpoint is used for, shown wherever it is not the default
    isDefaultEndpoint() {
      return (
        this.isValidFields &&
        normalizeOllamaEndpoint(this.ollamaEndpoint) === normalizeOllamaEndpoint(this.defaultEndpoint)
      );
    },

    // An endpoint stored before the fields existed (an external URL) cannot be
    // represented by them; it stays stored until the fields are saved over it
    legacyExternalEndpoint() {
      const stored = String(this.value.aiOllamaUrl ?? '').trim();

      return !!stored && parseOllamaProxyEndpoint(stored) === null;
    },

    clusterOptions() {
      const options = Object.entries(this.clusterNames || {})
        .filter(([value]) => value !== 'local')
        .map(([value, label]) => ({ label: label || value, value }))
        .sort((a, b) => a.label.localeCompare(b.label));
      const clusterId = this.endpointParts.clusterId;

      if (!clusterId || clusterId === 'local' || options.some((o) => o.value === clusterId)) {
        return options;
      }

      return [...options, { label: this.clusterNames[clusterId] || clusterId, value: clusterId }];
    },

    defaultClusterLabel() {
      const clusterId = this.defaultEndpointParts.clusterId;

      // The local fallback is not a downstream cluster, so the combo shows its
      // generic placeholder instead of `local`
      if (!clusterId || clusterId === 'local') {
        return this.t('sr.liz.settings.clusterPlaceholder');
      }

      return this.clusterNames[clusterId] || clusterId;
    },

    namespaceOptions() {
      return withValue(
        this.namespaceNames.map((value) => ({ label: value, value })),
        this.endpointParts.namespace
      );
    }
  },

  watch: {
    provider() {
      // Keep a field edit that was still waiting to be saved
      if (this.isVertexAI && this.dirty.aiOllamaUrl && this.isValidFields) {
        this.ollamaUrl = this.ollamaEndpoint;
      }
      this.changed('provider');
    },
    clusterId() {
      this.changed('aiOllamaUrl');
      this.loadNamespaces(this.clusterId);
    },
    namespace() {
      this.changed('aiOllamaUrl');
    },
    service() {
      this.changed('aiOllamaUrl');
    },
    port() {
      this.changed('aiOllamaUrl');
    },
    aiModel() {
      this.changed('aiModel');
    },
    modelSelection() {
      const model = this.modelOptionValue(this.modelSelection);

      if (model && model !== this.aiModel) {
        this.aiModel = model;
        this.changed('aiModel');
      }
    },
    // The endpoint's model list may arrive after the panel mounts when the probe
    // reconnects: select the configured model only if it is reported and nothing
    // was selected yet
    models() {
      if (this.modelSelection || !Array.isArray(this.models)) {
        return;
      }
      const configuredAiModel = String(this.value.aiModel || DEFAULT_AI_MODEL).trim() || DEFAULT_AI_MODEL;

      if (this.models.includes(configuredAiModel)) {
        this.modelSelection = configuredAiModel;
      }
    }
  },

  mounted() {
    this.loadNamespaces(this.clusterId);
  },

  // Closing the panel right after a change still saves it
  beforeUnmount() {
    if (this.timer) {
      this.flush();
    }
  },

  methods: {
    // LabeledSelect reduces object options by `value`; a model typed into the
    // taggable combo has only `label`, so normalize both to the model name
    modelOptionValue(option) {
      if (typeof option === 'string') {
        return option.trim();
      }
      if (option && typeof option === 'object') {
        const value = option.value !== undefined ? option.value : option.label;

        return typeof value === 'string' ? value.trim() : '';
      }

      return '';
    },

    changed(key) {
      this.dirty = { ...this.dirty, [key]: true };
      this.scheduleSave();
    },

    // The endpoint fields are saved only when they make a valid proxy path; the
    // last valid endpoint stays in use while they are invalid
    changes() {
      const out = {};

      if (this.isVertexAI) {
        if (this.dirty.provider) {
          out.aiOllamaUrl = VERTEX_AI_ENDPOINT;
        }
      } else if (this.dirty.aiOllamaUrl && this.isValidFields) {
        out.aiOllamaUrl = this.ollamaEndpoint;
      } else if (this.dirty.provider) {
        out.aiOllamaUrl = this.ollamaUrl;
      }
      if (this.dirty.aiModel) {
        out.aiModel = this.aiModel.trim();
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
      if (!this.isVertexAI && changes.aiOllamaUrl) {
        this.ollamaUrl = changes.aiOllamaUrl;
      }
      this.$emit('change', changes);
    },

    // Reads the namespaces of `clusterId` for the namespace combo; the configured
    // namespace remains selectable if the read fails or the cluster is gone.
    async loadNamespaces(clusterId) {
      const id = String(clusterId ?? '').trim();

      if (!id) {
        this.namespaceNames = [];
        this.namespaceError = null;
        this.namespaceLoading = false;

        return;
      }

      const request = ++this.namespaceRequest;

      this.namespaceLoading = true;
      this.namespaceError = null;

      try {
        const res = await this.$store.dispatch(
          'management/request',
          { url: `/k8s/clusters/${encodeURIComponent(id)}/api/v1/namespaces` },
          { root: true }
        );

        if (request !== this.namespaceRequest) {
          return;
        }

        this.namespaceNames = (res?.items || [])
          .map((n) => n?.metadata?.name)
          .filter((name) => typeof name === 'string' && name)
          .sort((a, b) => a.localeCompare(b));
      } catch (err) {
        if (request !== this.namespaceRequest) {
          return;
        }

        this.namespaceNames = [];
        this.namespaceError = err?.message || err?._statusText || String(err);
      } finally {
        if (request === this.namespaceRequest) {
          this.namespaceLoading = false;
        }
      }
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
      <LabeledSelect
        v-model:value="provider"
        :options="providerOptions"
        :label="t('sr.liz.settings.provider')"
        data-testid="sr-liz-settings-provider" />
      <div class="hint">{{ t('sr.liz.settings.providerHint') }}</div>
      <Banner v-if="isVertexAI" color="warning" data-testid="sr-liz-settings-vertex-warning">
        {{ t('sr.liz.settings.vertexAIWarning') }}
      </Banner>
    </div>

    <template v-if="!isVertexAI">
      <div class="field">
        <LabeledSelect
          v-model:value="clusterId"
          :options="clusterOptions"
          :label="t('sr.liz.settings.cluster')"
          :placeholder="defaultClusterLabel"
          :searchable="true"
          data-testid="sr-liz-settings-cluster" />
        <div class="hint">{{ t('sr.liz.settings.clusterHint') }}</div>
      </div>

      <div class="field">
        <LabeledSelect
          v-model:value="namespace"
          :options="namespaceOptions"
          :loading="namespaceLoading"
          :taggable="true"
          :searchable="true"
          :label="t('sr.liz.settings.namespace')"
          :placeholder="defaultEndpointParts.namespace"
          data-testid="sr-liz-settings-namespace" />
        <div v-if="namespaceError" class="hint text-error">
          {{ t('sr.liz.settings.namespacesLoadFailed', { error: namespaceError }, true) }}
        </div>
        <div v-else class="hint">{{ t('sr.liz.settings.namespaceHint') }}</div>
      </div>

      <div class="field">
        <LabeledInput
          v-model:value="service"
          :maxlength="63"
          :label="t('sr.liz.settings.service')"
          :placeholder="defaultEndpointParts.service"
          data-testid="sr-liz-settings-service" />
        <div class="hint">{{ t('sr.liz.settings.serviceHint') }}</div>
      </div>

      <div class="field">
        <LabeledInput
          v-model:value.number="port"
          type="number"
          :min="1"
          :max="65535"
          :label="t('sr.liz.settings.port')"
          :placeholder="String(defaultEndpointParts.port)"
          data-testid="sr-liz-settings-port" />
        <div class="hint">{{ t('sr.liz.settings.portHint') }}</div>
      </div>

      <div class="field">
        <Banner v-if="legacyExternalEndpoint" color="warning" data-testid="sr-liz-settings-legacy-warning">
          {{ t('sr.liz.settings.legacyExternalWarning', { endpoint: value.aiOllamaUrl }, true) }}
        </Banner>
        <Banner v-if="!isValidFields" color="error" data-testid="sr-liz-settings-endpoint-invalid">
          {{ t('sr.liz.settings.endpointInvalid') }}
        </Banner>
        <Banner
          v-if="isValidFields && !isDefaultEndpoint"
          color="warning"
          data-testid="sr-liz-settings-external-warning">
          {{ t('sr.liz.egress.externalWarning', { endpoint: ollamaEndpoint }, true) }}
        </Banner>
      </div>

      <div class="field">
        <LabeledSelect
          v-if="models"
          v-model:value="modelSelection"
          :options="modelOptions"
          :reduce="modelOptionValue"
          :taggable="true"
          :searchable="true"
          :label="t('sr.liz.settings.model')"
          :placeholder="t('sr.liz.settings.modelPlaceholder')"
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
    </template>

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

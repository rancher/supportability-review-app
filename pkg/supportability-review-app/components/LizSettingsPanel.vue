<script>
import { Banner } from '@components/Banner';
import LabeledInput from '@components/Form/LabeledInput/LabeledInput.vue';
import LabeledSelect from '@shell/components/form/LabeledSelect.vue';
import { listSecrets, loadLizSettings, parseEndpoint, saveLizSettings } from '../utils/liz-settings';

// The Liz API settings of the Liz page. Unlike the Engine settings they are saved with
// a button: saving is what starts sending data out, so it is never done halfway.
export default {
  name: 'LizSettingsPanel',

  components: {
    Banner,
    LabeledInput,
    LabeledSelect
  },

  emits: ['saved', 'close'],

  data() {
    return {
      loading: true,
      loadError: null,
      endpoint: '',
      // "namespace/name"
      secret: '',
      secrets: [],
      secretsLoading: true,
      secretsError: null,
      saving: false,
      saved: false,
      saveError: null
    };
  },

  computed: {
    // The saved Secret is offered even when it is not in the list, such as a deleted one
    secretOptions() {
      return this.secret && !this.secrets.includes(this.secret) ? [this.secret, ...this.secrets] : this.secrets;
    },

    // Both, or neither to stop using the Liz API
    isComplete() {
      return !!this.endpoint.trim() === !!this.secret;
    },

    endpointInvalid() {
      return !!this.endpoint.trim() && !parseEndpoint(this.endpoint);
    },

    // Allowed for test servers, but never without saying so
    endpointInsecure() {
      return parseEndpoint(this.endpoint)?.protocol === 'http:';
    },

    // Not after a failed load: saving would overwrite settings nobody has seen
    canSave() {
      return !this.loading && !this.loadError && !this.saving && this.isComplete && !this.endpointInvalid;
    },

    edited() {
      return [this.endpoint, this.secret].join('\n');
    }
  },

  watch: {
    edited() {
      this.saved = false;
    }
  },

  async created() {
    this.loadSecrets();

    try {
      const settings = await loadLizSettings(this.$store.dispatch);

      this.endpoint = settings.endpoint;
      this.secret = settings.secretName ? `${settings.secretNamespace}/${settings.secretName}` : '';
    } catch (err) {
      console.error('Failed to load the Liz settings:', err);
      this.loadError = err?.message || String(err);
    } finally {
      this.loading = false;
    }
  },

  methods: {
    async loadSecrets() {
      try {
        this.secrets = await listSecrets();
      } catch (err) {
        console.error('Failed to list the secrets of the local cluster:', err);
        this.secretsError = err?.message || String(err);
      } finally {
        this.secretsLoading = false;
      }
    },

    async save() {
      const [secretNamespace = '', secretName = ''] = (this.secret || '').split('/');

      this.saving = true;
      this.saved = false;
      this.saveError = null;

      try {
        await saveLizSettings(this.$store.dispatch, {
          endpoint: this.endpoint.trim(),
          secretNamespace,
          secretName
        });
        this.saved = true;
        this.$emit('saved');
      } catch (err) {
        console.error('Failed to save the Liz settings:', err);
        this.saveError = err?.message || String(err);
      } finally {
        this.saving = false;
      }
    }
  }
};
</script>

<template>
  <div class="sr-liz-settings" data-testid="sr-liz-settings">
    <h2>{{ t('sr.liz.settings.title') }}</h2>

    <Banner v-if="loadError" color="error">
      {{ t('sr.liz.settings.loadFailed', { error: loadError }, true) }}
    </Banner>

    <div class="fields">
      <LabeledInput
        v-model:value="endpoint"
        :disabled="loading || saving"
        :label="t('sr.liz.settings.endpoint')"
        placeholder="https://liz.example.com"
        data-testid="sr-liz-settings-endpoint" />
      <LabeledSelect
        v-model:value="secret"
        :disabled="loading || saving"
        :loading="secretsLoading"
        :options="secretOptions"
        :searchable="true"
        :clearable="true"
        :label="t('sr.liz.settings.secret')"
        data-testid="sr-liz-settings-secret" />
    </div>
    <div class="hint">{{ t('sr.liz.settings.secretHint') }}</div>

    <Banner v-if="secretsError" color="warning">
      {{ t('sr.liz.settings.secretsFailed', { error: secretsError }, true) }}
    </Banner>
    <Banner v-if="endpointInvalid" color="error" data-testid="sr-liz-settings-endpoint-invalid">
      {{ t('sr.liz.settings.endpointInvalid') }}
    </Banner>
    <Banner v-if="endpointInsecure" color="warning" data-testid="sr-liz-settings-endpoint-insecure">
      {{ t('sr.liz.settings.endpointInsecure') }}
    </Banner>
    <Banner v-if="!loading && !isComplete" color="warning">
      {{ t('sr.liz.settings.incomplete') }}
    </Banner>
    <Banner v-if="saveError" color="error">
      {{ t('sr.liz.settings.saveFailed', { error: saveError }, true) }}
    </Banner>

    <div class="buttons">
      <span v-if="saved" class="saved" data-testid="sr-liz-settings-saved">
        <i class="icon icon-checkmark" />
        {{ t('sr.liz.settings.saved') }}
      </span>
      <button type="button" class="btn role-secondary" data-testid="sr-liz-settings-close" @click="$emit('close')">
        {{ t('generic.close') }}
      </button>
      <button
        type="button"
        class="btn role-primary"
        :disabled="!canSave"
        data-testid="sr-liz-settings-save"
        @click="save">
        {{ t('generic.save') }}
      </button>
    </div>
  </div>
</template>

<style lang="scss" scoped>
.sr-liz-settings {
  padding: 20px 24px;
  border-bottom: 1px solid var(--border);

  h2 {
    margin: 0 0 16px;
    font-size: 16px;
  }

  .fields {
    display: grid;
    grid-template-columns: 1fr 1fr;
    gap: 10px;
  }

  .hint {
    margin-top: 8px;
    font-size: 12px;
    color: var(--muted);
  }

  .buttons {
    display: flex;
    justify-content: flex-end;
    align-items: center;
    gap: 10px;
    margin-top: 16px;

    .saved {
      font-size: 12px;
      color: var(--success);
    }
  }
}
</style>

<script>
import { Banner } from '@components/Banner';
import LabeledInput from '@components/Form/LabeledInput/LabeledInput.vue';
import LabeledSelect from '@shell/components/form/LabeledSelect.vue';
import { DEFAULT_LOCATION, DEFAULT_MODEL, listSecrets, loadLizSettings, saveLizSettings } from '../utils/liz-settings';

// The Vertex AI settings of the Liz page. Unlike the Engine settings they are saved with
// a button: saving is what starts sending data to Google, so it is never done halfway.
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
      project: '',
      location: DEFAULT_LOCATION,
      model: DEFAULT_MODEL,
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

    // Both, or neither to stop using Vertex AI; the others have defaults
    isValid() {
      return !!this.project.trim() === !!this.secret;
    },

    // Not after a failed load: saving would overwrite settings nobody has seen
    canSave() {
      return !this.loading && !this.loadError && !this.saving && this.isValid;
    },

    edited() {
      return [this.project, this.location, this.model, this.secret].join('\n');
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

      this.project = settings.project;
      this.location = settings.location;
      this.model = settings.model;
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
          project: this.project.trim(),
          location: this.location.trim() || DEFAULT_LOCATION,
          model: this.model.trim() || DEFAULT_MODEL,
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
        v-model:value="project"
        :disabled="loading || saving"
        :label="t('sr.liz.settings.project')"
        placeholder="my-gcp-project"
        data-testid="sr-liz-settings-project" />
      <LabeledInput
        v-model:value="location"
        :disabled="loading || saving"
        :label="t('sr.liz.settings.location')"
        placeholder="global"
        data-testid="sr-liz-settings-location" />
      <LabeledInput
        v-model:value="model"
        :disabled="loading || saving"
        :label="t('sr.liz.settings.model')"
        placeholder="google/gemini-3.8-flash"
        data-testid="sr-liz-settings-model" />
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
    <Banner v-if="!loading && !isValid" color="warning">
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

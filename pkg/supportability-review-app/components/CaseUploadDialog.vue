<script>
import AppModal from '@shell/components/AppModal';
import { Banner } from '@components/Banner';
import LabeledSelect from '@shell/components/form/LabeledSelect';
import { RadioGroup } from '@components/Form/Radio';
import { canAttach } from '../utils/case-attachment';
import { MAX_CASE_DESCRIPTION, createSupportCase, descriptionLength, listSupportCases } from '../utils/support-case';

const EXISTING = 'existing';
const NEW = 'new';

// The dialog that asks for the support case the log bundles go to, an existing or a new one. A
// new case is created here, before the long collection, so that a problem shows at once. The page
// then collects and uploads.
export default {
  name: 'CaseUploadDialog',

  components: { AppModal, Banner, LabeledSelect, RadioGroup },

  props: {
    // What will be collected, for the confirmation
    targetLabel: {
      type: String,
      required: true
    },
    days: {
      type: Number,
      required: true
    }
  },

  // start: the case number, as a string
  emits: ['close', 'start'],

  data() {
    return {
      supported: canAttach(),
      // edit or confirm
      step: 'edit',
      target: EXISTING,
      cases: [],
      casesLoading: false,
      casesError: null,
      existingNumber: null,
      description: '',
      creating: false,
      createError: null
    };
  },

  computed: {
    targetOptions() {
      return [
        { value: EXISTING, label: this.t('sr.caseUpload.existing') },
        { value: NEW, label: this.t('sr.caseUpload.new') }
      ];
    },

    caseOptions() {
      return this.cases.map(({ number, createdAt, summary }) => {
        const created = new Date(createdAt);

        return {
          value: number,
          label: this.t(
            'sr.caseUpload.option',
            { number, created: isNaN(created) ? createdAt : created.toLocaleString(), summary },
            true
          )
        };
      });
    },

    isNew() {
      return this.target === NEW;
    },

    length() {
      return descriptionLength(this.description);
    },

    tooLong() {
      return this.length > MAX_CASE_DESCRIPTION;
    },

    canReview() {
      if (!this.supported) {
        return false;
      }

      return this.isNew ? !this.tooLong && this.description.trim().length > 0 : !!this.existingNumber;
    }
  },

  mounted() {
    this.loadCases();
  },

  methods: {
    async loadCases() {
      this.casesLoading = true;
      this.casesError = null;
      try {
        this.cases = await listSupportCases();
      } catch (err) {
        console.error('Failed to list the support cases:', err);
        this.casesError = err?.message || String(err);
      } finally {
        this.casesLoading = false;
      }
    },

    close() {
      if (!this.creating) {
        this.$emit('close');
      }
    },

    back() {
      this.createError = null;
      this.step = 'edit';
    },

    async start() {
      if (this.creating) {
        return;
      }
      if (!this.isNew) {
        this.$emit('start', this.existingNumber);

        return;
      }
      this.creating = true;
      this.createError = null;
      try {
        this.$emit('start', String(await createSupportCase(this.description)));
      } catch (err) {
        console.error('Failed to create the support case:', err);
        this.createError = err?.message || String(err);
      } finally {
        this.creating = false;
      }
    }
  },

  MAX_CASE_DESCRIPTION
};
</script>

<template>
  <AppModal name="sr-case-upload" :width="640" :click-to-close="false" :trigger-focus-trap="true" @close="close">
    <div class="case-upload" data-testid="sr-case-upload">
      <h4 data-modal-title>{{ t('sr.caseUpload.title') }}</h4>
      <Banner color="warning">{{ t('sr.caseUpload.testOnly') }}</Banner>
      <Banner v-if="!supported" color="error" data-testid="sr-case-upload-https">
        {{ t('sr.caseUpload.needsHttps') }}
      </Banner>

      <template v-if="step === 'edit'">
        <RadioGroup v-model:value="target" name="sr-case-upload-target" :options="targetOptions" row />
        <template v-if="!isNew">
          <LabeledSelect
            v-model:value="existingNumber"
            :options="caseOptions"
            :label="t('sr.caseUpload.case')"
            :loading="casesLoading"
            :searchable="true"
            required
            data-testid="sr-case-upload-case" />
          <div v-if="casesError" class="text-error" data-testid="sr-case-upload-list-error">
            {{ t('sr.caseUpload.listFailed', { error: casesError }, true) }}
            <button type="button" class="btn role-link btn-sm" @click="loadCases">
              {{ t('sr.caseUpload.listAgain') }}
            </button>
          </div>
          <div v-else-if="!casesLoading && !cases.length">{{ t('sr.caseUpload.noCases') }}</div>
        </template>
        <template v-else>
          <label for="sr-case-upload-description">{{ t('sr.liz.case.description') }}</label>
          <textarea
            id="sr-case-upload-description"
            v-model="description"
            rows="8"
            :placeholder="t('sr.liz.case.placeholder')"
            data-testid="sr-case-upload-description" />
          <div class="count" :class="{ over: tooLong }">{{ length }} / {{ $options.MAX_CASE_DESCRIPTION }}</div>
        </template>
        <div class="actions">
          <button type="button" class="btn role-secondary btn-sm" @click="close">{{ t('sr.liz.case.cancel') }}</button>
          <button
            type="button"
            class="btn role-primary btn-sm"
            :disabled="!canReview"
            data-testid="sr-case-upload-review"
            @click="step = 'confirm'">
            {{ t('sr.liz.case.review') }}
          </button>
        </div>
      </template>

      <template v-else>
        <div data-testid="sr-case-upload-confirm">
          {{ isNew ? t('sr.caseUpload.confirmNew') : t('sr.caseUpload.confirmExisting', { number: existingNumber }) }}
        </div>
        <strong>{{ t('sr.caseUpload.target', { target: targetLabel, days }, true) }}</strong>
        <pre v-if="isNew" data-testid="sr-case-upload-preview">{{ description }}</pre>
        <Banner v-if="createError" color="error" data-testid="sr-case-upload-error">
          {{ t('sr.liz.case.failed', { error: createError }, true) }}
        </Banner>
        <div class="actions">
          <button type="button" class="btn role-secondary btn-sm" :disabled="creating" @click="back">
            {{ t('sr.liz.case.back') }}
          </button>
          <button
            type="button"
            class="btn role-primary btn-sm"
            :disabled="creating"
            data-testid="sr-case-upload-start"
            @click="start">
            <i v-if="creating" class="icon icon-spinner icon-spin" />
            {{ t(isNew ? 'sr.caseUpload.createAndUpload' : 'sr.caseUpload.upload') }}
          </button>
        </div>
      </template>
    </div>
  </AppModal>
</template>

<style lang="scss" scoped>
.case-upload {
  display: flex;
  flex-direction: column;
  gap: 10px;
  padding: 20px;

  h4 {
    margin: 0;
  }

  textarea {
    resize: vertical;
  }

  pre {
    max-height: 30vh;
    margin: 0;
    padding: 10px;
    overflow: auto;
    border: 1px solid var(--border);
    white-space: pre-wrap;
    overflow-wrap: anywhere;
  }

  .count {
    align-self: flex-end;
    font-size: 11px;
    color: var(--muted);

    &.over {
      color: var(--error);
      font-weight: bold;
    }
  }

  .actions {
    display: flex;
    justify-content: flex-end;
    gap: 8px;
  }
}
</style>

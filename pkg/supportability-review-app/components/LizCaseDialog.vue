<script>
import AppModal from '@shell/components/AppModal';
import { Banner } from '@components/Banner';
import { MAX_CASE_DESCRIPTION, createSupportCase, descriptionLength } from '../utils/support-case';

// The dialog that creates a support case: write the description, check it, send it. The page
// keeps the description, so that closing the dialog does not lose it.
export default {
  name: 'LizCaseDialog',

  components: { AppModal, Banner },

  props: {
    description: {
      type: String,
      default: ''
    },
    // Set when Liz wrote the description: called once with what became of the case. A prop and
    // not an event, because the answer of the API can arrive after the page has gone.
    finish: {
      type: Function,
      default: null
    }
  },

  emits: ['update:description', 'close'],

  data() {
    return {
      // edit, confirm or done
      step: 'edit',
      sending: false,
      error: null,
      // Kept when the user goes back to the text, unlike error
      lastError: null,
      caseNumber: null
    };
  },

  computed: {
    length() {
      return descriptionLength(this.description);
    },

    tooLong() {
      return this.length > MAX_CASE_DESCRIPTION;
    },

    canReview() {
      return !this.tooLong && this.description.trim().length > 0;
    }
  },

  methods: {
    close() {
      if (this.finish) {
        this.finish({ error: this.lastError });
      } else {
        this.$emit('close');
      }
    },

    back() {
      this.error = null;
      this.step = 'edit';
    },

    async create() {
      if (this.sending) {
        return;
      }
      this.sending = true;
      this.error = null;
      const finish = this.finish;

      try {
        const caseNumber = await createSupportCase(this.description);

        if (finish) {
          // The conversation shows the number
          finish({ caseNumber });

          return;
        }
        this.caseNumber = caseNumber;
        this.step = 'done';
        this.$emit('update:description', '');
      } catch (err) {
        console.error('Failed to create the support case:', err);
        this.error = err?.message || String(err);
        this.lastError = this.error;
      } finally {
        this.sending = false;
      }
    }
  },

  MAX_CASE_DESCRIPTION
};
</script>

<template>
  <AppModal name="sr-liz-case" :width="640" :click-to-close="false" :trigger-focus-trap="true" @close="close">
    <div class="liz-case" data-testid="sr-liz-case">
      <h4 data-modal-title>{{ t('sr.liz.case.title') }}</h4>

      <template v-if="step === 'done'">
        <Banner color="success" data-testid="sr-liz-case-created">
          {{ t('sr.liz.case.created', { number: String(caseNumber) }) }}
        </Banner>
        <div class="liz-case-actions">
          <button type="button" class="btn role-primary btn-sm" data-testid="sr-liz-case-close" @click="close">
            {{ t('sr.liz.case.close') }}
          </button>
        </div>
      </template>

      <template v-else>
        <Banner color="warning">{{ t('sr.liz.case.testOnly') }}</Banner>

        <template v-if="step === 'edit'">
          <Banner v-if="finish" color="info" data-testid="sr-liz-case-draft">{{ t('sr.liz.case.draftCheck') }}</Banner>
          <label for="sr-liz-case-description">{{ t('sr.liz.case.description') }}</label>
          <textarea
            id="sr-liz-case-description"
            :value="description"
            rows="12"
            :placeholder="t('sr.liz.case.placeholder')"
            data-testid="sr-liz-case-description"
            @input="$emit('update:description', $event.target.value)" />
          <div class="liz-case-count" :class="{ over: tooLong }">
            {{ length }} / {{ $options.MAX_CASE_DESCRIPTION }}
          </div>
          <div class="liz-case-actions">
            <button type="button" class="btn role-secondary btn-sm" data-testid="sr-liz-case-cancel" @click="close">
              {{ t('sr.liz.case.cancel') }}
            </button>
            <button
              type="button"
              class="btn role-primary btn-sm"
              :disabled="!canReview"
              data-testid="sr-liz-case-review"
              @click="step = 'confirm'">
              {{ t('sr.liz.case.review') }}
            </button>
          </div>
        </template>

        <template v-else>
          <div>{{ t('sr.liz.case.confirm') }}</div>
          <pre data-testid="sr-liz-case-preview">{{ description }}</pre>
          <Banner v-if="error" color="error" data-testid="sr-liz-case-error">
            {{ t('sr.liz.case.failed', { error }, true) }}
          </Banner>
          <div class="liz-case-actions">
            <button type="button" class="btn role-secondary btn-sm" :disabled="sending" @click="back">
              {{ t('sr.liz.case.back') }}
            </button>
            <button
              type="button"
              class="btn role-primary btn-sm"
              :disabled="sending"
              data-testid="sr-liz-case-create"
              @click="create">
              <i v-if="sending" class="icon icon-spinner icon-spin" />
              {{ t(sending ? 'sr.liz.case.creating' : 'sr.liz.case.create') }}
            </button>
          </div>
        </template>
      </template>
    </div>
  </AppModal>
</template>

<style lang="scss" scoped>
.liz-case {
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
    max-height: 45vh;
    margin: 0;
    padding: 10px;
    overflow: auto;
    border: 1px solid var(--border);
    white-space: pre-wrap;
    overflow-wrap: anywhere;
  }

  .liz-case-count {
    align-self: flex-end;
    font-size: 11px;
    color: var(--muted);

    &.over {
      color: var(--error);
      font-weight: bold;
    }
  }

  .liz-case-actions {
    display: flex;
    justify-content: flex-end;
    gap: 8px;
  }
}
</style>

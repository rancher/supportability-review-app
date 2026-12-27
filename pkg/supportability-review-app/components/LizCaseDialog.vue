<script>
import AppModal from '@shell/components/AppModal';
import { Banner } from '@components/Banner';
import { Checkbox } from '@components/Form/Checkbox';
import BundleTargetFields from './BundleTargetFields.vue';
import { bundleRun, startBundleRun, targetLabel } from '../utils/bundle-run';
import { canAttach } from '../utils/case-attachment';
import { storeContext } from '../utils/support-bundle';
import { MAX_CASE_DESCRIPTION, createSupportCase, descriptionLength } from '../utils/support-case';

// The dialog that creates a support case: write the description, check it, send it. The page
// keeps the description, so that closing the dialog does not lose it. The user can also have log
// bundles attached: they are collected and uploaded after the case has been created, while the
// dialog is closed already.
export default {
  name: 'LizCaseDialog',

  components: { AppModal, Banner, Checkbox, BundleTargetFields },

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
    },
    // Set with finish: called with the result when the log bundles have been uploaded or not
    reportBundles: {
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
      caseNumber: null,
      canAttach: canAttach(),
      attach: false,
      // What to collect; null while the selection is not complete
      bundleTarget: null,
      // After the case has been created: whether the collection has started, null when not asked for
      bundlesStarted: null,
      run: bundleRun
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
      return !this.tooLong && this.description.trim().length > 0 && (!this.attach || this.canCollect);
    },

    // Only one run at a time
    canCollect() {
      return !!this.bundleTarget && !this.run.running;
    },

    bundleLabel() {
      return this.bundleTarget
        ? this.t(
            'sr.caseUpload.target',
            {
              target: targetLabel(this.bundleTarget.cluster, this.bundleTarget.nodeName, (...args) => this.t(...args)),
              days: this.bundleTarget.days
            },
            true
          )
        : '';
    }
  },

  methods: {
    close() {
      if (this.sending) {
        return;
      }
      if (this.finish) {
        this.finish({ error: this.lastError });
      } else {
        this.$emit('close');
      }
    },

    setAttach(attach) {
      this.attach = attach;
      this.bundleTarget = null;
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
      const { finish, reportBundles } = this;
      // Taken now, because the page may have gone when the case has been created
      const ctx = storeContext(this.$store);
      const target = this.attach ? this.bundleTarget : null;
      const bundleLabel = this.bundleLabel;

      try {
        const caseNumber = await createSupportCase(this.description);

        const bundlesStarted = target ? !bundleRun.running : null;

        if (bundlesStarted) {
          // Not awaited: it takes minutes. LizBundleStatus shows the progress.
          startBundleRun(ctx, target, { caseNumber: String(caseNumber), fromLiz: true, onResult: reportBundles }).catch(
            (err) => console.error('Failed to collect the log bundles:', err)
          );
        }

        if (finish) {
          // The conversation shows the number
          finish({ caseNumber, bundles: target ? { started: bundlesStarted, label: bundleLabel } : undefined });

          return;
        }
        this.caseNumber = caseNumber;
        this.bundlesStarted = bundlesStarted;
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
        <Banner
          v-if="bundlesStarted !== null"
          :color="bundlesStarted ? 'info' : 'warning'"
          data-testid="sr-liz-case-bundles-started">
          {{ t(bundlesStarted ? 'sr.liz.case.bundles.started' : 'sr.liz.case.bundles.notStarted') }}
        </Banner>
        <div class="liz-case-actions">
          <button type="button" class="btn role-primary btn-sm" data-testid="sr-liz-case-close" @click="close">
            {{ t('sr.liz.case.close') }}
          </button>
        </div>
      </template>

      <template v-else>
        <Banner color="warning">{{ t(attach ? 'sr.caseUpload.testOnly' : 'sr.liz.case.testOnly') }}</Banner>

        <!-- Not v-if: going back must find the selection of the bundles again -->
        <div v-show="step === 'edit'" class="liz-case-step">
          <Banner v-if="finish" color="info" data-testid="sr-liz-case-draft">{{ t('sr.liz.case.draftCheck') }}</Banner>
          <label for="sr-liz-case-description">{{ t('sr.liz.case.description') }}</label>
          <textarea
            id="sr-liz-case-description"
            :value="description"
            :rows="attach ? 6 : 12"
            :placeholder="t('sr.liz.case.placeholder')"
            data-testid="sr-liz-case-description"
            @input="$emit('update:description', $event.target.value)" />
          <div class="liz-case-count" :class="{ over: tooLong }">
            {{ length }} / {{ $options.MAX_CASE_DESCRIPTION }}
          </div>
          <Checkbox
            :value="attach"
            :disabled="!attach && (!canAttach || run.running)"
            :label="t('sr.liz.case.bundles.attach')"
            data-testid="sr-liz-case-attach"
            @update:value="setAttach" />
          <div v-if="!canAttach" class="liz-case-note">{{ t('sr.caseUpload.needsHttps') }}</div>
          <div v-else-if="run.running" class="liz-case-note" data-testid="sr-liz-case-attach-busy">
            {{ t('sr.liz.case.bundles.busy') }}
          </div>
          <BundleTargetFields v-if="attach" @update:target="bundleTarget = $event" />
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
        </div>

        <template v-if="step === 'confirm'">
          <div>{{ t('sr.liz.case.confirm') }}</div>
          <pre data-testid="sr-liz-case-preview">{{ description }}</pre>
          <template v-if="attach">
            <div>{{ t('sr.liz.case.bundles.confirm') }}</div>
            <strong data-testid="sr-liz-case-bundles">{{ bundleLabel }}</strong>
          </template>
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

  .liz-case-step {
    display: flex;
    flex-direction: column;
    gap: 10px;
  }

  .liz-case-note {
    font-size: 12px;
    color: var(--muted);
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

<script>
import AppModal from '@shell/components/AppModal';
import { Banner } from '@components/Banner';
import LabeledSelect from '@shell/components/form/LabeledSelect';
import { RadioGroup } from '@components/Form/Radio';
import { formatSi } from '@shell/utils/units';
import { MAX_ATTACHMENT_BYTES, attachFile } from '../utils/case-attachment';
import { MAX_CASE_DESCRIPTION, createSupportCase, descriptionLength, listSupportCases } from '../utils/support-case';

const EXISTING = 'existing';
const NEW = 'new';

// The dialog that attaches downloaded log bundles to a support case, an existing or a new one:
// choose, check, send.
export default {
  name: 'CaseUploadDialog',

  components: { AppModal, Banner, LabeledSelect, RadioGroup },

  emits: ['close'],

  data() {
    return {
      // edit, confirm, sending or done
      step: 'edit',
      // { file, sent, state: waiting | sending | success | error | cancelled, error }
      items: [],
      target: EXISTING,
      cases: [],
      casesLoading: false,
      casesError: null,
      existingNumber: null,
      description: '',
      // Set once the new case exists, so that sending again does not create another one
      createdNumber: null,
      caseError: null,
      controller: null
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

    caseNumber() {
      return this.isNew ? this.createdNumber : this.existingNumber;
    },

    length() {
      return descriptionLength(this.description);
    },

    tooLong() {
      return this.length > MAX_CASE_DESCRIPTION;
    },

    validTarget() {
      return this.isNew ? !this.tooLong && this.description.trim().length > 0 : !!this.caseNumber;
    },

    canReview() {
      return this.validTarget && this.items.length > 0 && this.items.every(({ file }) => !this.fileProblem(file));
    },

    allSent() {
      return this.items.every((item) => item.state === 'success');
    },

    confirmText() {
      return this.isNew
        ? this.t('sr.caseUpload.confirmNew')
        : this.t('sr.caseUpload.confirmExisting', { number: this.caseNumber });
    }
  },

  mounted() {
    this.loadCases();
  },

  beforeUnmount() {
    this.controller?.abort();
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

    addFiles(event) {
      for (const file of Array.from(event.target.files || [])) {
        if (!this.items.some((item) => item.file.name === file.name && item.file.size === file.size)) {
          this.items.push({ file, sent: 0, state: 'waiting', error: null });
        }
      }
      // So that a removed file can be chosen again
      event.target.value = '';
    },

    removeFile(index) {
      this.items.splice(index, 1);
    },

    fileProblem(file) {
      if (!file.size) {
        return this.t('sr.caseUpload.emptyFile');
      }

      return file.size > MAX_ATTACHMENT_BYTES ? this.t('sr.caseUpload.tooLarge') : '';
    },

    fileSize(file) {
      return formatSi(file.size, { increment: 1024, suffix: 'iB', firstSuffix: 'B' });
    },

    percent(item) {
      return Math.floor((item.sent / item.file.size) * 100);
    },

    close() {
      if (this.step !== 'sending') {
        this.$emit('close');
      }
    },

    // Creates the case when needed and sends the files that have not arrived yet, so it also
    // serves to try again.
    async send() {
      if (this.step === 'sending') {
        return;
      }
      const controller = new AbortController();
      const { signal } = controller;

      this.controller = controller;
      this.step = 'sending';
      this.caseError = null;
      const items = this.items.filter((item) => item.state !== 'success');

      items.forEach((item) => Object.assign(item, { sent: 0, state: 'waiting', error: null }));

      try {
        if (this.isNew && !this.createdNumber) {
          this.createdNumber = String(await createSupportCase(this.description));
        }
        for (const item of items) {
          if (signal.aborted) {
            item.state = 'cancelled';
            continue;
          }
          item.state = 'sending';
          try {
            await attachFile(this.caseNumber, item.file, {
              signal,
              onProgress: (sent) => {
                item.sent = sent;
              }
            });
            item.state = 'success';
          } catch (err) {
            item.state = signal.aborted ? 'cancelled' : 'error';
            if (!signal.aborted) {
              console.error('Failed to attach the file:', err);
              item.error = err?.message || String(err);
            }
          }
        }
        this.step = 'done';
      } catch (err) {
        console.error('Failed to create the support case:', err);
        this.caseError = err?.message || String(err);
        this.step = 'confirm';
      } finally {
        this.controller = null;
      }
    },

    cancel() {
      this.controller?.abort();
    }
  },

  MAX_CASE_DESCRIPTION
};
</script>

<template>
  <AppModal name="sr-case-upload" :width="640" :click-to-close="false" :trigger-focus-trap="true" @close="close">
    <div class="case-upload" data-testid="sr-case-upload">
      <h4 data-modal-title>{{ t('sr.caseUpload.title') }}</h4>
      <Banner v-if="step !== 'done'" color="warning">{{ t('sr.caseUpload.testOnly') }}</Banner>

      <template v-if="step === 'edit'">
        <label for="sr-case-upload-files">{{ t('sr.caseUpload.files') }}</label>
        <input
          id="sr-case-upload-files"
          type="file"
          multiple
          accept=".gz,.tgz"
          data-testid="sr-case-upload-files"
          @change="addFiles" />
      </template>
      <pre v-else-if="step === 'confirm' && isNew" data-testid="sr-case-upload-preview">{{ description }}</pre>

      <div v-if="step === 'confirm'" data-testid="sr-case-upload-confirm">{{ confirmText }}</div>
      <Banner
        v-if="step === 'done'"
        :color="allSent ? 'success' : 'warning'"
        :data-testid="allSent ? 'sr-case-upload-success' : 'sr-case-upload-incomplete'">
        {{ t(allSent ? 'sr.caseUpload.done' : 'sr.caseUpload.incomplete', { number: caseNumber }) }}
      </Banner>

      <ul v-if="items.length">
        <li v-for="(item, i) in items" :key="`${item.file.name}-${item.file.size}`">
          <div class="file">
            <i v-if="item.state === 'sending'" class="icon icon-spinner icon-spin text-info" />
            <i v-else-if="item.state === 'success'" class="icon icon-checkmark text-success" />
            <i v-else-if="item.state === 'error'" class="icon icon-error text-error" />
            <span class="name">{{ item.file.name }}</span>
            <span class="size">{{ fileSize(item.file) }}</span>
            <span v-if="step === 'sending' || step === 'done'">{{ percent(item) }}%</span>
            <button
              v-if="step === 'edit'"
              type="button"
              class="btn role-link btn-sm"
              :aria-label="t('sr.caseUpload.removeFile', { name: item.file.name }, true)"
              @click="removeFile(i)">
              <i class="icon icon-close" />
            </button>
          </div>
          <div v-if="fileProblem(item.file) || item.error" class="text-error">
            {{ fileProblem(item.file) || item.error }}
          </div>
          <div v-else-if="item.state === 'cancelled'">{{ t('sr.caseUpload.cancelled') }}</div>
        </li>
      </ul>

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
              {{ t('sr.caseUpload.retry') }}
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
      </template>

      <Banner v-if="caseError" color="error" data-testid="sr-case-upload-error">
        {{ t('sr.liz.case.failed', { error: caseError }, true) }}
      </Banner>

      <div class="actions">
        <template v-if="step === 'edit'">
          <button type="button" class="btn role-secondary btn-sm" @click="close">{{ t('sr.liz.case.cancel') }}</button>
          <button
            type="button"
            class="btn role-primary btn-sm"
            :disabled="!canReview"
            data-testid="sr-case-upload-review"
            @click="step = 'confirm'">
            {{ t('sr.liz.case.review') }}
          </button>
        </template>
        <template v-else-if="step === 'confirm'">
          <button
            type="button"
            class="btn role-secondary btn-sm"
            @click="
              caseError = null;
              step = 'edit';
            ">
            {{ t('sr.liz.case.back') }}
          </button>
          <button type="button" class="btn role-primary btn-sm" data-testid="sr-case-upload-send" @click="send">
            {{ t(isNew ? 'sr.caseUpload.createAndUpload' : 'sr.caseUpload.upload') }}
          </button>
        </template>
        <button
          v-else-if="step === 'sending'"
          type="button"
          class="btn role-secondary btn-sm"
          data-testid="sr-case-upload-cancel"
          @click="cancel">
          {{ t('sr.caseUpload.cancelUpload') }}
        </button>
        <template v-else>
          <button
            v-if="!allSent"
            type="button"
            class="btn role-secondary btn-sm"
            data-testid="sr-case-upload-retry"
            @click="send">
            {{ t('sr.caseUpload.retry') }}
          </button>
          <button type="button" class="btn role-primary btn-sm" data-testid="sr-case-upload-close" @click="close">
            {{ t('sr.liz.case.close') }}
          </button>
        </template>
      </div>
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

  ul {
    max-height: 30vh;
    margin: 0;
    padding: 0;
    overflow: auto;
    list-style: none;
  }

  .file {
    display: flex;
    align-items: center;
    gap: 8px;
    min-height: 30px;

    .name {
      flex: 1;
      overflow-wrap: anywhere;
    }

    .size {
      color: var(--muted);
      white-space: nowrap;
    }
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

<script>
import day from 'dayjs';
import { MANAGEMENT } from '@shell/config/types';
import Loading from '@shell/components/Loading';
import ShellSelect from '@shell/components/form/Select';
import { Banner } from '@components/Banner';
import LizDigestPanel from '../components/LizDigestPanel.vue';
import LizSettingsPanel from '../components/LizSettingsPanel.vue';
import { SUPPORTABILITY_REVIEW_PRODUCT_NAME, SUPPORTABILITY_REVIEW_CRD_IDS, SR_APP_PAGES } from '../config/types';
import { HEALTH_CHECK_LABEL, HEALTH_CHECK_LABEL_VALUE } from '../utils/review-bundle';
import {
  DEFAULT_AI_OLLAMA_URL,
  DEFAULT_HEALTH_SETTINGS,
  loadHealthSettings,
  saveHealthSettings
} from '../utils/health-settings';
import { fetchChatHealth } from '../utils/chat';

// The names of the user's date and time format preferences, as on the Engine page
const DATE_FORMAT = 'date-format';
const TIME_FORMAT = 'time-format';

// How often healthz is polled for the banner. The design asks for at least 5 s
// of caching (§5.1); the backend caches its own probes for 60 s, and this is
// what makes an endpoint/model edit show up on its own (§4.3 of the API design:
// ConfigMap mount sync takes about a minute).
const HEALTH_REFRESH_MS = 30 * 1000;

// `question`'s limit, enforced client-side so an oversized question is a local
// message instead of a §4 422 (§4 of the API design)
const QUESTION_MAX_BYTES = 4096;

function createdAt(bundle) {
  return Date.parse(bundle.metadata?.creationTimestamp) || 0;
}

// The operator's status.display.state, as on the Engine page
function bundleState(bundle) {
  return bundle.status?.display?.state || 'pending';
}

// The Liz chat page: the header shows what the backend and the endpoint it uses
// are doing (§5.1), the settings panel edits the two chat keys (§6.8), and the
// digest view shows the evidence an answer would be grounded in (§5.5). Sending
// questions needs the backend's /ask, so the input is here but the send is not.
export default {
  name: 'LizPage',

  components: {
    Loading,
    Banner,
    ShellSelect,
    LizDigestPanel,
    LizSettingsPanel
  },

  data() {
    return {
      schemaMissing: false,
      // healthz: null until the first answer, then the document or 'error'
      health: null,
      healthFailed: false,
      healthTimer: null,
      // The defaults while they are being read; why a failure to read them is also shown
      settings: { ...DEFAULT_HEALTH_SETTINGS },
      settingsError: null,
      showSettings: false,
      settingsSaveStatus: null,
      settingsSaveError: null,
      pendingSettings: null,
      // The run questions and this view refer to; null follows the newest completed run
      selectedRunId: null,
      question: '',
      // The conversation. Stateless by design (§5.2): this array is the whole
      // history, and the close button is what clears it. Empty until /ask lands.
      messages: []
    };
  },

  async fetch() {
    if (!this.$store.getters['management/schemaFor'](SUPPORTABILITY_REVIEW_CRD_IDS.REVIEW_BUNDLE)) {
      this.schemaMissing = true;

      return;
    }

    await Promise.all([
      this.$store.dispatch('management/findAll', { type: SUPPORTABILITY_REVIEW_CRD_IDS.REVIEW_BUNDLE }),
      this.$store.dispatch('management/findAll', { type: MANAGEMENT.CLUSTER }).catch(() => []),
      loadHealthSettings(this.$store.dispatch)
        .then((settings) => {
          this.settings = settings;
        })
        .catch((err) => {
          console.error('Failed to load the health check settings:', err);
          this.settingsError = err?.message || String(err);
        }),
      this.refreshHealth()
    ]);
  },

  computed: {
    // Read from the store, so a run completing shows up through the websocket watch
    healthBundles() {
      const all = this.$store.getters['management/all'](SUPPORTABILITY_REVIEW_CRD_IDS.REVIEW_BUNDLE) || [];

      return all
        .filter((b) => b.metadata?.labels?.[HEALTH_CHECK_LABEL] === HEALTH_CHECK_LABEL_VALUE)
        .sort((a, b) => createdAt(b) - createdAt(a));
    },

    completedBundles() {
      return this.healthBundles.filter((b) => bundleState(b) === 'completed');
    },

    // §8.5: without a completed run there is nothing to ground an answer in, so
    // the input is disabled with an explanation; with one, the newest is the default
    runBundle() {
      return this.completedBundles.find((b) => b.id === this.selectedRunId) || this.completedBundles[0] || null;
    },

    hasRuns() {
      return !!this.completedBundles.length;
    },

    // A run exists but has not completed: the data is being collected, so the
    // message asks to wait instead of asking to collect
    hasBundles() {
      return !!this.healthBundles.length;
    },

    // Where a customer without collected data is pointed to produce it
    engineRoute() {
      return {
        name: `${SUPPORTABILITY_REVIEW_PRODUCT_NAME}-c-cluster-${SR_APP_PAGES.HEALTH_ENGINE}`,
        params: { cluster: this.$route.params.cluster }
      };
    },

    dateTimeFormat() {
      return `${this.$store.getters['prefs/get'](DATE_FORMAT)} ${this.$store.getters['prefs/get'](TIME_FORMAT)}`;
    },

    runOptions() {
      const format = this.dateTimeFormat;

      return this.completedBundles.map((b, i) => ({
        label:
          i === 0
            ? this.t(
                'sr.liz.latestRun',
                { date: day(b.status?.timestamp || b.metadata?.creationTimestamp).format(format) },
                true
              )
            : day(b.status?.timestamp || b.metadata?.creationTimestamp).format(format),
        value: b.id
      }));
    },

    selectedRun: {
      get() {
        return this.runBundle?.id || null;
      },
      set(id) {
        this.selectedRunId = id === this.completedBundles[0]?.id ? null : id;
      }
    },

    clusterNames() {
      const out = {};

      for (const c of this.$store.getters['management/all'](MANAGEMENT.CLUSTER) || []) {
        out[c.id] = c.nameDisplay || c.id;
      }

      return out;
    },

    // The header pill: ok / why not (§5.1), muted until the first healthz answers
    pill() {
      if (this.schemaMissing) {
        return null;
      }
      if (this.healthFailed) {
        return { state: 'muted', label: this.t('sr.liz.pill.backendUnreachable') };
      }
      if (!this.health) {
        return { state: 'muted', label: this.t('sr.liz.pill.checking') };
      }
      if (this.health.ok) {
        return { state: 'success', label: this.t('sr.liz.pill.local') };
      }
      if (this.health.store === 'unreachable') {
        return { state: 'error', label: this.t('sr.liz.pill.storeUnreachable') };
      }

      return { state: 'warning', label: this.t('sr.liz.pill.inferenceOffline') };
    },

    // The healthz states the banner can name, shown under the subtitle when not ok
    healthIssues() {
      if (!this.health || this.health.ok) {
        return [];
      }
      const out = [];

      if (this.health.store === 'unreachable') {
        out.push(this.t('sr.liz.issue.store'));
      }
      if (this.health.ollama === 'unreachable') {
        out.push(this.t('sr.liz.issue.ollama'));
      }

      return out;
    },

    // An endpoint that is not the in-cluster default (§5.1, §6.8): the digest's
    // destination, shown wherever it is not the chart's Ollama
    usesDefaultEndpoint() {
      return !this.health || this.health.endpoint === DEFAULT_AI_OLLAMA_URL;
    },

    modelTag() {
      return this.health ? this.health.model : this.settings?.aiModel || '';
    },

    questionBytes() {
      return new TextEncoder().encode(this.question).length;
    },

    questionTooLong() {
      return this.questionBytes > QUESTION_MAX_BYTES;
    }
  },

  mounted() {
    if (!this.schemaMissing) {
      this.scheduleHealthRefresh();
    }
  },

  beforeUnmount() {
    clearTimeout(this.healthTimer);
    this.healthTimer = null;
  },

  methods: {
    async refreshHealth() {
      try {
        this.health = await fetchChatHealth();
        this.healthFailed = false;
      } catch (err) {
        // The backend or the proxy did not answer; the banner says so, quietly,
        // and the next poll tries again
        console.error('Failed to read the chat backend health:', err);
        this.health = null;
        this.healthFailed = true;
      }
    },

    scheduleHealthRefresh() {
      clearTimeout(this.healthTimer);

      this.healthTimer = setTimeout(async () => {
        await this.refreshHealth();

        // Not after the page has gone
        if (this.healthTimer) {
          this.scheduleHealthRefresh();
        }
      }, HEALTH_REFRESH_MS);
    },

    toggleSettings() {
      this.showSettings = !this.showSettings;

      // Don't carry "Saved" over to the next time the panel is opened
      if (this.settingsSaveStatus === 'saved') {
        this.settingsSaveStatus = null;
      }
    },

    // Called by the settings panel with the keys that changed; saves run one at a
    // time, the newest change last, as on the Engine page. The values go to the
    // Engine Settings ConfigMap, which is where the chat backend reads them (§6.8).
    async saveSettings(changes) {
      if (!Object.keys(changes).length) {
        return;
      }
      this.settings = { ...this.settings, ...changes };
      this.pendingSettings = { ...this.pendingSettings, ...changes };

      if (this.settingsSaveStatus === 'saving') {
        return;
      }

      this.settingsSaveStatus = 'saving';

      while (this.pendingSettings) {
        const next = this.pendingSettings;

        this.pendingSettings = null;

        try {
          await saveHealthSettings(this.$store.dispatch, next);
          this.settingsError = null;
          this.settingsSaveError = null;

          // healthz follows the mount within about a minute; the next poll shows it
          this.refreshHealth();
        } catch (err) {
          console.error('Failed to save the chat settings:', err);
          this.settingsSaveError = err?.message || String(err);
        }
      }

      this.settingsSaveStatus = this.settingsSaveError ? 'error' : 'saved';
    },

    // The conversation is UI-side only (§5.2), so reset is clearing it
    resetChat() {
      this.messages = [];
      this.question = '';
    }
  },

  QUESTION_MAX_BYTES
};
</script>

<template>
  <Loading v-if="$fetchState.pending" />
  <div v-else class="sr-liz">
    <div class="liz-header">
      <div>
        <div class="liz-title-row">
          <h1 class="liz-title">{{ t('sr.liz.title') }}</h1>
          <span v-if="pill" class="liz-pill" :class="pill.state" data-testid="sr-liz-pill">
            <i class="icon icon-lock" />
            {{ pill.label }}
          </span>
        </div>
        <div class="liz-subtitle">
          <span v-if="healthIssues.length">{{ healthIssues.join(' · ') }}</span>
          <span v-else>{{ t('sr.liz.subtitle') }}</span>
        </div>
      </div>
      <div class="liz-header-actions">
        <button
          type="button"
          class="btn role-secondary btn-sm"
          :class="{ active: showSettings }"
          :disabled="schemaMissing"
          data-testid="sr-liz-settings-toggle"
          @click="toggleSettings">
          <i class="icon icon-gear" />
          {{ t('sr.liz.settings.button') }}
        </button>
        <span v-if="modelTag" class="liz-model-tag" :title="health ? health.endpoint : ''">Ollama: {{ modelTag }}</span>
        <button
          type="button"
          class="liz-reset-btn"
          :title="t('sr.liz.reset')"
          data-testid="sr-liz-reset"
          @click="resetChat">
          <i class="icon icon-close" />
        </button>
      </div>
    </div>

    <Banner v-if="schemaMissing" color="warning">
      <div v-clean-html="t('product.notInstalledOrNoSchema', {}, true)" />
    </Banner>

    <template v-else>
      <LizSettingsPanel
        v-if="showSettings"
        :value="settings"
        :models="health ? health.models : null"
        :save-status="settingsSaveStatus"
        :save-error="settingsSaveError"
        @change="saveSettings"
        @close="showSettings = false" />
      <Banner v-if="settingsError" color="warning">
        {{ t('sr.healthEngine.settings.loadFailed', { error: settingsError }, true) }}
      </Banner>

      <div class="liz-body">
        <div class="liz-messages" data-testid="sr-liz-messages">
          <div class="liz-msg assistant" data-testid="sr-liz-intro">
            {{ t('sr.liz.intro') }}
          </div>
          <div v-for="(m, i) in messages" :key="i" class="liz-msg" :class="m.role">{{ m.content }}</div>
        </div>

        <div v-if="runBundle" class="liz-evidence">
          <div class="run-controls">
            <span class="label">{{ t('sr.liz.run') }}</span>
            <ShellSelect
              v-if="runOptions.length"
              v-model:value="selectedRun"
              class="run-select"
              :options="runOptions"
              :searchable="false"
              :compact="true"
              data-testid="sr-liz-run" />
            <router-link :to="runBundle.detailLocation">{{ runBundle.metadata.name }}</router-link>
          </div>
          <LizDigestPanel :run="runBundle.id" :cluster-names="clusterNames" :date-format="dateTimeFormat" />
        </div>
      </div>

      <div class="liz-footer">
        <div v-if="!hasRuns" class="liz-no-runs" data-testid="sr-liz-no-runs">
          <i class="icon icon-info" />
          <span>{{ t(hasBundles ? 'sr.liz.noRunsCollecting' : 'sr.liz.noRuns') }}</span>
          <router-link
            v-if="!hasBundles"
            :to="engineRoute"
            class="btn btn-sm role-primary"
            data-testid="sr-liz-collect">
            {{ t('sr.liz.noRunsCollect') }}
          </router-link>
        </div>

        <div class="liz-input-box" :class="{ disabled: !runBundle }">
          <input
            v-model="question"
            type="text"
            class="liz-input"
            :placeholder="t(runBundle ? 'sr.liz.input.placeholder' : 'sr.liz.input.placeholderNoRun')"
            :disabled="!runBundle"
            :maxlength="$options.QUESTION_MAX_BYTES"
            data-testid="sr-liz-input" />
          <span class="liz-bytes" :class="{ over: questionTooLong }" data-testid="sr-liz-bytes">
            {{ questionBytes }} / {{ $options.QUESTION_MAX_BYTES }} B
          </span>
          <button
            type="button"
            class="liz-send-btn"
            :disabled="true"
            :title="t('sr.liz.comingSoon')"
            data-testid="sr-liz-send">
            <i class="icon icon-chevron-right" />
          </button>
        </div>

        <!-- while the backend does not answer, nothing is claimed here; the pill says it -->
        <div v-if="health && !usesDefaultEndpoint" class="liz-egress-warning" data-testid="sr-liz-egress-warning">
          <i class="icon icon-warning" />
          <span v-clean-html="t('sr.liz.egress.external', { endpoint: health.endpoint }, true)" />
        </div>
        <div v-else-if="health" class="liz-privacy-footer" data-testid="sr-liz-privacy">
          <span v-clean-html="t('sr.liz.egress.local', {}, true)" />
        </div>
      </div>
    </template>
  </div>
</template>

<style lang="scss" scoped>
.sr-liz {
  max-width: 820px;
  margin: 0 auto 30px;
  display: flex;
  flex-direction: column;
  min-height: calc(100vh - 145px);
  background-color: var(--box-bg);
  border: 1px solid var(--border);
  border-radius: var(--border-radius);
  overflow: hidden;

  .liz-header {
    display: flex;
    justify-content: space-between;
    align-items: center;
    gap: 10px;
    padding: 14px 20px;
    border-bottom: 1px solid var(--border);

    .liz-title-row {
      display: flex;
      align-items: center;
      gap: 10px;
    }

    .liz-title {
      margin: 0;
      font-size: 18px;
    }

    .liz-pill {
      display: inline-flex;
      align-items: center;
      gap: 6px;
      padding: 2px 10px;
      border: 1px solid var(--border);
      border-radius: 12px;
      font-size: 11px;
      font-weight: bold;
      text-transform: uppercase;
      letter-spacing: 0.4px;
      color: var(--muted);

      &.success {
        color: var(--success);
        border-color: var(--success);
      }

      &.warning {
        color: var(--warning-text, var(--warning));
        border-color: var(--warning);
      }

      &.error {
        color: var(--error-text, var(--error));
        border-color: var(--error);
      }
    }

    .liz-subtitle {
      margin-top: 3px;
      font-size: 12px;
      color: var(--muted);
    }

    .liz-header-actions {
      display: flex;
      align-items: center;
      gap: 12px;
    }

    .liz-model-tag {
      font-family: var(--mono-font, monospace);
      font-size: 11px;
      color: var(--muted);
      padding: 4px 8px;
      border: 1px solid var(--border);
      border-radius: var(--border-radius);
      white-space: nowrap;
    }

    .liz-reset-btn {
      background: transparent;
      border: none;
      color: var(--muted);
      font-size: 16px;
      cursor: pointer;
      padding: 4px 8px;
      border-radius: var(--border-radius);

      &:hover {
        color: var(--body-text);
        background-color: var(--primary-hover-bg, var(--box-bg));
      }
    }
  }

  .liz-body {
    flex: 1;
    display: flex;
    flex-direction: column;
    gap: 20px;
    padding: 20px 24px;
    overflow-y: auto;

    .liz-messages {
      display: flex;
      flex-direction: column;
      gap: 12px;
    }

    .liz-msg {
      font-size: 14px;
      line-height: 1.6;
      max-width: 92%;

      &.assistant {
        align-self: flex-start;
        color: var(--body-text);
      }

      &.user {
        align-self: flex-end;
        padding: 8px 14px;
        border: 1px solid var(--border);
        border-radius: var(--border-radius);
        background-color: var(--input-bg, var(--box-bg));
      }
    }

    .liz-evidence {
      .run-controls {
        display: flex;
        align-items: center;
        gap: 10px;
        margin-bottom: 10px;
        font-size: 13px;
        color: var(--muted);

        .run-select {
          width: 220px;
        }
      }
    }
  }

  .liz-footer {
    padding: 14px 24px 18px;
    border-top: 1px solid var(--border);

    .liz-no-runs {
      display: flex;
      align-items: center;
      justify-content: center;
      gap: 10px;
      margin-bottom: 10px;
      padding: 8px 12px;
      font-size: 13px;
      color: var(--muted);
      border: 1px dashed var(--border);
      border-radius: var(--border-radius);
    }

    .liz-input-box {
      display: flex;
      align-items: center;
      gap: 10px;
      padding: 6px 8px 6px 14px;
      border: 1px solid var(--border);
      border-radius: var(--border-radius);
      background-color: var(--input-bg, var(--body-bg));

      &:focus-within {
        border-color: var(--primary);
      }

      &.disabled {
        opacity: 0.6;
      }

      .liz-input {
        flex: 1;
        border: none;
        background: transparent;
        color: var(--input-text);
        font-size: 14px;
        outline: none;
      }

      .liz-bytes {
        font-family: var(--mono-font, monospace);
        font-size: 11px;
        color: var(--muted);
        white-space: nowrap;

        &.over {
          color: var(--error);
          font-weight: bold;
        }
      }

      .liz-send-btn {
        width: 32px;
        height: 32px;
        border: none;
        border-radius: var(--border-radius);
        background-color: var(--box-bg);
        color: var(--muted);
        cursor: pointer;

        &:hover:not(:disabled) {
          background-color: var(--primary);
          color: var(--btn-text-on-bg-color, var(--header-bg));
        }

        &:disabled {
          opacity: 0.5;
          cursor: not-allowed;
        }
      }
    }

    .liz-egress-warning,
    .liz-privacy-footer {
      margin-top: 10px;
      display: flex;
      justify-content: center;
      align-items: center;
      gap: 6px;
      text-align: center;
      font-size: 12px;
      color: var(--muted);
    }

    .liz-egress-warning {
      color: var(--warning-text, var(--warning));
    }
  }
}
</style>

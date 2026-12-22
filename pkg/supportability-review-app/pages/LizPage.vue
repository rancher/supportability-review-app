<script>
import { MANAGEMENT } from '@shell/config/types';
import Loading from '@shell/components/Loading';
import { Banner } from '@components/Banner';
import LizDigestPanel from '../components/LizDigestPanel.vue';
import LizSettingsPanel from '../components/LizSettingsPanel.vue';
import { SUPPORTABILITY_REVIEW_PRODUCT_NAME, SUPPORTABILITY_REVIEW_CRD_IDS, SR_APP_PAGES } from '../config/types';
import { HEALTH_CHECK_LABEL, HEALTH_CHECK_LABEL_VALUE } from '../utils/review-bundle';
import {
  DEFAULT_AI_MODEL,
  DEFAULT_AI_OLLAMA_URL,
  DEFAULT_HEALTH_SETTINGS,
  DEFAULT_OLLAMA_PROXY_ENDPOINT_PARTS,
  buildOllamaProxyEndpoint,
  loadHealthSettings,
  loadOllamaEndpointDefaults,
  normalizeOllamaEndpoint,
  saveHealthSettings
} from '../utils/health-settings';
import {
  ChatError,
  answerControllers,
  buildChatHistory,
  cancelActiveAnswers,
  conversation,
  emptyChatDigest,
  fetchChatDigest,
  fetchChatHealth,
  fetchOllamaModels,
  prepareAnswer,
  streamChatAnswer,
  trimHistory
} from '../utils/chat';

// The names of the user's date and time format preferences, as on the Engine page
const DATE_FORMAT = 'date-format';
const TIME_FORMAT = 'time-format';

// How often the backend store health and the browser's Ollama probe are polled
// for the banner.
const HEALTH_REFRESH_MS = 30 * 1000;

// `question`'s limit, enforced client-side so an oversized question is a local
// message instead of being sent to Ollama.
const QUESTION_MAX_BYTES = 4096;

function createdAt(bundle) {
  return Date.parse(bundle.metadata?.creationTimestamp) || 0;
}

// The operator's status.display.state, as on the Engine page
function bundleState(bundle) {
  return bundle.status?.display?.state || 'pending';
}

// The Liz chat page: the header shows what the backend store and the endpoint
// the browser calls are doing (§5.1), the settings panel edits the two chat keys
// (§6.8), the digest view shows the evidence an answer is grounded in (§5.5),
// and the input sends questions: it reads the digest from the backend, builds
// the prompt, and streams the Ollama completion into the bubble.
export default {
  name: 'LizPage',

  components: {
    Loading,
    Banner,
    LizDigestPanel,
    LizSettingsPanel
  },

  data() {
    return {
      schemaMissing: false,
      // backend store health plus the browser's Ollama model probe: null until
      // the first refresh
      health: null,
      healthFailed: false,
      healthTimer: null,
      // The defaults while they are being read; why a failure to read them is also shown
      settings: { ...DEFAULT_HEALTH_SETTINGS },
      // The chart's default Ollama endpoint (§6.8), from sr-chat-ollama-config:
      // the parts the settings panel fields edit, and the assembled endpoint;
      // the static local ones before they are read and for older charts
      ollamaDefaultEndpointParts: { ...DEFAULT_OLLAMA_PROXY_ENDPOINT_PARTS },
      ollamaDefaultEndpoint: DEFAULT_AI_OLLAMA_URL,
      settingsError: null,
      showSettings: false,
      settingsSaveStatus: null,
      settingsSaveError: null,
      pendingSettings: null,
      question: '',
      // The conversation. Stateless by design (§5.2): the backend never
      // keeps one, this array is the whole history — and it is the module's,
      // not this component's, so a trip to the Engine page and back returns
      // to the same chat. The reset button clears it in place. Assistant
      // messages carry the live state of their stream while it answers (§5.3).
      messages: conversation
    };
  },

  async fetch() {
    if (!this.$store.getters['management/schemaFor'](SUPPORTABILITY_REVIEW_CRD_IDS.REVIEW_BUNDLE)) {
      this.schemaMissing = true;

      return;
    }

    // A question handed over by an "Ask Liz" link on the Overview page: the
    // input is prefilled, and the parameter is dropped from the URL so a
    // reload does not refill what the user has already edited away
    const ask = this.$route.query.ask;

    if (typeof ask === 'string' && ask.trim()) {
      this.question = ask.trim();

      const query = { ...this.$route.query };

      delete query.ask;
      this.$router.replace({ name: this.$route.name, params: this.$route.params, query }).catch(() => {});
    }

    await Promise.all([
      this.$store.dispatch('management/findAll', { type: SUPPORTABILITY_REVIEW_CRD_IDS.REVIEW_BUNDLE }),
      this.$store.dispatch('management/findAll', { type: MANAGEMENT.CLUSTER }).catch(() => []),
      loadOllamaEndpointDefaults(this.$store.dispatch)
        .then((parts) => {
          this.ollamaDefaultEndpointParts = { ...parts };
          this.ollamaDefaultEndpoint = buildOllamaProxyEndpoint(parts);

          return loadHealthSettings(this.$store.dispatch, this.ollamaDefaultEndpoint);
        })
        .then((settings) => {
          this.settings = settings;
        })
        .catch((err) => {
          console.error('Failed to load the health check settings:', err);
          this.settingsError = err?.message || String(err);
        })
    ]);

    // After the settings are read: the Ollama probe uses the configured endpoint.
    await this.refreshHealth();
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

    // The newest completed run; answers are grounded in this result. Null when
    // there is no result yet, and answers then carry an empty digest.
    runBundle() {
      return this.completedBundles[0] || null;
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

    clusterNames() {
      const out = {};

      for (const c of this.$store.getters['management/all'](MANAGEMENT.CLUSTER) || []) {
        out[c.id] = c.nameDisplay || c.id;
      }

      return out;
    },

    // The header pill: backend store and browser Ollama probe states (§5.1),
    // muted until the first refresh answers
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
      if (this.health.store === 'unreachable') {
        return { state: 'error', label: this.t('sr.liz.pill.storeUnreachable') };
      }
      if (this.health.models === null) {
        return { state: 'warning', label: this.t('sr.liz.pill.inferenceOffline') };
      }

      return { state: 'success', label: this.t('sr.liz.pill.local') };
    },

    // The dependency states the banner can name, shown under the subtitle when
    // not ok
    healthIssues() {
      if (!this.health) {
        return [];
      }
      const out = [];

      if (this.health.store === 'unreachable') {
        out.push(this.t('sr.liz.issue.store'));
      }
      if (this.health.models === null) {
        out.push(this.t('sr.liz.issue.ollama'));
      }

      return out;
    },

    // The endpoint the browser calls: the configured setting when set,
    // otherwise the chart's default endpoint
    ollamaEndpoint() {
      return this.settings?.aiOllamaUrl || this.ollamaDefaultEndpoint;
    },

    // An endpoint that is not the default (§5.1, §6.8): the questions/digest
    // destination, shown wherever it is not the chart's Ollama endpoint
    usesDefaultEndpoint() {
      return normalizeOllamaEndpoint(this.ollamaEndpoint) === normalizeOllamaEndpoint(this.ollamaDefaultEndpoint);
    },

    modelTag() {
      return this.settings?.aiModel || DEFAULT_AI_MODEL;
    },

    questionBytes() {
      return new TextEncoder().encode(this.question).length;
    },

    questionTooLong() {
      return this.questionBytes > QUESTION_MAX_BYTES;
    },

    // §5.2: sending is always possible; Ollama's own queue serializes concurrent
    // answers. Without a Health & Compliance Engine result, the prompt carries
    // an empty digest. An over-long question is caught here.
    canSend() {
      return !this.questionTooLong && this.question.trim().length > 0;
    }
  },

  // The conversation and the active answer requests are module state
  // (utils/chat.ts): they stay outside the reactive data, and the page's
  // remounts find the conversation waiting for it.

  mounted() {
    if (!this.schemaMissing) {
      this.scheduleHealthRefresh();
    }
  },

  beforeUnmount() {
    clearTimeout(this.healthTimer);
    this.healthTimer = null;
    // The active answer fetches are not the page's to close: their handlers
    // write into the module conversation, so an answer that was still arriving
    // when the user navigated away finishes on its own and is complete (or
    // visibly stopped with its error) on their return. Only Reset aborts them
    // early; otherwise every answer ends in a completion or an error.
  },

  methods: {
    // The run's name: the Engine page with this run picked in its Scan
    // selector (`?run=` is read by that page), rather than the bundle's own
    // detail page.
    runRoute(bundle) {
      return { ...this.engineRoute, query: { run: bundle.id } };
    },

    async refreshHealth() {
      try {
        const backend = await fetchChatHealth();

        // The Ollama probe runs from the browser so the Rancher proxy path gets
        // the session cookie; null means the endpoint is unreachable.
        const models = await fetchOllamaModels(this.ollamaEndpoint);

        this.health = {
          ok: backend.store === 'ok' && models !== null,
          store: backend.store,
          version: backend.version,
          models
        };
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
    // Engine Settings ConfigMap, which the Extension reads and probes (§6.8).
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

          // The browser probes the endpoint right away; show the result
          this.refreshHealth();
        } catch (err) {
          console.error('Failed to save the chat settings:', err);
          this.settingsSaveError = err?.message || String(err);
        }
      }

      this.settingsSaveStatus = this.settingsSaveError ? 'error' : 'saved';
    },

    // The conversation is UI-side only (§5.2), so reset is clearing it — and
    // aborting the answer fetches that were writing into it. Cleared in place:
    // the array is the module's, and replacing the reference would leave the
    // old one to keep growing out of sight.
    resetChat() {
      cancelActiveAnswers();
      this.messages.splice(0);
      this.question = '';
    },

    async submit() {
      if (!this.canSend) {
        return;
      }
      const question = this.question.trim();
      const runBundle = this.runBundle;
      const endpointSetting = this.ollamaEndpoint;
      const model = this.settings.aiModel || DEFAULT_AI_MODEL;
      const turns = buildChatHistory(this.messages);
      const { history, truncated } = trimHistory(turns);

      this.question = '';
      this.messages.push({ role: 'user', content: question });
      this.messages.push({
        role: 'assistant',
        content: '',
        streaming: true,
        stage: runBundle ? 'extracting' : 'preparing',
        meta: null,
        error: null
      });
      // The proxy, not the raw push target: the handlers below write through it
      // so the page sees every delta.
      const msg = this.messages[this.messages.length - 1];
      const controller = new AbortController();

      answerControllers.push(controller);

      const cleanup = () => {
        const i = answerControllers.indexOf(controller);

        if (i >= 0) {
          answerControllers.splice(i, 1);
        }
      };

      try {
        let digest;

        if (runBundle) {
          const digestAnswer = await fetchChatDigest(runBundle.id, controller.signal);

          if (controller.signal.aborted) {
            return;
          }
          if (digestAnswer.state !== 'ok') {
            if (digestAnswer.state === 'not_found') {
              throw new ChatError('digest_not_ready', 'the collection of this run has not finished');
            }
            if (digestAnswer.state === 'not_ready') {
              throw new ChatError('digest_missing', 'the digest could not be prepared');
            }
            throw new ChatError(
              'internal',
              digestAnswer.state === 'error' ? digestAnswer.error : `digest state ${digestAnswer.state}`
            );
          }
          digest = digestAnswer.digest;
        } else {
          digest = emptyChatDigest();
        }

        msg.stage = 'preparing';
        const prepared = prepareAnswer(question, digest, history, truncated, model);

        msg.meta = prepared.meta;

        msg.stage = 'generating';
        await streamChatAnswer(endpointSetting, prepared.request, controller, (text) => {
          msg.content += text;
        });
      } catch (err) {
        if (controller.signal.aborted && !(err instanceof ChatError && err.code === 'llm_timeout')) {
          // Reset canceled this answer; the conversation it wrote to is gone.
          return;
        }
        console.error('Failed to answer:', err);
        msg.streaming = false;
        msg.stage = null;
        msg.error = err instanceof ChatError ? err.code : 'internal';
        return;
      } finally {
        cleanup();
      }

      msg.streaming = false;
      msg.stage = null;
      if (!msg.content) {
        // An answer that streamed nothing said nothing; the bubble needs to
        // say that too rather than sit at "asking the model".
        msg.content = this.t('sr.liz.answer.empty');
      }
    },

    stageLabel(stage) {
      return this.t(stage ? `sr.liz.answer.stage.${stage}` : 'sr.liz.answer.queued');
    },

    // Stream error codes are translation keys (§5.3); anything the server put
    // in the message body (a validation complaint) is shown as it arrived.
    errorText(error) {
      if (/^[a-z_]+$/.test(error)) {
        return this.t(`sr.liz.answer.error.${error}`);
      }
      return error;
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
        <span v-if="modelTag" class="liz-model-tag" :title="ollamaEndpoint">Ollama: {{ modelTag }}</span>
        <button
          type="button"
          class="btn role-secondary btn-sm"
          :disabled="!messages.length"
          :title="t('sr.liz.resetTooltip')"
          data-testid="sr-liz-reset"
          @click="resetChat">
          <i class="icon icon-refresh" />
          {{ t('sr.liz.reset') }}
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
        :default-endpoint-parts="ollamaDefaultEndpointParts"
        :cluster-names="clusterNames"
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
          <div v-for="(m, i) in messages" :key="i" class="liz-msg" :class="m.role">
            <div class="liz-msg-content" :class="{ empty: !m.content }">{{ m.content }}</div>
            <div v-if="m.streaming" class="liz-msg-stage" data-testid="sr-liz-stage">
              <i class="icon icon-spinner icon-spin" />
              {{ stageLabel(m.stage) }}
            </div>
            <div v-if="m.error" class="liz-msg-error" data-testid="sr-liz-answer-error">
              {{ errorText(m.error) }}
            </div>
            <!-- §5.3 meta.cited: the digest errors this answer was built on,
                 expandable against the evidence panel's list (§3b) -->
            <details v-if="m.meta" class="liz-cited" data-testid="sr-liz-cited">
              <summary>
                {{
                  t(
                    m.meta.cited.length ? 'sr.liz.answer.cited' : 'sr.liz.answer.citedNone',
                    { count: m.meta.cited.length },
                    true
                  )
                }}
              </summary>
              <ul v-if="m.meta.cited.length">
                <li v-for="id in m.meta.cited" :key="id">
                  <code>{{ id }}</code>
                </li>
              </ul>
              <div v-if="m.meta.errorsOmitted" class="liz-cited-note">
                {{ t('sr.liz.answer.omitted', { count: m.meta.errorsOmitted }) }}
              </div>
              <div v-if="m.meta.truncated" class="liz-cited-note">
                {{ t('sr.liz.answer.truncated') }}
              </div>
            </details>
          </div>
        </div>

        <div v-if="runBundle" class="liz-evidence">
          <div class="run-controls">
            <span class="label">{{ t('sr.liz.run') }}</span>
            <router-link
              :to="runRoute(runBundle)"
              :title="t('sr.liz.runEngineTooltip')"
              data-testid="sr-liz-run-engine">
              {{ runBundle.metadata.name }}
            </router-link>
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

        <div class="liz-input-box">
          <input
            v-model="question"
            type="text"
            class="liz-input"
            :placeholder="t(runBundle ? 'sr.liz.input.placeholder' : 'sr.liz.input.placeholderNoRun')"
            :maxlength="$options.QUESTION_MAX_BYTES"
            data-testid="sr-liz-input"
            @keyup.enter="submit" />
          <span class="liz-bytes" :class="{ over: questionTooLong }" data-testid="sr-liz-bytes">
            {{ questionBytes }} / {{ $options.QUESTION_MAX_BYTES }} B
          </span>
          <button
            type="button"
            class="liz-send-btn"
            :disabled="!canSend"
            :title="t('sr.liz.send')"
            data-testid="sr-liz-send"
            @click="submit">
            <i class="icon icon-chevron-right" />
          </button>
        </div>

        <!-- while the health state is not known, nothing is claimed here; the pill says it -->
        <div v-if="health && !usesDefaultEndpoint" class="liz-egress-warning" data-testid="sr-liz-egress-warning">
          <i class="icon icon-warning" />
          <span v-clean-html="t('sr.liz.egress.external', { endpoint: ollamaEndpoint }, true)" />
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
        color: var(--on-success-banner, var(--success-text));
        background: var(--success-badge, var(--success));
        border-color: var(--success-badge, var(--success));
      }

      &.warning {
        // The filled chip the engine page's status controls use: the theme's
        // warning is a yellow that vanishes on white when read as text, but
        // it is a fine background for its contrast text (as the HealthEngine
        // and EOL chips show).
        color: var(--on-warning-banner, var(--warning-text));
        background: var(--warning-badge, var(--warning));
        border-color: var(--warning-badge, var(--warning));
      }

      &.error {
        // Match the warning chip: badge as the fill, banner text on it. The
        // state colors are not promised readable as text alone on the page
        // background, so the chip carries them the way the engine page's
        // status controls and the EOL components do.
        color: var(--on-error-banner, var(--error-text));
        background: var(--error-badge, var(--error));
        border-color: var(--error-badge, var(--error));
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
      display: flex;
      flex-direction: column;
      gap: 4px;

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

      .liz-msg-content {
        // The answer is streamed text, newlines and all (§5.3 delta).
        white-space: pre-wrap;

        &.empty {
          display: none;
        }
      }

      .liz-msg-stage {
        display: inline-flex;
        align-items: center;
        gap: 6px;
        font-size: 12px;
        color: var(--muted);
      }

      .liz-msg-error {
        font-size: 13px;
        // The state color itself. --error-text is the contrast text *on* a red
        // background, which in the light theme is white — fine on the pill's
        // colored chips, invisible as a message on the page background.
        color: var(--error);
      }

      .liz-cited {
        font-size: 12px;
        color: var(--muted);

        summary {
          cursor: pointer;
        }

        ul {
          margin: 4px 0 0;
          padding-left: 20px;
        }

        .liz-cited-note {
          margin-top: 4px;
          font-style: italic;
        }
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
      // The warning as amber text is unreadable on a light page, so this is
      // the filled chip again (the pill above, the engine page's status
      // controls): the badge fills, the banner text sits on it.
      width: fit-content;
      margin: 10px auto 0;
      padding: 6px 12px;
      border-radius: var(--border-radius);
      color: var(--on-warning-banner, var(--warning-text));
      background: var(--warning-badge, var(--warning));
    }
  }
}
</style>

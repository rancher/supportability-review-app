<script>
import { MANAGEMENT } from '@shell/config/types';
import Loading from '@shell/components/Loading';
import { isHarvesterCluster } from '@shell/utils/cluster';
import { Banner } from '@components/Banner';
import LizBundleStatus from '../components/LizBundleStatus.vue';
import LizCaseDialog from '../components/LizCaseDialog.vue';
import LizDigestPanel from '../components/LizDigestPanel.vue';
import LizMarkdown from '../components/LizMarkdown.vue';
import { SUPPORTABILITY_REVIEW_CRD_IDS } from '../config/types';
import { DEFAULT_HEALTH_SETTINGS, loadHealthSettings } from '../utils/health-settings';
import {
  ChatError,
  answerControllers,
  buildChatHistory,
  cancelActiveAnswers,
  conversation,
  createApprover,
  createCaseProposer,
  fetchChatHealth,
  fetchRelayStatus,
  prepareAnswer,
  streamChatAnswer,
  trimHistory
} from '../utils/chat';
import { fetchHelperData } from '../utils/helper-data';
import { buildKubectlDigest, DIGEST_HELPER_DATA, HARVESTER_PROVIDER } from '../utils/kubectl-digest';
import { rancherVersion } from '../utils/upgrade-warnings';

// The names of the user's date and time format preferences, as on the Engine page
const DATE_FORMAT = 'date-format';
const TIME_FORMAT = 'time-format';

// How often the backend store health and the Liz API relay are polled
// for the banner.
const HEALTH_REFRESH_MS = 30 * 1000;

// `question`'s limit, enforced client-side so an oversized question is a local
// message instead of being sent to the model.
const QUESTION_MAX_BYTES = 4096;

// The Liz chat page: the header shows what the Liz API relay and the chat
// backend health are doing (§5.1), the digest view shows the evidence an answer
// is grounded in (built live with kubectl reads), and the input sends questions:
// it builds the live digest, prepares the prompt, and streams the completion
// into the bubble. The Liz API, or another AI that answers instead, is configured in
// the chart of the operator; the API key stays in a Secret that only the chat backend reads.
export default {
  name: 'LizPage',

  components: {
    Loading,
    Banner,
    LizBundleStatus,
    LizCaseDialog,
    LizDigestPanel,
    LizMarkdown
  },

  data() {
    return {
      schemaMissing: false,
      // backend store health plus the relay status: null until
      // the first refresh
      health: null,
      healthFailed: false,
      healthTimer: null,
      healthRequest: 0,
      // The defaults while they are being read; why a failure to read them is also shown
      settings: { ...DEFAULT_HEALTH_SETTINGS },
      settingsError: null,
      question: '',
      // The support case dialog, and its text, which stays when the dialog is closed
      showCase: false,
      caseDescription: '',
      // The live digest built from kubectl reads, with its loading/error state;
      // digestPromise is shared by the evidence panel and Submit so a question
      // waits for the generation already running instead of starting another.
      digest: null,
      digestLoading: false,
      digestError: null,
      digestPromise: null,
      digestRequest: 0,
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
      this.$store.dispatch('management/findAll', { type: MANAGEMENT.CLUSTER }).catch(() => []),
      loadHealthSettings(this.$store.dispatch)
        .then((settings) => {
          this.settings = settings;
        })
        .catch((err) => {
          console.error('Failed to load the health check settings:', err);
          this.settingsError = err?.message || String(err);
        })
    ]);

    await this.refreshHealth();
    // The digest fills in below on its own; the page shows right away.
    this.ensureDigest().catch((err) => console.error('Failed to read the cluster digest:', err));
  },

  computed: {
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

    // The clusters the digest covers: the Engine settings' collectClusters when
    // set, otherwise every cluster Rancher manages. Harvester is included even when
    // Rancher hides it from the cluster lists, so that Liz can answer about it. Kubernetes
    // version falls back to the management cluster when nodes cannot be read.
    digestClusterInputs() {
      const all = this.$store.getters['management/all'](MANAGEMENT.CLUSTER) || [];
      const byId = {};

      for (const cluster of all) {
        byId[cluster.id] = cluster;
      }
      const configured = (this.settings.collectClusters || []).filter((id) => !!byId[id]);
      const ids = configured.length ? configured : Object.keys(byId);

      return ids.map((id) => ({
        id,
        name: byId[id]?.nameDisplay || id,
        k8sVersion: byId[id]?.kubernetesVersionRaw || byId[id]?.kubernetesVersion || '',
        provider: isHarvesterCluster(byId[id]) ? HARVESTER_PROVIDER : byId[id]?.status?.provider || ''
      }));
    },

    // The header pill: backend store and Liz API relay states (§5.1),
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
      if (this.unconfigured) {
        return { state: 'muted', label: this.t('sr.liz.pill.notConfigured') };
      }
      if (this.health.relay.error !== null) {
        return { state: 'warning', label: this.t('sr.liz.pill.inferenceOffline') };
      }

      // Working, but not green: data leaves the environment
      return { state: 'warning', label: this.t('sr.liz.pill.external') };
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
      if (this.unconfigured) {
        out.push(this.t('sr.liz.issue.notConfigured'));
      } else if (this.health.relay.error !== null) {
        out.push(this.health.relay.error || this.t('sr.liz.issue.relay'));
      }

      return out;
    },

    // The model of the Liz API, as the relay reports it; empty until it answers
    model() {
      return this.health?.relay.model || '';
    },

    // The relay answers, and says that nothing has been set
    unconfigured() {
      return !!this.health && !this.health.relay.model && this.health.relay.error === null;
    },

    // The first support case Liz proposes, shown in the dialog until the user decides
    pendingCase() {
      for (const m of this.messages) {
        if (m.pendingCases?.length) {
          return m.pendingCases[0];
        }
      }

      return null;
    },

    questionBytes() {
      return new TextEncoder().encode(this.question).length;
    },

    questionTooLong() {
      return this.questionBytes > QUESTION_MAX_BYTES;
    },

    // §5.2: sending is possible unless the Liz API is not configured. The prompt is
    // grounded in the live digest built from kubectl reads; an over-long question is
    // caught here.
    canSend() {
      return !this.unconfigured && !this.questionTooLong && this.question.trim().length > 0;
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
    // The Rancher version and helper data the lifecycle and support rules judge
    // by. A failure is handed to the digest, which reports it and is built anyway.
    async digestReferenceInput() {
      const input = { rancherVersion: rancherVersion(this.$store.getters), data: {}, errors: {} };

      await Promise.all(
        DIGEST_HELPER_DATA.map(async (name) => {
          try {
            input.data[name] = await fetchHelperData(this.$store.dispatch, name);
          } catch (err) {
            console.warn(`Failed to read ${name}:`, err);
            input.errors[name] = err?.message || err?._statusText || String(err);
          }
        })
      );

      return input;
    },

    async buildDigest() {
      const request = ++this.digestRequest;

      this.digestLoading = true;
      this.digestError = null;

      try {
        const digest = await buildKubectlDigest(this.digestClusterInputs, await this.digestReferenceInput());

        if (request === this.digestRequest) {
          this.digest = digest;
          this.digestLoading = false;
          this.digestError = null;
        }

        return digest;
      } catch (err) {
        if (request === this.digestRequest) {
          this.digestLoading = false;
          this.digestError = err?.message || String(err);
        }
        throw err;
      }
    },

    // Generates the digest once per page session; the evidence panel and a
    // question share the same promise. A failure clears the promise so the next
    // question or Retry tries again.
    ensureDigest() {
      if (!this.digestPromise) {
        const promise = this.buildDigest();

        this.digestPromise = promise.catch((err) => {
          this.digestPromise = null;
          throw err;
        });
      }

      return this.digestPromise;
    },

    retryDigest() {
      this.digest = null;
      this.digestPromise = null;
      this.ensureDigest().catch((err) => console.error('Failed to read the cluster digest:', err));
    },

    async refreshHealth() {
      const request = ++this.healthRequest;

      try {
        const backend = await fetchChatHealth();

        const relay = await fetchRelayStatus();

        // A newer refresh may have been started meanwhile
        if (request !== this.healthRequest) {
          return;
        }

        this.health = {
          ok: backend.store === 'ok' && relay.error === null && !!relay.model,
          store: backend.store,
          version: backend.version,
          relay
        };
        this.healthFailed = false;
      } catch (err) {
        if (request !== this.healthRequest) {
          return;
        }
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
      const digestReady = !!this.digest;
      const model = this.model;
      const turns = buildChatHistory(this.messages);
      const { history, truncated } = trimHistory(turns);

      this.question = '';
      this.messages.push({ role: 'user', content: question });
      this.messages.push({
        role: 'assistant',
        content: '',
        streaming: true,
        stage: digestReady ? 'preparing' : 'collecting',
        toolCall: null,
        meta: null,
        error: null,
        approvals: []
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
        let digest = digestReady ? this.digest : null;

        if (!digest) {
          try {
            digest = await this.ensureDigest();
          } catch (err) {
            if (controller.signal.aborted) {
              return;
            }
            console.error('Failed to build the cluster digest:', err);
            throw new ChatError('digest_missing', 'the cluster digest could not be built');
          }
          if (controller.signal.aborted) {
            return;
          }
        }

        msg.stage = 'preparing';
        const prepared = prepareAnswer(question, digest, history, truncated, model);

        msg.meta = prepared.meta;

        msg.stage = 'generating';
        await streamChatAnswer(
          prepared.request,
          controller,
          (text) => {
            msg.content += text;
          },
          prepared.meta.clusters,
          createApprover(msg, controller.signal),
          (line) => {
            msg.toolCall = line;
          },
          createCaseProposer(msg, controller.signal)
        );
      } catch (err) {
        if (controller.signal.aborted && !(err instanceof ChatError && err.code === 'llm_timeout')) {
          // Reset canceled this answer; the conversation it wrote to is gone.
          return;
        }
        console.error('Failed to answer:', err);
        msg.streaming = false;
        msg.stage = null;
        msg.error = err instanceof ChatError ? err.code : 'internal';
        msg.errorDetail = err?.message || String(err);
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

    // The stage of an answer, or what it waits for the user to do
    stageOf(message) {
      if (message.pendingCases?.length) {
        return 'case';
      }

      return message.approvals?.length ? 'approval' : message.stage;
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
            <i class="icon icon-external-link" />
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
          :disabled="schemaMissing || unconfigured"
          :title="t('sr.liz.case.tooltip')"
          data-testid="sr-liz-create-case"
          @click="showCase = true">
          <i class="icon icon-plus" />
          {{ t('sr.liz.case.title') }}
        </button>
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

    <!-- One at a time: a case the user is writing comes before one Liz proposes -->
    <LizCaseDialog
      v-if="pendingCase && !showCase"
      :key="pendingCase.id"
      v-model:description="pendingCase.description"
      :finish="pendingCase.finish"
      :report-bundles="pendingCase.reportBundles" />
    <LizCaseDialog v-if="showCase" v-model:description="caseDescription" @close="showCase = false" />

    <LizBundleStatus />

    <Banner v-if="schemaMissing" color="warning">
      <div v-clean-html="t('product.notInstalledOrNoSchema', {}, true)" />
    </Banner>

    <template v-else>
      <Banner v-if="settingsError" color="warning">
        {{ t('sr.healthEngine.settings.loadFailed', { error: settingsError }, true) }}
      </Banner>

      <div class="liz-body">
        <div class="liz-evidence">
          <LizDigestPanel
            :digest="digest"
            :loading="digestLoading"
            :error="digestError"
            :cluster-names="clusterNames"
            :date-format="dateTimeFormat"
            @retry="retryDigest" />
        </div>

        <div class="liz-messages" data-testid="sr-liz-messages">
          <div class="liz-msg assistant" data-testid="sr-liz-intro">
            {{ t('sr.liz.intro') }}
          </div>
          <div v-for="(m, i) in messages" :key="i" class="liz-msg" :class="m.role">
            <LizMarkdown v-if="m.role === 'assistant' && m.content" :content="m.content" />
            <div v-else-if="m.content" class="liz-msg-content">{{ m.content }}</div>
            <div v-if="m.streaming" class="liz-msg-stage" data-testid="sr-liz-stage">
              <i class="icon icon-spinner icon-spin" />
              {{ stageLabel(stageOf(m)) }}
            </div>
            <div
              v-if="m.streaming && m.toolCall"
              class="liz-msg-tool"
              :title="m.toolCall"
              data-testid="sr-liz-tool-call">
              {{ m.toolCall }}
            </div>
            <div v-for="a in m.approvals" :key="a.id" class="liz-approval" data-testid="sr-liz-approval">
              <div>
                {{ t('sr.liz.approval.title', { kind: a.kind }, true) }}
                <code>{{ a.namespace }}/{{ a.name }}</code>
                ({{ clusterNames[a.clusterId] || a.clusterId }})
              </div>
              <div class="liz-approval-note">{{ t('sr.liz.approval.note') }}</div>
              <details>
                <summary>{{ t('sr.liz.approval.contents') }}</summary>
                <pre>{{ a.text }}</pre>
              </details>
              <div class="liz-approval-actions">
                <button
                  type="button"
                  class="btn role-secondary btn-sm"
                  data-testid="sr-liz-approval-decline"
                  @click="a.decide(false)">
                  {{ t('sr.liz.approval.decline') }}
                </button>
                <button
                  type="button"
                  class="btn role-primary btn-sm"
                  data-testid="sr-liz-approval-allow"
                  @click="a.decide(true)">
                  {{ t('sr.liz.approval.allow') }}
                </button>
              </div>
            </div>
            <div v-for="number in m.createdCases" :key="number" class="liz-msg-case" data-testid="sr-liz-created-case">
              <i class="icon icon-checkmark" />
              {{ t('sr.liz.case.created', { number: String(number) }) }}
            </div>
            <div v-if="m.error" class="liz-msg-error" data-testid="sr-liz-answer-error">
              {{ errorText(m.error) }}
              <div v-if="m.errorDetail" class="liz-msg-error-detail" data-testid="sr-liz-answer-error-detail">
                {{ m.errorDetail }}
              </div>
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
      </div>

      <div class="liz-footer">
        <div class="liz-input-box">
          <input
            v-model="question"
            type="text"
            class="liz-input"
            :placeholder="t('sr.liz.input.placeholder')"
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

        <div class="liz-privacy-footer" data-testid="sr-liz-privacy">
          <span v-clean-html="t('sr.liz.egress', {}, true)" />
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
        // The question as it was typed; an answer is markdown (LizMarkdown).
        white-space: pre-wrap;
      }

      .liz-msg-stage {
        display: inline-flex;
        align-items: center;
        gap: 6px;
        font-size: 12px;
        color: var(--muted);
      }

      .liz-msg-tool {
        // One line; the tooltip carries the rest
        max-width: 100%;
        overflow: hidden;
        text-overflow: ellipsis;
        white-space: nowrap;
        font-family: var(--mono-font, monospace);
        font-size: 11px;
        color: var(--muted);
      }

      .liz-approval {
        display: flex;
        flex-direction: column;
        gap: 8px;
        padding: 12px 14px;
        border: 1px solid var(--warning);
        border-radius: var(--border-radius);
        font-size: 13px;
        overflow-wrap: anywhere;

        .liz-approval-note {
          font-size: 12px;
          color: var(--muted);
        }

        summary {
          cursor: pointer;
        }

        pre {
          max-height: 300px;
          margin: 6px 0 0;
          overflow: auto;
          font-size: 12px;
          white-space: pre-wrap;
        }

        .liz-approval-actions {
          display: flex;
          justify-content: flex-end;
          gap: 8px;
        }
      }

      .liz-msg-case {
        font-size: 13px;
        font-weight: bold;
      }

      .liz-msg-error {
        font-size: 13px;
        // The state color itself. --error-text is the contrast text *on* a red
        // background, which in the light theme is white — fine on the pill's
        // colored chips, invisible as a message on the page background.
        color: var(--error);

        .liz-msg-error-detail {
          font-size: 12px;
          color: var(--muted);
          overflow-wrap: anywhere;
        }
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
  }

  .liz-footer {
    padding: 14px 24px 18px;
    border-top: 1px solid var(--border);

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
  }
}
</style>

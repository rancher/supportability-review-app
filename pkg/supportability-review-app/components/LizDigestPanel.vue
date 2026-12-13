<script>
import day from 'dayjs';
import { Banner } from '@components/Banner';
import { fetchChatDigest } from '../utils/chat';

// The evidence view of §5.5: what a chat answer about this run would be grounded
// in. Reading it also shows the lazy trigger of §6.7 at work: the first read of
// a completed run's digest generates it in the backend, so the panel can sit in
// its loading state for a moment before the answer arrives.

export default {
  name: 'LizDigestPanel',

  components: { Banner },

  props: {
    // The run to show the digest of; null when there is nothing to show
    run: {
      type: String,
      default: null
    },
    // Cluster names by id, to label the digest's clusters like the Engine page does
    clusterNames: {
      type: Object,
      default: () => ({})
    },
    // The user's date/time format, from the page
    dateFormat: {
      type: String,
      default: 'YYYY-MM-DD HH:mm:ss'
    }
  },

  data() {
    return {
      loading: false,
      // The last answer of fetchChatDigest, or null before the first one
      answer: null,
      // Guards against a slow digest of an old run overwriting a newer selection
      request: 0
    };
  },

  computed: {
    digest() {
      return this.answer?.state === 'ok' ? this.answer.digest : null;
    }
  },

  watch: {
    run: {
      handler(run) {
        if (run) {
          this.load(run);
        }
      },
      immediate: true
    }
  },

  methods: {
    async load(run) {
      const request = ++this.request;

      this.loading = true;

      try {
        const answer = await fetchChatDigest(run);

        if (request === this.request) {
          this.answer = answer;
        }
      } finally {
        if (request === this.request) {
          this.loading = false;
        }
      }
    },

    retry() {
      if (this.run) {
        this.load(this.run);
      }
    },

    clusterName(id) {
      return this.clusterNames[id] || id;
    },

    time(value) {
      return value ? day(value).format(this.dateFormat) : '';
    },

    // E1..En are citable ids (§4); a digest from the fixed detector has none
    errorRows(digest) {
      return digest.errors.map((e) => ({ ...e, seen: `${this.time(e.firstSeen)} – ${this.time(e.lastSeen)}` }));
    }
  }
};
</script>

<template>
  <div class="liz-digest" data-testid="sr-liz-digest">
    <div class="digest-head">
      <h3>{{ t('sr.liz.digest.title') }}</h3>
      <span class="run">{{ run }}</span>
      <i v-if="loading" class="icon icon-spinner icon-spin" />
    </div>

    <div v-if="loading && !digest" class="digest-loading text-muted">
      {{ t('sr.liz.digest.loading') }}
    </div>

    <Banner v-else-if="answer && answer.state === 'not_found'" color="info" data-testid="sr-liz-digest-not-ready">
      {{ t('sr.liz.digest.notReady') }}
    </Banner>
    <Banner v-else-if="answer && answer.state === 'not_ready'" color="info" data-testid="sr-liz-digest-not-ready">
      {{ t('sr.liz.digest.notReady') }}
    </Banner>
    <Banner v-else-if="answer && answer.state === 'error'" color="error" data-testid="sr-liz-digest-error">
      {{ t('sr.liz.digest.failed', { error: answer.error }, true) }}
      <button type="button" class="btn btn-sm role-secondary retry" @click="retry">
        {{ t('sr.liz.digest.retry') }}
      </button>
    </Banner>

    <template v-else-if="digest">
      <div class="digest-meta text-muted">
        {{ t('sr.liz.digest.detector', { version: digest.detectorVersion }, true) }}
      </div>

      <Banner v-if="!digest.errors.length" color="success" data-testid="sr-liz-digest-clean">
        {{ t('sr.liz.digest.noErrors') }}
      </Banner>
      <table v-else class="digest-errors" data-testid="sr-liz-digest-errors">
        <thead>
          <tr>
            <th>{{ t('sr.liz.digest.columns.id') }}</th>
            <th>{{ t('sr.liz.digest.columns.severity') }}</th>
            <th>{{ t('sr.liz.digest.columns.component') }}</th>
            <th>{{ t('sr.liz.digest.columns.where') }}</th>
            <th>{{ t('sr.liz.digest.columns.pattern') }}</th>
            <th>{{ t('sr.liz.digest.columns.count') }}</th>
            <th>{{ t('sr.liz.digest.columns.seen') }}</th>
          </tr>
        </thead>
        <tbody>
          <tr v-for="e in errorRows(digest)" :key="e.id">
            <td>
              <code>{{ e.id }}</code>
            </td>
            <td>{{ e.severity }}</td>
            <td>{{ e.component }}</td>
            <td>
              {{ clusterName(e.cluster) }}
              <template v-if="e.namespace">/ {{ e.namespace }}</template>
              <template v-if="e.node">/ {{ e.node }}</template>
            </td>
            <td>
              {{ e.pattern }}
              <pre v-if="e.sample && e.sample.length" class="sample">{{ e.sample.join('\n') }}</pre>
            </td>
            <td>{{ e.count }}</td>
            <td class="text-muted">{{ e.seen }}</td>
          </tr>
        </tbody>
      </table>

      <table v-if="digest.clusters && digest.clusters.length" class="digest-clusters">
        <thead>
          <tr>
            <th>{{ t('sr.liz.digest.clusterColumns.name') }}</th>
            <th>{{ t('sr.liz.digest.clusterColumns.version') }}</th>
            <th>{{ t('sr.liz.digest.clusterColumns.nodes') }}</th>
          </tr>
        </thead>
        <tbody>
          <tr v-for="c in digest.clusters" :key="c.id">
            <td>{{ clusterName(c.id) }}</td>
            <td>{{ c.k8sVersion }}</td>
            <td>{{ c.nodeCount }}</td>
          </tr>
        </tbody>
      </table>

      <div v-if="digest.failedChecks && digest.failedChecks.length" class="digest-failed text-muted">
        {{ t('sr.liz.digest.failedChecks', { count: digest.failedChecks.length }, true) }}
      </div>
    </template>
  </div>
</template>

<style lang="scss" scoped>
.liz-digest {
  padding: 14px 16px;
  border: 1px solid var(--border);
  border-radius: var(--border-radius);
  background-color: var(--box-bg);

  .digest-head {
    display: flex;
    align-items: center;
    gap: 10px;
    margin-bottom: 10px;

    h3 {
      margin: 0;
      font-size: 14px;
    }

    .run {
      font-family: monospace;
      font-size: 12px;
      color: var(--muted);
    }
  }

  .digest-loading,
  .digest-meta {
    font-size: 12px;
    margin-bottom: 10px;
  }

  .retry {
    margin-left: 10px;
  }

  table {
    width: 100%;
    border-collapse: collapse;
    margin-top: 10px;

    th,
    td {
      padding: 6px 10px;
      text-align: left;
      border-bottom: 1px solid var(--border);
      vertical-align: top;
      font-size: 13px;
    }

    th {
      font-size: 12px;
      color: var(--muted);
    }
  }

  .sample {
    margin: 6px 0 0;
    padding: 6px 8px;
    font-size: 11px;
    background-color: var(--input-bg, var(--box-bg));
    border: 1px solid var(--border);
    border-radius: var(--border-radius);
    white-space: pre-wrap;
    word-break: break-all;
  }
}
</style>

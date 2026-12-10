<script>
import day from 'dayjs';
import { BadgeState } from '@components/BadgeState';

// The badge of each state of a cluster in a fleet run (status.clusters[].state)
const STATES = {
  pending: { color: 'bg-info' },
  collecting: { color: 'bg-info', icon: 'icon-spinner icon-spin' },
  received: { color: 'bg-success' },
  failed: { color: 'bg-error' },
  timeout: { color: 'bg-error' },
  excluded: { color: 'bg-warning' },
  // Not an operator state: a received cluster once the run has moved on to the analysis
  analyzing: { color: 'bg-info', icon: 'icon-spinner icon-spin' }
};

// The progress of each cluster of a Health & Compliance Engine run that the operator
// collects with Fleet: one row per cluster with its state and, when it failed or was
// left out, why.
export default {
  name: 'HealthRunProgress',

  components: { BadgeState },

  props: {
    // The ReviewBundle of the run
    bundle: {
      type: Object,
      required: true
    },
    // Formats the collection deadline in the user's preferred format
    dateFormat: {
      type: String,
      required: true
    }
  },

  computed: {
    clusters() {
      return this.bundle.status?.clusters || [];
    },

    // The operator sets the Collected condition when every cluster is done (or the
    // deadline has passed) and the merge and analysis job has started
    analyzing() {
      const collected = (this.bundle.status?.conditions || []).some(
        (c) => c.type === 'Collected' && c.status === 'True'
      );

      return collected && this.bundle.status?.display?.state === 'running';
    },

    // Shown while the operator still waits for the clusters
    deadline() {
      const deadline = this.bundle.status?.collectionDeadline;
      const waiting = this.clusters.some((c) => ['pending', 'collecting'].includes(c.state));

      return deadline && waiting ? day(deadline).format(this.dateFormat) : null;
    }
  },

  methods: {
    // A received cluster is shown as analyzed while the run analyzes; before that it
    // waits for the other clusters
    displayState(state) {
      return state === 'received' && this.analyzing ? 'analyzing' : state;
    },

    badge(state) {
      return STATES[state] || { color: 'bg-info' };
    },

    stateLabel(state) {
      const key = `sr.healthEngine.progress.state.${state}`;

      return this.$store.getters['i18n/exists'](key) ? this.t(key) : state;
    }
  }
};
</script>

<template>
  <div class="sr-health-run-progress" data-testid="sr-health-engine-progress">
    <table>
      <thead>
        <tr>
          <th>{{ t('sr.healthEngine.progress.cluster') }}</th>
          <th>{{ t('sr.healthEngine.progress.status') }}</th>
          <th>{{ t('sr.healthEngine.progress.reason') }}</th>
        </tr>
      </thead>
      <tbody>
        <tr v-for="c in clusters" :key="c.id" :data-testid="`sr-health-engine-progress-${c.id}`">
          <td>{{ c.name || c.id }}</td>
          <td>
            <BadgeState
              class="badge-compat"
              :color="badge(displayState(c.state)).color"
              :icon="badge(displayState(c.state)).icon"
              :label="stateLabel(displayState(c.state))" />
          </td>
          <td class="reason">{{ c.reason || '' }}</td>
        </tr>
      </tbody>
    </table>
    <div v-if="deadline" class="deadline">
      {{ t('sr.healthEngine.progress.deadline', { deadline }, true) }}
    </div>
  </div>
</template>

<style lang="scss" scoped>
.sr-health-run-progress {
  margin-bottom: 20px;
  padding: 8px 16px 12px;
  border: 1px solid var(--border);
  border-radius: var(--border-radius);
  background-color: var(--box-bg);

  table {
    border-collapse: collapse;
  }

  th,
  td {
    padding: 6px 24px 6px 0;
    text-align: left;
    vertical-align: middle;
  }

  th {
    font-size: 12px;
    color: var(--muted);
  }

  .reason {
    color: var(--muted);
  }

  .deadline {
    margin-top: 6px;
    font-size: 12px;
    color: var(--muted);
  }

  // The bundled BadgeState colors via `--*-badge` / `--on-*-banner`, which only Rancher 2.13+ themes define.
  .badge-compat.bg-info {
    color: var(--on-info-banner, var(--info-text));
    background: var(--info-badge, var(--info));
  }

  .badge-compat.bg-error {
    color: var(--on-error-banner, var(--error-text));
    background: var(--error-badge, var(--error));
  }

  .badge-compat.bg-warning {
    color: var(--on-warning-banner, var(--warning-text));
    background: var(--warning-badge, var(--warning));
  }

  .badge-compat.bg-success {
    color: var(--on-success-banner, var(--success-text));
    background: var(--success-badge, var(--success));
  }
}
</style>

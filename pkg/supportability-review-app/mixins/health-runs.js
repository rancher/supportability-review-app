import { SUPPORTABILITY_REVIEW_CRD_IDS } from '../config/types';
import { buildFindings } from '../utils/health-findings';
import { bundleDataUrl, HEALTH_CHECK_LABEL, HEALTH_CHECK_LABEL_VALUE } from '../utils/review-bundle';

function createdAt(bundle) {
  return Date.parse(bundle.metadata?.creationTimestamp) || 0;
}

// The operator's status.display.state; a bundle it has not picked up yet has none
export function bundleState(bundle) {
  return bundle.status?.display?.state || 'pending';
}

// The runs of the Health & Compliance Engine and the analyzer report of the one shown,
// for the Engine page and the dashboard. The component loads the ReviewBundles into the
// store; the report follows `reportBundle`, which a component can override to show
// another run than the newest.
export default {
  data() {
    return {
      // The analyzer report of `reportBundleId`; null until it has been read
      report: null,
      reportBundleId: null,
      reportError: null,
      loadingReport: false
    };
  },

  computed: {
    // Read from the store, so the state of a run updates through the websocket watch
    healthBundles() {
      const all = this.$store.getters['management/all'](SUPPORTABILITY_REVIEW_CRD_IDS.REVIEW_BUNDLE) || [];

      return all
        .filter((b) => b.metadata?.labels?.[HEALTH_CHECK_LABEL] === HEALTH_CHECK_LABEL_VALUE)
        .sort((a, b) => createdAt(b) - createdAt(a));
    },

    latestBundle() {
      return this.healthBundles[0] || null;
    },

    latestState() {
      return this.latestBundle ? bundleState(this.latestBundle) : null;
    },

    isRunning() {
      return this.latestState === 'pending' || this.latestState === 'running';
    },

    // The runs with results, newest first; failed runs have none
    completedBundles() {
      return this.healthBundles.filter((b) => bundleState(b) === 'completed');
    },

    // The newest run with results; an older one while a new run is in progress or failed
    latestCompleted() {
      return this.completedBundles[0] || null;
    },

    // The run whose results are shown
    reportBundle() {
      return this.latestCompleted;
    },

    findings() {
      return buildFindings(this.report);
    }
  },

  watch: {
    'reportBundle.id': {
      handler(id) {
        if (id && id !== this.reportBundleId) {
          this.loadReport(id);
        } else {
          // Back on the run already shown, or no run is left: a request still
          // under way is for another run and does not clear this itself
          this.loadingReport = false;
        }
      },
      immediate: true
    }
  },

  methods: {
    async loadReport(id) {
      // Whether this request is still the one the view is on: a newer selection
      // (the selector moved, or the run this was linked from is gone) owns the
      // view now, and a response arriving after it must not overwrite theirs.
      const current = () => this.reportBundle?.id === id;

      this.loadingReport = true;
      this.reportError = null;

      try {
        const response = await fetch(bundleDataUrl(id));

        if (!response.ok) {
          throw new Error(`HTTP error! Status: ${response.status}`);
        }

        const report = await response.json();

        if (!current()) {
          return;
        }

        this.report = report;
        this.reportBundleId = id;
      } catch (err) {
        if (!current()) {
          return;
        }

        console.error('Failed to load the health check report:', err);
        // The view shows the selected run's report or nothing; keeping the
        // previous run's under the new one's name is worse than an empty state.
        this.report = null;
        this.reportBundleId = null;
        this.reportError = err.message || String(err);
      } finally {
        if (current()) {
          this.loadingReport = false;
        }
      }
    }
  }
};

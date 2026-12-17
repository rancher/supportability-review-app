<script>
import day from 'dayjs';
import { MANAGEMENT } from '@shell/config/types';
import Loading from '@shell/components/Loading';
import Markdown from '@shell/components/Markdown';
import ShellSelect from '@shell/components/form/Select';
import { Banner } from '@components/Banner';
import { BadgeState } from '@components/BadgeState';
import { SUPPORTABILITY_REVIEW_CRD_IDS } from '../config/types';
import HealthSettingsPanel from '../components/HealthSettingsPanel.vue';
import HealthRunProgress from '../components/HealthRunProgress.vue';
import {
  HEALTH_CHECK_LABEL,
  HEALTH_CHECK_LABEL_VALUE,
  HEALTH_CHECK_KEEP,
  bundleDataUrl,
  bundleFileUrl,
  createHealthCheckBundle
} from '../utils/review-bundle';
import {
  DEFAULT_HEALTH_SETTINGS,
  SCHEDULES,
  SCHEDULE_DAYS,
  SCHEDULE_MANUAL,
  expectedScheduleStatus,
  loadHealthSettings,
  loadHealthStatus,
  saveHealthSettings
} from '../utils/health-settings';
import { SEVERITIES, buildFindings, clusterErrors } from '../utils/health-findings';

// The names of the user's date and time format preferences (DATE_FORMAT and TIME_FORMAT
// of @shell/store/prefs, which can't be imported here: it fails the extension's type check)
const DATE_FORMAT = 'date-format';
const TIME_FORMAT = 'time-format';

// Set by the operator on the runs it starts on the schedule
const TRIGGER_LABEL = 'sr.cattle.io/trigger';
const TRIGGER_SCHEDULE = 'schedule';

// How often the operator's status is read again: it changes when the settings change,
// when the route is checked and when a scheduled run starts. Right after the schedule
// is saved it is read more often, until the operator has picked the change up.
const STATUS_REFRESH_MS = 30 * 1000;
const STATUS_REFRESH_FAST_MS = 3 * 1000;
const STATUS_FAST_FOR_MS = 60 * 1000;

// The same view C1 takes: only Error (High) is critical red, the other two
// error levels read as the warning yellow, and the engine's Warning sits at
// the dashboard's info level, blue
const SEVERITY_COLORS = {
  errorHigh: 'bg-error',
  errorMedium: 'bg-warning',
  errorLow: 'bg-warning',
  warning: 'bg-info',
  passed: 'bg-success'
};

function createdAt(bundle) {
  return Date.parse(bundle.metadata?.creationTimestamp) || 0;
}

// The operator's status.display.state; a bundle it has not picked up yet has none
function bundleState(bundle) {
  return bundle.status?.display?.state || 'pending';
}

export default {
  name: 'HealthEnginePage',

  components: {
    Loading,
    Banner,
    BadgeState,
    Markdown,
    ShellSelect,
    HealthSettingsPanel,
    HealthRunProgress
  },

  data() {
    // A link from another page can name the run to show (the Liz page does);
    // it is picked up here, before the first report loads, so no newer run is
    // fetched and thrown away on the way in.
    const { run } = this.$route.query || {};

    return {
      schemaMissing: false,
      starting: false,
      pruning: false,
      settings: { ...DEFAULT_HEALTH_SETTINGS },
      // Why the settings could not be read; the defaults are used meanwhile
      settingsError: null,
      showSettings: false,
      // null, 'saving', 'saved' or 'error', shown in the Settings panel
      settingsSaveStatus: null,
      settingsSaveError: null,
      // Settings changed while a save was in flight, saved after it
      pendingSettings: null,
      // What the operator reports (sr-health-engine-status); null until it has written it
      healthStatus: null,
      statusTimer: null,
      // When the schedule was last saved, to read the status often for a while after it
      scheduleSavedAt: 0,
      // The run picked in the Scan selector, or named by `?run=`; null follows
      // the newest completed run, and an id that matches no completed run falls
      // back to it through `reportBundle`
      selectedBundleId: typeof run === 'string' && run ? run : null,
      // The analyzer report of `reportBundleId`
      report: null,
      reportBundleId: null,
      reportError: null,
      loadingReport: false,
      filters: { errorHigh: true, errorMedium: true, errorLow: true, warning: true, passed: false },
      expanded: {}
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
      this.refreshStatus()
    ]);

    // Linked to the newest run means following the newest, the way picking it
    // in the selector would; the id is the same view either way, so nothing
    // reloads. An unknown id already falls back to the newest through
    // `reportBundle`.
    if (this.selectedBundleId && this.selectedBundleId === this.latestCompleted?.id) {
      this.selectedBundleId = null;
    }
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

    latestFailed() {
      return this.latestState === 'error';
    },

    // The progress of each cluster of the latest run, while it runs or when it failed;
    // the results of a completed run tell which clusters could not be collected. Only
    // the runs collected through Fleet report it.
    showProgress() {
      return (this.isRunning || this.latestFailed) && !!this.latestBundle.status?.clusters?.length;
    },

    // The operator's summary of a running run, such as how many clusters are finished
    runningMessage() {
      return this.latestState === 'running' ? this.latestBundle.status?.display?.message || '' : '';
    },

    // The runs with results, newest first; failed runs have none
    completedBundles() {
      return this.healthBundles.filter((b) => bundleState(b) === 'completed');
    },

    // The newest run with results; an older one while a new run is in progress or failed
    latestCompleted() {
      return this.completedBundles[0] || null;
    },

    // The run whose results are shown: the one picked in the selector, or the newest when
    // none is picked or the picked one has been deleted
    reportBundle() {
      return this.completedBundles.find((b) => b.id === this.selectedBundleId) || this.latestCompleted;
    },

    // The run shown has its collected bundle in the bundle store; Prime customers are
    // asked to attach that file to a support case
    canDownloadBundle() {
      return !!this.reportBundle?.status?.fileName;
    },

    dateTimeFormat() {
      return `${this.$store.getters['prefs/get'](DATE_FORMAT)} ${this.$store.getters['prefs/get'](TIME_FORMAT)}`;
    },

    scanOptions() {
      const format = this.dateTimeFormat;

      // The runs started by the operator on the schedule are marked
      return this.completedBundles.map((b, i) => {
        const date = day(b.status?.timestamp || b.metadata?.creationTimestamp).format(format);
        const scheduled = b.metadata?.labels?.[TRIGGER_LABEL] === TRIGGER_SCHEDULE;
        let label = date;

        if (i === 0) {
          label = this.t(
            scheduled ? 'sr.healthEngine.latestScheduledScan' : 'sr.healthEngine.latestScan',
            { date },
            true
          );
        } else if (scheduled) {
          label = this.t('sr.healthEngine.scheduledScan', { date }, true);
        }

        return { label, value: b.id };
      });
    },

    // Picking the newest run goes back to following the newest, so a run that completes
    // later is shown
    selectedScan: {
      get() {
        return this.reportBundle?.id || null;
      },
      set(id) {
        this.selectedBundleId = id === this.latestCompleted?.id ? null : id;

        // Keep the URL telling what is shown, so a reload or a shared link
        // opens this same view — the `?run=` read on mount above. Following
        // the newest needs no parameter.
        const query = { ...this.$route.query };

        if (this.selectedBundleId) {
          query.run = this.selectedBundleId;
        } else {
          delete query.run;
        }

        this.$router.replace({ name: this.$route.name, params: this.$route.params, query }).catch(() => {});
      }
    },

    clusterNames() {
      const out = {};

      for (const c of this.$store.getters['management/all'](MANAGEMENT.CLUSTER) || []) {
        out[c.id] = c.nameDisplay || c.id;
      }

      return out;
    },

    clusterOptions() {
      return Object.entries(this.clusterNames)
        .map(([value, label]) => ({ label, value }))
        .sort((a, b) => a.label.localeCompare(b.label));
    },

    // The selected clusters that still exist
    selectedClusters() {
      return this.settings.collectClusters.filter((id) => this.clusterNames[id]);
    },

    clustersSummary() {
      if (!this.settings.collectClusters.length) {
        return this.t('sr.healthEngine.settings.allClustersShort');
      }

      return this.selectedClusters.map((id) => this.clusterName(id)).join(', ') || '—';
    },

    // The operator has not applied the saved schedule yet. Unknown when the settings
    // could not be read.
    scheduleApplying() {
      if (!this.healthStatus || this.settingsError) {
        return false;
      }
      const expected = expectedScheduleStatus(this.settings);

      return Object.entries(expected).some(([key, value]) => this.healthStatus[key] !== value);
    },

    // Why the operator does not follow the schedule, such as a value it does not know
    scheduleError() {
      return this.healthStatus && !this.scheduleApplying ? this.healthStatus.scheduleError : '';
    },

    // Shown after Next Scheduled Run: the time of the next run, or the schedule with why
    // no time is known
    nextRun() {
      const status = this.healthStatus;

      if (!status || this.scheduleApplying) {
        const settings = this.settings;
        let detail = '';

        if (status) {
          detail = this.t('sr.healthEngine.nextRun.applying');
        } else if (settings.schedule !== SCHEDULE_MANUAL) {
          detail = this.t('sr.healthEngine.nextRun.notReported');
        }

        return { text: this.scheduleLabel(settings), detail };
      }
      if (status.nextScheduledRun && !status.scheduleError) {
        return {
          text: day(status.nextScheduledRun).format(this.dateTimeFormat),
          detail: `(${this.scheduleLabel(status)})`
        };
      }

      // Manual Only, or a schedule the operator cannot follow, as it is written
      return { text: this.scheduleLabel(status), detail: '' };
    },

    // The clusters cannot upload their results through the Rancher URL: the operator
    // skips the scheduled runs and fails Run Check Now right away
    routeFailed() {
      return this.healthStatus?.routeCheck === 'failed';
    },

    routeCheckTime() {
      const time = this.healthStatus?.routeCheckTime;

      return time ? day(time).format(this.dateTimeFormat) : '';
    },

    // Why the last scheduled run was skipped, while the schedule is on
    skippedRun() {
      const status = this.healthStatus;

      if (!status?.lastScheduledRunMessage || status.schedule === SCHEDULE_MANUAL || this.scheduleError) {
        return null;
      }

      return {
        time: status.lastScheduledRun ? day(status.lastScheduledRun).format(this.dateTimeFormat) : '',
        reason: status.lastScheduledRunMessage.replace(/^skipped:\s*/, '')
      };
    },

    findings() {
      return buildFindings(this.report);
    },

    errors() {
      return clusterErrors(this.report);
    },

    counts() {
      const out = { errorHigh: 0, errorMedium: 0, errorLow: 0, warning: 0, passed: 0 };

      for (const f of this.findings) {
        out[f.severity]++;
      }

      return out;
    },

    visibleFindings() {
      return this.findings.filter((f) => this.filters[f.severity]);
    },

    // Of the rows shown by the filters
    allExpanded() {
      return this.visibleFindings.length > 0 && this.visibleFindings.every((f) => this.expanded[f.key]);
    }
  },

  watch: {
    'reportBundle.id': {
      handler(id) {
        if (id && id !== this.reportBundleId) {
          this.loadReport(id);
        }
      },
      immediate: true
    },

    'latestCompleted.id': {
      handler(id) {
        if (id) {
          this.pruneBundles();
        }
      },
      immediate: true
    }
  },

  mounted() {
    this.scheduleStatusRefresh();
  },

  beforeUnmount() {
    clearTimeout(this.statusTimer);
    this.statusTimer = null;
  },

  methods: {
    // Keeps the newest HEALTH_CHECK_KEEP runs once a run completes (or the page is opened
    // after one did). Only the bundles created by this page are touched, and never one
    // that is still collecting.
    async pruneBundles() {
      if (this.pruning) {
        return;
      }
      this.pruning = true;

      try {
        const old = this.healthBundles
          .slice(HEALTH_CHECK_KEEP)
          .filter((b) => !['pending', 'running'].includes(bundleState(b)));

        await Promise.all(
          old.map((b) =>
            b.remove().catch((err) => {
              console.error(`Failed to delete the old health check ${b.metadata.name}:`, err);
            })
          )
        );
      } finally {
        this.pruning = false;
      }
    },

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
        this.expanded = {};
      } catch (err) {
        if (!current()) {
          return;
        }

        console.error('Failed to load the health check report:', err);
        // The table shows the selected run's report or nothing; keeping the
        // previous run's under the new one's name is worse than an empty state.
        this.report = null;
        this.reportBundleId = null;
        this.reportError = err.message || String(err);
      } finally {
        if (current()) {
          this.loadingReport = false;
        }
      }
    },

    async runCheck() {
      this.starting = true;

      try {
        // Every cluster selected in the settings has been removed since
        if (this.settings.collectClusters.length && !this.selectedClusters.length) {
          throw new Error(this.t('sr.healthEngine.settings.noClusters'));
        }

        // The run collects with the advanced options from the settings, like a
        // scheduled run does
        await createHealthCheckBundle(this.$store, this.selectedClusters, this.settings);
      } catch (err) {
        this.$store.dispatch('growl/fromError', { title: this.t('sr.healthEngine.runFailed'), err }, { root: true });
      } finally {
        this.starting = false;
      }
    },

    async refreshStatus() {
      try {
        this.healthStatus = await loadHealthStatus(this.$store.dispatch);
      } catch (err) {
        // Shown as not reported; read again with the next refresh
        console.error('Failed to read the health check status:', err);
      }
    },

    scheduleStatusRefresh(delay) {
      clearTimeout(this.statusTimer);

      const fast = this.scheduleApplying && Date.now() - this.scheduleSavedAt < STATUS_FAST_FOR_MS;

      this.statusTimer = setTimeout(
        async () => {
          await this.refreshStatus();

          // Not after the page has gone
          if (this.statusTimer) {
            this.scheduleStatusRefresh();
          }
        },
        delay ?? (fast ? STATUS_REFRESH_FAST_MS : STATUS_REFRESH_MS)
      );
    },

    // Such as "Weekly on Sunday at 02:00 UTC", from the settings or the status. Values
    // the operator does not know are shown as they are.
    scheduleLabel({ schedule, scheduleTime, scheduleDay }) {
      if (!SCHEDULES.includes(schedule)) {
        return schedule;
      }
      if (schedule === SCHEDULE_MANUAL) {
        return this.t('sr.healthEngine.schedules.manual');
      }
      const dayLabel = SCHEDULE_DAYS.includes(scheduleDay)
        ? this.t(`sr.healthEngine.days.${scheduleDay}`)
        : scheduleDay;

      return this.t(`sr.healthEngine.scheduleSummary.${schedule}`, { time: scheduleTime, day: dayLabel }, true);
    },

    toggleSettings() {
      this.showSettings = !this.showSettings;

      // Don't carry "Saved" over to the next time the panel is opened
      if (this.settingsSaveStatus === 'saved') {
        this.settingsSaveStatus = null;
      }
    },

    // Called by the Settings panel on every (debounced) change with the keys that changed.
    // The page uses the new settings right away; saves run one at a time, the newest
    // change last.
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

          // Show the next run as soon as the operator has picked the schedule up
          if (['schedule', 'scheduleTime', 'scheduleDay'].some((key) => next[key] !== undefined)) {
            this.scheduleSavedAt = Date.now();
            this.scheduleStatusRefresh(STATUS_REFRESH_FAST_MS);
          }
        } catch (err) {
          console.error('Failed to save the health check settings:', err);
          this.settingsSaveError = err?.message || String(err);
        }
      }

      this.settingsSaveStatus = this.settingsSaveError ? 'error' : 'saved';
    },

    exportJson() {
      const blob = new Blob([JSON.stringify(this.report, null, 2)], { type: 'application/json' });
      const link = document.createElement('a');

      link.href = URL.createObjectURL(blob);
      link.download = `${this.reportBundleId}.json`;
      link.click();
      URL.revokeObjectURL(link.href);
    },

    // The collected bundle of the run shown, not the report: the file to attach to a
    // support case. The bundle store names it in its Content-Disposition, so no fetch:
    // a bundle can be too big to hold in memory as a blob.
    downloadBundle() {
      if (!this.canDownloadBundle) {
        return;
      }

      const link = document.createElement('a');

      link.href = bundleFileUrl(this.reportBundle.id);
      link.click();
    },

    toggleFilter(severity) {
      this.filters[severity] = !this.filters[severity];
    },

    toggleRow(key) {
      this.expanded = { ...this.expanded, [key]: !this.expanded[key] };
    },

    toggleAll() {
      if (this.allExpanded) {
        this.expanded = {};
      } else {
        this.expanded = Object.fromEntries(this.visibleFindings.map((f) => [f.key, true]));
      }
    },

    clusterName(id) {
      return this.clusterNames[id] || id;
    },

    severityColor(severity) {
      return SEVERITY_COLORS[severity];
    }
  },

  SEVERITIES
};
</script>

<template>
  <Loading v-if="$fetchState.pending" />
  <div v-else class="sr-health-engine">
    <div class="header">
      <h1>{{ t('sr.healthEngine.title', {}, true) }}</h1>
      <div v-if="!schemaMissing" class="actions">
        <button
          type="button"
          class="btn role-secondary"
          :class="{ active: showSettings }"
          data-testid="sr-health-engine-settings-toggle"
          @click="toggleSettings">
          <i class="icon icon-gear" />
          {{ t('sr.healthEngine.settings.button') }}
        </button>
        <button
          type="button"
          class="btn role-secondary"
          :disabled="!report"
          data-testid="sr-health-engine-export"
          @click="exportJson">
          {{ t('sr.healthEngine.export') }}
        </button>
        <button
          type="button"
          class="btn role-secondary"
          :disabled="!canDownloadBundle"
          data-testid="sr-health-engine-download-bundle"
          @click="downloadBundle">
          <i class="icon icon-download" />
          {{ t('sr.healthEngine.downloadBundle') }}
        </button>
        <button
          type="button"
          class="btn role-primary"
          :disabled="starting || isRunning"
          data-testid="sr-health-engine-run"
          @click="runCheck">
          <i v-if="starting || isRunning" class="icon icon-spinner icon-spin" />
          {{ t('sr.healthEngine.run') }}
        </button>
      </div>
    </div>

    <Banner v-if="schemaMissing" color="warning">
      <div v-clean-html="t('product.notInstalledOrNoSchema', {}, true)" />
    </Banner>

    <template v-else>
      <HealthSettingsPanel
        v-if="showSettings"
        :value="settings"
        :cluster-options="clusterOptions"
        :save-status="settingsSaveStatus"
        :save-error="settingsSaveError"
        @change="saveSettings"
        @close="showSettings = false" />
      <Banner v-if="settingsError" color="warning">
        {{ t('sr.healthEngine.settings.loadFailed', { error: settingsError }, true) }}
      </Banner>
      <Banner v-if="routeFailed" color="error" data-testid="sr-health-engine-route-failed">
        {{ t('sr.healthEngine.routeFailed', { message: healthStatus.routeCheckMessage || '' }, true) }}
        <span v-if="routeCheckTime" class="text-muted">
          {{ t('sr.healthEngine.routeCheckedAt', { time: routeCheckTime }, true) }}
        </span>
      </Banner>
      <Banner v-if="scheduleError" color="warning" data-testid="sr-health-engine-schedule-error">
        {{ t('sr.healthEngine.scheduleError', { error: scheduleError }, true) }}
      </Banner>
      <Banner v-if="skippedRun" color="warning" data-testid="sr-health-engine-schedule-skipped">
        {{ t('sr.healthEngine.scheduleSkipped', skippedRun, true) }}
      </Banner>
      <Banner v-if="isRunning" color="info" data-testid="sr-health-engine-running">
        <span v-if="latestState === 'pending'">{{ t('sr.healthEngine.pending') }}</span>
        <span v-else>{{ t('sr.healthEngine.running') }}</span>
        <span v-if="runningMessage" class="running-message">{{ runningMessage }}</span>
        <span class="bundle-name">{{ latestBundle.metadata.name }}</span>
      </Banner>
      <Banner v-else-if="latestFailed" color="error" data-testid="sr-health-engine-failed">
        {{ t('sr.healthEngine.failed', { message: latestBundle.status.display.message || '' }, true) }}
        <span class="bundle-name">{{ latestBundle.metadata.name }}</span>
      </Banner>
      <HealthRunProgress v-if="showProgress" :bundle="latestBundle" :date-format="dateTimeFormat" />

      <div class="controls">
        <div class="scan-info">
          <i class="icon icon-clock" />
          {{ t('sr.healthEngine.scan') }}
          <ShellSelect
            v-if="scanOptions.length"
            v-model:value="selectedScan"
            class="scan-select"
            :options="scanOptions"
            :searchable="false"
            :compact="true"
            data-testid="sr-health-engine-scan" />
          <strong v-else>{{ t('sr.healthEngine.never') }}</strong>
          <i v-if="loadingReport" class="icon icon-spinner icon-spin" />
          <span class="separator">|</span>
          {{ t('sr.healthEngine.nextRun.label') }}
          <strong data-testid="sr-health-engine-next-run">{{ nextRun.text }}</strong>
          <span v-if="nextRun.detail">{{ nextRun.detail }}</span>
          <span class="separator">|</span>
          {{ t('sr.healthEngine.settings.clustersLabel') }}
          <strong data-testid="sr-health-engine-clusters">{{ clustersSummary }}</strong>
          <template v-if="reportBundle">
            <span class="separator">|</span>
            <strong>{{ reportBundle.metadata.name }}</strong>
          </template>
        </div>
        <div v-if="report" class="filter-group">
          <button
            v-for="s in $options.SEVERITIES"
            :key="s"
            type="button"
            class="filter-pill"
            :class="[s, { active: filters[s] }]"
            :data-testid="`sr-health-engine-filter-${s}`"
            @click="toggleFilter(s)">
            {{ t(`sr.healthEngine.filter.${s}`, { count: counts[s] }, true) }}
          </button>
          <button
            type="button"
            class="btn btn-sm role-secondary"
            :disabled="!visibleFindings.length"
            data-testid="sr-health-engine-toggle-all"
            @click="toggleAll">
            <i class="icon" :class="allExpanded ? 'icon-chevron-up' : 'icon-chevron-down'" />
            {{ t(allExpanded ? 'sr.healthEngine.collapseAll' : 'sr.healthEngine.expandAll') }}
          </button>
        </div>
      </div>

      <Banner v-if="reportError" color="error">
        {{ t('sr.healthEngine.reportFailed', { error: reportError }, true) }}
      </Banner>
      <Banner v-for="e in errors" :key="e.clusterId" color="warning">
        {{ t('sr.healthEngine.clusterError', { cluster: clusterName(e.clusterId), error: e.error }, true) }}
      </Banner>

      <div v-if="loadingReport && !report" class="empty">
        <i class="icon icon-spinner icon-spin" />
      </div>
      <div v-else-if="!report && !reportError" class="empty" data-testid="sr-health-engine-empty">
        {{ t(isRunning ? 'sr.healthEngine.firstRun' : 'sr.healthEngine.noResults') }}
      </div>
      <table v-else-if="report" class="findings" data-testid="sr-health-engine-table">
        <thead>
          <tr>
            <th class="col-toggle" />
            <th>{{ t('sr.healthEngine.columns.severity') }}</th>
            <th>{{ t('sr.healthEngine.columns.title') }}</th>
            <th>{{ t('sr.healthEngine.columns.category') }}</th>
            <th>{{ t('sr.healthEngine.columns.clusters') }}</th>
          </tr>
        </thead>
        <tbody>
          <tr v-if="!visibleFindings.length">
            <td colspan="5" class="text-muted">{{ t('sr.healthEngine.noFindings') }}</td>
          </tr>
          <template v-for="f in visibleFindings" :key="f.key">
            <tr class="finding-row" @click="toggleRow(f.key)">
              <td class="col-toggle">
                <i class="icon" :class="expanded[f.key] ? 'icon-chevron-down' : 'icon-chevron-right'" />
              </td>
              <td>
                <BadgeState
                  class="badge-compat"
                  :color="severityColor(f.severity)"
                  :label="t(`sr.healthEngine.severity.${f.severity}`)" />
              </td>
              <td class="finding-title">{{ f.title }}</td>
              <td>{{ f.category }}</td>
              <td>
                <code v-for="c in f.clusters" :key="c.clusterId" class="cluster">{{ clusterName(c.clusterId) }}</code>
              </td>
            </tr>
            <tr v-if="expanded[f.key]" class="details-row">
              <td colspan="5">
                <dl>
                  <dt>{{ t('sr.healthEngine.details.check') }}</dt>
                  <dd>
                    {{ f.checkId }}
                    <span v-if="f.group" class="text-muted">— {{ f.group }}</span>
                  </dd>
                  <template v-if="f.remediation">
                    <dt>{{ t('sr.healthEngine.details.remediation') }}</dt>
                    <dd class="remediation"><Markdown :value="f.remediation" /></dd>
                  </template>
                  <template v-for="c in f.clusters" :key="c.clusterId">
                    <template v-if="c.nodes && c.nodes.length">
                      <dt>{{ t('sr.healthEngine.details.nodes', { cluster: clusterName(c.clusterId) }, true) }}</dt>
                      <dd>
                        <code v-for="n in c.nodes" :key="n" class="cluster">{{ n }}</code>
                      </dd>
                    </template>
                  </template>
                </dl>
              </td>
            </tr>
          </template>
        </tbody>
      </table>
    </template>
  </div>
</template>

<style lang="scss" scoped>
.sr-health-engine {
  .header {
    display: flex;
    justify-content: space-between;
    align-items: center;
    margin-bottom: 20px;

    h1 {
      margin: 0;
    }

    .actions {
      display: flex;
      gap: 10px;
    }
  }

  .bundle-name {
    margin-left: 6px;
    font-weight: bold;
  }

  .running-message {
    margin-left: 6px;
  }

  .controls {
    display: flex;
    flex-wrap: wrap;
    justify-content: space-between;
    align-items: center;
    gap: 10px;
    padding: 12px 16px;
    border: 1px solid var(--border);
    border-bottom: none;
    border-radius: var(--border-radius) var(--border-radius) 0 0;
    background-color: var(--box-bg);
  }

  .scan-info {
    display: flex;
    flex-wrap: wrap;
    align-items: center;
    gap: 6px;
    font-size: 13px;
    color: var(--muted);

    .scan-select {
      width: 240px;
    }

    .separator {
      margin: 0 2px;
    }
  }

  .filter-group {
    display: flex;
    flex-wrap: wrap;
    align-items: center;
    gap: 8px;
  }

  .filter-pill {
    padding: 4px 12px;
    border: 1px solid var(--border);
    border-radius: 14px;
    font-size: 12px;
    cursor: pointer;
    color: var(--muted);
    background: transparent;

    // Filled with the same colors as the Severity badges: yellow text on the light
    // theme's white background is hard to read.
    &.active.errorHigh {
      color: var(--on-error-banner, var(--error-text));
      background: var(--error-badge, var(--error));
      border-color: var(--error-badge, var(--error));
    }

    &.active.errorMedium,
    &.active.errorLow {
      color: var(--on-warning-banner, var(--warning-text));
      background: var(--warning-badge, var(--warning));
      border-color: var(--warning-badge, var(--warning));
    }

    &.active.warning {
      color: var(--on-info-banner, var(--info-text));
      background: var(--info-badge, var(--info));
      // the fill is soft, so the border keeps the active state visible
      border-color: var(--on-info-banner, var(--info));
    }

    &.active.passed {
      color: var(--on-success-banner, var(--success-text));
      background: var(--success-badge, var(--success));
      border-color: var(--success-badge, var(--success));
    }
  }

  .empty {
    padding: 30px;
    text-align: center;
    color: var(--muted);
    border: 1px solid var(--border);
  }

  .findings {
    width: 100%;
    border-collapse: collapse;
    border: 1px solid var(--border);

    th,
    td {
      padding: 10px 12px;
      text-align: left;
      border-bottom: 1px solid var(--border);
      vertical-align: top;
    }

    th {
      font-size: 12px;
      color: var(--muted);
      background-color: var(--sortable-table-header-bg, var(--box-bg));
    }

    .col-toggle {
      width: 30px;
      color: var(--muted);
    }

    .finding-row {
      cursor: pointer;

      &:hover {
        background-color: var(--sortable-table-hover-bg, var(--box-bg));
      }
    }

    .finding-title {
      font-weight: bold;
    }

    .details-row > td {
      background-color: var(--box-bg);
    }

    dl {
      margin: 0 0 0 30px;

      dt {
        margin-top: 8px;
        font-size: 12px;
        font-weight: bold;
        color: var(--muted);
        text-transform: uppercase;

        &:first-child {
          margin-top: 0;
        }
      }

      dd {
        margin: 2px 0 0;
      }
    }

    // The Markdown component shows a Loading overlay until marked is loaded; keep it inside the cell
    .remediation {
      position: relative;

      :deep(p) {
        margin: 0 0 6px;
      }

      :deep(p:last-child) {
        margin-bottom: 0;
      }
    }
  }

  .cluster {
    display: inline-block;
    margin: 0 6px 4px 0;
  }

  // The bundled BadgeState colors via `--*-badge` / `--on-*-banner`, which only Rancher 2.13+ themes define.
  .badge-compat.bg-error {
    color: var(--on-error-banner, var(--error-text));
    background: var(--error-badge, var(--error));
  }

  .badge-compat.bg-warning {
    color: var(--on-warning-banner, var(--warning-text));
    background: var(--warning-badge, var(--warning));
  }

  .badge-compat.bg-info {
    color: var(--on-info-banner, var(--info-text));
    background: var(--info-badge, var(--info));
  }

  .badge-compat.bg-success {
    color: var(--on-success-banner, var(--success-text));
    background: var(--success-badge, var(--success));
  }
}
</style>

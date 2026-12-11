<script>
import { Banner } from '@components/Banner';
import { Checkbox } from '@components/Form/Checkbox';
import LabeledInput from '@components/Form/LabeledInput/LabeledInput.vue';
import LabeledSelect from '@shell/components/form/LabeledSelect.vue';
import Tolerations from '@shell/components/form/Tolerations';
import {
  DEFAULT_SCHEDULE_DAY,
  DEFAULT_SCHEDULE_TIME,
  DEFAULT_SONOBUOY_NAMESPACE,
  SCHEDULES,
  SCHEDULE_DAYS,
  SCHEDULE_MANUAL,
  SCHEDULE_TIMES,
  SCHEDULE_WEEKLY
} from '../utils/health-settings';

// The schedule keys of the settings
const SCHEDULE_KEYS = ['schedule', 'scheduleTime', 'scheduleDay'];

// The advanced options keys of the settings, shared with the Review Bundles form
const ADVANCED_KEYS = [
  'httpProxy',
  'httpsProxy',
  'noProxy',
  'sonobuoyNamespace',
  'tolerations',
  'enablePrivileged',
  'enableDataObfuscation'
];

// Adds `value` as it is when it is not one of `options`, such as a value written by
// someone else, so it is shown until another is picked
function withValue(options, value) {
  return options.some((o) => o.value === value) ? options : [...options, { label: value, value }];
}

// Wait this long after the last change before saving, so picking several clusters in
// a row saves once
const SAVE_DELAY_MS = 800;

// The Settings panel of the Health & Compliance Engine. Edits a copy of `value` and,
// with no Save button, emits `change` shortly after every valid change with the keys
// that changed; the page stores them and reports back through `saveStatus`.
export default {
  name: 'HealthSettingsPanel',

  components: {
    Banner,
    Checkbox,
    LabeledInput,
    LabeledSelect,
    Tolerations
  },

  props: {
    value: {
      type: Object,
      required: true
    },
    clusterOptions: {
      type: Array,
      default: () => []
    },
    // Non-Prime installations can only collect from the local cluster; the schedule
    // can still be changed
    isPrime: {
      type: Boolean,
      default: true
    },
    // null, 'saving', 'saved' or 'error'
    saveStatus: {
      type: String,
      default: null
    },
    saveError: {
      type: String,
      default: null
    }
  },

  emits: ['change', 'close'],

  data() {
    const collectClusters = [...(this.value.collectClusters || [])];

    return {
      collectAll: !collectClusters.length,
      collectClusters,
      schedule: this.value.schedule || SCHEDULE_MANUAL,
      scheduleTime: this.value.scheduleTime || DEFAULT_SCHEDULE_TIME,
      scheduleDay: this.value.scheduleDay || DEFAULT_SCHEDULE_DAY,
      httpProxy: this.value.httpProxy || '',
      httpsProxy: this.value.httpsProxy || '',
      noProxy: this.value.noProxy || '',
      sonobuoyNamespace: this.value.sonobuoyNamespace || DEFAULT_SONOBUOY_NAMESPACE,
      tolerations: [...(this.value.tolerations || [])],
      enablePrivileged: !!this.value.enablePrivileged,
      enableDataObfuscation: !!this.value.enableDataObfuscation,
      // The keys changed since the last `change`
      dirty: {},
      timer: null,
      // The advanced options are hidden until asked for; hidden ones are still
      // watched and saved, so a kubectl-changed value keeps working
      showAdvanced: false
    };
  },

  computed: {
    isValid() {
      return !this.isPrime || this.collectAll || this.collectClusters.length > 0;
    },

    // A change waiting for SAVE_DELAY_MS is shown as saving as well
    status() {
      return this.timer ? 'saving' : this.saveStatus;
    },

    scheduleOptions() {
      return withValue(
        SCHEDULES.map((value) => ({ label: this.t(`sr.healthEngine.schedules.${value}`), value })),
        this.schedule
      );
    },

    // The time is used by the daily and weekly schedules, the day by the weekly one
    // only. An unknown schedule shows neither.
    showTime() {
      return SCHEDULES.includes(this.schedule) && this.schedule !== SCHEDULE_MANUAL;
    },

    showDay() {
      return this.schedule === SCHEDULE_WEEKLY;
    },

    timeOptions() {
      return withValue(
        SCHEDULE_TIMES.map((value) => ({ label: value, value })),
        this.scheduleTime
      );
    },

    dayOptions() {
      return withValue(
        SCHEDULE_DAYS.map((value) => ({ label: this.t(`sr.healthEngine.days.${value}`), value })),
        this.scheduleDay
      );
    }
  },

  watch: {
    collectAll() {
      this.changed('collectClusters');
    },
    collectClusters: {
      handler() {
        this.changed('collectClusters');
      },
      deep: true
    },
    schedule() {
      this.changed('schedule');
    },
    scheduleTime() {
      this.changed('scheduleTime');
    },
    scheduleDay() {
      this.changed('scheduleDay');
    },
    httpProxy() {
      this.changed('httpProxy');
    },
    httpsProxy() {
      this.changed('httpsProxy');
    },
    noProxy() {
      this.changed('noProxy');
    },
    sonobuoyNamespace() {
      this.changed('sonobuoyNamespace');
    },
    tolerations: {
      handler() {
        this.changed('tolerations');
      },
      deep: true
    },
    enablePrivileged() {
      this.changed('enablePrivileged');
    },
    enableDataObfuscation() {
      this.changed('enableDataObfuscation');
    }
  },

  // Closing the panel right after a change still saves it
  beforeUnmount() {
    if (this.timer) {
      this.flush();
    }
  },

  methods: {
    changed(key) {
      this.dirty = { ...this.dirty, [key]: true };
      this.scheduleSave();
    },

    // The cluster selection is saved only when it is valid and the installation is
    // Prime; the last valid one stays in use
    changes() {
      const out = {};

      if (this.dirty.collectClusters && this.isPrime && this.isValid) {
        out.collectClusters = this.collectAll ? [] : [...this.collectClusters];
      }
      for (const key of [...SCHEDULE_KEYS, ...ADVANCED_KEYS]) {
        if (this.dirty[key]) {
          out[key] = key === 'tolerations' ? [...this[key]] : this[key];
        }
      }

      return out;
    },

    scheduleSave() {
      clearTimeout(this.timer);
      this.timer = null;

      if (Object.keys(this.changes()).length) {
        this.timer = setTimeout(this.flush, SAVE_DELAY_MS);
      }
    },

    flush() {
      const changes = this.changes();

      clearTimeout(this.timer);
      this.timer = null;
      this.dirty = {};
      this.$emit('change', changes);
    }
  }
};
</script>

<template>
  <div class="sr-health-settings" data-testid="sr-health-engine-settings">
    <div class="title">
      <h2>{{ t('sr.healthEngine.settings.title') }}</h2>
      <span v-if="status === 'saving'" class="status" data-testid="sr-health-engine-settings-status">
        <i class="icon icon-spinner icon-spin" />
        {{ t('sr.healthEngine.settings.saving') }}
      </span>
      <span v-else-if="status === 'saved'" class="status saved" data-testid="sr-health-engine-settings-status">
        <i class="icon icon-checkmark" />
        {{ t('sr.healthEngine.settings.saved') }}
      </span>
    </div>

    <div class="field">
      <h4>{{ t('sr.healthEngine.settings.clusters') }}</h4>
      <Checkbox
        v-model:value="collectAll"
        class="mb-10"
        :disabled="!isPrime"
        :label="t('sr.healthEngine.settings.allClusters')" />
      <LabeledSelect
        v-if="!collectAll"
        v-model:value="collectClusters"
        :multiple="true"
        :taggable="false"
        :searchable="true"
        :options="clusterOptions"
        :disabled="!isPrime"
        :label="t('sr.menuLabels.collectClusters')"
        :placeholder="t('sr.menuLabels.collectClustersPlaceholder')" />
      <div class="hint">{{ t('sr.healthEngine.settings.clustersHint') }}</div>
      <Banner v-if="!isPrime" color="info">
        <div v-clean-html="t('sr.menuLabels.forCommunityUser0', {}, true)" />
      </Banner>
      <Banner v-else-if="!isValid" color="error">
        {{ t('sr.healthEngine.settings.clustersRequired') }}
      </Banner>
    </div>

    <div class="field">
      <h4>{{ t('sr.healthEngine.settings.schedule') }}</h4>
      <div class="schedule-row">
        <LabeledSelect
          v-model:value="schedule"
          :options="scheduleOptions"
          :searchable="false"
          :label="t('sr.healthEngine.settings.frequency')"
          data-testid="sr-health-engine-settings-schedule" />
        <LabeledSelect
          v-if="showDay"
          v-model:value="scheduleDay"
          :options="dayOptions"
          :searchable="false"
          :label="t('sr.healthEngine.settings.day')"
          data-testid="sr-health-engine-settings-schedule-day" />
        <LabeledSelect
          v-if="showTime"
          v-model:value="scheduleTime"
          :options="timeOptions"
          :searchable="true"
          :label="t('sr.healthEngine.settings.time')"
          data-testid="sr-health-engine-settings-schedule-time" />
      </div>
      <div class="hint">{{ t('sr.healthEngine.settings.scheduleHint') }}</div>
    </div>

    <div class="field advanced">
      <button
        type="button"
        class="toggle"
        data-testid="sr-health-engine-settings-advanced-toggle"
        @click="showAdvanced = !showAdvanced">
        <i class="icon" :class="showAdvanced ? 'icon-chevron-down' : 'icon-chevron-right'" />
        {{ t('sr.healthEngine.settings.advanced') }}
      </button>

      <template v-if="showAdvanced">
        <div class="hint">{{ t('sr.healthEngine.settings.advancedHint') }}</div>

        <h6>{{ t('sr.healthEngine.settings.networking') }}</h6>
        <LabeledInput
          v-model:value="httpProxy"
          :maxlength="256"
          :label="t('sr.healthEngine.settings.httpProxy')"
          placeholder="http://proxy.example.com:8080" />
        <LabeledInput
          v-model:value="httpsProxy"
          class="mt-10"
          :maxlength="256"
          :label="t('sr.healthEngine.settings.httpsProxy')"
          placeholder="https://proxy.example.com:8080" />
        <LabeledInput
          v-model:value="noProxy"
          class="mt-10"
          :maxlength="256"
          :label="t('sr.healthEngine.settings.noProxy')"
          placeholder=".noproxy.com,127.0.0.1,localhost" />

        <h6>{{ t('sr.healthEngine.settings.sonobuoyNamespace') }}</h6>
        <LabeledInput v-model:value="sonobuoyNamespace" :maxlength="64" placeholder="sonobuoy" />
        <div class="hint">{{ t('sr.healthEngine.settings.sonobuoyNamespaceHint') }}</div>

        <h6>{{ t('sr.healthEngine.settings.tolerations') }}</h6>
        <Tolerations v-model:value="tolerations" />

        <h6>{{ t('sr.healthEngine.settings.security') }}</h6>
        <Checkbox v-model:value="enablePrivileged" class="mb-10" :label="t('sr.menuLabels.enablePrivileged')" />
        <Checkbox
          v-model:value="enableDataObfuscation"
          class="mb-10"
          :label="t('sr.menuLabels.enableDataObfuscation')" />
      </template>
    </div>

    <Banner v-if="status === 'error'" color="error">
      {{ t('sr.healthEngine.settings.saveFailed', { error: saveError || '' }, true) }}
    </Banner>

    <div class="buttons">
      <button
        type="button"
        class="btn role-secondary"
        data-testid="sr-health-engine-settings-close"
        @click="$emit('close')">
        {{ t('generic.close') }}
      </button>
    </div>
  </div>
</template>

<style lang="scss" scoped>
.sr-health-settings {
  margin-bottom: 20px;
  padding: 20px;
  border: 1px solid var(--border);
  border-radius: var(--border-radius);
  background-color: var(--box-bg);

  .title {
    display: flex;
    align-items: center;
    gap: 12px;
    margin-bottom: 20px;

    h2 {
      margin: 0;
      font-size: 16px;
    }
  }

  .status {
    font-size: 12px;
    color: var(--muted);

    &.saved {
      color: var(--success);
    }
  }

  .field {
    max-width: 600px;

    & + .field {
      margin-top: 20px;
    }

    // The tolerations table needs more room than the single-column fields
    &.advanced {
      max-width: 800px;

      // The heading that shows and hides the options, in the h4's style (the color
      // of the h-css mixin the h4s of this panel use)
      > .toggle {
        display: flex;
        align-items: center;
        gap: 6px;
        margin: 0 0 10px;
        padding: 0;
        border: none;
        background: none;
        font-size: 16px;
        font-weight: 400;
        color: var(--body-text);
        font-family: var(--title-font-family, unset);
        cursor: pointer;
      }

      h6 {
        margin: 16px 0 8px;
      }
    }
  }

  .schedule-row {
    display: flex;
    gap: 10px;

    > * {
      flex: 1;
    }
  }

  .hint {
    margin: 6px 0 10px;
    font-size: 12px;
    color: var(--muted);
  }

  .buttons {
    display: flex;
    justify-content: flex-end;
    margin-top: 10px;
    padding-top: 20px;
    border-top: 1px solid var(--border);
  }
}
</style>

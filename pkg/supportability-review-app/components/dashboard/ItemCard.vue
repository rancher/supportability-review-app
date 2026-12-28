<script>
import dashboardText from '../../mixins/dashboard-text';
import ItemActions from './ItemActions.vue';
import ItemRemediation from './ItemRemediation.vue';

// A dashboard item as a card with a big countdown, on designs 2 and 3. DashboardView
// styles the frame, which its empty card shares.
export default {
  name: 'ItemCard',

  components: { ItemActions, ItemRemediation },

  mixins: [dashboardText],

  props: {
    item: { type: Object, required: true },
    rank: { type: Number, required: true },
    // The date under the countdown
    showDate: { type: Boolean, default: false }
  },

  computed: {
    countdown() {
      const days = this.item.urgency;

      if (days === undefined) {
        return { value: this.t('sr.dashboard.when.ongoing'), word: true };
      }
      if (days < 0) {
        return { value: this.t('sr.dashboard.when.overdue'), word: true };
      }
      if (days === 0) {
        return { value: this.t('sr.dashboard.when.now'), word: true };
      }

      return {
        value: days,
        word: false,
        unit: days === 1 ? this.t('sr.dashboard.when.dayLeft') : this.t('sr.dashboard.when.daysLeft', { days })
      };
    }
  }
};
</script>

<template>
  <div class="v2-card" :class="item.severity">
    <div class="v2-order">{{ rank }} · {{ categoryText(item) }}</div>
    <div class="v2-count">
      <span class="v2-num" :class="{ word: countdown.word }">{{ countdown.value }}</span>
      <span class="v2-unit">{{ countdown.unit }}</span>
    </div>
    <div v-if="showDate" class="v2-meta">{{ deadlineLabel(item) }}</div>
    <div class="v2-title">{{ itemTitle(item) }}</div>
    <div class="v2-meta">
      <code v-for="w in item.where" :key="w">{{ w }}</code>
    </div>
    <ItemRemediation :item="item" />
    <ItemActions class="v2-actions" :item="item" />
  </div>
</template>

<style lang="scss" scoped>
.v2-card {
  .v2-order {
    font-size: 11px;
    color: var(--muted);
    font-weight: 700;
    text-transform: uppercase;
    letter-spacing: 0.05em;
  }

  .v2-count {
    display: flex;
    align-items: baseline;
    gap: 8px;
  }

  .v2-num {
    font-size: 30px;
    font-weight: 700;
    line-height: 1;

    &.word {
      font-size: 20px;
      text-transform: uppercase;
      letter-spacing: 0.02em;
    }
  }

  // The big countdown stays readable on the card but keeps the faint tone
  // of the "If not fixed" label, not the solid critical red
  &.critical .v2-num {
    color: var(--ov-crit-faint);
  }

  &.warning .v2-num {
    color: var(--ov-warn-text);
  }

  .v2-unit {
    font-size: 12px;
    color: var(--muted);
    font-weight: 700;
  }

  .v2-title {
    font-size: 14px;
    font-weight: 700;
    margin-top: 4px;
  }

  .v2-meta {
    font-size: 12px;
    color: var(--muted);
  }

  .v2-actions {
    display: flex;
    flex-direction: column;
    gap: 6px;
    margin-top: 6px;

    :deep(.btn) {
      justify-content: center;
    }
  }

  code {
    font-size: 12px;
    color: var(--muted);
  }

  .dv-warn {
    flex: 1;
  }
}
</style>

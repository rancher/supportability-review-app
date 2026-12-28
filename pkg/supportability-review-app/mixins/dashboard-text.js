import day from 'dayjs';
import { stringFor } from '@shell/plugins/i18n';

// The texts of the dashboard and its items, for DashboardView and its parts
export default {
  methods: {
    // Overrides the global t(): it HTML-escapes the result by default, which
    // would show ' and & in these labels as &#39; and &amp; — the bindings
    // are text nodes that Vue already escapes, so translating raw is the
    // right side of the double escape. Nothing else injects translations as
    // HTML; the remediation markdown is sanitized separately.
    t(key, args) {
      return stringFor(this.$store, key, args || {}, true);
    },

    itemTitle(item) {
      return item.title || this.t(item.titleKey, item.params);
    },

    categoryLabel(item) {
      return this.t(`sr.dashboard.categories.${item.category}`);
    },

    // What a row names as its problem type: an engine finding shows the
    // Category the report itself carries, the way the Engine page does. The
    // mockup's six groups stay for the generated items and for findings the
    // analyzer left uncategorized. `category` and the grouping logic are
    // untouched: every card names its row with this.
    categoryText(item) {
      return (item.fromReport && item.findingCategory) || this.categoryLabel(item);
    },

    // The when-chip: a countdown to a dated impact, or the word for now/ongoing
    whenLabel(item) {
      const days = item.urgency;

      if (days === undefined) {
        return this.t('sr.dashboard.when.ongoing');
      }
      if (days < 0) {
        return this.t('sr.dashboard.when.overdue');
      }
      if (days === 0) {
        return this.t('sr.dashboard.when.now');
      }

      return this.t('sr.dashboard.when.inDays', { days });
    },

    deadlineLabel(item) {
      return item.deadline ? day(item.deadline).format('MMM D') : this.whenLabel(item);
    }
  }
};

<script>
import { marked } from 'marked';
import DOMPurify from 'dompurify';
import dashboardText from '../../mixins/dashboard-text';

// What to do about a dashboard item; nothing when the item does not say
export default {
  name: 'ItemRemediation',

  mixins: [dashboardText],

  props: {
    item: { type: Object, required: true }
  },

  computed: {
    detail() {
      const { detail, detailKey, detailParams, params } = this.item;

      return detail || (detailKey ? this.t(detailKey, detailParams || params) : '');
    },

    // The report's remediation texts are written in markdown; render them and
    // sanitize what comes back, since the text rode in on a cluster's report.
    // The generated items' l10n details stay plain text.
    detailHtml() {
      return this.detail ? DOMPurify.sanitize(marked.parse(this.detail)) : '';
    }
  }
};
</script>

<template>
  <div v-if="detail" class="dv-warn">
    <strong>
      <svg class="dv-warn-icon" viewBox="0 0 24 24" aria-hidden="true">
        <path d="M1 21h22L12 2 1 21zm12-3h-2v-2h2v2zm0-4h-2v-4h2v4z" />
      </svg>
      {{ t('sr.dashboard.remediation') }}
    </strong>
    <!-- The markdown of a report remediation, run through DOMPurify -->
    <!-- eslint-disable-next-line vue/no-v-html -->
    <span v-if="item.fromReport" class="dv-md" v-html="detailHtml" />
    <template v-else>{{ detail }}</template>
  </div>
</template>

<style lang="scss" scoped>
.dv-warn {
  margin-top: 6px;
  padding: 8px 11px;
  border-radius: 6px;
  font-size: 12.5px;
  line-height: 1.45;

  strong {
    font-weight: 700;
    // The label stands a little apart from the remediation text it leads
    margin-right: 8px;
    // The countdown's faint red, so nothing competes with the severity pill
    color: var(--ov-crit-faint);
  }

  .dv-warn-icon {
    display: inline-block;
    width: 13px;
    height: 13px;
    margin-right: 5px;
    vertical-align: -2px;
    // Same colour as the label it leads
    fill: currentColor;
  }
}

// Rendered markdown of a report remediation; the first paragraph flows on
// the label's own line, the rest take their own
.dv-md {
  :deep(p) {
    margin: 0;
    display: inline;

    &:not(:first-child) {
      display: block;
      margin-top: 4px;
    }
  }

  :deep(ul),
  :deep(ol) {
    margin: 0 0 4px;
    padding-left: 20px;
  }

  :deep(pre) {
    margin: 0 0 4px;
    padding: 6px 8px;
    border-radius: 4px;
    overflow-x: auto;
    border: 1px solid var(--ov-line);
  }

  :deep(h1),
  :deep(h2),
  :deep(h3),
  :deep(h4) {
    font-size: 13px;
    margin: 6px 0 2px;
  }
}
</style>

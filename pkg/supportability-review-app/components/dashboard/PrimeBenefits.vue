<script>
import dashboardText from '../../mixins/dashboard-text';
import { lizLocation } from '../../utils/dashboard-routes';
import PrimeGem from './PrimeGem.vue';

// The mockup's dvBenefits. The "Relevant to you" lines stay out: they name the
// mockup's invented environment. The texts live in the l10n file under
// sr.dashboard.benefits.items
const PRIME_BENEFITS = [
  { group: 'support', items: ['sla', 'cncf', 'assistant'] },
  { group: 'security', items: ['maint', 'patch', 'cve', 'appCollection', 'registry'] },
  { group: 'compliance', items: ['certifiedStack', 'provenance'] },
  { group: 'lifecycle', items: ['enterpriseLifecycle', 'inPlaceMove'] },
  { group: 'operations', items: ['liz', 'virtualClusters', 'idp', 'earlyAccess'] }
];

// The mockup's per-benefit Font Awesome icons, drawn inline: the runtime icon
// font has none of them. 24x24 markup stroked with currentColor, like the
// diamond; one entry per key of the list above
const BENEFIT_ICONS = {
  sla: '<path d="M3 11h3a2 2 0 0 1 2 2v3a2 2 0 0 1-2 2H5a2 2 0 0 1-2-2v-5a9 9 0 0 1 18 0v5a2 2 0 0 1-2 2h-1a2 2 0 0 1-2-2v-3a2 2 0 0 1 2-2h3"/>',
  cncf: '<path d="M3 13h7v7H3zM14 13h7v7h-7zM8.5 3h7v7h-7z"/>',
  assistant: '<path d="M13 2 3 14h7l-1 8 10-12h-7z"/>',
  maint:
    '<path d="M6 3v12"/><path d="M18 9a3 3 0 1 0 0-6 3 3 0 0 0 0 6"/><path d="M6 21a3 3 0 1 0 0-6 3 3 0 0 0 0 6"/><path d="M18 9a9 9 0 0 1-9 9"/>',
  patch:
    '<g transform="rotate(45 12 12)"><path d="M5 9h14a3 3 0 0 1 0 6H5a3 3 0 0 1 0-6"/><path d="M10 12h.01M12 12h.01M14 12h.01"/></g>',
  cve: '<path d="M12 5a7 7 0 0 1 7 7v2a7 7 0 0 1-14 0v-2a7 7 0 0 1 7-7"/><path d="M3 14h3m12 0h3M6 18l2-1.5m10 1.5-2-1.5"/><path d="M4 4 20 20"/>',
  appCollection:
    '<rect x="3" y="4" width="18" height="4" rx="1"/><path d="M5 8v11a1 1 0 0 0 1 1h12a1 1 0 0 0 1-1V8"/><path d="M10 12h4"/>',
  registry:
    '<path d="M22 8.5V20a1 1 0 0 1-1 1H3a1 1 0 0 1-1-1V8.5"/><path d="m2 8 10-5 10 5"/><path d="M7 21v-8h10v8"/><path d="M7 16.5h10"/>',
  certifiedStack:
    '<path d="M9 5H7a2 2 0 0 0-2 2v12a2 2 0 0 0 2 2h10a2 2 0 0 0 2-2V7a2 2 0 0 0-2-2h-2"/><rect x="9" y="3" width="6" height="4" rx="1"/><path d="m9 14 2 2 4-4"/>',
  provenance:
    '<path d="M14 2H6a2 2 0 0 0-2 2v16a2 2 0 0 0 2 2h6"/><path d="M14 2v6h5"/><path d="M8 17c1-2.2 2 1.2 3.4-1s1.6 1 3-1"/>',
  enterpriseLifecycle:
    '<path d="M8 2v4m8-4v4"/><rect x="3" y="4" width="18" height="18" rx="2"/><path d="M3 10h18"/><path d="m9 16 2 2 4-4"/>',
  inPlaceMove: '<path d="m8 3-4 4 4 4"/><path d="M4 7h16"/><path d="m16 21 4-4-4-4"/><path d="M20 17H4"/>',
  liz: '<path d="M4 20 14 10m-2-2 4 4"/><path d="M17 3v4m-2-2h4"/>',
  virtualClusters:
    '<rect x="16" y="16" width="6" height="6" rx="1"/><rect x="2" y="16" width="6" height="6" rx="1"/><rect x="9" y="2" width="6" height="6" rx="1"/><path d="M12 8v3M5 16v-3a1 1 0 0 1 1-1h12a1 1 0 0 1 1 1v3"/>',
  idp: '<rect x="2" y="5" width="20" height="14" rx="2"/><circle cx="8" cy="11" r="2"/><path d="M5.5 15.5c1.2-1.6 3.8-1.6 5 0"/><path d="M14 9h4m-4 3h4m-4 3h2"/>',
  earlyAccess:
    '<path d="M10 2v7.5L4.6 18.6A2 2 0 0 0 6.3 21h11.4a2 2 0 0 0 1.7-2.4L14 9.5V2"/><path d="M8.5 2h7"/><path d="M7 15h10"/>'
};

// The All Prime benefits popup, the mockup's modal-prime-benefits. Shown inside
// DashboardView, which has the colors and the style of .dv-btn-primary.
export default {
  name: 'PrimeBenefits',

  components: { PrimeGem },

  mixins: [dashboardText],

  emits: ['close'],

  methods: { lizLocation },

  PRIME_BENEFITS,
  BENEFIT_ICONS
};
</script>

<template>
  <div class="dv-modal" data-testid="sr-overview-prime-benefits" @click.self="$emit('close')">
    <div class="dv-modal-card" role="dialog" aria-modal="true">
      <div class="dv-modal-head">
        <h3>
          <PrimeGem :size="20" />
          {{ t('sr.dashboard.benefits.title') }}
        </h3>
        <button type="button" class="btn role-primary btn-sm" @click="$emit('close')">
          <i class="icon icon-close" />
        </button>
      </div>
      <div class="dv-modal-body">
        <template v-for="group in $options.PRIME_BENEFITS" :key="group.group">
          <div class="dv-ben-group">{{ t(`sr.dashboard.benefits.groups.${group.group}`) }}</div>
          <div v-for="b in group.items" :key="b" class="dv-ben">
            <span class="dv-ben-icon">
              <!-- The markup is the static BENEFIT_ICONS constant, not data -->
              <!-- eslint-disable vue/no-v-html -->
              <svg
                viewBox="0 0 24 24"
                width="16"
                height="16"
                fill="none"
                stroke="currentColor"
                stroke-width="1.7"
                stroke-linecap="round"
                stroke-linejoin="round"
                aria-hidden="true"
                v-html="$options.BENEFIT_ICONS[b]"></svg>
              <!-- eslint-enable vue/no-v-html -->
            </span>
            <div class="dv-ben-text">
              <div class="dv-ben-title">{{ t(`sr.dashboard.benefits.items.${b}.title`) }}</div>
              <div class="dv-ben-desc">{{ t(`sr.dashboard.benefits.items.${b}.desc`) }}</div>
            </div>
            <!-- The compliance rows build on the same open source code:
                 Prime attests them, it does not withhold them, so the
                 Not in Community badge would be the wrong word there -->
            <span v-if="group.group !== 'compliance'" class="dv-ben-badge">
              {{ t('sr.dashboard.benefits.notInCommunity') }}
            </span>
          </div>
        </template>
      </div>
      <div class="dv-modal-foot">
        <span class="dv-ben-note">{{ t('sr.dashboard.benefits.footnote') }}</span>
        <div class="dv-modal-actions">
          <button type="button" class="btn role-secondary" @click="$emit('close')">
            {{ t('generic.close') }}
          </button>
          <router-link :to="lizLocation()" class="btn dv-btn-primary dv-liz" @click="$emit('close')">
            {{ t('sr.dashboard.benefits.planLiz') }}
          </router-link>
        </div>
      </div>
    </div>
  </div>
</template>

<style lang="scss" scoped>
.dv-modal {
  position: fixed;
  inset: 0;
  z-index: 999;
  display: flex;
  align-items: center;
  justify-content: center;
  padding: 20px;
  background: rgba(15, 17, 20, 0.78);

  .dv-modal-card {
    background: var(--box-bg);
    border: 1px solid var(--ov-line);
    border-radius: 8px;
    width: 100%;
    max-width: 860px;
    max-height: 88vh;
    display: flex;
    flex-direction: column;
    box-shadow: 0 16px 40px rgba(0, 0, 0, 0.45);
    overflow: hidden;
  }

  .dv-modal-head {
    padding: 16px 22px;
    border-bottom: 1px solid var(--ov-line);
    display: flex;
    justify-content: space-between;
    align-items: center;
    gap: 10px;

    h3 {
      margin: 0;
      font-size: 16px;
      display: flex;
      align-items: center;
      gap: 10px;
    }

    svg {
      color: var(--ov-prime);
    }
  }

  // flex: 1 with min-height: 0 so a tall list scrolls inside the card
  // instead of growing past it: the last group has to stay reachable
  .dv-modal-body {
    flex: 1;
    min-height: 0;
    padding: 22px;
    overflow-y: auto;
    font-size: 13.5px;
  }

  .dv-modal-foot {
    padding: 14px 22px;
    border-top: 1px solid var(--ov-line);
    display: flex;
    justify-content: space-between;
    align-items: center;
    gap: 10px;
  }

  .dv-modal-actions {
    display: flex;
    align-items: center;
    gap: 10px;
  }

  .dv-ben-group {
    font-size: 11px;
    font-weight: 700;
    text-transform: uppercase;
    letter-spacing: 0.06em;
    color: var(--muted);
    margin: 18px 0 4px;

    &:first-child {
      margin-top: 0;
    }
  }

  .dv-ben {
    display: grid;
    grid-template-columns: 30px minmax(0, 1fr) auto;
    gap: 12px;
    align-items: start;
    padding: 11px 0;
    border-top: 1px solid var(--ov-line);

    .dv-ben-icon {
      width: 30px;
      height: 30px;
      border-radius: 8px;
      background: var(--ov-prime-soft);
      color: var(--ov-prime);
      display: flex;
      align-items: center;
      justify-content: center;
    }

    .dv-ben-title {
      font-size: 14px;
      font-weight: 700;
    }

    .dv-ben-desc {
      font-size: 12.5px;
      color: var(--muted);
      margin-top: 2px;
      line-height: 1.45;
    }

    // The white label needs the solid info blue under it to read
    .dv-ben-badge {
      display: inline-block;
      margin-top: 2px;
      padding: 2px 8px;
      border-radius: 999px;
      font-size: 11px;
      font-weight: 700;
      white-space: nowrap;
      color: var(--ov-info-text);
      background: var(--ov-info);
    }
  }

  .dv-ben-note {
    font-size: 12px;
    color: var(--muted);
  }
}

@media (max-width: 1100px) {
  // The popup drops the icon tile and lets the footer wrap
  .dv-modal {
    .dv-ben {
      grid-template-columns: minmax(0, 1fr) auto;

      .dv-ben-icon {
        display: none;
      }
    }

    .dv-modal-foot {
      flex-wrap: wrap;
    }
  }
}
</style>

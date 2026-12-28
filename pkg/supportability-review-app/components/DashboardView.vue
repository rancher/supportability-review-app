<script>
import day from 'dayjs';
import { MANAGEMENT } from '@shell/config/types';
import { filterOnlyKubernetesClusters } from '@shell/utils/cluster';
import { getVersionInfo } from '@shell/utils/version';
import { Banner } from '@components/Banner';
import { SUPPORTABILITY_REVIEW_CRD_IDS, SUPPORTABILITY_REVIEW_STORE, SR_APP_PAGES } from '../config/types';
import ItemActions from './dashboard/ItemActions.vue';
import ItemCard from './dashboard/ItemCard.vue';
import ItemRemediation from './dashboard/ItemRemediation.vue';
import PrimeBenefits from './dashboard/PrimeBenefits.vue';
import PrimeGem from './dashboard/PrimeGem.vue';
import dashboardText from '../mixins/dashboard-text';
import healthRuns from '../mixins/health-runs';
import { createRoute } from '../utils/custom-routing';
import { engineLocation, lizLocation } from '../utils/dashboard-routes';
import { dateTimeFormat } from '../utils/date-format';
import { isRancherPrime } from '../utils/review-bundle';
import { helperData } from '../utils/helper-data';
import { kubernetesSupport } from '../utils/k8s-support';
import { isNodeReady } from '../utils/node-conditions';
import { loadProductRegistrations, productRegistration } from '../utils/product-registration';
import { buildOverviewItems, restItems, sortByUrgency, topItems } from '../utils/overview';

// The dashboard's three designs, numbered 1 to 3. The mockup's C prefix
// stood for its Community edition, and it went out with the Edition
// switcher: a Community and a Prime installation see the same designs. The
// mockup's fourth, C4 · Two Paths, is gone: unlike design 1's severity
// order, 2's security lead and 3's time track it had no data axis of its
// own — its hero and rows were design 1's list, and its two paths only said
// the Fixed by Prime badge in prose, and only where the badge is already
// on. The code's slot names (c1Top, c3Items, the .c2-strip styles) keep the
// mockup numbering for traceability. The chosen design outlives a trip to
// another page, module-scope like the Liz conversation.
const DESIGNS = [1, 2, 3];
const DEFAULT_DESIGN = 1;

// The check number the Fixed by Prime badge waits for on design 1: control 5.4
// of the analyzer, the Rancher Checks whose fixes Prime backports to the
// running version
const PRIME_FIX_CHECK = '5.4';

let savedDesign = DEFAULT_DESIGN;
let savedMoreOpen = false;

export default {
  name: 'DashboardView',

  components: { Banner, ItemActions, ItemCard, ItemRemediation, PrimeBenefits, PrimeGem },

  mixins: [healthRuns, dashboardText],

  data() {
    return {
      design: savedDesign,
      moreOpen: savedMoreOpen,
      // The All Prime benefits popup
      benefitsOpen: false,
      nodesError: false,
      registrationReadable: null,
      // null while /rancherversion is being read; the Prime upsell banner is
      // shown only when it says this is not a Rancher Prime build
      isPrime: null,
      refreshing: false
    };
  },

  async fetch() {
    await Promise.all([
      this.$store.dispatch('management/findAll', { type: MANAGEMENT.CLUSTER }).catch(() => []),
      this.$store
        .dispatch('management/findAll', { type: MANAGEMENT.NODE })
        .then(() => {
          this.nodesError = false;
        })
        .catch(() => {
          // The user may not be allowed to list management nodes
          this.nodesError = true;
        }),
      this.$store.dispatch('management/findAll', { type: SUPPORTABILITY_REVIEW_CRD_IDS.REVIEW_BUNDLE }).catch(() => []),
      isRancherPrime()
        .then((prime) => {
          this.isPrime = prime;
        })
        .catch((err) => {
          // Unknown: the page stays as it is for a Community installation
          console.error('Failed to read the Rancher version:', err);
          this.isPrime = false;
        })
    ]);

    loadProductRegistrations(this.$store).then((readable) => {
      this.registrationReadable = readable;
    });

    // Not awaited: the page shows right away and the cards fill in as the data
    // arrives, like on the Cluster Summary page
    this.loadSupportData();
  },

  computed: {
    // Read from the store rather than copied once, so what is added or removed
    // while the page is open shows up through the websocket watches
    clusters() {
      const all = this.$store.getters['management/all'](MANAGEMENT.CLUSTER) || [];

      return filterOnlyKubernetesClusters(all, this.$store) || [];
    },

    clusterIds() {
      return this.clusters.map((c) => c.id);
    },

    clusterNames() {
      const out = {};

      for (const c of this.clusters) {
        out[c.id] = c.nameDisplay || c.id;
      }

      return out;
    },

    nodes() {
      return this.nodesError ? [] : this.$store.getters['management/all'](MANAGEMENT.NODE) || [];
    },

    rancherVersion() {
      return getVersionInfo(this.$store).displayVersion;
    },

    registration() {
      if (this.registrationReadable === null) {
        return null;
      }

      return this.registrationReadable ? productRegistration(this.$store) : { state: 'unknown' };
    },

    certEvents() {
      const read = this.$store.getters[`${SUPPORTABILITY_REVIEW_STORE}/certEvents`];
      const out = {};

      for (const id of this.clusterIds) {
        out[id] = read(id);
      }

      return out;
    },

    dateTimeFormat() {
      return dateTimeFormat(this.$store.getters);
    },

    lastScan() {
      const bundle = this.latestCompleted;

      if (!bundle) {
        return null;
      }

      return day(bundle.status?.timestamp || bundle.metadata?.creationTimestamp).format(this.dateTimeFormat);
    },

    // The items every design shows, ranked; the builder's own sort already
    // orders them by severity, then by urgency
    items() {
      const matrix = helperData(this.$store.getters, 'rancher2k8s');
      const hasMatrix = Object.keys(matrix || {}).length > 0;

      return buildOverviewItems({
        findings: this.findings,
        runId: this.reportBundleId,
        clusterNames: this.clusterNames,
        certEvents: this.certEvents,
        clusters: this.clusters,
        rancherVersion: getVersionInfo(this.$store).fullVersion,
        matrix: hasMatrix ? matrix : undefined,
        eomEol: helperData(this.$store.getters, 'eom-eol'),
        registration: this.registration,
        nodes: this.nodes
      });
    },

    top() {
      return topItems(this.items);
    },

    // Design 1 lists the top five critical items: the engine's Error (High)
    // findings and everything else that reaches critical. What falls off the
    // top five goes to Other findings, together with the Error (Medium) rows.
    // The ones the With Rancher Prime line names lead the list: their fix
    // has a shorter path, so they are the actionable Prime stories at the
    // top; the rest keep the builder's own severity/urgency order
    c1Top() {
      const critical = this.items.filter((i) => i.severity === 'critical');

      return topItems([...critical.filter((i) => this.primeLine(i)), ...critical.filter((i) => !this.primeLine(i))]);
    },

    c1Rest() {
      const shown = new Set(this.c1Top.map((i) => i.id));

      return this.items.filter(
        (i) => (!shown.has(i.id) && i.severity === 'critical') || i.findingSeverity === 'errorMedium'
      );
    },

    // What the shared See more section lists; design 1 keeps its own, shorter list
    shownRest() {
      return this.design === 1 ? this.c1Rest : this.rest;
    },

    rest() {
      // Design 2's attention keeps only the Security rows and design 3's
      // only the five closest deadlines, so what they do not show has to
      // come through here. The exclusion is the set the design actually
      // drew, so Other findings never repeats one of the cards above it;
      // design 1 reads c1Rest and never comes through
      if (this.design === 2) {
        return restItems(this.items, this.urgent);
      }

      return restItems(this.items, this.c3Items);
    },

    // Design 2 leads with the analyzer's Security rows: those are the CVE
    // findings of the latest run
    securityItems() {
      return this.items.filter((i) => i.category === 'security' && i.fromReport);
    },

    // Design 1's Overdue deadlines list: dated items whose deadline has
    // passed (urgency below zero, the same rule whenLabel calls Overdue),
    // oldest deadline first
    overdueDeadlines() {
      return this.items
        .filter((i) => i.deadline && i.urgency !== undefined && i.urgency < 0)
        .sort((a, b) => Date.parse(a.deadline) - Date.parse(b.deadline))
        .slice(0, 6);
    },

    // Design 1's Upcoming deadlines list: dated items whose deadline has not
    // passed, soonest first
    deadlines() {
      return this.items
        .filter((i) => i.deadline && (i.urgency === undefined || i.urgency >= 0))
        .sort((a, b) => Date.parse(a.deadline) - Date.parse(b.deadline))
        .slice(0, 6);
    },

    // The Environment card, all from the live store data
    env() {
      const clusters = this.clusters;
      const ready = clusters.filter((c) => c.isReady).length;
      const failing = clusters.filter((c) => !c.isReady && /unavailable|error/i.test(c.stateDisplay || '')).length;

      const matrix = helperData(this.$store.getters, 'rancher2k8s');
      const hasMatrix = Object.keys(matrix || {}).length > 0;
      const rancher = getVersionInfo(this.$store).fullVersion;
      const passed = this.findings.filter((f) => f.severity === 'passed').length;

      return {
        clustersTotal: clusters.length,
        clustersReady: ready,
        clustersFailing: failing,
        nodesTotal: this.nodes.length,
        nodesReady: this.nodes.filter(isNodeReady).length,
        checksPassed: this.report ? passed : null,
        checksTotal: this.report ? this.findings.length : null,
        // null while the matrix is still being read, so the card shows —
        supported: hasMatrix
          ? clusters.filter((c) => kubernetesSupport(c, rancher, matrix).state === 'supported').length
          : null
      };
    },

    designOptions() {
      return DESIGNS;
    },

    // Design 2's attention is its subject: the Security rows of the strip,
    // by time to impact; everything else goes to Other findings
    urgent() {
      return topItems(sortByUrgency(this.securityItems));
    },

    // Design 3, Countdown: the items with an explicit date — a
    // certificate's expiry, a Kubernetes End of Life — the five whose date
    // comes first. A track with no deadline on it is not a countdown, so
    // the undated findings stay out; this is the mockup's P2 axis in the
    // mockup's C3 slot, minus P2's invented SUSE case status, which has no
    // source in the product
    c3Items() {
      return topItems(sortByUrgency(this.items.filter((i) => i.deadline)));
    },

    checksPassing() {
      if (this.env.checksPassed === null || !this.env.checksTotal) {
        return '—';
      }

      return `${Math.round((this.env.checksPassed / this.env.checksTotal) * 100)}%`;
    },

    supportedDisplay() {
      return this.env.supported === null ? '—' : this.env.supported;
    },

    // The strip splits its findings by the condition design 1's Fixed by
    // Prime badge uses: red for the checks numbered from 5.4, the ones against
    // Rancher itself that Prime's maintenance track fixes earlier, yellow
    // for the checks against the clusters themselves; the rest — security
    // rows under no known control, and the other Rancher checks the badge
    // stays off for — are left out of the bar
    barSegments() {
      const rancher = this.securityItems.filter((i) => this.primeLine(i)).length;
      const cluster = this.securityItems.filter((i) => i.control === 'cluster' && !this.primeLine(i)).length;

      return {
        total: rancher + cluster,
        rancher,
        parts: [
          { key: 'rancher', count: rancher },
          { key: 'cluster', count: cluster }
        ].filter((p) => p.count > 0)
      };
    }
  },

  watch: {
    // A cluster added while the page is open needs its certificate expiry
    // events read, like on the Cluster Summary page
    clusterIds(ids, oldIds) {
      if (!oldIds?.length) {
        return;
      }

      const known = new Set(oldIds);

      ids
        .filter((id) => !known.has(id))
        .forEach((id) => this.$store.dispatch(`${SUPPORTABILITY_REVIEW_STORE}/fetchCertEvents`, id));
    }
  },

  methods: {
    // Reads the EOM/EOL dates and the support matrix, and the certificate
    // expiry events; the Engine's runs and the clusters stay current through
    // the watches findAll started
    loadSupportData() {
      return Promise.all([
        this.$store.dispatch(`${SUPPORTABILITY_REVIEW_STORE}/fetchHelperData`, { name: 'eom-eol', force: true }),
        this.$store.dispatch(`${SUPPORTABILITY_REVIEW_STORE}/fetchHelperData`, { name: 'rancher2k8s', force: true }),
        ...this.clusterIds.map((id) => this.$store.dispatch(`${SUPPORTABILITY_REVIEW_STORE}/fetchCertEvents`, id))
      ]);
    },

    async refresh() {
      if (this.refreshing) {
        return;
      }

      this.refreshing = true;
      try {
        await this.$store.dispatch('management/findAll', { type: MANAGEMENT.CLUSTER }).catch(() => []);
        await this.loadSupportData();

        const id = this.reportBundle?.id;

        if (id) {
          await this.loadReport(id);
        }
        loadProductRegistrations(this.$store).then((readable) => {
          this.registrationReadable = readable;
        });
      } finally {
        this.refreshing = false;
      }
    },

    setDesign(n) {
      this.design = n;
      savedDesign = n;
    },

    toggleMore() {
      this.moreOpen = !this.moreOpen;
      savedMoreOpen = this.moreOpen;
    },

    engineLocation,

    lizLocation,

    summaryLocation() {
      return createRoute(SR_APP_PAGES.CLUSTER_SUMMARY, {});
    },

    severityLabel(item) {
      return this.t(`sr.dashboard.severity.${item.severity}`);
    },

    // The mockup P2's track position: overdue items sit at the left edge,
    // ongoing ones past the right one, and the two-week horizon lands at
    // 87%. The linear run past two weeks is clamped to the ongoing position
    // so a dated item cannot leave the bar; the mockup's invented data never
    // reached the range the formula would overflow in
    trackPos(item) {
      const u = item.urgency === undefined ? 30 : item.urgency;

      if (u < 0) {
        return 2;
      }
      if (u === 0) {
        return 7;
      }
      if (u >= 30) {
        return 96;
      }

      return Math.min(7 + (u / 14) * 80, 96);
    },

    // A marker on the track jumps to its card
    scrollToCard(item) {
      const el = document.getElementById(`c3-card-${item.id}`);

      if (el) {
        el.scrollIntoView({ behavior: 'smooth', block: 'center' });
      }
    },

    // The Fixed by Prime badge, on design 1's rows and design 3's cards. It is shown
    // only for the checks numbered from PRIME_FIX_CHECK, the ones against
    // Rancher itself: those are the findings a maintenance release fixes
    // earlier than the next Community x.y.0. The checks against the clusters
    // themselves get the same code either way, and the generated items have
    // no check number, so the badge stays off for both
    primeLine(item) {
      return String(item.checkId || '').startsWith(PRIME_FIX_CHECK);
    }
  }
};
</script>

<template>
  <div class="sr-overview">
    <!-- Header -->
    <div class="ov-header">
      <div>
        <h1 class="ov-title">{{ t('sr.dashboard.title') }}</h1>
        <div class="ov-subtitle">
          {{
            t('sr.dashboard.subtitle', {
              version: rancherVersion,
              clusters: env.clustersTotal,
              nodes: env.nodesTotal
            })
          }}
          <span v-if="lastScan">• {{ t('sr.dashboard.lastScan', { when: lastScan }) }}</span>
          <span v-else-if="isRunning">• {{ t('sr.dashboard.scanning') }}</span>
          <span v-else>• {{ t('sr.dashboard.lastScanNever') }}</span>
        </div>
      </div>
      <div class="ov-actions">
        <button
          type="button"
          class="btn role-secondary"
          :disabled="refreshing"
          data-testid="sr-overview-refresh"
          @click="refresh">
          <i v-if="refreshing" class="icon icon-spinner icon-spin" />
          {{ t('sr.dashboard.refresh') }}
        </button>
        <router-link :to="engineLocation()" class="btn role-primary" data-testid="sr-overview-run-check">
          {{ t('sr.dashboard.runCheck') }}
        </router-link>
      </div>
    </div>

    <!-- Design switcher (the mockup's Edition switcher left out on purpose) -->
    <div class="dv-switcher" role="tablist" data-testid="sr-overview-designs">
      <span class="dv-switcher-label">{{ t('sr.dashboard.design') }}</span>
      <button
        v-for="n in designOptions"
        :key="n"
        type="button"
        role="tab"
        :aria-selected="design === n"
        class="dv-tab"
        :class="{ active: design === n }"
        @click="setDesign(n)">
        {{ t(`sr.dashboard.designs.d${n}`) }}
      </button>
      <span class="dv-switcher-hint">{{ t(`sr.dashboard.hints.d${design}`) }}</span>
    </div>

    <!-- Upsell banner, Rancher Community only, and on design 1 only: of
         the other designs only 2 carries its own upsell (the CTA column);
         the button that goes nowhere is the mockup's, kept on purpose -->
    <div v-if="design === 1 && isPrime !== true" class="dv-upsell" data-testid="sr-overview-upsell">
      <div class="dv-upsell-icon">
        <PrimeGem :size="22" />
      </div>
      <div>
        <div class="dv-upsell-title">{{ t('sr.dashboard.upsell.title') }}</div>
        <div class="dv-upsell-sub">{{ t('sr.dashboard.upsell.sub') }}</div>
      </div>
      <div class="dv-upsell-actions">
        <router-link :to="lizLocation()" class="btn dv-btn dv-btn-prime" data-testid="sr-overview-move-prime">
          {{ t('sr.dashboard.upsell.moveLiz') }}
        </router-link>
        <button
          type="button"
          class="btn role-secondary dv-btn"
          data-testid="sr-overview-all-benefits"
          @click="benefitsOpen = true">
          {{ t('sr.dashboard.upsell.allBenefits') }}
        </button>
      </div>
    </div>

    <Banner v-if="isRunning && !lastScan" color="info" class="mb-20" data-testid="sr-overview-running-banner">
      {{ t('sr.dashboard.runningBanner') }}
    </Banner>
    <Banner v-if="reportError" color="error" class="mb-20" data-testid="sr-overview-report-error">
      {{ t('sr.dashboard.reportFailed', { error: reportError }) }}
    </Banner>

    <!-- ============ Design 1 · Risk + Prime Fix ============ -->
    <template v-if="design === 1">
      <div class="dv-card c1-list">
        <div class="dv-card-head">
          <h3>{{ t('sr.dashboard.attention.title') }}</h3>
          <span class="dv-small">{{ t('sr.dashboard.attention.hintRanked') }}</span>
        </div>
        <div v-for="(item, i) in c1Top" :key="item.id" class="v1-row" :class="item.severity">
          <div class="v1-rank">{{ i + 1 }}</div>
          <div class="v1-body">
            <div class="v1-meta">
              <span class="ov-pill" :class="item.severity">{{ severityLabel(item) }}</span>
              <!-- The Prime-fixable badge, on the checks it is real for: a
                   maintenance release can fix this one earlier than the next
                   Community x.y.0, so it gets the green label. It sits right
                   after the severity pill: the cluster list can be long, and
                   behind it the badge would wander out of sight -->
              <span v-if="primeLine(item)" class="ov-pill prime">
                <PrimeGem :size="11" :stroke-width="2" />
                {{ t('sr.dashboard.primeFix') }}
              </span>
              <span class="ov-cat">{{ categoryText(item) }}</span>
              <code v-for="w in item.where" :key="w">{{ w }}</code>
            </div>
            <div class="v1-title">{{ itemTitle(item) }}</div>
            <ItemRemediation :item="item" />
          </div>
          <div class="v1-side">
            <span class="ov-when" :class="item.severity">{{ whenLabel(item) }}</span>
            <ItemActions class="v1-actions" :item="item" />
          </div>
        </div>
        <div v-if="!c1Top.length" class="ov-empty">
          <template v-if="!report">{{ t('sr.dashboard.attention.noRunText') }}</template>
          <template v-else>{{ t('sr.dashboard.attention.allClear') }}</template>
        </div>
      </div>
    </template>

    <!-- ============ Design 2 · Security Exposure ============ -->
    <template v-else-if="design === 2">
      <div class="dv-card c2-strip" data-testid="sr-overview-cve-strip">
        <div class="c2-grid" :class="{ 'one-col': isPrime === true }">
          <div>
            <div class="c2-title">{{ t('sr.dashboard.cve.title') }}</div>
            <div class="c2-row">
              <div class="c2-row-head">
                <span>{{ t('sr.dashboard.cve.today') }}</span>
                <strong>{{ barSegments.total }}</strong>
              </div>
              <div class="c2-bar">
                <span
                  v-for="part in barSegments.parts"
                  :key="part.key"
                  :style="{ flex: part.count }"
                  class="seg"
                  :class="part.key"></span>
              </div>
              <div class="c2-legend">
                <span v-for="part in barSegments.parts" :key="part.key">
                  <!-- swatch first, then the count beside it: the number the
                       bar segment stands for reads together with its color -->
                  <i class="seg" :class="part.key"></i>
                  {{ part.count }} {{ t('sr.dashboard.cve.inLabel', { what: t(`sr.dashboard.cve.${part.key}`) }) }}
                </span>
                <span v-if="!barSegments.total">
                  {{ report ? t('sr.dashboard.cve.none') : t('sr.dashboard.cve.noRun') }}
                </span>
              </div>
            </div>
            <div class="c2-note">{{ t('sr.dashboard.cve.matched') }}</div>
          </div>
          <!-- The whole CTA is an upsell: Community only. Its number is the
               red half of the bar: the rows design 1 gives the Fixed by
               Prime badge to, the 5.4 checks one runs against Rancher itself -->
          <div v-if="isPrime !== true" class="c2-cta">
            <div class="c2-cta-big">{{ barSegments.rancher }}</div>
            <div class="c2-cta-label">{{ t('sr.dashboard.cve.count') }}</div>
            <router-link :to="lizLocation()" class="btn dv-btn dv-btn-prime" style="justify-content: center">
              {{ t('sr.dashboard.upsell.moveLiz') }}
            </router-link>
            <button
              type="button"
              class="btn role-secondary dv-btn"
              style="justify-content: center"
              @click="benefitsOpen = true">
              {{ t('sr.dashboard.upsell.allBenefits') }}
            </button>
          </div>
        </div>
      </div>

      <div class="dv-card-head attention-head">
        <h3>{{ t('sr.dashboard.attention.title') }}</h3>
        <span class="dv-small">{{ t('sr.dashboard.attention.hintUrgent') }}</span>
      </div>
      <div class="v2-grid" data-testid="sr-overview-attention">
        <ItemCard v-for="(item, i) in urgent" :key="item.id" :item="item" :rank="i + 1" />
        <div v-if="!urgent.length" class="v2-card ov-empty all">
          <template v-if="!report">{{ t('sr.dashboard.attention.noRunText') }}</template>
          <template v-else>{{ t('sr.dashboard.attention.allClear') }}</template>
        </div>
      </div>
    </template>

    <!-- ============ Design 3 · Countdown ============
         The mockup's P2 axis in the mockup's C3 slot, so the numbering
         stays traceable: the items that carry a date, soonest first, on
         one time track. P2's live SUSE case status stays out, the same
         reason the Edition split did — the product has no case data here,
         and Community and Prime get the same view. -->
    <template v-else-if="design === 3">
      <!-- The track: five markers by deadline, hidden when there is nothing
           to put on it -->
      <div v-if="c3Items.length" class="dv-card v2-strip" data-testid="sr-overview-c3-track">
        <div class="v2-strip-top">
          <div class="v2-strip-title">
            {{ t('sr.dashboard.countdown.title') }}
            <!-- The first card in the same order, named with its deadline -->
            <span :class="c3Items[0].severity">{{ itemTitle(c3Items[0]) }} · {{ deadlineLabel(c3Items[0]) }}</span>
          </div>
        </div>
        <div class="v2-track">
          <div class="v2-bar"></div>
          <button
            v-for="(item, i) in c3Items"
            :key="item.id"
            type="button"
            class="v2-marker"
            :class="item.severity"
            :style="{ left: `${trackPos(item)}%` }"
            :title="itemTitle(item)"
            @click="scrollToCard(item)">
            {{ i + 1 }}
          </button>
        </div>
        <div class="v2-ticks">
          <span class="now">{{ t('sr.dashboard.countdown.track.now') }}</span>
          <span class="week">{{ t('sr.dashboard.countdown.track.week') }}</span>
          <span class="two-weeks">{{ t('sr.dashboard.countdown.track.twoWeeks') }}</span>
        </div>
      </div>

      <div class="v2-grid" data-testid="sr-overview-attention">
        <!-- Every card on this design has a date: the list above filters
             on it, so the dates and the track's markers always agree -->
        <ItemCard
          v-for="(item, i) in c3Items"
          :id="`c3-card-${item.id}`"
          :key="item.id"
          :item="item"
          :rank="i + 1"
          show-date />
        <!-- Not allClear: undated findings may well exist, there is just
             nothing dated to count down to -->
        <div v-if="!c3Items.length" class="v2-card ov-empty all">
          <template v-if="!report">{{ t('sr.dashboard.attention.noRunText') }}</template>
          <template v-else>{{ t('sr.dashboard.deadlines.empty') }}</template>
        </div>
      </div>
    </template>

    <!-- ============ shared: See more ============ -->
    <div class="dv-divider">
      <span class="dv-line"></span>
      <button type="button" class="dv-more-btn" data-testid="sr-overview-see-more" @click="toggleMore">
        {{ moreOpen ? t('sr.dashboard.attention.showLess') : t('sr.dashboard.attention.seeMore') }}
        <span class="dv-more-count">{{ t('sr.dashboard.attention.otherFindings', { count: shownRest.length }) }}</span>
        <i :class="moreOpen ? 'icon icon-chevron-up' : 'icon icon-chevron-down'" />
      </button>
      <span class="dv-line"></span>
    </div>

    <div v-if="moreOpen" class="dv-more">
      <div class="dv-card">
        <div class="dv-card-head">
          <h3>{{ t('sr.dashboard.attention.otherFindingsTitle') }}</h3>
          <span class="dv-small">{{ t('sr.dashboard.attention.lowerImpact') }}</span>
        </div>
        <div v-for="item in shownRest" :key="item.id" class="dv-more-row" :class="item.severity">
          <span class="dv-dot" :class="item.severity"></span>
          <div class="dv-more-body">
            <div class="dv-more-title">{{ itemTitle(item) }}</div>
            <div class="dv-more-meta">
              <code v-for="w in item.where" :key="w">{{ w }}</code>
              <span>· {{ categoryText(item) }} · {{ whenLabel(item) }}</span>
            </div>
          </div>
          <ItemActions class="dv-more-actions" :item="item" />
        </div>
        <div v-if="!shownRest.length && !top.length && !report" class="ov-empty">
          {{ t('sr.dashboard.attention.noRunText') }}
        </div>
        <div v-if="report" class="dv-more-link">
          <router-link :to="engineLocation()" class="ov-link">
            {{ t('sr.dashboard.attention.moreInEngine') }}
            <i class="icon icon-chevron-right" />
          </router-link>
        </div>
      </div>

      <div class="dv-more-side">
        <!-- Environment -->
        <div class="dv-card" data-testid="sr-overview-env">
          <div class="dv-mini-head">
            <span>{{ t('sr.dashboard.env.title') }}</span>
            <router-link :to="summaryLocation()" class="ov-link">
              {{ t('sr.dashboard.env.link') }}
              <i class="icon icon-chevron-right" />
            </router-link>
          </div>
          <div class="dv-mini-grid">
            <div>
              <div class="dv-mini-val">{{ env.clustersTotal }}</div>
              <div class="ov-seg">
                <span class="ok" :style="{ flex: env.clustersReady || 0 }"></span>
                <span class="bad" :style="{ flex: env.clustersFailing || 0 }"></span>
                <span
                  class="mid"
                  :style="{ flex: Math.max(env.clustersTotal - env.clustersReady - env.clustersFailing, 0) }"></span>
              </div>
              <div class="dv-mini-lbl">{{ t('sr.dashboard.env.clusters') }}</div>
            </div>
            <div>
              <div class="dv-mini-val">{{ env.nodesReady }}/{{ env.nodesTotal }}</div>
              <div class="dv-mini-lbl">{{ t('sr.dashboard.env.nodesReady') }}</div>
            </div>
            <div>
              <div class="dv-mini-val">{{ checksPassing }}</div>
              <div class="dv-mini-lbl">{{ t('sr.dashboard.env.checksPassing') }}</div>
            </div>
            <div>
              <div class="dv-mini-val">{{ supportedDisplay }}/{{ env.clustersTotal }}</div>
              <div class="dv-mini-lbl">{{ t('sr.dashboard.env.supported') }}</div>
            </div>
          </div>
        </div>

        <!-- Overdue deadlines, on design 1 only, above Upcoming deadlines -->
        <div v-if="design === 1" class="dv-card" data-testid="sr-overview-overdue-deadlines">
          <div class="dv-mini-head">
            <span>{{ t('sr.dashboard.deadlines.overdueTitle') }}</span>
          </div>
          <ul class="dv-dl">
            <li v-for="item in overdueDeadlines" :key="item.id">
              <span class="d" :class="item.severity">{{ deadlineLabel(item) }}</span>
              <span>{{ itemTitle(item) }}</span>
            </li>
          </ul>
          <div v-if="!overdueDeadlines.length" class="dv-mini-lbl">
            {{ t('sr.dashboard.deadlines.overdueEmpty') }}
          </div>
        </div>

        <!-- Upcoming deadlines, on design 1 only; designs 2 and 3 do not
             show this side card -->
        <div v-if="design === 1" class="dv-card" data-testid="sr-overview-deadlines">
          <div class="dv-mini-head">
            <span>{{ t('sr.dashboard.deadlines.title') }}</span>
          </div>
          <ul class="dv-dl">
            <li v-for="item in deadlines" :key="item.id">
              <span class="d" :class="item.severity">{{ deadlineLabel(item) }}</span>
              <span>{{ itemTitle(item) }}</span>
            </li>
          </ul>
          <div v-if="!deadlines.length" class="dv-mini-lbl">{{ t('sr.dashboard.deadlines.empty') }}</div>
        </div>

        <!-- What Prime adds (static; the details live on the Rancher site),
             on Community builds only, like the upsell banner. Under Upcoming
             deadlines on design 1; designs 2 and 3 have no deadline cards -->
        <div v-if="isPrime !== true" class="dv-card">
          <div class="dv-mini-head">
            <span>{{ t('sr.dashboard.primeAdds.title') }}</span>
            <button type="button" class="ov-link dv-link-btn" @click="benefitsOpen = true">
              {{ t('sr.dashboard.upsell.allBenefits') }}
              <i class="icon icon-chevron-right" />
            </button>
          </div>
          <ul class="dv-ben-list">
            <li>{{ t('sr.dashboard.primeAdds.l1') }}</li>
            <li>{{ t('sr.dashboard.primeAdds.l2') }}</li>
            <li>{{ t('sr.dashboard.primeAdds.l3') }}</li>
            <li>{{ t('sr.dashboard.primeAdds.l4') }}</li>
          </ul>
        </div>
      </div>
    </div>

    <!-- The upsell buttons open it in place of going out to the website.
         Community only in practice, since every button that leads here is
         gated the same way -->
    <PrimeBenefits v-if="benefitsOpen" @close="benefitsOpen = false" />
  </div>
</template>

<style lang="scss" scoped>
.sr-overview {
  --ov-crit: var(--error);
  --ov-crit-text: var(--error-text);
  --ov-crit-soft: rgba(204, 0, 0, 0.12);
  // A faint critical red for large text on the card background, in the tone of
  // the soft fills; the solid red is too strong there, the white unreadable
  --ov-crit-faint: rgba(204, 0, 0, 0.5);
  --ov-warn: var(--warning);
  --ov-warn-text: var(--warning-text);
  --ov-warn-soft: rgba(255, 153, 0, 0.12);
  --ov-info: var(--info);
  --ov-info-text: var(--info-text, var(--muted));
  --ov-info-soft: rgba(53, 86, 127, 0.12);
  --ov-prime: #30ba78;
  --ov-prime-text: var(--success);
  --ov-prime-soft: rgba(48, 186, 120, 0.1);
  --ov-line: var(--border);

  padding-bottom: 40px;

  .ov-header {
    display: flex;
    justify-content: space-between;
    align-items: flex-start;
    gap: 16px;
    flex-wrap: wrap;
    margin-bottom: 18px;

    .ov-title {
      margin: 0;
    }

    .ov-subtitle {
      font-size: 13px;
      color: var(--muted);
      margin-top: 6px;
    }

    .ov-actions {
      display: flex;
      gap: 8px;
      flex-wrap: wrap;
    }
  }

  // ---- design switcher ----
  .dv-switcher {
    display: flex;
    align-items: center;
    gap: 8px;
    flex-wrap: wrap;
    margin-bottom: 16px;
  }

  .dv-switcher-label {
    font-size: 11px;
    font-weight: 700;
    text-transform: uppercase;
    letter-spacing: 0.06em;
    color: var(--muted);
  }

  .dv-tab {
    font-size: 12px;
    font-weight: 700;
    cursor: pointer;
    border: 1px solid var(--ov-line);
    background: var(--box-bg);
    color: var(--muted);
    padding: 5px 12px;
    border-radius: 999px;

    &:hover {
      color: var(--input-text);
    }

    &.active {
      background: var(--primary);
      border-color: var(--primary);
      color: var(--input-bg);
    }
  }

  .dv-switcher-hint {
    font-size: 12px;
    color: var(--muted);
  }

  // ---- upsell banner ----
  .dv-upsell {
    display: grid;
    grid-template-columns: auto 1fr auto;
    gap: 16px;
    align-items: center;
    padding: 14px 18px;
    margin-bottom: 16px;
    border-radius: 8px;
    border: 1px solid var(--ov-prime-soft);
    background: linear-gradient(100deg, var(--ov-prime-soft), transparent 70%), var(--box-bg);

    .dv-upsell-icon {
      width: 40px;
      height: 40px;
      border-radius: 10px;
      display: flex;
      align-items: center;
      justify-content: center;
      background: var(--ov-prime-soft);
      color: var(--ov-prime);
      font-size: 18px;
    }

    .dv-upsell-title {
      font-size: 16px;
      font-weight: 700;
    }

    .dv-upsell-sub {
      font-size: 13px;
      color: var(--muted);
      margin-top: 3px;
    }

    .dv-upsell-actions {
      display: flex;
      gap: 8px;
      flex-wrap: wrap;
      justify-content: flex-end;
    }
  }

  // ---- shared cards ----
  .dv-card {
    background: var(--box-bg);
    border: 1px solid var(--ov-line);
    border-radius: 8px;
    padding: 16px;
    margin-bottom: 16px;
  }

  .dv-card-head {
    display: flex;
    justify-content: space-between;
    align-items: baseline;
    gap: 10px;
    flex-wrap: wrap;
    margin-bottom: 12px;

    h3 {
      margin: 0;
      font-size: 16px;
    }
  }

  .attention-head {
    margin: 0 2px 10px;
  }

  .dv-small {
    font-size: 12px;
    color: var(--muted);
  }

  // ---- shared item atoms ----
  .ov-pill {
    display: inline-block;
    font-size: 11px;
    font-weight: 700;
    padding: 2px 8px;
    border-radius: 999px;
    white-space: nowrap;

    &.critical {
      color: var(--ov-crit-text);
      background: var(--ov-crit-soft);
    }

    &.warning {
      color: var(--ov-warn-text);
      background: var(--ov-warn-soft);
    }

    &.info {
      color: var(--ov-info-text);
      background: var(--ov-info-soft);
    }

    // The Rancher Prime green, for the Prime-fixable badge; the gem is the
    // inline diamond the upsell uses, currentColor makes it match the text
    &.prime {
      display: inline-flex;
      align-items: center;
      gap: 5px;
      color: var(--ov-prime-text);
      background: var(--ov-prime-soft);
    }
  }

  .ov-cat {
    font-size: 12px;
    color: var(--muted);
    white-space: nowrap;
  }

  .ov-when {
    font-size: 12px;
    font-weight: 700;
    white-space: nowrap;

    // On the card background like the deadline dates: the critical red
    // itself, not the white meant for solid fills
    &.critical {
      color: var(--ov-crit);
    }

    &.warning {
      color: var(--ov-warn-text);
    }

    &.info {
      color: var(--ov-info);
    }
  }

  code {
    font-size: 12px;
    color: var(--muted);
  }

  .ov-link {
    font-size: 12px;
    font-weight: 700;
  }

  // A button made to read like the links around it: the popup's opener in
  // the What Prime adds card
  button.ov-link {
    background: none;
    border: 0;
    padding: 0;
    cursor: pointer;
    color: var(--primary);
    display: inline-flex;
    align-items: center;
    gap: 4px;
  }

  .dv-btn {
    font-size: 12px;
    padding: 5px 11px;
    white-space: nowrap;
    display: inline-flex;
    align-items: center;
    gap: 6px;
  }

  // Also in ItemActions and PrimeBenefits
  :deep(.dv-btn-primary) {
    background: var(--primary);
    color: var(--btn-text-color, #fff);
    border: 1px solid var(--primary);

    &:hover {
      background: var(--primary-hover);
    }

    &.dv-liz {
      background: var(--ov-prime-soft);
      color: var(--ov-prime-text);
      border-color: var(--ov-prime);
    }
  }

  .dv-btn-prime {
    background: var(--ov-prime);
    border: 1px solid var(--ov-prime);
    color: #0b2a1c;

    &:hover {
      background: #2aa56a;
    }
  }

  .ov-empty {
    padding: 24px 8px;
    text-align: center;
    color: var(--muted);
  }

  // Design 1's rows carry white text, which the soft red is too light for in the
  // light theme; use the solid critical red instead
  .c1-list .ov-pill.critical {
    background: var(--ov-crit);
  }

  // A little air between the Remediation label and the text beside it
  .c1-list .dv-warn > :deep(strong) {
    margin-right: 6px;
  }

  // ---- C1 rows ----
  .v1-row {
    display: grid;
    grid-template-columns: 28px minmax(0, 1fr) 170px;
    gap: 14px;
    align-items: start;
    padding: 12px 4px;
    border-top: 1px solid var(--ov-line);
    border-left: 3px solid transparent;

    &:first-of-type {
      border-top: none;
    }

    &.critical {
      border-left-color: var(--ov-crit);
    }

    &.warning {
      border-left-color: var(--ov-warn);
    }

    .v1-rank {
      font-size: 14px;
      font-weight: 700;
      color: var(--muted);
      padding-top: 2px;
    }

    .v1-meta {
      display: flex;
      align-items: center;
      flex-wrap: wrap;
      gap: 6px 12px;
    }

    .v1-title {
      font-size: 15px;
      font-weight: 700;
      margin-top: 6px;
    }

    .v1-side {
      display: flex;
      flex-direction: column;
      align-items: flex-end;
      gap: 10px;
    }

    .v1-actions {
      display: flex;
      flex-direction: column;
      gap: 6px;
      align-items: stretch;
      min-width: 140px;
    }
  }

  // ---- C2 ----
  .c2-strip {
    padding: 18px 20px 14px;

    .c2-grid {
      display: grid;
      grid-template-columns: minmax(0, 1fr) 260px;
      gap: 22px;
      align-items: center;

      // On Prime the CTA column is not rendered, so nothing reserves it
      &.one-col {
        grid-template-columns: minmax(0, 1fr);
      }
    }

    .c2-title {
      font-size: 16px;
      font-weight: 700;
      margin-bottom: 14px;
    }

    .c2-row {
      margin-bottom: 12px;
    }

    .c2-row-head {
      display: flex;
      justify-content: space-between;
      font-size: 13px;
      margin-bottom: 6px;

      // The total is the bar summed, not a piece of it: it stays in the
      // plain text color, so its color never reads as one of the bar's two
      strong {
        font-size: 18px;
      }
    }

    .c2-bar {
      height: 12px;
      border-radius: 6px;
      background: var(--ov-info-soft);
      overflow: hidden;
      display: flex;

      .seg {
        display: block;
        height: 100%;

        // The two halves of the exposure bar: red for the Rancher checks,
        // yellow for the cluster checks
        &.rancher {
          background: var(--ov-crit);
        }

        &.cluster {
          background: var(--ov-warn);
        }
      }
    }

    .c2-legend {
      display: flex;
      gap: 14px;
      flex-wrap: wrap;
      font-size: 11px;
      color: var(--muted);
      margin-top: 4px;

      // The bar's colors, repeated at swatch size: the .c2-bar segment
      // backgrounds do not reach in here, so the legend says them again
      i.seg {
        display: inline-block;
        width: 8px;
        height: 8px;
        border-radius: 2px;
        margin-right: 4px;

        &.rancher {
          background: var(--ov-crit);
        }

        &.cluster {
          background: var(--ov-warn);
        }
      }
    }

    .c2-note {
      font-size: 11px;
      color: var(--muted);
      margin-top: 10px;
    }

    .c2-cta {
      border-left: 1px solid var(--ov-line);
      padding-left: 22px;
      display: flex;
      flex-direction: column;
      gap: 8px;

      .c2-cta-big {
        font-size: 34px;
        font-weight: 700;
        color: var(--ov-prime-text);
        line-height: 1;
      }

      .c2-cta-label {
        font-size: 13px;
        font-weight: 700;
      }
    }
  }

  .v2-grid {
    display: grid;
    grid-template-columns: repeat(auto-fit, minmax(200px, 1fr));
    gap: 12px;
    margin-bottom: 16px;

    .v2-card {
      background: var(--box-bg);
      border: 1px solid var(--ov-line);
      border-top: 3px solid var(--ov-info);
      border-radius: 8px;
      padding: 14px;
      display: flex;
      flex-direction: column;
      gap: 6px;

      // The top accent matches the faint countdown colour, not the solid red
      &.critical {
        border-top-color: var(--ov-crit-faint);
      }

      &.warning {
        border-top-color: var(--ov-warn);
      }

      &.all {
        grid-column: 1 / -1;
      }
    }
  }

  // ---- C3 ---- The track over the shared v2-grid cards. The cards' own
  // styles are design 2's; only the strip is new, and it uses the solid severity
  // colors: the markers are filled tiles, the *-text variables are theirs
  .v2-strip {
    padding: 16px 20px 14px;
    margin-bottom: 16px;

    .v2-strip-top {
      display: flex;
      justify-content: space-between;
      align-items: baseline;
      flex-wrap: wrap;
      gap: 10px;
      margin-bottom: 18px;
    }

    .v2-strip-title {
      font-size: 16px;
      font-weight: 700;

      // The next deadline in the colour the when-chips use on the card
      span {
        color: var(--ov-info);

        &.critical {
          color: var(--ov-crit);
        }

        &.warning {
          color: var(--ov-warn-text);
        }
      }
    }

    .v2-track {
      position: relative;
      height: 34px;
      margin: 0 6px;

      .v2-bar {
        position: absolute;
        left: 0;
        right: 0;
        top: 15px;
        height: 4px;
        border-radius: 2px;
        // Urgency, not severity, reads along it: red at the left edge where
        // the overdue sit, cooling to the info blue past the two-week mark
        background: linear-gradient(
          90deg,
          var(--ov-crit) 0%,
          var(--ov-crit) 30%,
          var(--ov-warn) 60%,
          var(--ov-info) 88%,
          var(--ov-info) 100%
        );
        opacity: 0.75;
      }

      .v2-marker {
        position: absolute;
        top: 4px;
        transform: translateX(-50%);
        width: 26px;
        height: 26px;
        padding: 0;
        border-radius: 50%;
        display: flex;
        align-items: center;
        justify-content: center;
        font-size: 12px;
        font-weight: 700;
        line-height: 1;
        background: var(--ov-info);
        color: var(--ov-info-text);
        border: 2px solid var(--box-bg);
        cursor: pointer;

        &.critical {
          background: var(--ov-crit);
          color: var(--ov-crit-text);
        }

        &.warning {
          background: var(--ov-warn);
          color: var(--ov-warn-text);
        }
      }
    }

    .v2-ticks {
      position: relative;
      height: 16px;
      margin: 4px 6px 0;
      font-size: 11px;
      font-weight: 700;
      color: var(--muted);

      span {
        position: absolute;
        transform: translateX(-50%);
        white-space: nowrap;
      }

      .now {
        left: 4%;
      }

      .week {
        left: 47%;
      }

      .two-weeks {
        left: 87%;
      }
    }
  }

  // ---- See more ----
  .dv-divider {
    display: flex;
    align-items: center;
    gap: 14px;
    margin: 26px 0 18px;

    .dv-line {
      flex: 1;
      height: 1px;
      background: var(--ov-line);
    }

    .dv-more-btn {
      background: var(--box-bg);
      border: 1px solid var(--ov-line);
      border-radius: 999px;
      cursor: pointer;
      font-size: 12px;
      font-weight: 700;
      color: var(--input-text);
      padding: 6px 14px;
      display: inline-flex;
      align-items: center;
      gap: 8px;

      .dv-more-count {
        font-weight: 400;
        color: var(--muted);
        font-size: 12px;
      }
    }
  }

  .dv-more {
    display: grid;
    grid-template-columns: minmax(0, 1.5fr) minmax(0, 1fr);
    gap: 16px;
    align-items: start;

    .dv-more-row {
      display: grid;
      grid-template-columns: 10px minmax(0, 1fr) auto;
      gap: 12px;
      align-items: start;
      padding: 10px 0;
      border-top: 1px solid var(--ov-line);

      .dv-dot {
        width: 8px;
        height: 8px;
        border-radius: 50%;
        margin-top: 6px;
        background: var(--ov-info);

        &.critical {
          background: var(--ov-crit);
        }

        &.warning {
          background: var(--ov-warn);
        }
      }

      .dv-more-title {
        font-size: 13px;
        font-weight: 700;
      }

      .dv-more-meta {
        font-size: 12px;
        color: var(--muted);
        margin-top: 2px;
      }

      .dv-more-actions {
        display: flex;
        gap: 6px;
        flex-wrap: wrap;
        justify-content: flex-end;
      }
    }

    .dv-more-link {
      margin-top: 12px;
    }
  }

  .dv-more-side {
    display: flex;
    flex-direction: column;
    gap: 16px;
    min-width: 0;

    .dv-card {
      margin-bottom: 0;
    }
  }

  .dv-mini-head {
    font-size: 12px;
    font-weight: 700;
    text-transform: uppercase;
    letter-spacing: 0.05em;
    color: var(--muted);
    margin-bottom: 10px;
    display: flex;
    justify-content: space-between;
    align-items: center;
    gap: 8px;
  }

  .dv-mini-grid {
    display: grid;
    grid-template-columns: repeat(4, minmax(0, 1fr));
    gap: 12px;

    .dv-mini-val {
      font-size: 20px;
      font-weight: 700;
    }

    .dv-mini-lbl {
      font-size: 12px;
      color: var(--muted);
    }

    .ov-seg {
      display: flex;
      height: 6px;
      border-radius: 3px;
      overflow: hidden;
      margin: 6px 0;

      .ok {
        background: var(--success);
      }

      .mid {
        background: var(--warning);
      }

      .bad {
        background: var(--error);
      }
    }
  }

  .dv-ben-list {
    margin: 0;
    padding-left: 18px;
    font-size: 12.5px;
    line-height: 1.8;
  }

  .dv-dl {
    list-style: none;
    margin: 0;
    padding: 0;

    li {
      display: grid;
      grid-template-columns: 78px 1fr;
      gap: 10px;
      font-size: 12.5px;
      padding: 6px 0;
      border-top: 1px solid var(--ov-line);

      &:first-child {
        border-top: none;
        padding-top: 0;
      }

      .d {
        font-weight: 700;
        color: var(--muted);

        // A critical date sits on the card background, so it takes the
        // critical red itself: --ov-crit-text is white, for solid fills only
        &.critical {
          color: var(--ov-crit);
        }

        &.warning {
          color: var(--ov-warn-text);
        }
      }
    }
  }

  @media (max-width: 1100px) {
    .dv-more {
      grid-template-columns: 1fr;
    }

    .c2-grid {
      grid-template-columns: 1fr;
    }

    .c2-cta {
      border-left: none;
      padding-left: 0;
      border-top: 1px solid var(--ov-line);
      padding-top: 12px;
    }

    .v1-row {
      grid-template-columns: 28px minmax(0, 1fr);

      .v1-side {
        grid-column: 2;
        align-items: flex-start;
      }

      .v1-actions {
        flex-direction: row;
        flex-wrap: wrap;
      }
    }
  }
}
</style>

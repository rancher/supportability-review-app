<script>
import day from 'dayjs';
import { marked } from 'marked';
import DOMPurify from 'dompurify';
import { MANAGEMENT } from '@shell/config/types';
import { stringFor } from '@shell/plugins/i18n';
import { filterOnlyKubernetesClusters } from '@shell/utils/cluster';
import { getVersionInfo } from '@shell/utils/version';
import { Banner } from '@components/Banner';
import { SUPPORTABILITY_REVIEW_CRD_IDS, SUPPORTABILITY_REVIEW_STORE, SR_APP_PAGES } from '../config/types';
import { createRoute } from '../utils/custom-routing';
import { buildFindings } from '../utils/health-findings';
import { bundleDataUrl, HEALTH_CHECK_LABEL, HEALTH_CHECK_LABEL_VALUE, isRancherPrime } from '../utils/review-bundle';
import { helperData } from '../utils/helper-data';
import { kubernetesSupport } from '../utils/k8s-support';
import { loadProductRegistrations, productRegistration } from '../utils/product-registration';
import { buildOverviewItems, restItems, sortByUrgency, topItems } from '../utils/overview';

const DATE_FORMAT = 'date-format';
const TIME_FORMAT = 'time-format';

// The mockup's four community designs. Edition is not a thing in the product,
// so only the design switcher stayed; the chosen one outlives a trip to
// another page, module-scope like the Liz conversation.
const DESIGNS = [1, 2, 3, 4];
const DEFAULT_DESIGN = 1;

// The check number the With Rancher Prime line waits for in C1: control 5.4
// of the analyzer, the Rancher Checks whose fixes Prime backports to the
// running version
const PRIME_FIX_CHECK = '5.4';

let savedDesign = DEFAULT_DESIGN;
let savedMoreOpen = false;

// The mockup's dvBenefits for the All Prime benefits popup. The "Relevant to
// you" lines stay out: they name the mockup's invented environment. The texts
// live in the l10n file under sr.dashboard.benefits.items
const PRIME_BENEFITS = [
  { group: 'support', key: 'sla' },
  { group: 'support', key: 'cncf' },
  { group: 'support', key: 'assistant' },
  { group: 'security', key: 'maint' },
  { group: 'security', key: 'patch' },
  { group: 'security', key: 'cve' },
  { group: 'security', key: 'appCollection' },
  { group: 'security', key: 'registry' },
  { group: 'compliance', key: 'certifiedStack' },
  { group: 'compliance', key: 'provenance' },
  { group: 'lifecycle', key: 'enterpriseLifecycle' },
  { group: 'lifecycle', key: 'inPlaceMove' },
  { group: 'operations', key: 'liz' },
  { group: 'operations', key: 'virtualClusters' },
  { group: 'operations', key: 'idp' },
  { group: 'operations', key: 'earlyAccess' }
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

// The latest completed run is followed, the way the Engine page does it
function bundleState(bundle) {
  return bundle.status?.display?.state || 'pending';
}

function createdAt(bundle) {
  return Date.parse(bundle.metadata?.creationTimestamp) || 0;
}

function nodeConditions(node) {
  return node.status?.internalNodeStatus?.conditions || node.status?.conditions || [];
}

function isNodeReady(node) {
  return nodeConditions(node).some((c) => c.type === 'Ready' && c.status === 'True');
}

export default {
  name: 'DashboardView',

  components: { Banner },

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
      refreshing: false,
      // The latest completed run's analyzer report; null until it has been read
      report: null,
      reportBundleId: null,
      reportError: null,
      loadingReport: false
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

    latestCompleted() {
      return this.healthBundles.find((b) => bundleState(b) === 'completed') || null;
    },

    reportBundle() {
      return this.latestCompleted;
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

    registrationLocation() {
      return { path: '/c/_/settings/registration' };
    },

    findings() {
      return buildFindings(this.report);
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
      return `${this.$store.getters['prefs/get'](DATE_FORMAT)} ${this.$store.getters['prefs/get'](TIME_FORMAT)}`;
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

    // C1 lists the top five critical items: the engine's Error (High)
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

    // What the shared See more section lists; C1 keeps its own, shorter list
    shownRest() {
      return this.design === 1 ? this.c1Rest : this.rest;
    },

    rest() {
      // C2's attention keeps only the Security rows and C3's only the five
      // closest deadlines, so what they do not show has to come through
      // here. The exclusion is the set the design actually drew, so Other
      // findings never repeats one of the cards above it
      if (this.design === 2) {
        return restItems(this.items, this.urgent);
      }

      if (this.design === 3) {
        return restItems(this.items, this.c3Items);
      }

      return restItems(this.items, this.top);
    },

    // C2 leads with the analyzer's Security rows: those are the CVE findings
    // of the latest run
    securityItems() {
      return this.items.filter((i) => i.category === 'security' && i.fromReport);
    },

    // The Upcoming deadlines list: dated items, soonest first
    deadlines() {
      return this.items
        .filter((i) => i.deadline)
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

    hero() {
      return this.top[0] || null;
    },

    afterHero() {
      return this.top.slice(1);
    },

    // C2's attention is its subject: the Security rows of the strip, by time
    // to impact; everything else goes to Other findings
    urgent() {
      return topItems(sortByUrgency(this.securityItems));
    },

    // C3's Countdown: the items with an explicit date — a certificate's
    // expiry, a Kubernetes End of Life — the five whose date comes first.
    // A track with no deadline on it is not a countdown, so the undated
    // findings stay out; this is the mockup's P2 axis in C3's slot, minus
    // P2's invented SUSE case status, which has no source in the product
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

    // The strip splits its findings by the condition C1's Fixed by Prime
    // badge uses: red for the checks numbered from 5.4, the ones against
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
    },

    // The popup's list, grouped in the order the constant lists it
    benefitGroups() {
      const groups = [];

      for (const b of PRIME_BENEFITS) {
        const last = groups[groups.length - 1];

        if (!last || last.group !== b.group) {
          groups.push({ group: b.group, items: [b.key] });
        } else {
          last.items.push(b.key);
        }
      }

      return groups;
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
    // Overrides the global t(): it HTML-escapes the result by default, which
    // would show ' and & in these labels as &#39; and &amp; — the bindings
    // are text nodes that Vue already escapes, so translating raw is the
    // right side of the double escape. Nothing else injects translations as
    // HTML; the remediation markdown is sanitized separately.
    t(key, args) {
      return stringFor(this.$store, key, args || {}, true);
    },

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

    async loadReport(id) {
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
        this.report = null;
        this.reportBundleId = null;
        this.reportError = err.message || String(err);
      } finally {
        if (current()) {
          this.loadingReport = false;
        }
      }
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

    engineLocation(item) {
      const location = createRoute(SR_APP_PAGES.HEALTH_ENGINE, {});

      if (item?.runId) {
        location.query = { run: item.runId };
      }

      return location;
    },

    lizLocation(item) {
      const location = createRoute(SR_APP_PAGES.LIZ, {});

      if (item?.lizPrompt) {
        location.query = { ask: item.lizPrompt };
      }

      return location;
    },

    summaryLocation() {
      return createRoute(SR_APP_PAGES.CLUSTER_SUMMARY, {});
    },

    itemTitle(item) {
      return item.title || this.t(item.titleKey, item.params);
    },

    itemDetail(item) {
      return item.detail || (item.detailKey ? this.t(item.detailKey, item.detailParams || item.params) : '');
    },

    // The report's remediation texts are written in markdown; render them and
    // sanitize what comes back, since the text rode in on a cluster's report.
    // The generated items' l10n details stay plain text.
    itemDetailHtml(item) {
      const text = this.itemDetail(item);

      return text ? DOMPurify.sanitize(marked.parse(text)) : '';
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

    severityLabel(item) {
      return this.t(`sr.dashboard.severity.${item.severity}`);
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

    // C2's big countdown
    countdown(item) {
      const days = item.urgency;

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
    },

    deadlineLabel(item) {
      return item.deadline ? day(item.deadline).format('MMM D') : this.whenLabel(item);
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

    // The Fixed by Prime badge, on C1's rows and C3's cards. It is shown
    // only for the checks numbered from PRIME_FIX_CHECK, the ones against
    // Rancher itself: those are the findings a maintenance release fixes
    // earlier than the next Community x.y.0. The checks against the clusters
    // themselves get the same code either way, and the generated items have
    // no check number, so the badge stays off for both
    primeLine(item) {
      return String(item.checkId || '').startsWith(PRIME_FIX_CHECK);
    },

    benefitIcon(key) {
      return BENEFIT_ICONS[key] || '';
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
        {{ t(`sr.dashboard.designs.c${n}`) }}
      </button>
      <span class="dv-switcher-hint">{{ t(`sr.dashboard.hints.c${design}`) }}</span>
    </div>

    <!-- Upsell banner, Rancher Community only, and C1 only: the other
         designs carry their own upsell (C2's CTA); the button that goes
         nowhere is the mockup's, kept on purpose -->
    <div v-if="design === 1 && isPrime !== true" class="dv-upsell" data-testid="sr-overview-upsell">
      <div class="dv-upsell-icon">
        <!-- icon-gem is not in the runtime icon font, so the diamond is
             inline: a cut gem in the Prime green the tile colors itself with -->
        <svg
          viewBox="0 0 24 24"
          width="22"
          height="22"
          fill="none"
          stroke="currentColor"
          stroke-width="1.8"
          stroke-linejoin="round"
          aria-hidden="true">
          <path d="M6 3h12l4 6-10 13L2 9Z" />
          <path d="M11 3 8 9l4 13 4-13-3-6" />
          <path d="M2 9h20" />
        </svg>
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

    <!-- ============ C1 · Risk + Prime Fix ============ -->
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
                <svg
                  viewBox="0 0 24 24"
                  width="11"
                  height="11"
                  fill="none"
                  stroke="currentColor"
                  stroke-width="2"
                  stroke-linejoin="round"
                  aria-hidden="true">
                  <path d="M6 3h12l4 6-10 13L2 9Z" />
                  <path d="M11 3 8 9l4 13 4-13-3-6" />
                  <path d="M2 9h20" />
                </svg>
                {{ t('sr.dashboard.primeFix') }}
              </span>
              <span class="ov-cat">{{ categoryText(item) }}</span>
              <code v-for="w in item.where" :key="w">{{ w }}</code>
            </div>
            <div class="v1-title">{{ itemTitle(item) }}</div>
            <div v-if="itemDetail(item)" class="dv-warn" :class="item.severity">
              <strong>
                <svg class="dv-warn-icon" viewBox="0 0 24 24" aria-hidden="true">
                  <path d="M1 21h22L12 2 1 21zm12-3h-2v-2h2v2zm0-4h-2v-4h2v4z" />
                </svg>
                {{ t('sr.dashboard.remediation') }}
              </strong>
              <!-- The markdown of a report remediation, run through DOMPurify -->
              <!-- eslint-disable-next-line vue/no-v-html -->
              <span v-if="item.fromReport" class="dv-md" v-html="itemDetailHtml(item)" />
              <template v-else>{{ itemDetail(item) }}</template>
            </div>
          </div>
          <div class="v1-side">
            <span class="ov-when" :class="item.severity">{{ whenLabel(item) }}</span>
            <div class="v1-actions">
              <router-link v-if="item.lizPrompt" :to="lizLocation(item)" class="btn btn-sm dv-btn-primary dv-liz">
                {{ t('sr.dashboard.fixLiz') }}
              </router-link>
              <router-link v-if="item.toRegistration" :to="registrationLocation" class="btn btn-sm dv-btn-primary">
                {{ t('sr.dashboard.register') }}
              </router-link>
              <router-link v-if="item.fromReport" :to="engineLocation(item)" class="btn btn-sm role-secondary">
                {{ t('sr.dashboard.viewFinding') }}
              </router-link>
            </div>
          </div>
        </div>
        <div v-if="!c1Top.length" class="ov-empty">
          <template v-if="!report">{{ t('sr.dashboard.attention.noRunText') }}</template>
          <template v-else>{{ t('sr.dashboard.attention.allClear') }}</template>
        </div>
      </div>
    </template>

    <!-- ============ C2 · Security Exposure ============ -->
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
               red half of the bar: the rows C1 gives the Fixed by Prime
               badge to, the 5.4 checks one runs against Rancher itself -->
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
        <div v-for="(item, i) in urgent" :key="item.id" class="v2-card" :class="item.severity">
          <div class="v2-order">{{ i + 1 }} · {{ categoryText(item) }}</div>
          <div class="v2-count">
            <span class="v2-num" :class="{ word: countdown(item).word }">{{ countdown(item).value }}</span>
            <span class="v2-unit">{{ countdown(item).unit }}</span>
          </div>
          <div class="v2-title">{{ itemTitle(item) }}</div>
          <div class="v2-meta">
            <code v-for="w in item.where" :key="w">{{ w }}</code>
          </div>
          <div v-if="itemDetail(item)" class="dv-warn" :class="item.severity">
            <strong>
              <svg class="dv-warn-icon" viewBox="0 0 24 24" aria-hidden="true">
                <path d="M1 21h22L12 2 1 21zm12-3h-2v-2h2v2zm0-4h-2v-4h2v4z" />
              </svg>
              {{ t('sr.dashboard.remediation') }}
            </strong>
            <!-- The markdown of a report remediation, run through DOMPurify -->
            <!-- eslint-disable-next-line vue/no-v-html -->
            <span v-if="item.fromReport" class="dv-md" v-html="itemDetailHtml(item)" />
            <template v-else>{{ itemDetail(item) }}</template>
          </div>
          <div class="v2-actions">
            <router-link v-if="item.lizPrompt" :to="lizLocation(item)" class="btn btn-sm dv-btn-primary dv-liz">
              {{ t('sr.dashboard.fixLiz') }}
            </router-link>
            <router-link v-if="item.toRegistration" :to="registrationLocation" class="btn btn-sm dv-btn-primary">
              {{ t('sr.dashboard.register') }}
            </router-link>
            <router-link v-if="item.fromReport" :to="engineLocation(item)" class="btn btn-sm role-secondary">
              {{ t('sr.dashboard.viewFinding') }}
            </router-link>
          </div>
        </div>
        <div v-if="!urgent.length" class="v2-card ov-empty all">
          <template v-if="!report">{{ t('sr.dashboard.attention.noRunText') }}</template>
          <template v-else>{{ t('sr.dashboard.attention.allClear') }}</template>
        </div>
      </div>
    </template>

    <!-- ============ C3 · Countdown ============
         The mockup's P2 axis in C3's slot, so the switcher stays traceable
         to the mockup's numbering: the items that carry a date, soonest
         first, on one time track. P2's live SUSE case status stays out, the
         same reason the Edition split did — the product has no case data
         here, and Community and Prime get the same view. -->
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
        <div
          v-for="(item, i) in c3Items"
          :id="`c3-card-${item.id}`"
          :key="item.id"
          class="v2-card"
          :class="item.severity">
          <div class="v2-order">{{ i + 1 }} · {{ categoryText(item) }}</div>
          <div class="v2-count">
            <span class="v2-num" :class="{ word: countdown(item).word }">{{ countdown(item).value }}</span>
            <span class="v2-unit">{{ countdown(item).unit }}</span>
          </div>
          <!-- Every card on this design has a date: the list above filters
               on it, so this row and the track's markers always agree -->
          <div class="v2-meta">{{ deadlineLabel(item) }}</div>
          <div class="v2-title">{{ itemTitle(item) }}</div>
          <div class="v2-meta">
            <code v-for="w in item.where" :key="w">{{ w }}</code>
          </div>
          <div v-if="itemDetail(item)" class="dv-warn" :class="item.severity">
            <strong>
              <svg class="dv-warn-icon" viewBox="0 0 24 24" aria-hidden="true">
                <path d="M1 21h22L12 2 1 21zm12-3h-2v-2h2v2zm0-4h-2v-4h2v4z" />
              </svg>
              {{ t('sr.dashboard.remediation') }}
            </strong>
            <!-- The markdown of a report remediation, run through DOMPurify -->
            <!-- eslint-disable-next-line vue/no-v-html -->
            <span v-if="item.fromReport" class="dv-md" v-html="itemDetailHtml(item)" />
            <template v-else>{{ itemDetail(item) }}</template>
          </div>
          <div class="v2-actions">
            <router-link v-if="item.lizPrompt" :to="lizLocation(item)" class="btn btn-sm dv-btn-primary dv-liz">
              {{ t('sr.dashboard.fixLiz') }}
            </router-link>
            <router-link v-if="item.toRegistration" :to="registrationLocation" class="btn btn-sm dv-btn-primary">
              {{ t('sr.dashboard.register') }}
            </router-link>
            <router-link v-if="item.fromReport" :to="engineLocation(item)" class="btn btn-sm role-secondary">
              {{ t('sr.dashboard.viewFinding') }}
            </router-link>
          </div>
        </div>
        <!-- Not allClear: undated findings may well exist, there is just
             nothing dated to count down to -->
        <div v-if="!c3Items.length" class="v2-card ov-empty all">
          <template v-if="!report">{{ t('sr.dashboard.attention.noRunText') }}</template>
          <template v-else>{{ t('sr.dashboard.deadlines.empty') }}</template>
        </div>
      </div>
    </template>

    <!-- ============ C4 · Two Paths ============ -->
    <template v-else-if="design === 4">
      <div v-if="hero" class="v4-hero" :class="hero.severity" data-testid="sr-overview-hero">
        <div class="v4-main">
          <div class="v4-eyebrow">
            {{ t('sr.dashboard.attention.hero', { category: categoryText(hero) }) }}
          </div>
          <div class="v4-title">{{ itemTitle(hero) }}</div>
          <div class="v4-meta">
            <span v-for="w in hero.where" :key="w">
              <code>{{ w }}</code>
            </span>
            <span>{{ severityLabel(hero) }}</span>
          </div>
          <div v-if="itemDetail(hero)" class="v4-warn">
            <div class="v4-warn-label">{{ t('sr.dashboard.ifNotFixed') }}</div>
            <div class="v4-warn-text">{{ itemDetail(hero) }}</div>
          </div>
          <div class="c4-paths">
            <div class="c4-path">
              <div class="c4-path-head">{{ t('sr.dashboard.paths.community.title') }}</div>
              <ol>
                <li>{{ t('sr.dashboard.paths.community.step1') }}</li>
                <li>{{ t('sr.dashboard.paths.community.step2') }}</li>
              </ol>
            </div>
            <div class="c4-path prime">
              <div class="c4-path-head">{{ t('sr.dashboard.paths.prime.title') }}</div>
              <ol>
                <li>{{ t('sr.dashboard.paths.prime.step1') }}</li>
                <li>{{ t('sr.dashboard.paths.prime.step2') }}</li>
              </ol>
            </div>
          </div>
          <div class="v4-actions">
            <router-link v-if="hero.lizPrompt" :to="lizLocation(hero)" class="btn dv-btn-primary dv-liz">
              {{ t('sr.dashboard.fixLiz') }}
            </router-link>
            <router-link v-if="hero.toRegistration" :to="registrationLocation" class="btn dv-btn-primary">
              {{ t('sr.dashboard.register') }}
            </router-link>
            <router-link v-if="hero.fromReport" :to="engineLocation(hero)" class="btn role-secondary dv-btn">
              {{ t('sr.dashboard.viewFinding') }}
            </router-link>
            <router-link :to="lizLocation()" class="btn dv-btn dv-btn-prime">
              {{ t('sr.dashboard.upsell.moveLiz') }}
            </router-link>
          </div>
        </div>
        <div class="v4-clock" :class="hero.severity">
          <div class="v4-clock-num" :class="{ word: countdown(hero).word }">{{ countdown(hero).value }}</div>
          <div class="v4-clock-unit">{{ countdown(hero).unit || whenLabel(hero) }}</div>
          <div v-if="hero.deadline" class="v4-clock-date">{{ deadlineLabel(hero) }}</div>
        </div>
      </div>

      <div v-if="afterHero.length" class="dv-card">
        <div class="dv-card-head">
          <h3>{{ t('sr.dashboard.attention.thenThese', { count: afterHero.length }) }}</h3>
          <span class="dv-small">{{ t('sr.dashboard.attention.thenTheseHint') }}</span>
        </div>
        <div v-for="(item, i) in afterHero" :key="item.id" class="v1-row" :class="item.severity">
          <div class="v1-rank">{{ i + 2 }}</div>
          <div class="v1-body">
            <div class="v1-title">{{ itemTitle(item) }}</div>
            <div class="v1-meta">
              <span class="ov-pill" :class="item.severity">{{ severityLabel(item) }}</span>
              <span class="ov-cat">{{ categoryText(item) }}</span>
              <code v-for="w in item.where" :key="w">{{ w }}</code>
            </div>
          </div>
          <div class="v1-side">
            <span class="ov-when" :class="item.severity">{{ whenLabel(item) }}</span>
            <div class="v1-actions">
              <router-link v-if="item.lizPrompt" :to="lizLocation(item)" class="btn btn-sm dv-btn-primary dv-liz">
                {{ t('sr.dashboard.fixLiz') }}
              </router-link>
              <router-link v-if="item.toRegistration" :to="registrationLocation" class="btn btn-sm dv-btn-primary">
                {{ t('sr.dashboard.register') }}
              </router-link>
              <router-link v-if="item.fromReport" :to="engineLocation(item)" class="btn btn-sm role-secondary">
                {{ t('sr.dashboard.viewFinding') }}
              </router-link>
            </div>
          </div>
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
          <div class="dv-more-actions">
            <router-link v-if="item.lizPrompt" :to="lizLocation(item)" class="btn btn-sm dv-btn-primary dv-liz">
              {{ t('sr.dashboard.fixLiz') }}
            </router-link>
            <router-link v-if="item.toRegistration" :to="registrationLocation" class="btn btn-sm dv-btn-primary">
              {{ t('sr.dashboard.register') }}
            </router-link>
            <router-link v-if="item.fromReport" :to="engineLocation(item)" class="btn btn-sm role-secondary">
              {{ t('sr.dashboard.viewFinding') }}
            </router-link>
          </div>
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

        <!-- What Prime adds (static; the details live on the Rancher site),
             on Community builds only, like the upsell banner -->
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

        <!-- Upcoming deadlines -->
        <div class="dv-card" data-testid="sr-overview-deadlines">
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
      </div>
    </div>

    <!-- ============ All Prime benefits popup ============
         The mockup's modal-prime-benefits: the upsell buttons open it in
         place of going out to the website. Community only in practice, since
         every button that leads here is gated the same way -->
    <div
      v-if="benefitsOpen"
      class="dv-modal"
      data-testid="sr-overview-prime-benefits"
      @click.self="benefitsOpen = false">
      <div class="dv-modal-card" role="dialog" aria-modal="true">
        <div class="dv-modal-head">
          <h3>
            <!-- icon-gem is not in the runtime icon font, so the diamond is
                 inline, like in the upsell banner -->
            <svg
              viewBox="0 0 24 24"
              width="20"
              height="20"
              fill="none"
              stroke="var(--ov-prime)"
              stroke-width="1.8"
              stroke-linejoin="round"
              aria-hidden="true">
              <path d="M6 3h12l4 6-10 13L2 9Z" />
              <path d="M11 3 8 9l4 13 4-13-3-6" />
              <path d="M2 9h20" />
            </svg>
            {{ t('sr.dashboard.benefits.title') }}
          </h3>
          <button type="button" class="btn role-primary btn-sm" @click="benefitsOpen = false">
            <i class="icon icon-close" />
          </button>
        </div>
        <div class="dv-modal-body">
          <template v-for="group in benefitGroups" :key="group.group">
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
                  v-html="benefitIcon(b)"></svg>
                <!-- eslint-enable vue/no-v-html -->
              </span>
              <div class="dv-ben-text">
                <div class="dv-ben-title">{{ t(`sr.dashboard.benefits.items.${b}.title`) }}</div>
                <div class="dv-ben-desc">{{ t(`sr.dashboard.benefits.items.${b}.desc`) }}</div>
              </div>
              <!-- The compliance rows build on the same open source code:
                   Prime attests them, it does not withhold them, so the
                   Not in Community badge would be the wrong word there -->
              <span v-if="group.group !== 'compliance'" class="dv-ben-badge ov-pill info">
                {{ t('sr.dashboard.benefits.notInCommunity') }}
              </span>
            </div>
          </template>
        </div>
        <div class="dv-modal-foot">
          <span class="dv-ben-note">{{ t('sr.dashboard.benefits.footnote') }}</span>
          <div class="dv-modal-actions">
            <button type="button" class="btn role-secondary" @click="benefitsOpen = false">
              {{ t('generic.close') }}
            </button>
            <router-link :to="lizLocation()" class="btn dv-btn-primary dv-liz" @click="benefitsOpen = false">
              {{ t('sr.dashboard.benefits.planLiz') }}
            </router-link>
          </div>
        </div>
      </div>
    </div>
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

  .dv-warn {
    margin-top: 6px;
    padding: 8px 11px;
    border-radius: 6px;
    font-size: 12.5px;
    line-height: 1.45;
    background: var(--ov-info-soft);

    strong {
      font-weight: 700;
      // The label stands a little apart from the remediation text it leads
      margin-right: 8px;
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

    &.critical {
      background: var(--ov-crit-soft);

      strong {
        color: var(--ov-crit-text);
      }
    }

    &.warning {
      background: var(--ov-warn-soft);

      strong {
        color: var(--ov-warn-text);
      }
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

  // ---- All Prime benefits popup ----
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

      // The shared pill is the soft fill; here the white label needs the
      // solid info blue under it to read
      .dv-ben-badge {
        white-space: nowrap;
        margin-top: 2px;
        color: var(--ov-info-text);
        background: var(--ov-info);
      }
    }

    .dv-ben-note {
      font-size: 12px;
      color: var(--muted);
    }
  }

  .dv-btn {
    font-size: 12px;
    padding: 5px 11px;
    white-space: nowrap;
    display: inline-flex;
    align-items: center;
    gap: 6px;
  }

  .dv-btn-primary {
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

  // C1's rows carry white text, which the soft red is too light for in the
  // light theme; use the solid critical red instead
  .c1-list .ov-pill.critical {
    background: var(--ov-crit);
  }

  // A little air between the Remediation label and the text beside it
  .c1-list .dv-warn strong {
    margin-right: 6px;
  }

  // C1's remediation block shares the row's background; only the label is
  // coloured, in the faint countdown red C2's rows use, so nothing competes
  // with the critical pill
  .c1-list .dv-warn.critical {
    background: transparent;
    color: inherit;

    strong {
      color: var(--ov-crit-faint);
    }
  }

  // ---- C1 / C4 rows ----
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

    // The Remediation label reads in the countdown's faint red here too,
    // over the soft tint the row keeps (C1)
    .dv-warn strong {
      color: var(--ov-crit-faint);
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

      // Flat against the card, the label in the countdown's faint red
      .dv-warn {
        flex: 1;
        background: var(--box-bg);

        strong {
          color: var(--ov-crit-faint);
        }
      }

      .v2-actions {
        display: flex;
        flex-direction: column;
        gap: 6px;
        margin-top: 6px;

        .btn {
          justify-content: center;
        }
      }
    }
  }

  // ---- C3 ---- The track over the shared v2-grid cards. The cards' own
  // styles are C2's; only the strip is new, and it uses the solid severity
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

  // ---- C4 ----
  .v4-hero {
    display: grid;
    grid-template-columns: minmax(0, 1fr) 190px;
    gap: 22px;
    padding: 20px 22px;
    border-radius: 10px;
    margin-bottom: 16px;
    background: linear-gradient(135deg, var(--ov-crit-soft), transparent 60%), var(--box-bg);
    border: 1px solid var(--ov-crit-soft);

    &.warning {
      background: linear-gradient(135deg, var(--ov-warn-soft), transparent 60%), var(--box-bg);
      border-color: var(--ov-warn-soft);
    }

    &.info {
      background: var(--box-bg);
      border-color: var(--ov-line);
    }

    .v4-eyebrow {
      font-size: 11px;
      font-weight: 700;
      text-transform: uppercase;
      letter-spacing: 0.08em;
      color: var(--ov-crit-text);
    }

    &.warning .v4-eyebrow {
      color: var(--ov-warn-text);
    }

    .v4-title {
      font-size: 22px;
      font-weight: 700;
      margin: 6px 0;
      line-height: 1.25;
    }

    .v4-meta {
      font-size: 13px;
      color: var(--muted);
      display: flex;
      flex-wrap: wrap;
      gap: 6px 14px;
      align-items: center;
    }

    .v4-warn {
      margin-top: 14px;
      padding: 12px 14px;
      border-radius: 8px;
      background: var(--ov-crit-soft);

      .v4-warn-label {
        font-size: 12px;
        font-weight: 700;
        text-transform: uppercase;
        letter-spacing: 0.05em;
        color: var(--ov-crit-text);
        margin-bottom: 3px;
      }

      .v4-warn-text {
        font-size: 14px;
        line-height: 1.5;
      }
    }

    &.warning .v4-warn {
      background: var(--ov-warn-soft);

      .v4-warn-label {
        color: var(--ov-warn-text);
      }
    }

    .c4-paths {
      display: grid;
      grid-template-columns: 1fr 1fr;
      gap: 12px;
      margin-top: 14px;

      .c4-path {
        border-radius: 8px;
        padding: 12px 14px;
        border: 1px solid var(--ov-line);

        &.prime {
          border-color: var(--ov-prime);
          background: var(--ov-prime-soft);
        }

        .c4-path-head {
          font-size: 13px;
          font-weight: 700;
        }

        &.prime .c4-path-head {
          color: var(--ov-prime-text);
        }

        ol {
          margin: 8px 0;
          padding-left: 18px;
          font-size: 12.5px;
          line-height: 1.7;
        }
      }
    }

    .v4-actions {
      display: flex;
      gap: 8px;
      flex-wrap: wrap;
      margin-top: 14px;

      .dv-btn,
      .btn {
        font-size: 13px;
      }
    }

    .v4-clock {
      display: flex;
      flex-direction: column;
      align-items: center;
      justify-content: center;
      text-align: center;
      border-radius: 10px;
      background: var(--ov-crit-soft);
      border: 1px solid var(--ov-crit-soft);
      padding: 16px;

      &.warning {
        background: var(--ov-warn-soft);
        border-color: var(--ov-warn-soft);
      }

      .v4-clock-num {
        font-size: 56px;
        font-weight: 700;
        line-height: 1;
        color: var(--ov-crit-text);

        &.word {
          font-size: 26px;
          text-transform: uppercase;
        }
      }

      .v4-clock-unit {
        font-size: 13px;
        font-weight: 700;
        text-transform: uppercase;
        letter-spacing: 0.06em;
        margin-top: 4px;
      }

      .v4-clock-date {
        font-size: 12px;
        color: var(--muted);
        margin-top: 8px;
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

    .c2-grid,
    .v4-hero {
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

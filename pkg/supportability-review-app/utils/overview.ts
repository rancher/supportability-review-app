// Builds the Overview dashboard's attention items from what the extension can
// read without sending anything out: the analyzer report of the latest
// Health & Compliance Engine run, the certificate expiry warnings the clusters
// raise, the Kubernetes lifecycle and support dates, the product registration
// and the state of the clusters and nodes.
//
// The items are the mockup's design model (its `dvItems`): severity, category,
// a ranking score, and the time left until the impact. The page turns them into
// the four designs (list, cards, tiles, hero).

import { daysUntilDate } from './cert-expiry';
import { kubernetesLifecycle } from './k8s-lifecycle';
import { kubernetesSupport } from './k8s-support';
import type { CertEventRecord } from './cert-expiry';
import type { Finding } from './health-findings';
import type { EomEol, Rancher2K8s } from './helper-data';
import type { ProductRegistration } from './product-registration';

export type OverviewSeverity = 'critical' | 'warning' | 'info';

export type OverviewCategory = 'security' | 'availability' | 'stability' | 'lifecycle' | 'compliance' | 'capacity';

// The order C3 groups its tiles in, and the mockup's dvCats
export const CATEGORY_ORDER: OverviewCategory[] = [
  'security',
  'availability',
  'stability',
  'compliance',
  'lifecycle',
  'capacity'
];

export type OverviewItem = {
  id: string;
  severity: OverviewSeverity;
  category: OverviewCategory;
  /** Severity dominates; urgency only breaks ties */
  score: number;
  /** Days until the impact: 0 = now, negative = overdue; ongoing items have none */
  urgency?: number;
  /** The report's own text for an analyzer finding; a l10n key for the rest */
  title?: string;
  titleKey?: string;
  params?: Record<string, any>;
  /** The clusters the item is about, as display names */
  where: string[];
  /** What happens if it is ignored (l10n key for the generated items) */
  detail?: string;
  detailKey?: string;
  detailParams?: Record<string, any>;
  /** ISO 8601 date for the Upcoming deadlines list */
  deadline?: string;
  /** A row of the analyzer report; the C2 CVE strip counts these */
  fromReport?: boolean;
  /** The analyzer control the check ran under; the C2 strip colours by it */
  control?: 'cluster' | 'rancher';
  /** The finding's own severity behind `severity`, for views that name the
   * engine's Error (High)/(Medium)/(Low) instead of the three display levels */
  findingSeverity?: Finding['severity'];
  /** The finding's own Category (the analyzer's vector) behind `category` */
  findingCategory?: string;
  /** The report's check number, the one the Engine rows show (e.g. 5.4.x);
   * the generated items have none */
  checkId?: string;
  /** The Engine run to link the finding back to */
  runId?: string;
  /** The question to prefill Liz with */
  lizPrompt?: string;
  /** Links to Global Settings -> Registration */
  toRegistration?: boolean;
};

export type OverviewInput = {
  /** buildFindings() of the latest completed run; empty when there is none */
  findings: Finding[];
  /** The run `findings` belong to, for the View finding links */
  runId?: string | null;
  /** cluster id -> display name */
  clusterNames: Record<string, string>;
  /** cluster id -> what its certificate monitor reported */
  certEvents: Record<string, CertEventRecord | undefined>;
  /** the management clusters, with their reported Kubernetes version */
  clusters: any[];
  rancherVersion?: string;
  matrix?: Rancher2K8s;
  eomEol?: EomEol;
  registration?: ProductRegistration | null;
  /** the management nodes, for the pressure conditions */
  nodes?: any[];
};

// A certificate inside the renewal window is critical soon; the mockup treats
// everything past a month as warnable
const CERT_CRITICAL_DAYS = 30;
// The KubernetesEol component's own thresholds, so the same version is
// flagged the same way on both pages
const EOL_CRITICAL_DAYS = 30;
const EOL_WARNING_DAYS = 90;
// What a warning without a date is worth in the urgency sort (C2)
const ONGOING_URGENCY = 30;

const SEVERITY_SCORE: Record<Finding['severity'], number> = {
  errorHigh: 100,
  errorMedium: 70,
  errorLow: 60,
  warning: 30,
  passed: 0
};

const SEVERITY_OF: Record<Finding['severity'], OverviewSeverity> = {
  errorHigh: 'critical',
  errorMedium: 'warning',
  errorLow: 'warning',
  warning: 'info',
  passed: 'info'
};

// Node conditions that are a problem when their status is True, as on the
// Manager & Cluster Summary page
const PRESSURE_CONDITIONS = ['MemoryPressure', 'DiskPressure', 'PIDPressure', 'NetworkUnavailable'];

function nodeConditions(node: any): any[] {
  return node.status?.internalNodeStatus?.conditions || node.status?.conditions || [];
}

/** Which of the pressure conditions the node currently reports as True */
export function nodePressures(node: any): string[] {
  return nodeConditions(node)
    .filter((c: any) => PRESSURE_CONDITIONS.includes(c.type) && c.status === 'True')
    .map((c: any) => c.type as string)
    .sort();
}

// The analyzer's `vector` for a CVE or hardening check is a Security label;
// everything else is told apart by what the check names. Unknown vectors fall
// to stability, the catch-all the mockup uses for runtime problems.
export function categoryOf(finding: Finding): OverviewCategory {
  const vector = (finding.category || '').toLowerCase();

  // What the Engine page shows as Category, matched first: this is how the CVE
  // findings of a Run Check Now are picked out for the C2 strip
  if (/security|cis/.test(vector)) {
    return 'security';
  }

  const text = `${vector} ${finding.title}`.toLowerCase();

  if (/compliance|audit|policy|admission|rbac|psp|pod security/.test(text)) {
    return 'compliance';
  }
  if (/cert|tls|webhook|quorum|etcd|network|dns|ingress|kube-apiserver|api server|load balancer/.test(text)) {
    return /etcd/.test(text) && !/quorum/.test(text) ? 'stability' : 'availability';
  }
  if (/memory|cpu|disk|pressure|storage|capacity|resource/.test(text)) {
    return 'capacity';
  }
  if (/version|upgrade|lifecycle|eol|eom|deprecated|end of/.test(text)) {
    return 'lifecycle';
  }

  return 'stability';
}

function findingsItems(input: OverviewInput): OverviewItem[] {
  return input.findings
    .filter((f) => f.severity !== 'passed')
    .map((f) => {
      const severity = SEVERITY_OF[f.severity];
      const where = f.clusters.map((c) => input.clusterNames[c.clusterId] || c.clusterId);

      return {
        id: `finding|${f.key}`,
        severity,
        findingSeverity: f.severity,
        findingCategory: f.category || undefined,
        checkId: f.checkId,
        category: categoryOf(f),
        score: SEVERITY_SCORE[f.severity],
        urgency: severity === 'critical' ? 0 : ONGOING_URGENCY,
        title: f.title,
        where,
        // The remediation is the report's own "what to do", which stands in
        // for the mockup's invented consequence text
        detail: f.remediation || undefined,
        fromReport: true,
        control: f.control,
        runId: input.runId || undefined,
        lizPrompt: `${f.title}${where.length ? ` (${where.join(', ')})` : ''}. How do I fix this?`
      };
    });
}

function certItems(input: OverviewInput): OverviewItem[] {
  const out: OverviewItem[] = [];

  for (const [clusterId, record] of Object.entries(input.certEvents || {})) {
    if (!record?.warned || !record.expiry) {
      continue;
    }

    const days = daysUntilDate(record.expiry);

    if (days === undefined) {
      continue;
    }

    const clusterName = input.clusterNames[clusterId] || clusterId;
    const filename = record.filename || 'certificate';
    const cert = `${filename} on ${record.node || clusterName}`;

    out.push({
      id: `cert|${clusterId}`,
      severity: days <= CERT_CRITICAL_DAYS ? 'critical' : 'warning',
      category: 'availability',
      score: 100 - Math.min(Math.max(days, 0), 90),
      urgency: days,
      titleKey: days < 0 ? 'sr.dashboard.items.certExpired' : 'sr.dashboard.items.certExpires',
      params: { cert, days: Math.abs(days) },
      where: [clusterName],
      detailKey: 'sr.dashboard.items.certExpiresDetail',
      deadline: record.expiry,
      lizPrompt: `How do I renew the expiring certificate ${filename} on ${clusterName}?`
    });
  }

  return out;
}

function lifecycleItems(input: OverviewInput): OverviewItem[] {
  const out: OverviewItem[] = [];
  const eomEol = input.eomEol || {};
  const matrix = input.matrix;

  for (const cluster of input.clusters || []) {
    const clusterName = cluster.nameDisplay || cluster.id;
    const version = cluster.kubernetesVersionRaw || cluster.kubernetesVersion || '';

    if (!version) {
      continue;
    }

    const lifecycle = kubernetesLifecycle(version, eomEol);

    if (lifecycle?.daysToEol !== undefined) {
      if (lifecycle.daysToEol < 0) {
        out.push({
          id: `eol|${cluster.id}`,
          severity: 'critical',
          category: 'lifecycle',
          score: 95,
          urgency: lifecycle.daysToEol,
          titleKey: 'sr.dashboard.items.k8sEol',
          params: { version, cluster: clusterName },
          where: [clusterName],
          detailKey: 'sr.dashboard.items.k8sEolDetail',
          deadline: lifecycle.eol,
          lizPrompt: `Plan an upgrade path for ${clusterName} from Kubernetes ${version} (End of Life) to a supported version.`
        });
      } else if (lifecycle.daysToEol <= EOL_WARNING_DAYS) {
        out.push({
          id: `eol|${cluster.id}`,
          severity: lifecycle.daysToEol <= EOL_CRITICAL_DAYS ? 'critical' : 'warning',
          category: 'lifecycle',
          // The nearer the date, the higher it ranks among the warnings
          score: 80 - Math.min(lifecycle.daysToEol, 80),
          urgency: lifecycle.daysToEol,
          titleKey: 'sr.dashboard.items.k8sEolSoon',
          params: { version, cluster: clusterName, days: lifecycle.daysToEol },
          where: [clusterName],
          detailKey: 'sr.dashboard.items.k8sEolSoonDetail',
          deadline: lifecycle.eol,
          lizPrompt: `Plan an upgrade of ${clusterName} off Kubernetes ${version} before it reaches End of Life.`
        });
      }
    }

    if (matrix) {
      const support = kubernetesSupport(cluster, input.rancherVersion, matrix);

      if (support.state === 'unsupported') {
        out.push({
          id: `support|${cluster.id}`,
          severity: 'warning',
          category: 'lifecycle',
          score: 65,
          urgency: ONGOING_URGENCY,
          titleKey: 'sr.dashboard.items.k8sUnsupported',
          params: { version: support.minor || version, range: `${support.range?.min} to ${support.range?.max}` },
          where: [clusterName],
          detailKey: 'sr.dashboard.items.k8sUnsupportedDetail',
          lizPrompt: `Cluster ${clusterName} runs Kubernetes ${support.minor || version}, which Rancher does not support. How do I get it back onto a supported version?`
        });
      }
    }
  }

  return out;
}

function registrationItems(input: OverviewInput): OverviewItem[] {
  const registration = input.registration;

  if (!registration || registration.state !== 'notRegistered') {
    return [];
  }

  return [
    {
      id: 'registration',
      severity: 'warning',
      category: 'lifecycle',
      score: 55,
      urgency: ONGOING_URGENCY,
      titleKey: 'sr.dashboard.items.notRegistered',
      where: [input.clusterNames.local || 'local'],
      detailKey: 'sr.dashboard.items.notRegisteredDetail',
      toRegistration: true
    }
  ];
}

function clusterItems(input: OverviewInput): OverviewItem[] {
  const out: OverviewItem[] = [];

  for (const cluster of input.clusters || []) {
    // isReady is false while the cluster is still provisioning as well; the
    // state says which of the two it is
    if (cluster.isReady === false) {
      const unavailable = /unavailable|error/i.test(cluster.stateDisplay || '');

      out.push({
        id: `cluster|${cluster.id}`,
        severity: unavailable ? 'critical' : 'warning',
        category: 'availability',
        score: unavailable ? 98 : 58,
        urgency: 0,
        titleKey: 'sr.dashboard.items.clusterNotReady',
        params: { cluster: cluster.nameDisplay || cluster.id, state: cluster.stateDisplay || '' },
        where: [cluster.nameDisplay || cluster.id],
        detailKey: 'sr.dashboard.items.clusterNotReadyDetail'
      });
    }
  }

  return out;
}

function nodeItems(input: OverviewInput): OverviewItem[] {
  // One item per cluster and condition, not per node: ten MemoryPressure
  // nodes are one problem the page can show
  const byKey = new Map<string, { clusterId: string; type: string; count: number }>();

  for (const node of input.nodes || []) {
    const clusterId = node.metadata?.namespace || node.id?.split('/')[0];

    for (const type of nodePressures(node)) {
      const key = `${clusterId}|${type}`;
      const existing = byKey.get(key);

      if (existing) {
        existing.count++;
      } else {
        byKey.set(key, { clusterId, type, count: 1 });
      }
    }
  }

  return [...byKey.entries()].map(([key, { clusterId, type, count }]) => {
    const clusterName = input.clusterNames[clusterId] || clusterId;

    return {
      id: `node|${key}`,
      severity: 'warning' as OverviewSeverity,
      category: type === 'NetworkUnavailable' ? ('availability' as OverviewCategory) : ('capacity' as OverviewCategory),
      score: type === 'NetworkUnavailable' ? 88 : 50,
      urgency: 0,
      titleKey: 'sr.dashboard.items.nodePressure',
      params: {
        count,
        condition: type,
        cluster: clusterName
      },
      where: [clusterName],
      detailKey: 'sr.dashboard.items.nodePressureDetail',
      lizPrompt: `Why are ${count} node(s) of ${clusterName} under ${type}, and how do I fix it?`
    };
  });
}

export function buildOverviewItems(input: OverviewInput): OverviewItem[] {
  return [
    ...findingsItems(input),
    ...certItems(input),
    ...lifecycleItems(input),
    ...clusterItems(input),
    ...nodeItems(input),
    ...registrationItems(input)
  ].sort((a, b) => b.score - a.score || (a.urgency ?? ONGOING_URGENCY) - (b.urgency ?? ONGOING_URGENCY));
}

/** The mockup's Top 5; ranked by score, the sort buildOverviewItems left them in */
export function topItems(items: OverviewItem[], count = 5): OverviewItem[] {
  return items.slice(0, count);
}

export function restItems(items: OverviewItem[], shown: OverviewItem[]): OverviewItem[] {
  const ids = new Set(shown.map((i) => i.id));

  return items.filter((i) => !ids.has(i.id));
}

/** C2 shows its cards by time to impact: overdue first, ongoing last */
export function sortByUrgency(items: OverviewItem[]): OverviewItem[] {
  return [...items].sort(
    (a, b) => (a.urgency ?? ONGOING_URGENCY) - (b.urgency ?? ONGOING_URGENCY) || b.score - a.score
  );
}

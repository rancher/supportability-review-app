// Turns the analyzer's report (the bundle store's `type=data`) into the findings
// listed by the Health & Compliance Engine: one row per check, with the clusters
// it failed or warned on.

// Failed checks are split by the check's priority; warnings and passes are not.
export type Severity = 'errorHigh' | 'errorMedium' | 'errorLow' | 'warning' | 'passed';

export type ClusterResult = {
  clusterId: string;
  state: string;
  nodes?: string[];
};

export type Finding = {
  key: string;
  checkId: string;
  title: string;
  group: string;
  category: string;
  priority: string;
  remediation: string;
  severity: Severity;
  /** The clusters the severity was found on */
  clusters: ClusterResult[];
};

export const SEVERITIES: Severity[] = ['errorHigh', 'errorMedium', 'errorLow', 'warning', 'passed'];

const SEVERITY_ORDER: Record<Severity, number> = { errorHigh: 0, errorMedium: 1, errorLow: 2, warning: 3, passed: 4 };
const PRIORITY_ORDER: Record<string, number> = { high: 0, medium: 1, low: 2 };

// "mixed" means some nodes failed, which the report counts as a failure as well.
// A failure without a known priority is shown as Error (Low).
// skip / na checks are not findings.
function severityOf(state: string, priority: string): Severity | null {
  switch (state) {
    case 'fail':
    case 'mixed':
      if (priority === 'high') {
        return 'errorHigh';
      }

      return priority === 'medium' ? 'errorMedium' : 'errorLow';
    case 'warn':
      return 'warning';
    case 'pass':
      return 'passed';
    default:
      return null;
  }
}

export function buildFindings(report: any): Finding[] {
  const byKey = new Map<string, Finding>();

  for (const cluster of report?.clusters || []) {
    for (const group of cluster.groups || []) {
      for (const check of group.checks || []) {
        const severity = severityOf(check.state, check.priority);

        if (!severity) {
          continue;
        }

        const key = `${group.group_id}|${check.check_id}|${check.text}`;
        const result: ClusterResult = {
          clusterId: cluster.cluster_id,
          state: check.state,
          nodes: Array.isArray(check.nodes) ? check.nodes : undefined
        };
        const existing = byKey.get(key);

        if (!existing) {
          byKey.set(key, {
            key,
            checkId: String(check.check_id ?? ''),
            title: check.text || String(check.check_id ?? ''),
            group: group.text || '',
            category: check.vector || '',
            priority: check.priority || '',
            remediation: check.remediation || '',
            severity,
            clusters: [result]
          });
        } else if (SEVERITY_ORDER[severity] < SEVERITY_ORDER[existing.severity]) {
          // A worse result on this cluster: only the clusters with the worst result are affected
          existing.severity = severity;
          existing.clusters = [result];
        } else if (severity === existing.severity) {
          existing.clusters.push(result);
        }
      }
    }
  }

  return [...byKey.values()].sort(
    (a, b) =>
      SEVERITY_ORDER[a.severity] - SEVERITY_ORDER[b.severity] ||
      (PRIORITY_ORDER[a.priority] ?? 3) - (PRIORITY_ORDER[b.priority] ?? 3) ||
      a.title.localeCompare(b.title)
  );
}

// Why a cluster was left out of the collection on purpose: not an error
const SKIPPED_BY_REQUEST = 'skipped by request';

// Clusters the analyzer could not report on: those whose report has an error, and those
// the collection could not collect (systems_summary.inactive_clusters, e.g. a collector
// that failed, or a sonobuoy timeout in `state`). Clusters not selected in the settings
// are also listed there, and are left out.
export function clusterErrors(report: any): { clusterId: string; error: string }[] {
  const out = new Map<string, string>();

  for (const c of report?.clusters || []) {
    if (c.error_status) {
      out.set(c.cluster_id, String(c.error_status));
    }
  }

  const inactive = report?.systems_summary?.inactive_clusters;

  for (const c of Array.isArray(inactive) ? inactive : []) {
    const error = c?.reason || c?.state;

    if (c?.id && error && c.reason !== SKIPPED_BY_REQUEST && !out.has(c.id)) {
      out.set(c.id, String(error));
    }
  }

  return [...out].map(([clusterId, error]) => ({ clusterId, error }));
}

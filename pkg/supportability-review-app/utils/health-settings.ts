// The Health & Compliance Engine settings, kept in a ConfigMap next to the operator so
// they are shared by every user and survive the browser (and so a schedule run by the
// operator can read them later).

const NAMESPACE = 'sr-operator-system';
const NAME = 'sr-health-engine-settings';
const CONFIGMAPS_URL = `/k8s/clusters/local/api/v1/namespaces/${NAMESPACE}/configmaps`;

export type HealthSettings = {
  /** The clusters to collect from; empty means every cluster */
  collectClusters: string[];
};

export const DEFAULT_HEALTH_SETTINGS: HealthSettings = { collectClusters: [] };

function isNotFound(err: any): boolean {
  return err?._status === 404 || err?.status === 404 || err?.response?.status === 404;
}

function parseClusters(value: unknown): string[] {
  try {
    const parsed = JSON.parse(String(value ?? '[]'));

    return Array.isArray(parsed) ? parsed.filter((c) => typeof c === 'string') : [];
  } catch {
    return [];
  }
}

async function readConfigMap(dispatch: any): Promise<any | null> {
  try {
    return await dispatch(
      'management/request',
      { url: `${CONFIGMAPS_URL}/${NAME}`, redirectUnauthorized: false },
      { root: true }
    );
  } catch (err) {
    if (isNotFound(err)) {
      return null;
    }
    throw err;
  }
}

// The defaults when nothing has been saved yet
export async function loadHealthSettings(dispatch: any): Promise<HealthSettings> {
  const cm = await readConfigMap(dispatch);

  if (!cm) {
    return { ...DEFAULT_HEALTH_SETTINGS };
  }

  return { collectClusters: parseClusters(cm.data?.collectClusters) };
}

// Writes only the keys of `settings` with a JSON merge patch, so the other keys of the
// ConfigMap (such as those written by kubectl or a later version) are kept, and two saves
// of different keys don't conflict.
export async function saveHealthSettings(dispatch: any, settings: HealthSettings): Promise<void> {
  const data = { collectClusters: JSON.stringify(settings.collectClusters) };
  const cm = await readConfigMap(dispatch);

  if (cm) {
    await dispatch(
      'management/request',
      {
        url: `${CONFIGMAPS_URL}/${NAME}`,
        method: 'patch',
        headers: { 'content-type': 'application/merge-patch+json' },
        data: { data }
      },
      { root: true }
    );
  } else {
    await dispatch(
      'management/request',
      {
        url: CONFIGMAPS_URL,
        method: 'post',
        data: { apiVersion: 'v1', kind: 'ConfigMap', metadata: { name: NAME, namespace: NAMESPACE }, data }
      },
      { root: true }
    );
  }
}

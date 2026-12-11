import { NORMAN } from '@shell/config/types';
import { SUPPORTABILITY_REVIEW_CRD_IDS } from '../config/types';
import { DEFAULT_SONOBUOY_NAMESPACE, type HealthSettings } from './health-settings';

// The operator's bundle store, reached through the local cluster's service proxy.
export const BUNDLE_STORE_URL =
  '/k8s/clusters/local/api/v1/namespaces/sr-operator-system/services/http:sr-bundle-app-frontend-service:80/proxy/';

// Set on the ReviewBundles created by the Health & Compliance Engine, so the page
// can tell its runs apart from the bundles created on the Review Bundles page.
export const HEALTH_CHECK_LABEL = 'sr.cattle.io/source';
export const HEALTH_CHECK_LABEL_VALUE = 'health-engine';

// It lives with the settings now, which can change it; exported here as well, as it did.
export { DEFAULT_SONOBUOY_NAMESPACE } from './health-settings';

// spec.collectionMode of a ReviewBundle that the operator collects through Fleet, without
// a Rancher token
export const COLLECTION_MODE_FLEET = 'fleet';

// How many Health & Compliance Engine runs are kept; older ones are deleted, which
// also makes the operator delete their data from the bundle store.
export const HEALTH_CHECK_KEEP = 5;

export function bundleDataUrl(name: string): string {
  return `${BUNDLE_STORE_URL}?key=${encodeURIComponent(name)}&type=data`;
}

// The collected bundle file itself, not the analyzer report: what a Prime customer
// attaches to a support case. Only runs the operator has finished collecting have one.
export function bundleFileUrl(name: string): string {
  return `${BUNDLE_STORE_URL}?key=${encodeURIComponent(name)}&type=file`;
}

// A token for the collector to reach Rancher, for the bundles created on the Review Bundles
// page: the operator rejects bundles without one unless they are collected through Fleet.
export async function createApiToken(store: any): Promise<string> {
  const maxTTLMsec = 4 * 60 * 60 * 1000; // 4 hours

  const token = await store.dispatch('rancher/create', {
    type: NORMAN.TOKEN,
    ttl: maxTTLMsec,
    description: 'Support Assistant'
  });

  const created = await token.save();

  return created.token;
}

async function getJson(url: string): Promise<any> {
  const response = await fetch(url, {
    headers: {
      'Content-Type': 'application/json',
      'Accept': 'application/json'
    }
  });

  if (!response.ok) {
    throw new Error(`HTTP error! Status: ${response.status}`);
  }

  return response.json();
}

// Non-Prime installations can only collect from the local cluster.
export async function isRancherPrime(): Promise<boolean> {
  return (await getJson('/rancherversion')).RancherPrime !== 'false';
}

// Starts a full collection and analysis of `collectClusters` (every cluster when empty;
// local only on non-Prime installations), with the advanced options of `settings` (the
// Engine defaults when a key is missing). The operator collects in the fleet mode: each
// cluster collects itself, so no Rancher token is created.
export async function createHealthCheckBundle(
  store: any,
  collectClusters: string[] = [],
  settings: Partial<HealthSettings> = {}
): Promise<any> {
  const prime = await isRancherPrime();

  const spec: Record<string, any> = {
    collectionMode: COLLECTION_MODE_FLEET,
    // Empty: the analyzer reports every collected cluster, not only local
    analyzeClusters: [],
    collectClusters: prime ? collectClusters : ['local'],
    sonobuoyNamespace: settings.sonobuoyNamespace || DEFAULT_SONOBUOY_NAMESPACE,
    httpProxy: settings.httpProxy || '',
    httpsProxy: settings.httpsProxy || '',
    noProxy: settings.noProxy || '',
    enablePrivileged: !!settings.enablePrivileged,
    enableDataObfuscation: !!settings.enableDataObfuscation
  };

  // Only written when set, so a run with the defaults has the same spec as before
  if (settings.tolerations?.length) {
    spec.tolerations = settings.tolerations;
  }

  const bundle = await store.dispatch('management/create', {
    type: SUPPORTABILITY_REVIEW_CRD_IDS.REVIEW_BUNDLE,
    metadata: {
      generateName: 'health-check-',
      labels: { [HEALTH_CHECK_LABEL]: HEALTH_CHECK_LABEL_VALUE }
    },
    spec
  });

  return bundle.save();
}

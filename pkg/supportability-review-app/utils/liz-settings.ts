// The Liz API settings of the Liz page, kept in a ConfigMap next to the operator. The
// chat backend reads them, and the Secret they name, at every request, so a change
// applies without a restart. The keys are shared with the operator.

import { readConfigMap, writeConfigMap } from './health-settings';

const NAME = 'sr-liz-settings';
const SECRETS_URL = '/k8s/clusters/local/api/v1/secrets';
// Only the names: the values of the Secrets never reach the browser
const METADATA_ONLY = 'application/json;as=PartialObjectMetadataList;g=meta.k8s.io;v=v1';
const PAGE_SIZE = 500;

export type LizSettings = {
  endpoint: string;
  /** The Secret of the local cluster that holds the API key */
  secretNamespace: string;
  secretName: string;
};

export async function loadLizSettings(dispatch: any): Promise<LizSettings> {
  const data = (await readConfigMap(dispatch, NAME))?.data || {};

  // Without an endpoint the Secret is of an earlier version, and holds a Google key
  if (!data.endpoint) {
    return { endpoint: '', secretNamespace: '', secretName: '' };
  }

  return {
    endpoint: data.endpoint,
    secretNamespace: data.secretNamespace || '',
    secretName: data.secretName || ''
  };
}

// The URL of an endpoint the chat backend accepts, or null
export function parseEndpoint(value: string): URL | null {
  try {
    const url = new URL(value.trim());
    const plain = !url.username && !url.password && !url.search && !url.hash;

    // URL also takes forms such as https:host, which the chat backend does not
    return plain && /^https?:\/\//i.test(value.trim()) ? url : null;
  } catch {
    return null;
  }
}

export async function saveLizSettings(dispatch: any, settings: LizSettings): Promise<void> {
  await writeConfigMap(dispatch, NAME, { ...settings });
}

// The Opaque Secrets of the local cluster as "namespace/name". The other types, such as
// certificates, tokens and Helm releases, are not where an API key is kept.
export async function listSecrets(): Promise<string[]> {
  const out: string[] = [];
  let next = '';

  do {
    const query = new URLSearchParams({ fieldSelector: 'type=Opaque', limit: String(PAGE_SIZE) });

    if (next) {
      query.set('continue', next);
    }
    const response = await fetch(`${SECRETS_URL}?${query}`, {
      headers: { Accept: METADATA_ONLY },
      credentials: 'same-origin'
    });

    if (!response.ok) {
      throw new Error(`HTTP error! Status: ${response.status}`);
    }
    const list = await response.json();

    for (const item of list.items || []) {
      out.push(`${item.metadata.namespace}/${item.metadata.name}`);
    }
    next = list.metadata?.continue || '';
  } while (next);

  return out.sort();
}

// The read side of the chat backend API (§5.1 and §5.5 of the chat backend API
// design). The write side — POST /ask and the answer streams — is not implemented
// in the backend yet, so v1 of the chat UI only reads: the healthz banner state
// and the digest of the run an answer would be grounded in.

import { CHAT_BACKEND_URL, getJson } from './review-bundle';

// healthz always answers 200; the UI decides from the body (§5.1). `models` is
// the model list of the endpoint in use, null while that endpoint is
// unreachable, which the settings combo draws as plain text (§6.8).
export type ChatHealth = {
  ok: boolean;
  store: string;
  ollama: string;
  endpoint: string;
  model: string;
  models: string[] | null;
  version: string;
};

export async function fetchChatHealth(): Promise<ChatHealth> {
  return getJson(`${CHAT_BACKEND_URL}healthz`);
}

export type ChatDigestCluster = {
  id: string;
  k8sVersion: string;
  nodeCount: number;
};

// One detected error, citable as its id (E1..En) in answers (§4). The fixed
// detector of the current backend never emits one; the shape is what the
// evidence view is written against.
export type ChatDigestError = {
  id: string;
  cluster: string;
  component: string;
  namespace?: string;
  node?: string;
  severity: string;
  pattern: string;
  count: number;
  firstSeen: string;
  lastSeen: string;
  sample: string[];
  refs: string[];
};

export type ChatDigest = {
  runId: string;
  clusters: ChatDigestCluster[];
  failedChecks: unknown[];
  errors: ChatDigestError[];
  detectorVersion: string;
};

// The digest answer, split by what the UI can say about it (§5.5): not_found is
// a run the store has no bundle of (including one still collecting; the digest
// of a completed run is generated lazily on this read, §6.7), not_ready is the
// store not being able to answer, error anything else (a proxy failure, a 400
// from a name the store rejects).
export type ChatDigestAnswer =
  | { state: 'ok'; digest: ChatDigest }
  | { state: 'not_found' }
  | { state: 'not_ready' }
  | { state: 'error'; error: string };

export async function fetchChatDigest(run: string): Promise<ChatDigestAnswer> {
  let response: Response;

  try {
    response = await fetch(`${CHAT_BACKEND_URL}digests/${encodeURIComponent(run)}`, {
      headers: { Accept: 'application/json' }
    });
  } catch (err: any) {
    return { state: 'error', error: err?.message || String(err) };
  }

  if (response.status === 404) {
    return { state: 'not_found' };
  }
  if (response.status === 409) {
    return { state: 'not_ready' };
  }
  if (!response.ok) {
    return { state: 'error', error: `HTTP ${response.status}` };
  }

  try {
    return { state: 'ok', digest: await response.json() };
  } catch (err: any) {
    return { state: 'error', error: err?.message || String(err) };
  }
}

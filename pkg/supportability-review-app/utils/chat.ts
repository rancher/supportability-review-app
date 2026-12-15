// The chat backend API (§5 of the chat backend API design): the read side is the
// healthz banner state and the digest an answer is grounded in; the write side is
// POST /ask and the answer streams. Requests stay under the 64 KiB body cap and
// the 4 KiB question cap of §4, which is the UI's guard too (§5.2).

import { CHAT_BACKEND_URL, getJson } from './review-bundle';

// The §5.2 history caps. The backend trims what exceeds them and reports the cut
// in meta.truncated; mirroring them here keeps the conversation this UI shows
// equal to the prompt the model sees.
export const HISTORY_MAX_TURNS = 8;
export const HISTORY_MAX_BYTES = 16 * 1024;

export type ChatHistoryTurn = { role: 'user' | 'assistant'; content: string };

// A conversation message as the Liz page keeps it. While an answer streams, the
// assistant message carries its state: the last stage (§5.3), the meta once it
// has arrived, and an error code or null.
export type ChatMessage = {
  role: 'user' | 'assistant';
  content: string;
  // The run a question was asked against (§5.2); it is what lets the page keep
  // showing a run as deleted instead of silently moving to its successor
  run?: string;
  streaming?: boolean;
  stage?: string | null;
  meta?: ChatAnswerMeta | null;
  error?: string | null;
};

// The conversation, and the answer streams writing into it, at module scope.
// The Liz page is a route: navigating to the Engine page and back unmounts
// the component, and a data() conversation died with it. This is still only
// the browser's own copy (§5.2: the backend stays stateless about
// conversations) — it survives page changes inside the SPA and goes away
// with a reload or logout, which is the privacy line: nothing is written to
// storage, nothing leaves the browser except the history of the ask request.
export const conversation: ChatMessage[] = [];

// Deliberately outside reactive data as it was before (§5.3: proxies around
// an EventSource break its internals). A stream outlives the page that
// started it, and its handlers write into the shared conversation, so the
// page that comes back sees the answer still streaming.
export const answerSources: EventSource[] = [];

export type ChatAnswerMeta = {
  cited: string[];
  errorsUsed: number;
  errorsOmitted: number;
  truncated: boolean;
  run: string;
  clusters: string[];
};

export type ChatAnswerStage = { stage: string };
export type ChatAnswerDelta = { text: string };
export type ChatAnswerDone = { finishReason: string };
export type ChatAnswerError = { code: string; message: string };

// askFailure carries the §5.2 synchronous validation status (400 / 413 / 422) so
// the page can tell a rejected question from a lost stream. Everything the
// backend decides after accepting the question — an uncollected run, a digest
// problem, the endpoint being down — arrives as a stream error event instead.
export type AskFailure = Error & { status?: number };

export async function postAsk(
  question: string,
  run: string,
  history: ChatHistoryTurn[] = [],
  clusters?: string[]
): Promise<string> {
  const payload: Record<string, unknown> = { question, run };

  if (clusters?.length) {
    payload.clusters = clusters;
  }
  if (history.length) {
    payload.history = history;
  }

  const response = await fetch(`${CHAT_BACKEND_URL}ask`, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json', Accept: 'application/json' },
    body: JSON.stringify(payload)
  });

  if (!response.ok) {
    let message = `HTTP ${response.status}`;

    try {
      const body = await response.json();

      if (body?.error) {
        message = body.error;
      }
    } catch {
      // Not the JSON the §5.2 errors are, so the status is all there is.
    }
    const err: AskFailure = new Error(message);

    err.status = response.status;
    throw err;
  }

  const body = await response.json();

  return body.answerId;
}

// The stream of an accepted answer (§5.3). EventSource reconnects by itself, and
// the backend replays from the start on a reconnect, so a viewer of the stream
// must reset what it accumulated when the connection opens again.
export function openAnswerStream(answerId: string): EventSource {
  return new EventSource(`${CHAT_BACKEND_URL}answers/${encodeURIComponent(answerId)}/stream`);
}

// buildChatHistory reads the client conversation back into the §5.2 caps: the
// newest turns first in time, dropping the oldest that no longer fit. Messages
// still streaming are not part of the history — their content is not final, and
// the next completed answer carries it.
export function buildChatHistory(messages: ChatMessage[]): ChatHistoryTurn[] {
  const history: ChatHistoryTurn[] = [];
  let totalBytes = 0;

  for (let i = messages.length - 1; i >= 0 && history.length < HISTORY_MAX_TURNS; i--) {
    const m = messages[i];

    if (m.role !== 'user' && m.role !== 'assistant') {
      continue;
    }
    const bytes = new TextEncoder().encode(m.content).length;

    if (totalBytes + bytes > HISTORY_MAX_BYTES) {
      break;
    }
    totalBytes += bytes;
    history.unshift({ role: m.role, content: m.content });
  }

  return history;
}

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

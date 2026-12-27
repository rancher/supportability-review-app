// Attaches files to a support case through the relay of the chat backend. A file goes in parts,
// one after the other, because Rancher limits the size of a request.

import { CHAT_BACKEND_URL, relayErrorMessage } from './review-bundle';

// The limit of the Liz API for one file.
export const MAX_ATTACHMENT_BYTES = 2 * 1024 * 1024 * 1024;

// Below the 1 MiB that Rancher allows by default (its setting public-api-body-limit). The parts
// are halved when they are still too large.
const PART_BYTES = 768 * 1024;
const MIN_PART_BYTES = 16 * 1024;

// Above the 30 seconds the relay waits for the Liz API, so that its reason arrives.
const REQUEST_TIMEOUT_MS = 40 * 1000;

// The waits before a request that may succeed later is sent again.
const RETRY_DELAYS_MS = [1000, 3000, 10000, 20000];

class RequestError extends Error {
  status: number;

  constructor(message: string, status: number) {
    super(message);
    this.name = 'RequestError';
    this.status = status;
  }
}

export interface AttachOptions {
  signal?: AbortSignal;
  // Called with the number of bytes that have arrived
  // eslint-disable-next-line no-unused-vars
  onProgress?: (sent: number) => void;
}

async function post(
  path: string,
  body?: BodyInit,
  headers: Record<string, string> = {},
  signal?: AbortSignal
): Promise<any> {
  const controller = new AbortController();
  const abort = () => controller.abort();
  const timer = setTimeout(abort, REQUEST_TIMEOUT_MS);

  signal?.throwIfAborted();
  signal?.addEventListener('abort', abort);
  try {
    const response = await fetch(`${CHAT_BACKEND_URL}cases/${path}`, {
      method: 'POST',
      headers: { Accept: 'application/json', ...headers },
      credentials: 'same-origin',
      body,
      signal: controller.signal
    });

    if (!response.ok) {
      throw new RequestError((await relayErrorMessage(response)) || `HTTP ${response.status}`, response.status);
    }

    return await response.json();
  } catch (err) {
    signal?.throwIfAborted();
    if (controller.signal.aborted) {
      throw new RequestError('no answer in time', 0);
    }
    throw err;
  } finally {
    clearTimeout(timer);
    signal?.removeEventListener('abort', abort);
  }
}

function wait(ms: number, signal?: AbortSignal): Promise<void> {
  return new Promise((resolve, reject) => {
    const abort = () => {
      clearTimeout(timer);
      reject(signal?.reason);
    };
    const timer = setTimeout(() => {
      signal?.removeEventListener('abort', abort);
      resolve();
    }, ms);

    signal?.addEventListener('abort', abort, { once: true });
  });
}

// Sends a request again when the connection or something in between failed. Only for requests
// that do no harm when they arrive twice.
async function postAgain(...args: Parameters<typeof post>): Promise<any> {
  const signal = args[3];

  for (let attempt = 0; ; attempt++) {
    try {
      return await post(...args);
    } catch (err) {
      signal?.throwIfAborted();
      const status = err instanceof RequestError ? err.status : 0;
      const temporary = status === 0 || status === 429 || (status >= 500 && status !== 507);

      if (!temporary || attempt >= RETRY_DELAYS_MS.length) {
        throw err;
      }
    }
    await wait(RETRY_DELAYS_MS[attempt], signal);
  }
}

async function sha256(data: ArrayBuffer): Promise<string> {
  const digest = new Uint8Array(await crypto.subtle.digest('SHA-256', data));

  return Array.from(digest, (byte) => byte.toString(16).padStart(2, '0')).join('');
}

async function sendParts(path: string, file: File, { signal, onProgress }: AttachOptions): Promise<void> {
  let partBytes = PART_BYTES;
  let offset = 0;

  while (offset < file.size) {
    const part = await file.slice(offset, offset + partBytes).arrayBuffer();
    const headers = {
      'Content-Type': 'application/octet-stream',
      'X-SR-Part-SHA256': await sha256(part)
    };

    try {
      await postAgain(`${path}/parts?offset=${offset}`, part, headers, signal);
    } catch (err) {
      if (err instanceof RequestError && err.status === 413 && partBytes / 2 >= MIN_PART_BYTES) {
        partBytes /= 2;
        continue;
      }
      throw err;
    }
    offset += part.byteLength;
    onProgress?.(offset);
  }
}

// Whether this browser can attach files: hashing the parts needs a page opened over HTTPS.
export function canAttach(): boolean {
  return !!globalThis.crypto?.subtle;
}

// attachFile sends one file to a case. When it fails or is cancelled, what has arrived is removed.
export async function attachFile(caseNumber: string, file: File, options: AttachOptions = {}): Promise<void> {
  if (!canAttach()) {
    throw new Error('the browser only allows this when Rancher is opened over HTTPS');
  }
  const { signal } = options;
  const json = { 'Content-Type': 'application/json' };
  const base = `${encodeURIComponent(caseNumber)}/attachments`;
  const started = await post(base, JSON.stringify({ name: file.name, size: file.size }), json, signal);

  if (typeof started?.attachment_id !== 'string') {
    throw new Error('the reply has no attachment ID');
  }
  const path = `${base}/${encodeURIComponent(started.attachment_id)}`;

  try {
    await sendParts(path, file, options);
    await postAgain(`${path}/complete`, undefined, {}, signal);
  } catch (err) {
    // Without the signal, which may be aborted. The server removes unfinished files later anyway.
    post(`${path}/cancel`).catch((e) => console.warn('[SR] could not remove the unfinished attachment:', e));
    throw err;
  }
}

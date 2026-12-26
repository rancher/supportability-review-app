// Creates support cases through the relay of the chat backend, which passes them on to the
// Liz API. That API only stores them for now, until it can create cases in Salesforce.

import { CHAT_BACKEND_URL, relayErrorMessage } from './review-bundle';

// The limit of the Liz API, in characters.
export const MAX_CASE_DESCRIPTION = 32000;

// Above the 30 seconds the relay waits for the Liz API, so that its reason arrives.
const CASE_TIMEOUT_MS = 40 * 1000;

// The length as the Liz API counts it: an emoji is one character, not two.
export function descriptionLength(description: string): number {
  return Array.from(description).length;
}

// createSupportCase returns the number of the new case.
export async function createSupportCase(description: string): Promise<number> {
  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(), CASE_TIMEOUT_MS);

  try {
    const response = await fetch(`${CHAT_BACKEND_URL}cases`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json', Accept: 'application/json' },
      credentials: 'same-origin',
      body: JSON.stringify({ description }),
      signal: controller.signal
    });

    if (!response.ok) {
      throw new Error((await relayErrorMessage(response)) || `HTTP ${response.status}`);
    }
    const number = (await response.json())?.case_number;

    if (typeof number !== 'number') {
      throw new Error('the reply has no case number');
    }

    return number;
  } catch (err) {
    if (controller.signal.aborted) {
      throw new Error('no answer in time; the case may have been created', { cause: err });
    }
    throw err;
  } finally {
    clearTimeout(timer);
  }
}

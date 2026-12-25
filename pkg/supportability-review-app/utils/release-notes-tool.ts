// The LLM-facing rancher_release_notes tool: the Rancher release notes the Liz
// API collects, read through the relay of the chat backend. The browser and the
// clusters need no access to GitHub or the documentation site for it.

import { CHAT_BACKEND_URL, relayErrorMessage } from './review-bundle';

export const RELEASE_NOTES_TOOL_NAME = 'rancher_release_notes';

export const RELEASE_NOTES_TOOL = {
  type: 'function',
  function: {
    name: RELEASE_NOTES_TOOL_NAME,
    description:
      'Read the official release notes of one Rancher version: behavior changes, known issues, ' +
      'install and upgrade notes, upgrade requirements and the supported Kubernetes versions. ' +
      'Without version it lists the versions that have release notes, newest first. ' +
      'It covers Rancher itself only, not RKE2, K3s or other products.',
    parameters: {
      type: 'object',
      properties: {
        version: {
          type: 'string',
          description: 'Full Rancher version with the patch number, for example v2.15.0; omit to list the versions.'
        },
        longStandingIssues: {
          type: 'boolean',
          description:
            'Include the long-standing known issues, which are nearly the same in every version; default false. ' +
            'Set it for the target version of an upgrade only.'
        }
      }
    }
  }
};

async function getReleaseNotes(path: string, signal?: AbortSignal): Promise<any> {
  const response = await fetch(`${CHAT_BACKEND_URL}release-notes${path}`, {
    headers: { Accept: 'application/json' },
    credentials: 'same-origin',
    signal
  });

  if (!response.ok) {
    // An operator without this relay answers 404 as well, but gives no reason
    throw new Error(
      (await relayErrorMessage(response)) || `the release notes are not available (HTTP ${response.status})`
    );
  }

  return response.json();
}

// Runs one rancher_release_notes call and returns its text. Failures are returned
// as `error: ...` strings, as the kubectl tools do.
export async function executeReleaseNotesToolCall(rawArguments: string, signal?: AbortSignal): Promise<string> {
  let args: any;

  try {
    // Without arguments some models send an empty string
    args = JSON.parse(rawArguments || '{}') || {};
  } catch (err: any) {
    return `error: invalid ${RELEASE_NOTES_TOOL_NAME} arguments: ${err?.message || String(err)}`;
  }

  const version = typeof args.version === 'string' ? args.version.trim() : '';

  if (version && !/^v?\d+\.\d+\.\d+$/.test(version)) {
    return 'error: version must be a full release version such as v2.15.0';
  }

  try {
    if (!version) {
      const { data } = await getReleaseNotes('', signal);

      return data.length
        ? data.map((note: any) => `${note.version} published ${note.published_at.slice(0, 10)}`).join('\n')
        : 'error: no release notes have been collected yet';
    }
    const query = args.longStandingIssues === true ? '' : '?long_standing=false';
    const note = await getReleaseNotes(`/${version}${query}`, signal);

    return `Release notes of Rancher ${note.version}, published ${note.published_at.slice(0, 10)}\nSource: ${note.url}\n\n${note.content}`;
  } catch (err: any) {
    return `error: ${err?.message || String(err)}`;
  }
}

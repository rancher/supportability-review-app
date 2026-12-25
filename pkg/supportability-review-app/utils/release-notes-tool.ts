// The LLM-facing rancher_release_notes and kubernetes_upgrade_notes tools: the
// Rancher release notes and the Kubernetes upgrade notes the Liz API collects,
// read through the relay of the chat backend. The browser and the clusters need
// no access to GitHub or the documentation sites for them.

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

export const KUBERNETES_NOTES_TOOL_NAME = 'kubernetes_upgrade_notes';

export const KUBERNETES_NOTES_TOOL = {
  type: 'function',
  function: {
    name: KUBERNETES_NOTES_TOOL_NAME,
    description:
      'Read what to know before upgrading to one Kubernetes minor version: the urgent upgrade notes and the ' +
      'deprecations of the official changelog, patch releases included, and the deprecations and removals of the ' +
      'release announcement. Without version it lists the versions that have notes, newest first. ' +
      'It covers upstream Kubernetes, which RKE2 and K3s are built on, but not the changes of RKE2 and K3s themselves.',
    parameters: {
      type: 'object',
      properties: {
        version: {
          type: 'string',
          description:
            'Kubernetes minor version without the patch number, for example v1.36; omit to list the versions.'
        }
      }
    }
  }
};

async function getNotes(path: string, signal?: AbortSignal): Promise<any> {
  const response = await fetch(`${CHAT_BACKEND_URL}${path}`, {
    headers: { Accept: 'application/json' },
    credentials: 'same-origin',
    signal
  });

  if (!response.ok) {
    // An operator without this relay answers 404 as well, but gives no reason
    throw new Error((await relayErrorMessage(response)) || `the notes are not available (HTTP ${response.status})`);
  }

  return response.json();
}

async function readReleaseNotes(version: string, args: any, signal?: AbortSignal): Promise<string> {
  if (version && !/^v?\d+\.\d+\.\d+$/.test(version)) {
    return 'error: version must be a full release version such as v2.15.0';
  }
  if (!version) {
    const { data } = await getNotes('release-notes', signal);

    return data.length
      ? data.map((note: any) => `${note.version} published ${note.published_at.slice(0, 10)}`).join('\n')
      : 'error: no release notes have been collected yet';
  }
  const query = args.longStandingIssues === true ? '' : '?long_standing=false';
  const note = await getNotes(`release-notes/${version}${query}`, signal);

  return `Release notes of Rancher ${note.version}, published ${note.published_at.slice(0, 10)}\nSource: ${note.url}\n\n${note.content}`;
}

async function readKubernetesNotes(version: string, signal?: AbortSignal): Promise<string> {
  if (!version) {
    const { data } = await getNotes('upgrade-notes/kubernetes', signal);

    return data.length
      ? data.map((note: any) => note.version).join('\n')
      : 'error: no Kubernetes upgrade notes have been collected yet';
  }
  // The digest has versions such as v1.35.4+rke2r1, and the notes are per minor version
  const minor = /^v?(\d+\.\d+)(?:\.\d+(?:[-+].*)?)?$/.exec(version)?.[1];

  if (!minor) {
    return 'error: version must be a Kubernetes minor version such as v1.36';
  }
  const note = await getNotes(`upgrade-notes/kubernetes/v${minor}`, signal);

  return `Upgrade notes of Kubernetes ${note.version}\nSources: ${note.urls.join(' ')}\n\n${note.content}`;
}

export function isNotesTool(name: string): boolean {
  return name === RELEASE_NOTES_TOOL_NAME || name === KUBERNETES_NOTES_TOOL_NAME;
}

// Runs one rancher_release_notes or kubernetes_upgrade_notes call and returns its
// text. Failures are returned as `error: ...` strings, as the kubectl tools do.
export async function executeNotesToolCall(
  call: { name: string; arguments: string },
  signal?: AbortSignal
): Promise<string> {
  let args: any;

  try {
    // Without arguments some models send an empty string
    args = JSON.parse(call.arguments || '{}') || {};
  } catch (err: any) {
    return `error: invalid ${call.name} arguments: ${err?.message || String(err)}`;
  }

  const version = typeof args.version === 'string' ? args.version.trim() : '';

  try {
    return call.name === KUBERNETES_NOTES_TOOL_NAME
      ? await readKubernetesNotes(version, signal)
      : await readReleaseNotes(version, args, signal);
  } catch (err: any) {
    return `error: ${err?.message || String(err)}`;
  }
}

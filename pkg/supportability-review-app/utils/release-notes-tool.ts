// The LLM-facing rancher_release_notes, kubernetes_upgrade_notes, longhorn_upgrade_notes and
// harvester_upgrade_notes tools: the Rancher release notes and the Kubernetes, RKE2, K3s,
// Longhorn and Harvester upgrade notes the Liz API collects,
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
      'Without version it lists the versions that have release notes, newest first, and marks the newest patch release of ' +
      'each minor version, which an upgrade to another minor version must start from and go to. ' +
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

const KUBERNETES_NOTES_PRODUCTS: Record<string, string> = { kubernetes: 'Kubernetes', rke2: 'RKE2', k3s: 'K3s' };

export const KUBERNETES_NOTES_TOOL = {
  type: 'function',
  function: {
    name: KUBERNETES_NOTES_TOOL_NAME,
    description:
      'Read the upgrade notes of one Kubernetes minor version, from one product. ' +
      'kubernetes: the urgent upgrade notes and the deprecations of the official changelog, patch releases included, and ' +
      'the deprecations and removals of the release announcement; they apply to RKE2 and K3s too. ' +
      'rke2 and k3s: the notes and warnings in the release notes of the distribution, with the releases that have them, ' +
      'the changes of the first release of the minor version, and the etcd version in each release; ' +
      'the changes of the patch releases are not included. ' +
      'Without version it lists the minor versions that have notes, newest first, each with its newest release of that product, ' +
      'which an upgrade should start from and go to.',
    parameters: {
      type: 'object',
      properties: {
        product: {
          type: 'string',
          enum: Object.keys(KUBERNETES_NOTES_PRODUCTS),
          description: 'Whose notes to read; default kubernetes.'
        },
        version: {
          type: 'string',
          description:
            'Kubernetes minor version without the patch number, for example v1.36; omit to list the versions.'
        }
      }
    }
  }
};

export const LONGHORN_NOTES_TOOL_NAME = 'longhorn_upgrade_notes';

export const LONGHORN_NOTES_TOOL = {
  type: 'function',
  function: {
    name: LONGHORN_NOTES_TOOL_NAME,
    description:
      'Read the official Important Notes of one Longhorn version: breaking changes, the required Kubernetes version, ' +
      'checks before the upgrade, known limitations, and the important changes and fixes, mostly with those of the ' +
      'earlier patch releases of the same minor version; also the prerequisites of the V2 Data Engine live upgrade, where there are any. ' +
      'Without version it lists the versions that have notes, newest first.',
    parameters: {
      type: 'object',
      properties: {
        version: {
          type: 'string',
          description: 'Full Longhorn version with the patch number, for example v1.13.1; omit to list the versions.'
        }
      }
    }
  }
};

export const HARVESTER_NOTES_TOOL_NAME = 'harvester_upgrade_notes';

export const HARVESTER_NOTES_TOOL = {
  type: 'function',
  function: {
    name: HARVESTER_NOTES_TOOL_NAME,
    description:
      'Read what to know before an upgrade to one Harvester (SUSE Virtualization) version: the documentation of the ' +
      'upgrade paths that end at it with their known issues, the supported paths, the requirements and what happens to ' +
      'the virtual machines, and from the release notes the warnings, deprecations, known issues and the versions of the ' +
      'bundled components. Without version it lists the versions that have notes, newest first.',
    parameters: {
      type: 'object',
      properties: {
        version: {
          type: 'string',
          description:
            'Full Harvester version to upgrade to, with the patch number, for example v1.9.1; omit to list the versions.'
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

// Marks the newest patch release of each minor version: the upgrade path goes through them,
// and a model can pick a wrong one from a long list
function listReleases(notes: any[]): string {
  const newest: Record<string, number> = {};

  for (const { version } of notes) {
    const [minor, patch] = splitPatch(version);

    newest[minor] = Math.max(newest[minor] ?? 0, patch);
  }

  return notes
    .map(({ version, published_at: publishedAt }) => {
      const [minor, patch] = splitPatch(version);
      const mark = patch === newest[minor] ? ` (newest patch release of ${minor})` : '';

      return `${version} published ${publishedAt.slice(0, 10)}${mark}`;
    })
    .join('\n');
}

// v2.14.9 -> ['v2.14', 9]
function splitPatch(version: string): [string, number] {
  const dot = version.lastIndexOf('.');

  return [version.slice(0, dot), Number(version.slice(dot + 1))];
}

async function readReleaseNotes(version: string, args: any, signal?: AbortSignal): Promise<string> {
  if (version && !/^v?\d+\.\d+\.\d+$/.test(version)) {
    return 'error: version must be a full release version such as v2.15.0';
  }
  if (!version) {
    const { data } = await getNotes('release-notes', signal);

    return data.length ? listReleases(data) : 'error: no release notes have been collected yet';
  }
  const query = args.longStandingIssues === true ? '' : '?long_standing=false';
  const note = await getNotes(`release-notes/${version}${query}`, signal);

  return `Release notes of Rancher ${note.version}, published ${note.published_at.slice(0, 10)}\nSource: ${note.url}\n\n${note.content}`;
}

// An older Liz API does not send the newest release
function listMinorVersion({ version, latest }: { version: string; latest?: string }): string {
  return latest ? `${version} (newest release: ${latest})` : version;
}

async function readKubernetesNotes(version: string, args: any, signal?: AbortSignal): Promise<string> {
  const product = String(args.product || 'kubernetes').toLowerCase();

  if (!Object.hasOwn(KUBERNETES_NOTES_PRODUCTS, product)) {
    return `error: product must be one of ${Object.keys(KUBERNETES_NOTES_PRODUCTS).join(', ')}`;
  }
  const name = KUBERNETES_NOTES_PRODUCTS[product];

  if (!version) {
    const { data } = await getNotes(`upgrade-notes/${product}`, signal);

    return data.length
      ? data.map(listMinorVersion).join('\n')
      : `error: no upgrade notes of ${name} have been collected yet`;
  }
  // The digest has versions such as v1.35.4+rke2r1, and the notes are per minor version
  const minor = /^v?(\d+\.\d+)(?:\.\d+(?:[-+].*)?)?$/.exec(version)?.[1];

  if (!minor) {
    return 'error: version must be a Kubernetes minor version such as v1.36';
  }
  const note = await getNotes(`upgrade-notes/${product}/v${minor}`, signal);

  return `Upgrade notes of ${name} ${note.version}\nSources: ${note.urls.join(' ')}\n\n${note.content}`;
}

// Longhorn and Harvester have notes per patch release
function patchNotesReader(product: string, name: string, example: string): typeof readReleaseNotes {
  return async (version, _args, signal) => {
    if (!version) {
      const { data } = await getNotes(`upgrade-notes/${product}`, signal);

      return data.length
        ? data.map((note: any) => note.version).join('\n')
        : `error: no upgrade notes of ${name} have been collected yet`;
    }
    if (!/^v?\d+\.\d+\.\d+$/.test(version)) {
      return `error: version must be a full ${name} version such as ${example}`;
    }
    const note = await getNotes(`upgrade-notes/${product}/${version}`, signal);

    return `Upgrade notes of ${name} ${note.version}\nSources: ${note.urls.join(' ')}\n\n${note.content}`;
  };
}

const NOTES_READERS: Record<string, typeof readReleaseNotes> = {
  [RELEASE_NOTES_TOOL_NAME]: readReleaseNotes,
  [KUBERNETES_NOTES_TOOL_NAME]: readKubernetesNotes,
  [LONGHORN_NOTES_TOOL_NAME]: patchNotesReader('longhorn', 'Longhorn', 'v1.13.1'),
  [HARVESTER_NOTES_TOOL_NAME]: patchNotesReader('harvester', 'Harvester', 'v1.9.1')
};

export function isNotesTool(name: string): boolean {
  return Object.hasOwn(NOTES_READERS, name);
}

// Runs one call of a notes tool and returns its text.
// Failures are returned as `error: ...` strings, as the kubectl tools do.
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
    return await NOTES_READERS[call.name](version, args, signal);
  } catch (err: any) {
    return `error: ${err?.message || String(err)}`;
  }
}

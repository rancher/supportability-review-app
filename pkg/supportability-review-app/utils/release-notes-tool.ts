// The LLM-facing rancher_release_notes, kubernetes_upgrade_notes, longhorn_upgrade_notes,
// harvester_upgrade_notes, docs_search and docs_read tools: the Rancher release
// notes, the Kubernetes, RKE2, K3s, Longhorn and Harvester upgrade notes, and the
// documentation of Rancher, RKE2, K3s, Fleet, Longhorn and Harvester the Liz API collects,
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

export const DOCS_SEARCH_TOOL_NAME = 'docs_search';

const DOCS_PRODUCTS: Record<string, string> = {
  rancher: 'Rancher',
  rke2: 'RKE2',
  k3s: 'K3s',
  fleet: 'Fleet',
  longhorn: 'Longhorn',
  harvester: 'Harvester'
};

// Their documentation exists for the newest release only
const DOCS_UNVERSIONED = ['rke2', 'k3s'];

const DOCS_PRODUCT = {
  type: 'string',
  enum: Object.keys(DOCS_PRODUCTS),
  description: 'Whose documentation: fleet is also called Continuous Delivery, and harvester SUSE Virtualization.'
};

const DOCS_VERSION = {
  type: 'string',
  description:
    'The running version, for example v2.15.0 or v2.15; the documentation is per minor version. ' +
    'For rancher and fleet the Rancher version, for longhorn the Longhorn version, for harvester the Harvester version. ' +
    'Omit it for rke2 and k3s, which have only the newest documentation.'
};

export const DOCS_SEARCH_TOOL = {
  type: 'function',
  function: {
    name: DOCS_SEARCH_TOOL_NAME,
    description:
      'Search the official documentation of Rancher, RKE2, K3s, Fleet, Longhorn or Harvester: installation, ' +
      'configuration, operation, security and troubleshooting. ' +
      'It returns the sections that match best, each with a short excerpt; read them with docs_read. ' +
      'It is a word search in English, not a search by meaning: a section matches with any of the words and ranks higher with more.',
    parameters: {
      type: 'object',
      properties: {
        product: DOCS_PRODUCT,
        version: DOCS_VERSION,
        query: {
          type: 'string',
          description:
            'Two to six English key words, for example "rotate certificates". General terms only: no names of clusters, ' +
            'nodes, namespaces, hosts or users, no addresses and no copied log lines.'
        }
      },
      required: ['product', 'query']
    }
  }
};

export const DOCS_READ_TOOL_NAME = 'docs_read';

export const DOCS_READ_TOOL = {
  type: 'function',
  function: {
    name: DOCS_READ_TOOL_NAME,
    description:
      'Read one page of the official documentation of a product, or one section of it with its subsections. ' +
      'Take page and section from docs_search, or from a link in a page, written as (page <path>#<section>).',
    parameters: {
      type: 'object',
      properties: {
        product: DOCS_PRODUCT,
        version: DOCS_VERSION,
        page: {
          type: 'string',
          description: 'Path of the page, for example cluster-admin/manage-clusters/rotate-certificates.'
        },
        section: {
          type: 'string',
          description: 'Id of the section, for example _certificate_rotation; omit for the whole page.'
        },
        offset: { type: 'integer', description: 'Where to go on in a long page, as the previous part says; default 0.' }
      },
      required: ['product', 'page']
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

const DOCS_SEARCH_LIMIT = 8;

type DocsTarget = { name: string; path: string; note: string };

// Which documentation a call means, or why it means none. The digest can have versions such as v2.15.0-rc1.
function docsTarget(version: string, args: any): DocsTarget | string {
  const product = String(args.product || '').toLowerCase();

  if (!Object.hasOwn(DOCS_PRODUCTS, product)) {
    return `error: product must be one of ${Object.keys(DOCS_PRODUCTS).join(', ')}`;
  }
  const name = DOCS_PRODUCTS[product];

  if (DOCS_UNVERSIONED.includes(product)) {
    return {
      name,
      path: `docs/${product}/latest`,
      note: `\nThis is for the newest release of ${name}; a cluster with an older release can differ.`
    };
  }
  const minor = /^v?(\d+\.\d+)(?:[.+-].*)?$/.exec(version)?.[1];

  if (!minor) {
    return `error: version must be the running ${product === 'fleet' ? 'Rancher' : name} version, at least major and minor`;
  }

  return { name, path: `docs/${product}/v${minor}`, note: '' };
}

async function searchDocs(version: string, args: any, signal?: AbortSignal): Promise<string> {
  const target = docsTarget(version, args);
  const query = typeof args.query === 'string' ? args.query.trim() : '';

  if (typeof target === 'string') {
    return target;
  }
  if (!query) {
    return 'error: query must have the words to search for';
  }
  const params = new URLSearchParams({ q: query, limit: String(DOCS_SEARCH_LIMIT) });
  const found = await getNotes(`${target.path}/search?${params}`, signal);

  if (!found.data.length) {
    return `No section of the ${target.name} ${found.version} documentation matches. Try other English words.`;
  }
  const sections = found.data.map((item: any) => {
    const heading = item.section ? `${item.title} > ${item.heading}` : item.title;

    return `${heading}\npage: ${item.page}\nsection: ${item.section || '(start of the page)'}\nurl: ${item.url}\n${item.snippet}`;
  });

  return `${target.name} ${found.version} documentation, best matches first${target.note}\n\n${sections.join('\n\n')}`;
}

async function readDocs(version: string, args: any, signal?: AbortSignal): Promise<string> {
  const target = docsTarget(version, args);
  // Models also copy the link form page#section
  const [page, anchor = ''] = (typeof args.page === 'string' ? args.page.trim() : '').split('#');
  const section = (typeof args.section === 'string' && args.section.trim().replace(/^#/, '')) || anchor;
  const offset = Number(args.offset) || 0;

  if (typeof target === 'string') {
    return target;
  }
  if (!page) {
    return 'error: page must be the path of a page, as docs_search returns it';
  }
  const params = new URLSearchParams({ path: page });

  // The search names no id for the text before the first heading
  if (section && !section.startsWith('(')) {
    params.set('section', section);
  }
  if (offset > 0) {
    params.set('offset', String(Math.floor(offset)));
  }
  const doc = await getNotes(`${target.path}/page?${params}`, signal);
  const more = doc.next_offset ? `\n\n[The text goes on: read it with offset ${doc.next_offset}]` : '';

  return `${doc.title}, ${target.name} ${doc.version} documentation\nSource: ${doc.url}${target.note}\n\n${doc.content}${more}`;
}

const NOTES_READERS: Record<string, typeof readReleaseNotes> = {
  [RELEASE_NOTES_TOOL_NAME]: readReleaseNotes,
  [KUBERNETES_NOTES_TOOL_NAME]: readKubernetesNotes,
  [LONGHORN_NOTES_TOOL_NAME]: patchNotesReader('longhorn', 'Longhorn', 'v1.13.1'),
  [HARVESTER_NOTES_TOOL_NAME]: patchNotesReader('harvester', 'Harvester', 'v1.9.1'),
  [DOCS_SEARCH_TOOL_NAME]: searchDocs,
  [DOCS_READ_TOOL_NAME]: readDocs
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

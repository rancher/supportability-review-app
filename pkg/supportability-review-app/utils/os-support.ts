// Judges the operating systems of the nodes by the support matrix of one Rancher
// release.

// The providers that have an OS matrix, as they are spelled in the messages
export const OS_PROVIDER_LABELS: Record<string, string> = { rke2: 'RKE2', k3s: 'K3s' };

// How a release is read out of `status.nodeInfo.osImage` per OS the matrix keys,
// i.e. `Ubuntu 24.04.2 LTS` -> `24.04`, `Amazon Linux 2023.12.20260928` -> `2023`.
// An OS named here but missing from the matrix is not supported at all, i.e.
// openSUSE Leap Micro. Sorted by name; the patterns are anchored, so they can be
// read in any order.
const OS_PATTERNS: { name: string; pattern: RegExp }[] = [
  { name: 'Amazon Linux', pattern: /^Amazon Linux (\d+)/ },
  { name: 'OpenSUSE Leap', pattern: /^openSUSE Leap (\d+\.\d+)/ },
  { name: 'openSUSE Leap Micro', pattern: /^openSUSE Leap Micro (\d+\.\d+)/ },
  { name: 'Oracle Linux', pattern: /^Oracle Linux Server (\d+\.\d+)/ },
  // RHEL 7 reports `Red Hat Enterprise Linux Server 7.9 (Maipo)`, later releases
  // drop the `Server`
  { name: 'RHEL', pattern: /^Red Hat Enterprise Linux (?:Server )?(\d+\.\d+)/ },
  { name: 'Rocky Linux', pattern: /^Rocky Linux (\d+\.\d+)/ },
  // Renamed along the way: `SUSE Linux Enterprise Micro 5.5` became `SUSE Linux Micro 6.1`
  { name: 'SLE Micro', pattern: /^SUSE Linux (?:Enterprise )?Micro (\d+\.\d+)/ },
  // SLES 15 reports its service pack, i.e. `SUSE Linux Enterprise Server 15 SP6`,
  // which is how the matrix spells it too
  { name: 'SLES', pattern: /^SUSE Linux Enterprise Server (\d+\.\d+|\d+ SP\d+)/ },
  { name: 'Ubuntu', pattern: /^Ubuntu (\d+\.\d+)/ }
];

// Name and release of an OS the matrix knows about, i.e. `Ubuntu 24.04.2 LTS`
// -> `{ name: 'Ubuntu', release: '24.04' }`.
function osRelease(osImage?: string): { name: string; release: string } | undefined {
  for (const { name, pattern } of OS_PATTERNS) {
    const parsed = (osImage || '').match(pattern);

    if (parsed) {
      return { name, release: parsed[1] };
    }
  }

  return undefined;
}

export type UnsupportedOs = { name: string; release: string; nodeNames: string[] };

// `supported` is the matrix entry of a Rancher release, i.e. `{ Ubuntu: ['24.04'] }`.
// `unsupported` has one entry per OS release; `unknown` are the nodes whose OS
// image is not recognized.
export function checkNodeOs(
  nodes: any[],
  supported: Record<string, string[]>
): { unsupported: UnsupportedOs[]; unknown: string[] } {
  const unsupported = new Map<string, UnsupportedOs>();
  const unknown: string[] = [];

  for (const node of nodes) {
    const os = osRelease(node.status?.nodeInfo?.osImage);

    if (!os) {
      unknown.push(node.metadata?.name);
      continue;
    }
    if (supported[os.name]?.includes(os.release)) {
      continue;
    }

    const key = `${os.name} ${os.release}`;
    const seen = unsupported.get(key) || { ...os, nodeNames: [] };

    seen.nodeNames.push(node.metadata?.name);
    unsupported.set(key, seen);
  }

  return { unsupported: [...unsupported.values()], unknown };
}

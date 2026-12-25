import { EomEol } from './helper-data';

const MS_PER_DAY = 24 * 60 * 60 * 1000;

// An end of life this near is critical, or a warning
export const EOL_CRITICAL_DAYS = 30;
export const EOL_WARNING_DAYS = 90;

export type KubernetesLifecycle = {
  /** Provider the dates belong to, i.e. `k3s`, or `rancher` for Rancher itself */
  provider: string;
  /** Minor version the dates belong to, i.e. `1.35` */
  minor: string;
  /** End of maintenance as `YYYY-MM-DD`, or undefined when the provider has no EOM */
  eom?: string;
  /** Days left until EOM. Negative once maintenance has ended */
  daysToEom?: number;
  /** End of life as `YYYY-MM-DD` */
  eol?: string;
  /** Days left until EOL. Negative once the version is out of support */
  daysToEol?: number;
};

function isoDate(date: string): string {
  return date.split('/').join('-');
}

function daysUntil(date: string): number {
  return Math.ceil((Date.parse(`${isoDate(date)}T00:00:00Z`) - Date.now()) / MS_PER_DAY);
}

const UPSTREAM = 'kubernetes';

export function providerFor(version: string): string {
  if (version.includes('+rke2r')) {
    return 'rke2';
  }
  if (version.includes('+k3s')) {
    return 'k3s';
  }
  if (version.includes('-rancher')) {
    return 'rke';
  }

  return UPSTREAM;
}

function lifecycleOf(provider: string, version: string | undefined, eomEol: EomEol): KubernetesLifecycle | undefined {
  const parsed = (version || '').match(/^v?(\d+\.\d+)\./);

  if (!parsed) {
    return undefined;
  }

  return { provider, minor: parsed[1], ...datesOf(eomEol[provider]?.[parsed[1]]) };
}

export type LifecycleDates = Omit<KubernetesLifecycle, 'provider' | 'minor'>;

function datesOf(entry: EomEol[string][string] | undefined): LifecycleDates {
  if (!entry) {
    return {};
  }

  return {
    eom: entry.eom ? isoDate(entry.eom) : undefined,
    daysToEom: entry.eom ? daysUntil(entry.eom) : undefined,
    eol: entry.eol ? isoDate(entry.eol) : undefined,
    daysToEol: entry.eol ? daysUntil(entry.eol) : undefined
  };
}

// `eomEol` is what the operator serves, see helperData().
export function kubernetesLifecycle(version: string | undefined, eomEol: EomEol): KubernetesLifecycle | undefined {
  return lifecycleOf(providerFor(version || ''), version, eomEol);
}

// Harvester has its dates per patch release. They replace those of the bundled RKE2.
export function harvesterLifecycle(version: string, eomEol: EomEol): LifecycleDates {
  return datesOf(eomEol.harvester?.[version.replace(/^v/, '')]);
}

// Undefined for a version without a patch release, i.e. a `v2.14-head` build
export function rancherLifecycle(version: string | undefined, eomEol: EomEol): KubernetesLifecycle | undefined {
  return lifecycleOf('rancher', version, eomEol);
}

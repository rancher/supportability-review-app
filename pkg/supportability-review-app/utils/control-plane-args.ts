// Judges the arguments the control plane components are started with. RKE2 runs
// them as static pods, so their arguments can be read from the pods in
// kube-system. K3s runs them inside its own process and hosted clusters hide
// them, so neither can be judged this way.

export const CONTROL_PLANE_SELECTOR = 'component in (kube-apiserver,kube-controller-manager,kube-proxy)';

export type AnonymousAuth = 'enabled' | 'disabled' | 'unknown';
export type ArgMatch = 'match' | 'mismatch' | 'unknown';

type ComponentArgs = { component: string; pod: string; node: string; index: number; args: Map<string, string> };

/** Pods started with the same value of an argument */
export type ArgGroup = { value: string; pods: string[] };

export type ArgComparison = { state: ArgMatch; groups: ArgGroup[] };

export type ControlPlaneCheck = {
  anonymousAuth: AnonymousAuth;
  /** The kube-apiserver pods that accept anonymous requests; `index` is the place in the pod list */
  anonymousPods: { pod: string; node: string; index: number; explicit: boolean }[];
  clusterCidr: ArgComparison;
  serviceCidr: ArgComparison;
};

// `--name=value`, or a bare `--name` for true. The last one wins, as in the components.
function parseArgs(args: any): Map<string, string> {
  const out = new Map<string, string>();

  for (const arg of Array.isArray(args) ? args : []) {
    const parsed = String(arg).match(/^--([^=]+)(?:=([\s\S]*))?$/);

    if (parsed) {
      out.set(parsed[1], parsed[2] ?? 'true');
    }
  }

  return out;
}

function componentArgs(pods: any[]): ComponentArgs[] {
  return pods.flatMap((pod, index) => {
    const component = pod?.metadata?.labels?.component;
    const container =
      (pod?.spec?.containers || []).find((c: any) => c?.name === component) || pod?.spec?.containers?.[0];

    if (!component || !container) {
      return [];
    }

    return [
      {
        component,
        pod: pod.metadata.name || component,
        node: pod.spec.nodeName || '',
        index,
        args: parseArgs(container.args)
      }
    ];
  });
}

// Every pod of the two components has to be started with the same value. A
// component that is not there, i.e. kube-proxy replaced by Cilium, or that does
// not set the argument leaves nothing to compare.
function compareArg(all: ComponentArgs[], name: string, components: [string, string]): ArgComparison {
  const seen = new Set<string>();
  const byValue = new Map<string, string[]>();

  for (const { component, pod, args } of all) {
    const value = args.get(name);

    if (!components.includes(component) || !value) {
      continue;
    }
    seen.add(component);
    byValue.set(value, [...(byValue.get(value) || []), pod]);
  }

  const groups = [...byValue].map(([value, pods]) => ({ value, pods })).sort((a, b) => b.pods.length - a.pods.length);

  if (groups.length > 1) {
    return { state: 'mismatch', groups };
  }

  return { state: seen.size === components.length ? 'match' : 'unknown', groups };
}

export function checkControlPlaneArgs(pods: any[]): ControlPlaneCheck {
  const all = componentArgs(pods);
  const apiServers = all.filter(({ component }) => component === 'kube-apiserver');
  const anonymousPods: ControlPlaneCheck['anonymousPods'] = [];
  let undecided = !apiServers.length;

  for (const { pod, node, index, args } of apiServers) {
    const value = args.get('anonymous-auth');

    if (value === undefined && args.has('authentication-config')) {
      // The file decides, and it is not in the pod
      undecided = true;
    } else if (!/^(false|f|0)$/i.test(value ?? 'true')) {
      // Kubernetes allows anonymous requests unless it is told not to
      anonymousPods.push({ pod, node, index, explicit: value !== undefined });
    }
  }

  return {
    anonymousAuth: anonymousPods.length ? 'enabled' : undecided ? 'unknown' : 'disabled',
    anonymousPods,
    clusterCidr: compareArg(all, 'cluster-cidr', ['kube-controller-manager', 'kube-proxy']),
    serviceCidr: compareArg(all, 'service-cluster-ip-range', ['kube-apiserver', 'kube-controller-manager'])
  };
}

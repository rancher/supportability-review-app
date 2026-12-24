// The LLM-facing kubectl tools: kubectl_get, kubectl_logs and
// kubectl_api_resources. The Liz chat attaches them to each chat request and
// runs its tool loop in chat.ts, executing each call with
// executeKubectlToolCall, passing the clusters the digest covers so the model
// cannot read outside the conversation's context.

import { kubectlApiResources, kubectlGet, kubectlLogs, KubectlApprover, KubectlGetArgs } from './kubectl';

export const KUBECTL_GET_TOOL_NAME = 'kubectl_get';
export const KUBECTL_LOGS_TOOL_NAME = 'kubectl_logs';
export const KUBECTL_API_RESOURCES_TOOL_NAME = 'kubectl_api_resources';

export const KUBECTL_GET_TOOL = {
  type: 'function',
  function: {
    name: KUBECTL_GET_TOOL_NAME,
    description:
      'Run a read-only kubectl get against a Rancher-managed cluster through the Rancher proxy. ' +
      'Returns YAML (managed fields and last-applied noise removed, container env values masked) ' +
      'or a table with the default columns. Secret values are refused. ' +
      'ConfigMaps can be listed as a table; the contents of one need output yaml with namespace and name, ' +
      'and the user is asked to allow each one, so read only those the question needs. ' +
      'Use namespace, labelSelector, fieldSelector, limit and grep to narrow large lists. ' +
      'A result that ends with "partial list" is incomplete: do not count from it or conclude that something is absent.',
    parameters: {
      type: 'object',
      properties: {
        clusterId: {
          type: 'string',
          description:
            'The cluster ID used in the Rancher proxy path, for example local or c-xxxxx. ' +
            'Use the id field from the digest clusters list, not the display name.'
        },
        resource: {
          type: 'string',
          description:
            'Resource to read as kubectl names it: plural, singular or short name, optionally with a group suffix, for example pods, deploy.apps or deployments.apps. Use group/version/resource such as apps/v1/deployments when a version is needed.'
        },
        namespace: {
          type: 'string',
          description: 'Namespace for a namespaced resource; omit to list across all namespaces.'
        },
        name: {
          type: 'string',
          description: 'One object name. A namespaced resource also needs namespace.'
        },
        labelSelector: {
          type: 'string',
          description: 'Kubernetes label selector, for example app=nginx.'
        },
        fieldSelector: {
          type: 'string',
          description: 'Kubernetes field selector, for example status.phase!=Running.'
        },
        limit: {
          type: 'integer',
          minimum: 1,
          maximum: 500,
          description: 'Maximum rows to return; default 200, capped at 500.'
        },
        output: {
          type: 'string',
          enum: ['yaml', 'table'],
          description: 'Output shape; table by default.'
        },
        grep: {
          type: 'string',
          description: 'JavaScript regular expression applied line by line after formatting.'
        }
      },
      required: ['clusterId', 'resource']
    }
  }
};

export const KUBECTL_LOGS_TOOL = {
  type: 'function',
  function: {
    name: KUBECTL_LOGS_TOOL_NAME,
    description:
      'Read the logs of one pod in a Rancher-managed cluster through the Rancher proxy. ' +
      'Specify namespace and pod; use container when the pod has more than one container. ' +
      'Set previous to read the log from before the last restart, for example when a container is in CrashLoopBackOff. ' +
      'Use tailLines, sinceSeconds and grep to narrow the returned log text.',
    parameters: {
      type: 'object',
      properties: {
        clusterId: {
          type: 'string',
          description:
            'The cluster ID used in the Rancher proxy path, for example local or c-xxxxx. ' +
            'Use the id field from the digest clusters list, not the display name.'
        },
        namespace: {
          type: 'string',
          description: 'Namespace of the pod.'
        },
        pod: {
          type: 'string',
          description: 'Pod name.'
        },
        container: {
          type: 'string',
          description: 'Container name; omit when the pod has a single container.'
        },
        tailLines: {
          type: 'integer',
          minimum: 1,
          maximum: 500,
          description: 'Number of most recent log lines to return; default 200, capped at 500.'
        },
        sinceSeconds: {
          type: 'integer',
          minimum: 1,
          description: 'Return only logs newer than this many seconds relative to now.'
        },
        previous: {
          type: 'boolean',
          description:
            'Read the previous, terminated instance of the container instead of the running one; default false. Fails when the container has not restarted.'
        },
        grep: {
          type: 'string',
          description: 'JavaScript regular expression applied line by line after fetching.'
        }
      },
      required: ['clusterId', 'namespace', 'pod']
    }
  }
};

export const KUBECTL_API_RESOURCES_TOOL = {
  type: 'function',
  function: {
    name: KUBECTL_API_RESOURCES_TOOL_NAME,
    description:
      'List the API resources available in a Rancher-managed cluster through the Rancher proxy, ' +
      'including core resources and CRDs. Use this when you do not know a resource or CRD name to ' +
      'pass to kubectl_get. Returns a table of RESOURCE, SHORTNAMES, NAMESPACED and KIND; ' +
      'each RESOURCE value can be passed directly as kubectl_get resource.',
    parameters: {
      type: 'object',
      properties: {
        clusterId: {
          type: 'string',
          description:
            'The cluster ID used in the Rancher proxy path, for example local or c-xxxxx. ' +
            'Use the id field from the digest clusters list, not the display name.'
        },
        grep: {
          type: 'string',
          description: 'JavaScript regular expression applied line by line, for example a CRD name or API group.'
        }
      },
      required: ['clusterId']
    }
  }
};

export type KubectlToolCall = {
  /** Flattened tool call ({ name, arguments }) */
  name?: string;
  /** OpenAI-compatible tool call arguments arrive as a JSON string, but accept parsed objects too */
  arguments?: string | Record<string, any>;
  /** OpenAI-compatible chat-completion tool call ({ function: { name, arguments } }) */
  function?: {
    name?: string;
    arguments?: string | Record<string, any>;
  };
};

function optionalString(args: Record<string, any>, key: string): string | undefined {
  const value = args[key];

  return typeof value === 'string' ? value : undefined;
}

function optionalTrimmedString(args: Record<string, any>, key: string): string | undefined {
  const value = optionalString(args, key);

  if (value === undefined) {
    return undefined;
  }
  const trimmed = value.trim();

  return trimmed ? trimmed : undefined;
}

function optionalNumber(args: Record<string, any>, key: string): number | undefined {
  const value = args[key];

  return typeof value === 'number' && Number.isFinite(value) ? value : undefined;
}

// Runs one tool call from the model and returns its text. Unknown tools,
// malformed arguments and clusters outside the allowed list are returned as
// `error: ...` strings, the same shape kubectl_get uses.
export async function executeKubectlToolCall(
  call: KubectlToolCall,
  allowedClusterIds?: string[],
  signal?: AbortSignal,
  approve?: KubectlApprover
): Promise<string> {
  const functionCall = call?.function;
  const toolName = functionCall?.name ?? call?.name ?? '';

  if (
    !call ||
    !(
      toolName === KUBECTL_GET_TOOL_NAME ||
      toolName === KUBECTL_LOGS_TOOL_NAME ||
      toolName === KUBECTL_API_RESOURCES_TOOL_NAME
    )
  ) {
    return `error: unknown tool "${toolName}"`;
  }

  const rawArguments = functionCall ? functionCall.arguments : call?.arguments;
  let args: any;

  try {
    args = typeof rawArguments === 'string' ? JSON.parse(rawArguments) : rawArguments;
  } catch (err: any) {
    return `error: invalid ${toolName} arguments: ${err?.message || String(err)}`;
  }

  if (!args || typeof args !== 'object' || Array.isArray(args)) {
    return `error: invalid ${toolName} arguments`;
  }

  const clusterId = typeof args.clusterId === 'string' ? args.clusterId.trim() : '';

  if (!clusterId) {
    return 'error: clusterId is required';
  }
  if (allowedClusterIds !== undefined && !allowedClusterIds.includes(clusterId)) {
    return `error: cluster "${clusterId}" is not available`;
  }

  switch (toolName) {
    case KUBECTL_GET_TOOL_NAME: {
      const resource = typeof args.resource === 'string' ? args.resource.trim() : '';

      if (!resource) {
        return 'error: resource is required';
      }
      if (args.output !== undefined && args.output !== 'yaml' && args.output !== 'table') {
        return 'error: output must be "yaml" or "table"';
      }

      const kubectlArgs: KubectlGetArgs = {
        resource,
        namespace: optionalString(args, 'namespace'),
        name: optionalString(args, 'name'),
        labelSelector: optionalString(args, 'labelSelector'),
        fieldSelector: optionalString(args, 'fieldSelector'),
        limit: optionalNumber(args, 'limit'),
        output: args.output === 'yaml' ? 'yaml' : args.output === 'table' ? 'table' : undefined,
        grep: optionalString(args, 'grep')
      };

      return kubectlGet(clusterId, kubectlArgs, signal, approve);
    }
    case KUBECTL_LOGS_TOOL_NAME: {
      const namespace = typeof args.namespace === 'string' ? args.namespace.trim() : '';

      if (!namespace) {
        return 'error: namespace is required';
      }
      const pod = typeof args.pod === 'string' ? args.pod.trim() : '';

      if (!pod) {
        return 'error: pod is required';
      }

      return kubectlLogs(
        clusterId,
        {
          namespace,
          pod,
          container: optionalTrimmedString(args, 'container'),
          tailLines: optionalNumber(args, 'tailLines'),
          sinceSeconds: optionalNumber(args, 'sinceSeconds'),
          previous: args.previous === true,
          grep: optionalString(args, 'grep')
        },
        signal
      );
    }
    case KUBECTL_API_RESOURCES_TOOL_NAME:
      return kubectlApiResources(clusterId, { grep: optionalString(args, 'grep') }, signal);
    default:
      return `error: unknown tool "${toolName}"`;
  }
}

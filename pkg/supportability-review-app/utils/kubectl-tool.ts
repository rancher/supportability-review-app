// The LLM-facing kubectl_get tool. The Liz chat attaches KUBECTL_GET_TOOL to
// each Ollama request and runs its tool loop in chat.ts, executing each call
// with executeKubectlToolCall, passing the clusters the digest covers so the
// model cannot read outside the conversation's context.

import { kubectlGet, KubectlGetArgs } from './kubectl';

export const KUBECTL_GET_TOOL_NAME = 'kubectl_get';

export const KUBECTL_GET_TOOL = {
  type: 'function',
  function: {
    name: KUBECTL_GET_TOOL_NAME,
    description:
      'Run a read-only kubectl get against a Rancher-managed cluster through the Rancher proxy. ' +
      'Returns YAML (managed fields and last-applied noise removed, container env values masked) ' +
      'or a table with the default columns. Secret values are refused. ' +
      'Use namespace, labelSelector, fieldSelector, limit and grep to narrow large lists.',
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
          description: 'Kubernetes label selector, for example app=ollama.'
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

export type KubectlToolCall = {
  /** Flattened tool call ({ name, arguments }) */
  name?: string;
  /** OpenAI/Ollama tool call arguments arrive as a JSON string, but accept parsed objects too */
  arguments?: string | Record<string, any>;
  /** OpenAI/Ollama chat-completion tool call ({ function: { name, arguments } }) */
  function?: {
    name?: string;
    arguments?: string | Record<string, any>;
  };
};

function optionalString(args: Record<string, any>, key: string): string | undefined {
  const value = args[key];

  return typeof value === 'string' ? value : undefined;
}

function optionalLimit(args: Record<string, any>): number | undefined {
  const value = args.limit;

  return typeof value === 'number' && Number.isFinite(value) ? value : undefined;
}

// Runs one tool call from the model and returns its text. Unknown tools,
// malformed arguments and clusters outside the allowed list are returned as
// `error: ...` strings, the same shape kubectl_get uses.
export async function executeKubectlToolCall(
  call: KubectlToolCall,
  allowedClusterIds?: string[],
  signal?: AbortSignal
): Promise<string> {
  const functionCall = call?.function;
  const toolName = functionCall?.name ?? call?.name ?? '';

  if (!call || toolName !== KUBECTL_GET_TOOL_NAME) {
    return `error: unknown tool "${toolName}"`;
  }

  const rawArguments = functionCall ? functionCall.arguments : call?.arguments;
  let args: any;

  try {
    args = typeof rawArguments === 'string' ? JSON.parse(rawArguments) : rawArguments;
  } catch (err: any) {
    return `error: invalid ${KUBECTL_GET_TOOL_NAME} arguments: ${err?.message || String(err)}`;
  }

  if (!args || typeof args !== 'object' || Array.isArray(args)) {
    return `error: invalid ${KUBECTL_GET_TOOL_NAME} arguments`;
  }

  const clusterId = typeof args.clusterId === 'string' ? args.clusterId.trim() : '';

  if (!clusterId) {
    return 'error: clusterId is required';
  }
  if (allowedClusterIds !== undefined && !allowedClusterIds.includes(clusterId)) {
    return `error: cluster "${clusterId}" is not available`;
  }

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
    limit: optionalLimit(args),
    output: args.output === 'yaml' ? 'yaml' : args.output === 'table' ? 'table' : undefined,
    grep: optionalString(args, 'grep')
  };

  return kubectlGet(clusterId, kubectlArgs, signal);
}

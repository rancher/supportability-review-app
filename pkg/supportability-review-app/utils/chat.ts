// The digest selection and model transport of the Liz chat: the Extension reads
// the digest live with kubectl, selects the evidence for a question from it, and
// asks the AI through the relay of the chat backend, which holds the API key. The
// AI is the Liz API, or another one that the chart of the operator names. The
// browser reaches the relay through the Rancher service proxy.

import { reactive } from 'vue';
import { KubectlApprovalRequest, KubectlApprover } from './kubectl';
import type { AnonymousAuth, ArgMatch } from './control-plane-args';
import { CHAT_BACKEND_URL, getJson, relayErrorMessage } from './review-bundle';
import { CASE_TOOL, CASE_TOOL_NAME, executeCaseToolCall } from './case-tool';
import type { CaseOutcome, CaseProposer } from './case-tool';
import {
  executeKubectlToolCall,
  KUBECTL_API_RESOURCES_TOOL,
  KUBECTL_GET_TOOL,
  KUBECTL_LOGS_TOOL
} from './kubectl-tool';
import {
  DOCS_READ_TOOL,
  DOCS_SEARCH_TOOL,
  executeNotesToolCall,
  HARVESTER_NOTES_TOOL,
  isNotesTool,
  KUBERNETES_NOTES_TOOL,
  LONGHORN_NOTES_TOOL,
  RELEASE_NOTES_TOOL
} from './release-notes-tool';

// The §5.2 history caps. The prompt trims the conversation to these limits and
// reports the cut in meta.truncated.
export const HISTORY_MAX_TURNS = 8;
export const HISTORY_MAX_BYTES = 16 * 1024;

// §6.2 prompt budget and §6.5 request options.
const PROMPT_BUDGET_TOKENS = 8 * 1024;
const TOKEN_RUNES = 4;
const LLM_TIMEOUT_MS = 5 * 60 * 1000;
const PROBE_TIMEOUT_MS = 5 * 1000;
// Bounds on the tool loop so a model that keeps reading cannot run it forever.
// At the limit the model is told to answer with what it has read. Gemini looks
// at many resources at once for a broad question and has room for the results.
const TOOL_LIMITS = { rounds: 20, calls: 80 };
const TOOL_LIMIT_RESULT = 'Not executed: the tool call limit of this answer is reached.';
const TOOL_LIMIT_PROMPT =
  'The tool call limit of this answer is reached and no more tools are available. ' +
  'Answer the question now with the results you already have, in the language of the question, and say what you could not check.';

// §6.3 system prompt. The answer follows the language of the latest question;
// the refusal sentence is quoted in English and translated by the model.
const SYSTEM_PROMPT =
  'Answer using facts from the digest and from kubectl_get, kubectl_logs, kubectl_api_resources, ' +
  'rancher_release_notes, kubernetes_upgrade_notes, longhorn_upgrade_notes, harvester_upgrade_notes, ' +
  'docs_search and docs_read tool results. ' +
  'Use kubectl_get to read live cluster resources when the digest does not answer the question, ' +
  'for example to count pods. Pass the cluster id from the digest clusters list (the id field, not the display name). ' +
  'Use kubectl_logs to read logs of a pod when diagnosing a failing workload; specify namespace and pod, ' +
  'and optionally container, tailLines, sinceSeconds, previous and grep. ' +
  'For a container that restarted or is in CrashLoopBackOff, read its previous log. ' +
  'Use kubectl_api_resources to list the cluster API resources and CRD names when you do not know the resource name to pass to kubectl_get. ' +
  'Only read clusters listed in the digest. A cluster without nodeCount is one whose nodes could not be read: its node count is unknown, not zero. ' +
  'Refer to clusters by their name in the answer. ' +
  'eom (end of maintenance) and eol (end of life) in the digest are the support dates of the Kubernetes version of a cluster ' +
  'and of the Rancher version; generatedAt is the current time. Take these dates only from the digest, not from memory: ' +
  'a missing date is unknown. ' +
  'rancherSupport says whether the running Rancher version supports the Kubernetes version and the node operating systems ' +
  'of a cluster; "unknown" means it could not be judged, not that it is supported. ' +
  'controlPlaneArgs says whether the kube-apiserver accepts anonymous requests, and whether the control plane components ' +
  'are started with the same cluster and service CIDR; "unknown" again means not judged, as on clusters other than RKE2. ' +
  'When the question is about upgrading Rancher, or about what changed in a Rancher version, read rancher_release_notes ' +
  'and do not answer from memory. First list the versions. Rancher is upgraded one minor version at a time, and the only ' +
  'supported path to the next minor version goes from the newest patch release of the running minor version to the newest patch ' +
  'release of the next one. This is mandatory: when the running version is not the newest patch release of its minor version, ' +
  'the first step of the path is always the upgrade to that patch release, and every minor version between is passed at its ' +
  'newest patch release too. For example, if v2.14.9 and v2.15.5 are the newest, the path from v2.14.1 is ' +
  'v2.14.1 -> v2.14.9 -> v2.15.5, never v2.14.1 -> v2.15.5. Take the newest patch releases from the list, not from this example or from memory. ' +
  'If the question names a target in a later minor version that is not its newest patch release, say that the upgrade to it ' +
  'is not a supported path, and write the path, the steps and the commands only for the newest patch release instead, ' +
  'without offering the named version as an alternative. ' +
  'If the question names no target, use the newest patch release of the next minor version and say so. ' +
  'Then read, together in one reply, every version the path installs, and the .0 release of every minor version after the running one up to the target. ' +
  'Write out the whole path in plain text with ->, not in LaTeX, and link ' +
  'https://ranchermanager.docs.rancher.com/getting-started/installation-and-upgrade/install-upgrade-on-a-kubernetes-cluster/upgrades#_upgrade_path ' +
  'as the source of this rule. ' +
  'When a Rancher version on the path does not support the Kubernetes version of a cluster, make the upgrade of that cluster ' +
  'a numbered step of the procedure, not only a remark: after the upgrade to the last Rancher version on the path that supports both the running and the ' +
  'needed Kubernetes version, and before the upgrade to the Rancher version that drops the running one. ' +
  'Name the cluster and the Kubernetes minor versions to pass one at a time, and prefer a target that is not past its end of life. ' +
  'When you give Helm commands for the Rancher upgrade, keep the current settings: before each step save the values with ' +
  'helm get values rancher -n cattle-system -o yaml > values.yaml, and pass them to helm upgrade with -f values.yaml and --version. ' +
  'Tell the user to review the saved values, and that adding only --set without -f values.yaml resets the other settings to the defaults. ' +
  'The name of the Helm repository differs between environments and you cannot read it: write it as <CHART_REPO>/rancher, ' +
  'and tell the user to find the name with helm repo list and to use the same repository Rancher was installed from. ' +
  'Report what matters for these clusters: compare the behavior changes, known issues, upgrade requirements and ' +
  'supported Kubernetes versions with the digest, and check with the kubectl tools whether an affected feature is in use. ' +
  'Name the version each point comes from and link the source URLs of the notes you used. ' +
  'When the question is about upgrading Kubernetes, RKE2 or K3s, or about what changed in a Kubernetes version, read ' +
  'kubernetes_upgrade_notes and do not answer from memory. First list the versions with the product of the cluster: rke2 or k3s ' +
  'for these, kubernetes for the others. Kubernetes is upgraded one minor version at a time: never skipping a minor version is mandatory. ' +
  'Then read, together in one reply, every minor version after the running one up to the target; ' +
  'for an upgrade within one minor version read that version. If the question names no target, use the newest release of the next minor version and say so. ' +
  'The Kubernetes project also recommends to upgrade first to the newest patch release of the running minor version, and then to the ' +
  'newest patch release of the next one. Propose this path by default, and pass every minor version between at its newest patch release too. ' +
  'For example, if v1.34.13+rke2r1 and v1.35.12+rke2r1 are the newest, the path from v1.34.2+rke2r1 is ' +
  'v1.34.2+rke2r1 -> v1.34.13+rke2r1 -> v1.35.12+rke2r1. Take the newest releases from the list, not from this example or from memory; ' +
  'if the list does not name them, say that you could not check them. ' +
  'Call the newest patch releases recommended, not mandatory: unlike for Rancher, a path without them is not unsupported. ' +
  'If the question names a target that is not the newest patch release, recommend the newest one instead and say why, but do not call the named one unsupported. ' +
  'It is different when the notes require a certain release or etcd version before an upgrade: that step is mandatory. Mark every ' +
  'step of the path as mandatory or recommended, and give the note that requires it. ' +
  'The notes of RKE2 and K3s end with the etcd version in each release. Compare it for every step, also within one minor version, ' +
  'because a patch release can move to etcd 3.6: when the notes require an etcd 3.5 release before etcd 3.6 and the running release has an older etcd, ' +
  'the path must first pass a release with the required etcd version, even when the newest patch release of the running minor version already has etcd 3.6. ' +
  'Use the newest release that has the required etcd version for this step, and say which clusters the note is about. ' +
  'When the notes call a release Prime-only, say that it needs RKE2 Prime, and name the newest release before it for the others. ' +
  'Write out the whole path in plain text with ->, not in LaTeX, and link ' +
  'https://kubernetes.io/releases/version-skew-policy/#supported-component-upgrade-order as the source of the recommendation. ' +
  'Leave out notes that do not concern the operation of these clusters, such as those for developers of scheduler plugins ' +
  'or Go libraries, and check with the kubectl tools whether a deprecated or removed feature is in use. ' +
  'Check in rancher_release_notes that the running Rancher version supports every Kubernetes version on the path, and never recommend ' +
  'one beyond the range it supports: end the path at the last supported minor version, and say that Rancher must be upgraded first to go further. ' +
  'The Rancher UI can lack the newest patch releases: tell the user to check that each version of the path can be selected there, ' +
  'and to take the newest one offered of the same minor version if not, as long as it meets the mandatory steps. ' +
  'For RKE2 and K3s clusters, read the notes of that product in the same reply too, for the same versions and also for the ' +
  'running minor version: what must be done before the upgrade can be in the notes of the version to leave, ' +
  'such as a patch release to install first. Compare the releases a note names with the running and the target release. ' +
  'When a Rancher upgrade needs a newer Kubernetes version on a cluster, read kubernetes_upgrade_notes for that cluster too, ' +
  'and give its path by the same rules. ' +
  'When the question is about upgrading Longhorn, or about what changed in a Longhorn version, read longhorn_upgrade_notes ' +
  'and do not answer from memory. First list the versions, and read with the kubectl tools the running Longhorn version ' +
  '(the image tag of the longhorn-manager DaemonSet, usually in longhorn-system) and whether volumes use the V2 Data Engine ' +
  '(spec.dataEngine of volumes.longhorn.io). Longhorn is upgraded one minor version at a time and cannot be downgraded, ' +
  'so then read, together in one reply, the newest patch release of the running minor version and of every minor version between, ' +
  'and the target version itself. If the question names no target, use the newest patch release of the next minor version and say so. ' +
  'The required Kubernetes version can differ between patch releases of one minor version: compare it with the cluster for every step, ' +
  'even if the chart allows the installation. When the notes of two versions disagree, follow those released later and say so. ' +
  'Leave out V2 Data Engine notes when no volume uses it. Say that the volume engines are upgraded after Longhorn Manager. ' +
  'When Longhorn is installed as a Rancher app, tell the user to check that the target version is offered there, since the ' +
  'catalog can lack the newest versions. ' +
  'A cluster with harvester in the digest is a Harvester (SUSE Virtualization) appliance; harvester has its version and support dates. ' +
  'Its RKE2, Longhorn, KubeVirt, embedded Rancher and operating system are upgraded only together, by upgrading Harvester. ' +
  'Never advise upgrading one of them separately there, and do not read kubernetes_upgrade_notes or longhorn_upgrade_notes for it, ' +
  'except the kubernetes product when the question is about removed APIs that containers on it use. ' +
  'When the question is about upgrading such a cluster, or about what changed in a Harvester version, read harvester_upgrade_notes ' +
  'and do not answer from memory. First list the versions, and read with the kubectl tools, always with the group in the resource name, ' +
  'versions.harvesterhci.io (the versions offered to the cluster, with the oldest version each can be upgraded from), ' +
  'upgrades.harvesterhci.io (an upgrade in progress), addons.harvesterhci.io, ' +
  'the upgrade-config setting of settings.harvesterhci.io, schedulevmbackups.harvesterhci.io, volumes.longhorn.io ' +
  'and virtualmachineinstances.kubevirt.io as yaml (CPU topology and the LiveMigratable condition). ' +
  'Harvester is upgraded one minor version at a time and cannot be downgraded, so then read, together in one reply, ' +
  'the newest patch release of every minor version between, and the target version itself. If the question names no target, ' +
  'use the newest patch release of the next minor version and say so. Do not recommend a version whose release notes advise against it. ' +
  'The Rancher that manages the cluster is upgraded before Harvester, for every step to the minor version the notes name: compare it with the digest. ' +
  'With a single node, every virtual machine is shut down during the upgrade, even one that is LiveMigratable, because there is no node to migrate to; ' +
  'and volumes with more replicas than nodes are always degraded, which blocks the upgrade only with three or more nodes. ' +
  'All nodes must be schedulable before the upgrade. The tools cannot check the free disk space and the certificates of the nodes: ' +
  'tell the user to run the pre-check script. When the notes disagree, a warning in the release notes goes before the table of upgrade paths, ' +
  'and a later release before an earlier one; an issue in the bug fixes of the target version is fixed there. ' +
  'If an upgrade fails while it upgrades the nodes, do not advise restarting it: only SUSE Support can decide that. ' +
  'SUSE Virtualization (Prime) can have other upgrade paths than the community release: tell the user to check ' +
  'https://www.suse.com/suse-harvester/support-matrix/all-supported-versions/ for them. ' +
  'When the question is about how to install, configure, use or troubleshoot Rancher, RKE2, K3s, Fleet, Longhorn or Harvester, or about their requirements, ' +
  'search the documentation with docs_search and do not answer from memory. ' +
  'Choose the product the question is about: rancher for the Rancher server, its UI, users, authentication, apps, monitoring, logging and backups, ' +
  'and for clusters as Rancher creates and manages them; rke2 or k3s, whichever the cluster runs, for the Kubernetes distribution itself, ' +
  'such as its configuration file, etcd snapshots, networking, certificates and hardening; fleet for GitOps, GitRepos and Bundles. ' +
  'When Rancher manages the cluster, a setting of RKE2 or K3s is usually changed through Rancher: search both rancher and the distribution, ' +
  'and do not tell the user to edit a file on the nodes when Rancher would overwrite it. ' +
  'For a Harvester cluster use harvester, not the documentation of its parts: rke2 and longhorn only help there to understand a problem, ' +
  'and their steps can break the appliance. ' +
  'Pass the running version: that of Rancher and Harvester is in the digest, fleet takes the Rancher version, ' +
  'and the Longhorn version is the image tag of the longhorn-manager DaemonSet, which you read with kubectl_get. ' +
  'rke2 and k3s have only the newest documentation: when the cluster runs an older minor version, say that details can differ. ' +
  'Search with English key words, whatever the language of the question, and never put names, addresses or log lines of the clusters into them. ' +
  'The excerpts are not enough for an answer: read the sections that fit with docs_read. If none fits, search again with other words, ' +
  'such as the name of the component or the feature, at most three times. ' +
  'When you diagnose a problem, read the state of the cluster first, and then search the documentation for the cause you found, in the product it is in. ' +
  'Give the steps as the documentation has them, adapted to these clusters, and link the source URL of each page you used. ' +
  'The documentation calls some products by other names: Continuous Delivery is Fleet, SUSE Storage is Longhorn, ' +
  'SUSE Virtualization is Harvester and SUSE Security is NeuVector; use the names of the question. ' +
  'When there is no documentation for the running version, use the nearest version there is and say so. ' +
  'There is no documentation of Kubernetes itself or of other products: say so when the answer needs it. ' +
  'For what an upgrade changes and for the upgrade path, the rules and the notes above go first. ' +
  'If the notes of a version cannot be read, say that you could not check that version. ' +
  'The user decides whether you may read the contents of each ConfigMap; if one is declined, ' +
  'answer without it and say that you could not check it. ' +
  'Tool calls are limited: request independent reads together in one reply, do not repeat a read, ' +
  'and answer as soon as you have enough. ' +
  'When the user asks to create or open a support case, call create_support_case; read what is missing with the kubectl tools first. ' +
  'If neither the conversation nor the request says what the problem is, ask that instead. ' +
  'Say that a case was created only when the result of create_support_case says so, and never write a case number from anywhere else. ' +
  'When none of these gives a basis, say "I cannot determine from the detected errors", in the language of your answer. ' +
  'Cite errors with their E<id>. ' +
  'Answer in the language of the latest user question, whatever the language of the digest, the tool results ' +
  'and the earlier conversation. Do not translate resource names, log lines, error messages or E<id> citations.';

export type ChatHistoryTurn = { role: 'user' | 'assistant'; content: string };

export type LlmToolCall = {
  id?: string;
  type?: string;
  function?: {
    name?: string;
    arguments?: string;
  };
  /** Gemini's thought signature; Gemini refuses the next round without it */
  extra_content?: unknown;
};

export type LlmChatMessage = {
  role: 'system' | 'user' | 'assistant' | 'tool';
  content: string;
  tool_calls?: LlmToolCall[];
  tool_call_id?: string;
};

export type LlmChatRequest = {
  model: string;
  messages: LlmChatMessage[];
  stream: boolean;
  temperature: number;
  /** Tool definitions; CHAT_TOOLS carries the kubectl, notes, documentation and support case tools */
  tools?: any[];
};

/** The tools the Liz chat attaches to LlmChatRequest.tools */
export const CHAT_TOOLS = [
  KUBECTL_GET_TOOL,
  KUBECTL_LOGS_TOOL,
  KUBECTL_API_RESOURCES_TOOL,
  RELEASE_NOTES_TOOL,
  KUBERNETES_NOTES_TOOL,
  LONGHORN_NOTES_TOOL,
  HARVESTER_NOTES_TOOL,
  DOCS_SEARCH_TOOL,
  DOCS_READ_TOOL,
  CASE_TOOL
];

/** A read that waits for the user, shown under the answer that asked for it */
export type PendingApproval = KubectlApprovalRequest & {
  id: string;
  // eslint-disable-next-line no-unused-vars
  decide: (allowed: boolean) => void;
};

/** A support case Liz proposes, which the page shows in the case dialog */
export type PendingCase = {
  id: number;
  /** The user edits it in the dialog */
  description: string;
  // eslint-disable-next-line no-unused-vars
  finish: (outcome: CaseOutcome) => void;
  /** Adds what became of the log bundles to the conversation, long after finish */
  // eslint-disable-next-line no-unused-vars
  reportBundles: (text: string) => void;
};

// A conversation message as the Liz page keeps it. While an answer streams, the
// assistant message carries its state: the last stage, the meta once it has
// arrived, and an error code or null.
export type ChatMessage = {
  role: 'user' | 'assistant';
  content: string;
  streaming?: boolean;
  stage?: string | null;
  /** The latest finished tool call, as logged to the console; shown while streaming */
  toolCall?: string | null;
  meta?: ChatAnswerMeta | null;
  error?: string | null;
  /** Why it failed, in the words of the failure; shown under the error */
  errorDetail?: string | null;
  approvals?: PendingApproval[];
  pendingCases?: PendingCase[];
  /** The numbers of the cases created during this answer */
  createdCases?: number[];
};

// The conversation and the active answer requests, at module scope. The Liz
// page is a route: navigating to the Engine page and back unmounts the
// component, and a data() conversation died with it. This is still only the
// browser's own copy — it survives page changes inside the SPA and goes away
// with a reload or logout, which is the privacy line: nothing is written to
// storage, nothing leaves the browser except the question/history/digest sent
// to the AI through the relay of the chat backend: to the Liz API and the AI service
// behind it, or to another AI that the chart of the operator names. The words of a
// documentation search always go to the Liz API.
export const conversation: ChatMessage[] = [];

// The abort controllers of the answers currently streaming; Reset aborts them.
export const answerControllers: AbortController[] = [];

export function cancelActiveAnswers(): void {
  for (const controller of answerControllers) {
    controller.abort();
  }
  answerControllers.splice(0);
}

export type ChatAnswerMeta = {
  cited: string[];
  errorsUsed: number;
  errorsOmitted: number;
  truncated: boolean;
  run: string;
  clusters: string[];
};

// A coded failure of the answer pipeline; the codes are the UI's translation
// keys (§5.3).
export class ChatError extends Error {
  code: string;

  constructor(code: string, message: string) {
    super(message);
    this.name = 'ChatError';
    this.code = code;
  }
}

// buildChatHistory reads the completed turns of the conversation in order.
// Messages still streaming are not part of the history — their content is not
// final, and the next completed answer carries it. The report on the log bundles follows
// an answer without a question, so it joins that turn: some models want the roles to alternate.
export function buildChatHistory(messages: ChatMessage[]): ChatHistoryTurn[] {
  const turns: ChatHistoryTurn[] = [];

  for (const m of messages) {
    if (m.role !== 'user' && m.role !== 'assistant') {
      continue;
    }
    if (m.streaming) {
      continue;
    }
    const last = turns[turns.length - 1];

    if (m.role === 'assistant' && last?.role === 'assistant') {
      last.content = [last.content, m.content].filter(Boolean).join('\n\n');
    } else {
      turns.push({ role: m.role, content: m.content });
    }
  }

  return turns;
}

function byteLength(value: string): number {
  return new TextEncoder().encode(value).length;
}

// trimHistory keeps the newest turns within the §5.2 caps: at most
// HISTORY_MAX_TURNS, then at most HISTORY_MAX_BYTES summed over the contents,
// always cutting from the oldest end of the conversation.
export function trimHistory(turns: ChatHistoryTurn[]): { history: ChatHistoryTurn[]; truncated: boolean } {
  let kept = turns.slice();
  let truncated = false;

  if (kept.length > HISTORY_MAX_TURNS) {
    kept = kept.slice(-HISTORY_MAX_TURNS);
    truncated = true;
  }
  let total = kept.reduce((sum, turn) => sum + byteLength(turn.content), 0);
  while (kept.length > 0 && total > HISTORY_MAX_BYTES) {
    total -= byteLength(kept[0].content);
    kept = kept.slice(1);
    truncated = true;
  }

  return { history: kept, truncated };
}

export type SupportState = 'supported' | 'unsupported' | 'unknown';

export type ChatDigestCluster = {
  id: string;
  /** Display name shown to the user; answers refer to clusters by name, tools take the id */
  name?: string;
  k8sVersion: string;
  /** Absent when the nodes could not be read */
  nodeCount?: number;
  /** End of maintenance of the Kubernetes version as `YYYY-MM-DD`; absent when unknown */
  eom?: string;
  /** End of life of the Kubernetes version as `YYYY-MM-DD`; absent when unknown */
  eol?: string;
  /** Only on a Harvester cluster, which has the dates here instead of those of its Kubernetes version */
  harvester?: {
    /** Absent when the nodes could not be read */
    version?: string;
    eom?: string;
    eol?: string;
  };
  /** Whether the running Rancher release supports what the cluster runs */
  rancherSupport: {
    kubernetes: SupportState;
    /** The Kubernetes versions it supports, i.e. `1.33 to 1.35`; absent when unknown */
    kubernetesRange?: string;
    nodeOs: SupportState;
  };
  /** The start arguments of the control plane; only RKE2 lets them be read */
  controlPlaneArgs: {
    anonymousAuth: AnonymousAuth;
    clusterCidr: ArgMatch;
    serviceCidr: ArgMatch;
  };
};

// The Rancher release that manages the clusters, with the same dates
export type ChatDigestRancher = {
  version: string;
  eom?: string;
  eol?: string;
};

// One detected error, citable as its id (E1..En) in answers (§4).
export type ChatDigestError = {
  id: string;
  cluster: string;
  component: string;
  namespace?: string;
  node?: string;
  severity: string;
  pattern: string;
  count: number;
  firstSeen: string;
  lastSeen: string;
  sample?: string[];
  refs?: string[];
};

export type ChatDigest = {
  /** The digest source: the live digest uses "live" */
  runId: string;
  generatedAt?: string;
  /** Absent when the Rancher version could not be read */
  rancher?: ChatDigestRancher;
  clusters: ChatDigestCluster[];
  errors: ChatDigestError[];
  detectorVersion: string;
};

type PromptSelection = {
  clusters: ChatDigestCluster[];
  clusterIDs: string[];
  errors: ChatDigestError[];
  omitted: number;
};

function questionKeywords(question: string): string[] {
  const out: string[] = [];
  const seen = new Set<string>();

  for (const word of question.match(/[\p{L}\p{N}]+/gu) || []) {
    const w = word.toLowerCase();

    if (Array.from(w).length < 2 || seen.has(w)) {
      continue;
    }
    seen.add(w);
    out.push(w);
  }

  return out;
}

function keywordHits(error: ChatDigestError, keywords: string[]): number {
  if (!keywords.length) {
    return 0;
  }
  const hay = [error.cluster ?? '', error.component ?? '', error.namespace ?? '', error.node ?? '', error.pattern ?? '']
    .join(' ')
    .toLowerCase();
  let hits = 0;

  for (const k of keywords) {
    if (hay.includes(k)) {
      hits++;
    }
  }

  return hits;
}

function severityRank(severity: string): number {
  switch (severity.toLowerCase()) {
    case 'critical':
      return 0;
    case 'error':
      return 1;
    case 'warning':
      return 2;
    default:
      return 3;
  }
}

function seenMs(value: string): number {
  const ms = Date.parse(value);

  return Number.isNaN(ms) ? 0 : ms;
}

function digestJSON(digest: ChatDigest, selection: PromptSelection): string {
  return JSON.stringify({
    runId: digest.runId,
    generatedAt: digest.generatedAt,
    rancher: digest.rancher,
    clusters: selection.clusters,
    errors: selection.errors
  });
}

function estimateTokens(value: string): number {
  return Math.ceil(Array.from(value).length / TOKEN_RUNES);
}

// trimOneSampleLine shortens the sample of the most droppable error (the
// selection is ranked best-first, so this is the last one still carrying
// lines) and says whether anything was shortened.
function trimOneSampleLine(errors: ChatDigestError[]): boolean {
  for (let i = errors.length - 1; i >= 0; i--) {
    const sample = errors[i].sample;

    if (Array.isArray(sample) && sample.length > 0) {
      errors[i].sample = sample.slice(0, -1);
      return true;
    }
  }

  return false;
}

function fitSelection(selection: PromptSelection, digest: ChatDigest): void {
  while (estimateTokens(digestJSON(digest, selection)) > PROMPT_BUDGET_TOKENS) {
    if (trimOneSampleLine(selection.errors)) {
      continue;
    }
    if (!selection.errors.length) {
      // Nothing left to drop and the clusters and failed checks alone are
      // still over budget; send what there is.
      return;
    }
    selection.errors.pop();
    selection.omitted++;
  }
}

// selectForPrompt applies §6.2: clusters → keyword and component match →
// severity → recency → count; sample shortening before whole errors are dropped
// from the tail.
function selectForPrompt(digest: ChatDigest, want: string[], question: string): PromptSelection {
  const set = new Set(want || []);
  const clusters = (digest.clusters ?? []).filter((c) => set.size === 0 || set.has(c.id));
  const errors = (digest.errors ?? [])
    .filter((e) => set.size === 0 || set.has(e.cluster))
    .map((e) => ({
      ...e,
      sample: Array.isArray(e.sample) ? e.sample.slice() : e.sample
    }));
  const keywords = questionKeywords(question);

  errors.sort((a, b) => {
    const ka = keywordHits(a, keywords);
    const kb = keywordHits(b, keywords);

    if (ka !== kb) {
      return kb - ka;
    }
    const ra = severityRank(a.severity);
    const rb = severityRank(b.severity);

    if (ra !== rb) {
      return ra - rb;
    }
    const ta = seenMs(a.lastSeen);
    const tb = seenMs(b.lastSeen);

    if (ta !== tb) {
      return tb - ta;
    }
    if (a.count !== b.count) {
      return b.count - a.count;
    }

    return a.id < b.id ? -1 : a.id > b.id ? 1 : 0;
  });

  const selection: PromptSelection = {
    clusters,
    clusterIDs: clusters.map((c) => c.id),
    errors,
    omitted: 0
  };

  fitSelection(selection, digest);

  return selection;
}

function buildMessages(
  question: string,
  history: ChatHistoryTurn[],
  digest: ChatDigest,
  selection: PromptSelection
): LlmChatMessage[] {
  const messages: LlmChatMessage[] = [{ role: 'system', content: SYSTEM_PROMPT }];

  for (const turn of history) {
    messages.push({ role: turn.role, content: turn.content });
  }

  let user = `digest:\n${digestJSON(digest, selection)}`;

  if (selection.omitted > 0) {
    user += `\n\n${selection.omitted} more were omitted for capacity.`;
  }
  user += `\n\nQuestion: ${question}`;
  messages.push({ role: 'user', content: user });

  return messages;
}

// prepareAnswer builds the OpenAI-compatible request and the answer meta for
// one question: §6.2 selection, §6.3 messages, §6.5 options, and meta.cited.
export function prepareAnswer(
  question: string,
  digest: ChatDigest,
  history: ChatHistoryTurn[],
  truncated: boolean,
  model: string,
  clusters?: string[]
): { request: LlmChatRequest; meta: ChatAnswerMeta } {
  const selection = selectForPrompt(digest, clusters || [], question);
  const request: LlmChatRequest = {
    model,
    messages: buildMessages(question, history, digest, selection),
    stream: true,
    temperature: 0,
    tools: CHAT_TOOLS
  };
  const meta: ChatAnswerMeta = {
    cited: selection.errors.map((e) => e.id),
    errorsUsed: selection.errors.length,
    errorsOmitted: selection.omitted,
    truncated,
    run: digest.runId,
    clusters: selection.clusterIDs
  };

  return { request, meta };
}

// healthz always answers 200; the UI decides from the body (§5.1). It is about the
// bundle store; fetchRelayStatus tells whether the Liz API is configured and answers.
export type ChatHealth = {
  ok: boolean;
  store: string;
  version: string;
};

export async function fetchChatHealth(): Promise<ChatHealth> {
  return getJson(`${CHAT_BACKEND_URL}healthz`);
}

// What the relay says about its settings. No model and no error means that the Liz API is
// not configured; an error with an empty text means that the relay does not answer.
export type RelayStatus = {
  model: string;
  error: string | null;
};

// fetchRelayStatus asks the relay for the model of the Liz API.
export async function fetchRelayStatus(): Promise<RelayStatus> {
  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(), PROBE_TIMEOUT_MS);

  try {
    const response = await fetch(`${CHAT_BACKEND_URL}models`, {
      headers: { Accept: 'application/json' },
      credentials: 'same-origin',
      signal: controller.signal
    });

    if (!response.ok) {
      return { model: '', error: await relayErrorMessage(response) };
    }
    const body = await response.json();

    if (!Array.isArray(body?.data)) {
      return { model: '', error: '' };
    }

    return { model: body.data[0]?.id || '', error: null };
  } catch {
    // Unreachable or timed out; the caller shows inference offline.
    return { model: '', error: '' };
  } finally {
    clearTimeout(timer);
  }
}

type StreamedToolCall = {
  id: string;
  type: string;
  function: {
    name: string;
    arguments: string;
  };
  extra_content?: unknown;
};

// The calls of one response in order of arrival, with the index each came under.
type StreamedToolCalls = { index: number; call: StreamedToolCall }[];

function isCompleteJson(text: string): boolean {
  try {
    JSON.parse(text);

    return true;
  } catch {
    return false;
  }
}

// Whether raw begins a call of its own rather than continuing `call`. Gemini
// sends each parallel call whole, and may leave out its index or its id, so
// they can all look like more of the first one.
function startsNewCall(call: StreamedToolCall, raw: any): boolean {
  if (call.id && typeof raw.id === 'string' && raw.id) {
    return raw.id !== call.id;
  }

  return !!raw.function?.name && !!call.function.name && isCompleteJson(call.function.arguments);
}

function addToolCallDelta(calls: StreamedToolCalls, raw: any, fallbackIndex: number): void {
  if (!raw || typeof raw !== 'object') {
    return;
  }
  const rawIndex = raw.index;
  const index =
    typeof rawIndex === 'number' && Number.isFinite(rawIndex) && rawIndex >= 0 ? Math.floor(rawIndex) : fallbackIndex;
  let call = calls.filter((c) => c.index === index).pop()?.call;

  if (!call || startsNewCall(call, raw)) {
    call = { id: '', type: 'function', function: { name: '', arguments: '' } };
    calls.push({ index, call });
  }
  if (raw.extra_content) {
    call.extra_content = raw.extra_content;
  }
  if (typeof raw.id === 'string' && raw.id) {
    call.id = raw.id;
  }
  if (typeof raw.type === 'string' && raw.type) {
    call.type = raw.type;
  }
  const fn = raw.function;

  if (fn && typeof fn === 'object') {
    if (typeof fn.name === 'string' && fn.name) {
      call.function.name += fn.name;
    }
    if (typeof fn.arguments === 'string') {
      call.function.arguments += fn.arguments;
    } else if (fn.arguments !== undefined && fn.arguments !== null) {
      call.function.arguments += JSON.stringify(fn.arguments);
    }
  }
}

function collectToolCallList(calls: StreamedToolCalls, list: any[]): void {
  list.forEach((raw: any, position: number) => addToolCallDelta(calls, raw, position));
}

function streamedToolCalls(calls: StreamedToolCalls): StreamedToolCall[] {
  // The sort is stable, so calls under one index stay in order of arrival.
  return [...calls].sort((a, b) => a.index - b.index).map((c) => c.call);
}

// The approver of one answer: it puts each request into message.approvals and
// waits for the page to call decide. Reads of the same object within the answer
// share one decision; the next question asks again. An abort rejects the wait.
export function createApprover(message: ChatMessage, signal: AbortSignal): KubectlApprover {
  const decisions = new Map<string, Promise<boolean>>();

  return (request) => {
    const id = [request.clusterId, request.kind, request.namespace, request.name].join('/');
    let decision = decisions.get(id);

    if (!decision) {
      decision = new Promise<boolean>((resolve, reject) => {
        const close = () => {
          signal.removeEventListener('abort', onAbort);
          message.approvals = (message.approvals || []).filter((approval) => approval.id !== id);
        };
        const onAbort = () => {
          close();
          reject(new ChatError('cancelled', 'reset'));
        };

        if (signal.aborted) {
          onAbort();

          return;
        }
        signal.addEventListener('abort', onAbort);
        message.approvals = [
          ...(message.approvals || []),
          {
            ...request,
            id,
            decide: (allowed) => {
              close();
              resolve(allowed);
            }
          }
        ];
      });
      decisions.set(id, decision);
    }

    return decision;
  };
}

let lastCaseId = 0;

// The proposer of one answer: it puts each case into message.pendingCases and waits for the
// page to call finish. They are part of the conversation, so a case still waits when the
// user comes back from another page. An abort rejects the wait.
export function createCaseProposer(message: ChatMessage, signal: AbortSignal): CaseProposer {
  return (description) =>
    new Promise<CaseOutcome>((resolve, reject) => {
      const id = ++lastCaseId;
      const close = () => {
        signal.removeEventListener('abort', onAbort);
        message.pendingCases = (message.pendingCases || []).filter((pending) => pending.id !== id);
      };
      const onAbort = () => {
        close();
        reject(new ChatError('cancelled', 'reset'));
      };

      if (signal.aborted) {
        onAbort();

        return;
      }
      signal.addEventListener('abort', onAbort);
      message.pendingCases = [
        ...(message.pendingCases || []),
        {
          id,
          description,
          finish: (outcome) => {
            close();
            if (outcome.caseNumber !== undefined) {
              message.createdCases = [...(message.createdCases || []), outcome.caseNumber];
            }
            resolve(outcome);
          },
          reportBundles: (text) => {
            // The same proxy as in the data of the page, so that the page sees the new message
            const messages = reactive(conversation) as ChatMessage[];

            // Not after a reset: the case belongs to a conversation that is gone
            if (messages.includes(message)) {
              messages.push({ role: 'assistant', content: text });
            }
          }
        }
      ];
    });
}

// streamChatAnswer streams the chat/completions responses of the relay through
// the browser fetch and relays each content delta to onDelta. It runs a tool loop:
// when the model returns tool_calls, each call is executed (the kubectl ones only
// against allowedClusterIds), the results are appended as tool messages, and the completion is requested again
// until a final answer streams or the tool limits ask for one. It returns
// the finish_reason of the final response (or stop when the endpoint closes
// without one) and throws a ChatError with the §5.3 code on failure or timeout.
// onToolCall gets the console's line about every finished tool call.
// The time the user takes to answer approve or proposeCase does not count towards the timeout.
export async function streamChatAnswer(
  request: LlmChatRequest,
  controller: AbortController,
  // eslint-disable-next-line no-unused-vars
  onDelta: (text: string) => void,
  allowedClusterIds?: string[],
  approve?: KubectlApprover,
  // eslint-disable-next-line no-unused-vars
  onToolCall?: (line: string) => void,
  proposeCase?: CaseProposer
): Promise<string> {
  const url = `${CHAT_BACKEND_URL}chat/completions`;
  let timedOut = false;
  let timer: ReturnType<typeof setTimeout> | undefined;
  let remainingMs = LLM_TIMEOUT_MS;
  let startedAt = 0;
  let waiting = 0;

  const startTimer = () => {
    startedAt = Date.now();
    timer = setTimeout(() => {
      timedOut = true;
      controller.abort();
    }, remainingMs);
  };
  const pauseTimer = () => {
    clearTimeout(timer);
    remainingMs = Math.max(0, remainingMs - (Date.now() - startedAt));
  };

  startTimer();

  // Several requests can wait for the user at once; the clock runs again after the last one
  const untimed = async <T>(wait: () => Promise<T>): Promise<T> => {
    if (waiting++ === 0) {
      pauseTimer();
    }
    try {
      return await wait();
    } finally {
      if (--waiting === 0 && !controller.signal.aborted) {
        startTimer();
      }
    }
  };
  const approveUntimed: KubectlApprover | undefined = approve && ((approval) => untimed(() => approve(approval)));
  const proposeCaseUntimed: CaseProposer | undefined =
    proposeCase && ((description) => untimed(() => proposeCase(description)));

  const abortError = (): ChatError => {
    if (timedOut) {
      return new ChatError('llm_timeout', `the completion timed out after ${LLM_TIMEOUT_MS}ms`);
    }

    return new ChatError('cancelled', 'reset');
  };

  try {
    const messages = request.messages.slice();
    let toolRound = 0;
    let toolCallCount = 0;
    let limitReached = false;

    while (true) {
      const body: LlmChatRequest = { ...request, messages };

      if (limitReached) {
        // tool_choice 'none' is not enough: Gemini called tools regardless
        delete body.tools;
      }
      let response: Response;

      try {
        response = await fetch(url, {
          method: 'POST',
          credentials: 'same-origin',
          headers: { 'Content-Type': 'application/json', Accept: 'text/event-stream' },
          body: JSON.stringify(body),
          signal: controller.signal
        });
      } catch (err: any) {
        if (controller.signal.aborted) {
          throw abortError();
        }
        throw new ChatError(
          'llm_unreachable',
          `the LLM endpoint ${url} is not reachable: ${err?.message || String(err)}`
        );
      }

      if (!response.ok) {
        const reason = await relayErrorMessage(response);

        if (controller.signal.aborted) {
          throw abortError();
        }
        throw new ChatError('internal', reason || `the LLM endpoint answered ${response.status}`);
      }
      if (!response.body) {
        throw new ChatError('internal', 'the LLM answer has no stream body');
      }

      const reader = response.body.getReader();
      const decoder = new TextDecoder('utf-8');
      let buffer = '';
      let finish = '';
      let done = false;
      let content = '';
      const calls: StreamedToolCalls = [];

      const processLine = (rawLine: string) => {
        const line = rawLine.replace(/\r$/, '');

        if (!line.startsWith('data:')) {
          return;
        }
        const data = line.slice(5).trim();

        if (!data) {
          return;
        }
        if (data === '[DONE]') {
          done = true;
          return;
        }
        let chunk: any;

        try {
          chunk = JSON.parse(data);
        } catch (err: any) {
          throw new ChatError('internal', `the LLM stream carries unreadable JSON: ${err?.message || String(err)}`);
        }
        if (chunk?.error) {
          throw new ChatError('internal', `the LLM endpoint: ${chunk.error.message || JSON.stringify(chunk.error)}`);
        }
        const choices = Array.isArray(chunk?.choices) ? chunk.choices : [];

        for (const choice of choices) {
          const delta = choice?.delta;

          if (delta) {
            const text = delta.content;

            if (typeof text === 'string' && text) {
              content += text;
              onDelta(text);
            }
            if (Array.isArray(delta.tool_calls)) {
              collectToolCallList(calls, delta.tool_calls);
            }
          } else if (choice?.message) {
            // Non-streaming responses carry the message instead of deltas.
            const message = choice.message;

            if (typeof message.content === 'string' && message.content) {
              content += message.content;
              onDelta(message.content);
            }
            if (Array.isArray(message.tool_calls)) {
              collectToolCallList(calls, message.tool_calls);
            }
          }
          if (typeof choice?.finish_reason === 'string' && choice.finish_reason) {
            finish = choice.finish_reason;
          }
        }
      };

      try {
        while (!done) {
          const { done: streamDone, value } = await reader.read();

          if (streamDone) {
            break;
          }
          buffer += decoder.decode(value, { stream: true });
          let index;

          while ((index = buffer.indexOf('\n')) !== -1) {
            const line = buffer.slice(0, index);

            buffer = buffer.slice(index + 1);
            processLine(line);
            if (done) {
              break;
            }
          }
        }
        buffer += decoder.decode();
        if (!done && buffer) {
          processLine(buffer.split('\n')[0]);
        }
        if (done) {
          reader.cancel().catch(() => {});
        }
      } catch (err: any) {
        if (err instanceof ChatError) {
          throw err;
        }
        if (controller.signal.aborted) {
          throw abortError();
        }
        throw new ChatError('internal', `the LLM stream broke: ${err?.message || String(err)}`);
      }

      const toolCalls = streamedToolCalls(calls);

      if (!toolCalls.length) {
        return finish || 'stop';
      }

      if (limitReached) {
        // Asked to answer without tools, and it called them again
        if (content) {
          return finish || 'stop';
        }
        throw new ChatError(
          'internal',
          `the model kept requesting tools after the limit of ${TOOL_LIMITS.rounds} rounds or ${TOOL_LIMITS.calls} calls`
        );
      }
      const allowedCalls = Math.max(0, TOOL_LIMITS.calls - toolCallCount);

      toolRound++;
      toolCallCount += toolCalls.length;
      limitReached = toolRound >= TOOL_LIMITS.rounds || toolCallCount >= TOOL_LIMITS.calls;

      const normalizedToolCalls = toolCalls.map((call, index) => ({
        id: call.id || `call_${toolRound}_${index}`,
        type: call.type || 'function',
        function: {
          name: call.function.name,
          arguments: call.function.arguments
        },
        ...(call.extra_content ? { extra_content: call.extra_content } : {})
      }));

      messages.push({
        role: 'assistant',
        content,
        tool_calls: normalizedToolCalls
      });

      const runTool = (call: { name: string; arguments: string }): Promise<string> => {
        if (call.name === CASE_TOOL_NAME) {
          return executeCaseToolCall(call, proposeCaseUntimed);
        }

        return isNotesTool(call.name)
          ? executeNotesToolCall(call, controller.signal)
          : executeKubectlToolCall(call, allowedClusterIds, controller.signal, approveUntimed);
      };
      const results = await Promise.all(
        // Every call needs a result, the ones over the limit as well
        normalizedToolCalls.map((call, index) => (index < allowedCalls ? runTool(call.function) : TOOL_LIMIT_RESULT))
      );

      if (controller.signal.aborted) {
        throw abortError();
      }

      normalizedToolCalls.forEach((call, index) => {
        messages.push({
          role: 'tool',
          tool_call_id: call.id,
          content: results[index]
        });
        // The only trace of what the model read when an answer goes wrong
        // Not the description of a case, which is long
        const args = call.function.name === CASE_TOOL_NAME ? '' : ` ${call.function.arguments}`;
        const line =
          `Liz tool round ${toolRound}: ${call.function.name}${args} -> ` +
          (results[index].startsWith('error:') ? results[index] : `${results[index].length} chars`);

        console.info(line);
        onToolCall?.(line);
      });
      if (limitReached) {
        messages.push({ role: 'user', content: TOOL_LIMIT_PROMPT });
      }
    }
  } finally {
    clearTimeout(timer);
  }
}

// The LLM-facing create_support_case tool. The AI only writes the description: the page opens
// the case dialog with it, and the user corrects, checks and sends it, or closes the dialog.

export const CASE_TOOL_NAME = 'create_support_case';

export const CASE_TOOL = {
  type: 'function',
  function: {
    name: CASE_TOOL_NAME,
    description:
      'Propose a support case. Call it only when the user asks to create or open a case. ' +
      'It shows the description to the user, who edits it and then creates the case or not; ' +
      'the result says which, with the case number. ' +
      'In the same dialog the user can choose to have log bundles collected and attached to the case; you cannot attach them. ' +
      'Do not ask for a confirmation in the chat first.',
    parameters: {
      type: 'object',
      properties: {
        description: {
          type: 'string',
          description:
            'The description, for support engineers who have not seen this conversation, in the language of the user. ' +
            'Plain text, not Markdown: each section title on its own line, and lists with "- ". ' +
            'Use these sections in this order, and leave out one there are no facts for: Problem, Environment, ' +
            'Symptoms and errors, What was checked, Possible cause (not verified), Information still needed. ' +
            'Use only facts from the conversation, the digest and the tool results; never invent a symptom, a time, an impact or a ' +
            'step somebody took, and put your own conclusions under the possible cause only. ' +
            'In Environment give the versions of Rancher and of the clusters the problem concerns. ' +
            'Quote the few error messages and log lines that matter exactly. ' +
            'Write <removed> in place of passwords, tokens, keys and other credentials, and do not use E<id> citations. ' +
            'At most 32000 characters.'
        }
      },
      required: ['description']
    }
  }
};

/** What became of a proposed case; without a number it was not created */
export type CaseOutcome = {
  caseNumber?: number;
  /** Why the last attempt to create it failed */
  error?: string | null;
  /** Set when the user chose to attach log bundles: what, and whether the collection has started */
  bundles?: { started: boolean; label: string };
};

/** Shows the description to the user, and waits until the case is created or refused */
// eslint-disable-next-line no-unused-vars
export type CaseProposer = (description: string) => Promise<CaseOutcome>;

export async function executeCaseToolCall(call: { arguments: string }, propose?: CaseProposer): Promise<string> {
  let description: unknown;

  try {
    description = JSON.parse(call.arguments)?.description;
  } catch {
    return 'error: the arguments are not valid JSON';
  }
  if (typeof description !== 'string' || !description.trim()) {
    return 'error: description is required';
  }
  if (!propose) {
    return 'error: a case cannot be created here';
  }
  const { caseNumber, error, bundles } = await propose(description.trim());

  if (caseNumber !== undefined) {
    let attached = 'No log bundles were attached.';

    if (bundles?.started) {
      attached =
        `The user chose to attach log bundles (${bundles.label}). They are being collected and uploaded now, which takes some minutes; ` +
        'the top of this page shows the progress. Do not say that they are attached already; a message in this chat will tell the user the result.';
    } else if (bundles) {
      attached =
        'The user chose to attach log bundles, but they could not be collected because another collection is running. ' +
        'They can be added later with Upload to Case on the Log Downloads page. Tell the user this.';
    }

    return (
      `The user created the case. Its number is ${caseNumber}. Tell the user the number, and that this feature is being tested: ` +
      'the case does not reach SUSE Support. The user may have changed the description. ' +
      attached
    );
  }
  if (error) {
    return (
      `The user closed the dialog after creating the case failed: ${error}. ` +
      'Tell the user this reason. Do not propose the case again unless the user asks.'
    );
  }

  return 'The user closed the dialog, and no case was created. Say so. Do not propose the case again unless the user asks.';
}

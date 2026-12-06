// One "subagent" = one Claude conversation with its own system prompt and its own tool set,
// run in a manual tool-use loop until it calls its submit tool.
//
// Why a manual loop on the Messages API rather than a hosted agent:
//  - the tools must act on a local git worktree and run the local Jest/Cypress setup;
//  - the write and run limits are enforced in our own tool code (lib/tools.mjs), which is
//    simplest when we own the loop;
//  - it uses the same SDK version and request shape as tools/ai-review/review.mjs, which the
//    team already runs.
//
// Each subagent finishes by calling a "submit_*" tool whose input is the structured result
// (test plan, written tests, triage verdicts). Forced tool_choice is not available on
// claude-opus-5-5, so the system prompt tells the model to finish with that tool, and the loop
// reminds it if it stops without calling it.

import Anthropic from '@anthropic-ai/sdk';
import { checkSchema } from './policy.mjs';

export const MODEL = process.env.ADLC_MODEL || 'claude-opus-5-5';
const EFFORT = process.env.ADLC_EFFORT || 'high';
const MAX_TOKENS = 64_000;
// Server-side refusal fallback: if the model declines a request, the API retries it on a
// fallback model inside the same call (the same setting tools/ai-review uses).
const FALLBACK_BETA = 'server-side-fallback-2026-07-01';

// Usage is summed across every subagent call so the report can show what a run cost.
export const usageTotals = { input: 0, output: 0, cacheRead: 0, cacheWrite: 0, requests: 0 };

function addUsage(usage) {
  if (!usage) return;
  usageTotals.input += usage.input_tokens ?? 0;
  usageTotals.output += usage.output_tokens ?? 0;
  usageTotals.cacheRead += usage.cache_read_input_tokens ?? 0;
  usageTotals.cacheWrite += usage.cache_creation_input_tokens ?? 0;
  usageTotals.requests += 1;
}

// name:      label for logs ("planner", "backend-writer", ...)
// system:    the subagent's system prompt
// prompt:    the first user message (the task, with untrusted input wrapped in tags)
// toolbox:   from createToolbox(); includes the submit tool
// finalTool: name of the submit tool
// validate:  optional extra check of the submitted result; returns a list of problems, and a
//            non-empty list is sent back to the model as an error so it can fix and resubmit
// maxTurns:  cap on API round trips for this subagent
export async function runSubagent({ client, name, system, prompt, toolbox, finalTool, validate, maxTurns = 40, log }) {
  const messages = [{ role: 'user', content: prompt }];
  let reminders = 0;
  let streamRetries = 0;

  for (let turn = 1; turn <= maxTurns; turn += 1) {
    let message;
    try {
      const stream = client.beta.messages.stream({
        model: MODEL,
        max_tokens: MAX_TOKENS,
        betas: [FALLBACK_BETA],
        fallbacks: 'default',
        output_config: { effort: EFFORT },
        // The system prompt and tool list are identical on every turn; automatic caching lets
        // each turn reuse the previous turn's prefix instead of paying for it again.
        cache_control: { type: 'ephemeral' },
        system,
        tools: toolbox.definitions,
        messages,
      });
      message = await stream.finalMessage();
      streamRetries = 0;
    } catch (err) {
      // With eager_input_streaming the SDK rejects here when a tool input could not be parsed
      // at all, and a dropped connection also lands here. Both are retried a couple of times.
      // Real API errors (auth, rate limit, bad request) are not retried here: the SDK already
      // retries what can be retried, so they are passed up.
      if (err instanceof Anthropic.APIError || streamRetries >= 2) throw err;
      streamRetries += 1;
      log(`  [${name}] stream failed (${err.message}); retrying the turn`);
      turn -= 1;
      continue;
    }
    addUsage(message.usage);

    if (message.stop_reason === 'refusal') {
      throw new Error(`${name}: the model declined the request (${message.stop_details?.category ?? 'no category'})`);
    }
    if (message.stop_reason === 'max_tokens') {
      // A tool call cut off by max_tokens usually still parses as a smaller object, so never run it.
      throw new Error(`${name}: response hit max_tokens (${MAX_TOKENS}); a tool input may be truncated`);
    }

    // Append the assistant turn exactly as received (thinking and fallback blocks included).
    // The history is only ever appended to, never edited, which keeps the prompt cache valid
    // and is what the API expects when it checks replayed thinking blocks.
    messages.push({ role: 'assistant', content: message.content });

    const toolUses = message.content.filter((b) => b.type === 'tool_use');
    if (!toolUses.length) {
      if (reminders >= 2) throw new Error(`${name}: stopped without calling ${finalTool}`);
      reminders += 1;
      messages.push({ role: 'user', content: `Finish by calling the ${finalTool} tool with your result.` });
      continue;
    }

    // Tools run one at a time, in order: writes and test runs must not race each other.
    // All results go back in ONE user message, as the API expects for parallel tool calls.
    const results = [];
    let submitted = null;
    for (const block of toolUses) {
      if (block.name !== finalTool) {
        results.push(await toolbox.execute(block));
        continue;
      }
      const problems = [
        ...checkSchema(toolbox.schemas.get(finalTool), block.input),
        ...(validate ? validate(block.input) : []),
      ];
      if (problems.length) {
        results.push({
          type: 'tool_result',
          tool_use_id: block.id,
          is_error: true,
          content: `Not accepted. Fix these problems and call ${finalTool} again:\n- ${problems.join('\n- ')}`,
        });
      } else {
        submitted = block.input;
        results.push({ type: 'tool_result', tool_use_id: block.id, content: 'Accepted.' });
      }
    }
    messages.push({ role: 'user', content: results });
    if (submitted) {
      log(`  [${name}] submitted after ${turn} turn(s)`);
      return submitted;
    }
  }
  throw new Error(`${name}: did not finish within ${maxTurns} turns`);
}

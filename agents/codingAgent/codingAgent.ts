import { query, type SDKResultMessage } from '@anthropic-ai/claude-agent-sdk';
import { fileURLToPath } from 'node:url';
import { CLAUDE_API_KEY } from '../../config/claudeAi.js';
import frontendAgent from './subagents/frontendAgent.js';
import backendAgent from './subagents/backendAgent.js';

// Set the working directory to the project root
const workspacePath = fileURLToPath(new URL('../../', import.meta.url));

export async function runCodingAgent(
  implementationPlan: string,
): Promise<SDKResultMessage | undefined> {
  const plan = implementationPlan.trim();
  if (!plan) {
    throw new Error('Missing Implementation plan');
  }

  let result: SDKResultMessage | undefined;
  for await (const message of query({
    prompt: `Implement the following implementation plan:\n\n${plan}`,
    options: {
      env: {
        ...process.env,
        ANTHROPIC_API_KEY: CLAUDE_API_KEY,
      },
      model:'claude-sonnet-5-5',
      cwd: workspacePath,
      tools: ['Read', 'Glob', 'Grep', 'Edit', 'Write', 'Agent'],
      allowedTools: ['Read', 'Glob', 'Grep', 'Agent'],
      permissionMode: 'acceptEdits',
      systemPrompt: `You are an Coding Agent.
Implement the supplied plan by making actual code changes.
Delegate frontend work to frontend-agent and backend work to backend-agent when needed.
Wait for delegated work to finish, then integrate the changes.
Summarize changed files, validation results, and remaining issues.
Include one plain-text line "SUMMARY: <a short description of the implemented changes>" for the PR summary.
End your reply with one line "COMMIT: <what was changed>", under 50 characters, as plain text without markdown,
describing the actual code changes.`,
      agents: {
        'frontend-agent': frontendAgent,
        'backend-agent': backendAgent,
      },
    },
  })) {
    if (message.type === 'assistant' && message.message?.content) {
      for (const block of message.message.content) {
        if ('text' in block) {
          console.log(block.text);
        } else if ('name' in block) {
          console.log(`Tool: ${block.name}`);
        }
      }
    } else if (message.type === 'result') {
      result = message;
      console.log(`Done: ${message.subtype}`);
    }
  }
  return result;
}

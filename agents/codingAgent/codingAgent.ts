import { query } from '@anthropic-ai/claude-agent-sdk';
import { readFile } from 'node:fs/promises';
import { fileURLToPath } from 'node:url';
import { CLAUDE_API_KEY } from '../../config/claudeAi.js';
import frontendAgent from './subagents/frontendAgent.js';
import backendAgent from './subagents/backendAgent.js';

// Use a local sample implementation plan until the Planning Agent and Orchestrator are ready.
const implementationPlan = (await readFile(
  new URL('./implementationPlan.md', import.meta.url),
  'utf8',
)).trim();

if (!implementationPlan) {
  throw new Error('Missing Implementation plan');
}

// Set the working directory to the project root
const workspacePath = fileURLToPath(new URL('../../', import.meta.url));

for await (const message of query({
  prompt: `Implement the following implementation plan:\n\n${implementationPlan}`,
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
Summarize changed files, validation results, and remaining issues.`,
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
    console.log(`Done: ${message.subtype}`);
  }
}

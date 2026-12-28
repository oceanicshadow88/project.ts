// Coordinates the agents and controls the ADLC workflow.
import { connectMcpClient, type Ticket } from '../clients/mcpClient';
import { runCodingAgent } from '../agents/codingAgent/codingAgent';
import { runTestingAgent } from '../agents/testingAgent/testingAgent';
import { execFileSync } from 'node:child_process';
import { mkdir, mkdtemp, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { fileURLToPath } from 'node:url';
import path from 'node:path';

const repoRoot = fileURLToPath(new URL('../', import.meta.url));

const git = (...args: string[]): string =>
  execFileSync('git', args, { cwd: repoRoot, encoding: 'utf8' }).trim();

// Runs a GitHub CLI command in the repo; prompts are disabled so the workflow never waits for input
const gh = (...args: string[]): string => execFileSync('gh', args, {
  cwd: repoRoot,
  encoding: 'utf8',
  env: { ...process.env, GH_PROMPT_DISABLED: '1' },
}).trim();

// Creates bug/<key> for bug tickets, feature/<key> for all others, from the latest origin/develop
function createBranch(ticket: Ticket): string {
  // Uncommitted changes would be carried onto the new branch and mixed with the agents' work
  if (git('status', '--porcelain')) {
    throw new Error('Working tree is not clean. Commit or stash your changes first.');
  }
  const prefix = ticket.type?.toLowerCase() === 'bug' ? 'bug' : 'feature';
  const branch = `${prefix}/${ticket.key}`;
  git('fetch', '--no-tags', 'origin', 'develop');
  // Fails if the branch already exists, so earlier work is never overwritten
  git('switch', '--create', branch, '--no-track', 'origin/develop');
  return branch;
}

// Commits everything the agents changed as "<ticket key>: <what was changed>"
function commitChanges(ticket: Ticket, agentReply: string): void {
  // createBranch required a clean tree, so every change here comes from this run
  git('add', '--all');
  if (!git('status', '--porcelain')) {
    console.log('No changes to commit.');
    return;
  }
  // The coding agent ends its reply with a "COMMIT:" line
  const summary = agentReply.match(/^\s*COMMIT:[ \t]*(\S.*)$/m)?.[1] ?? ticket.title;
  const message = `${ticket.key}: ${summary.replace(/\s+/g, ' ').trim()}`;
  git('commit', '--message', message);
  console.log(`Committed: ${message}`);
}

async function pushAndCreatePr(ticket: Ticket, branch: string): Promise<string | undefined> {
  if (git('branch', '--show-current') !== branch) {
    throw new Error(`Expected branch ${branch} before publishing.`);
  }
  if (git('rev-list', '--count', 'origin/develop..HEAD') === '0') {
    console.log('No commits ahead of origin/develop; skipping push and PR.');
    return;
  }

  const repository = git('remote', 'get-url', 'origin');
  // Never force-push or publish another branch.
  git('push', '--set-upstream', 'origin', `HEAD:refs/heads/${branch}`);

  const existing = JSON.parse(gh('pr', 'list', '--repo', repository,
    '--head', branch, '--base', 'develop', '--state', 'open', '--json', 'url')) as { url: string }[];
  if (existing.length > 0) {
    console.log(`Updated existing PR: ${existing[0].url}`);
    return existing[0].url;
  }

  const directory = await mkdtemp(path.join(tmpdir(), 'adlc-pr-'));
  try {
    const bodyPath = path.join(directory, 'body.md');
    const body = [
      `Ticket: ${ticket.key} — ${ticket.title}`,
      '',
      '## Changes',
      git('log', '--format=%s', 'origin/develop..HEAD'),
      '',
      'Planning and review agent integration is pending.',
    ].join('\n');
    await writeFile(bodyPath, body);
    const url = gh('pr', 'create', '--repo', repository, '--base', 'develop', '--head', branch,
      '--title', `${ticket.key}: ${ticket.title}`, '--body-file', bodyPath);
    console.log(`Created PR: ${url}`);
    return url;
  } finally {
    await rm(directory, { recursive: true, force: true });
  }
}

// Temporary: there is no planning agent yet, so the ticket itself is used as the plan.
const toPlan = (ticket: Ticket): string =>
  `${ticket.key}: ${ticket.title}\n\n${ticket.description}`;

export async function runWorkflow(ticketKey: string): Promise<void> {
  // Check the GitHub CLI login first, so a logged-out user is stopped before any work is done
  gh('auth', 'status');

  const mcp = await connectMcpClient();
  let ticket: Ticket;
  let branch: string;

  try {
    ticket = await mcp.getTicket(ticketKey);
    branch = createBranch(ticket);
    console.log(`Created branch ${branch}`);
    const updated = await mcp.updateTicketStatus(ticketKey, 'In Progress');
    console.log(`${updated.key} status: ${updated.status}`);
  } finally {
    await mcp.close();
  }

  // Temporary: replace with the planning agent's output once that agent exists
  const plan = toPlan(ticket);
  console.log(`Implementation plan:\n${plan}\n`);

  const result = await runCodingAgent(plan);
  if (result?.subtype !== 'success' || result.is_error) {
    throw new Error(`Coding agent failed: ${result?.subtype ?? 'no result'}`);
  }
  console.log(`Coding agent finished in ${result.num_turns} turns`);

  const report = await runTestingAgent({
    ticket: ticket.key,
    baseRef: 'origin/develop',
    criteria: [ticket.description.trim() || ticket.title],
    repoRoot,
  });
  const reportPath = path.join(repoRoot, '.adlc', ticketKey, 'test-report.json');
  await mkdir(path.dirname(reportPath), { recursive: true });
  await writeFile(reportPath, JSON.stringify(report, null, 2));
  console.log(`Testing agent ${report.status}: ${report.summary}\nReport: ${reportPath}`);

  // Temporary: frontend testing is off, so the testing agent marks UI-only criteria as untested
  // with this note. They are skipped; any other untested criterion is still a failure.
  const notPassed = report.criteria.filter((c) => c.status !== 'pass');
  const onlyFrontendSkipped = notPassed.every((c) =>
    c.status === 'untested' && /frontend testing is not available/i.test(c.notes));

  // An empty criteria list means nothing was tested, so it does not pass.
  if (report.bugs.length > 0 || report.criteria.length === 0 || !onlyFrontendSkipped) {
    throw new Error(`Testing agent did not pass. See ${reportPath}`);
  }
  if (notPassed.length > 0) console.log('Frontend testing skipped; continuing workflow.');

  commitChanges(ticket, result.result);
  const prUrl = await pushAndCreatePr(ticket, branch);
  if (prUrl) {
    const reviewMcp = await connectMcpClient();
    try {
      const updated = await reviewMcp.updateTicketStatus(ticketKey, 'Review');
      console.log(`${updated.key} status: ${updated.status}`);
    } finally {
      await reviewMcp.close();
    }
  }
}

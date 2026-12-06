// The tools the testing subagents can call, and their implementations.
//
// We use our own tools instead of a general shell because the limits are the safety model:
//  - every subagent can read the worktree (minus secrets and generated folders);
//  - only a writer can write, only inside its own area's test folders, and it cannot edit
//    existing spec files (it could otherwise "fix" a failing old test by weakening it);
//  - only a writer can run tests, only its own new specs, a limited number of times.
// Nothing here can run arbitrary commands, push, or touch source code.

import { execFileSync } from 'node:child_process';
import fs from 'node:fs';
import path from 'node:path';
import {
  AREAS,
  checkSchema,
  findDisabledTests,
  isReadable,
  isSpec,
  isWritable,
  resolveInRoot,
} from './policy.mjs';
import { formatRun, runArea } from './runners.mjs';

const MAX_LIST = 400;
const MAX_READ_LINES = 1500;
const MAX_SEARCH_LINES = 200;
const MAX_FILE_BYTES = 400_000;

// JSON schemas for the tools. `strict` would make the API enforce them, but we stream with
// eager_input_streaming (large test files arrive as they are written), which turns that
// enforcement off, so the same schemas are checked locally in execute() via checkSchema().
const READ_TOOLS = [
  {
    name: 'list_files',
    description:
      'List files (tracked, plus new files written in this run) under a directory of the repository. ' +
      'Use it to find existing tests, builders, fixtures and the source files of the change.',
    input_schema: {
      type: 'object',
      properties: {
        dir: { type: 'string', description: 'Repo-relative directory, e.g. "backend/test/__tests__". Use "." for the root.' },
      },
      required: ['dir'],
      additionalProperties: false,
    },
  },
  {
    name: 'read_file',
    description:
      'Read a text file with line numbers. Long files come back in parts; pass offset to continue.',
    input_schema: {
      type: 'object',
      properties: {
        path: { type: 'string', description: 'Repo-relative file path.' },
        offset: { type: 'integer', description: 'First line to return (1-based). Default 1.' },
      },
      required: ['path'],
      additionalProperties: false,
    },
  },
  {
    name: 'search_code',
    description:
      'Search the repository with an extended regular expression (git grep -E). Returns matching lines as path:line:text.',
    input_schema: {
      type: 'object',
      properties: {
        pattern: { type: 'string', description: 'Extended regular expression.' },
        dir: { type: 'string', description: 'Optional repo-relative directory to limit the search.' },
      },
      required: ['pattern'],
      additionalProperties: false,
    },
  },
];

const WRITE_TOOLS = [
  {
    name: 'write_test_file',
    description:
      'Create or overwrite a test file (the whole file content). Allowed only inside this area\'s test folders. ' +
      'Existing spec files cannot be changed; builders and fixtures can be extended.',
    input_schema: {
      type: 'object',
      properties: {
        path: { type: 'string', description: 'Repo-relative path of the test file.' },
        content: { type: 'string', description: 'The complete file content.' },
      },
      required: ['path', 'content'],
      additionalProperties: false,
    },
  },
  {
    name: 'run_tests',
    description:
      'Run spec files you wrote in this run and get the pass/fail result with failure messages. Calls are limited; ' +
      'run all your files together rather than one at a time.',
    input_schema: {
      type: 'object',
      properties: {
        files: { type: 'array', items: { type: 'string' }, minItems: 1, description: 'Spec files written in this run.' },
      },
      required: ['files'],
      additionalProperties: false,
    },
  },
];

// state is shared across every loop for one area (first write, then fix rounds), so a writer
// can keep editing the files it created, and the run_tests budget covers all its rounds.
export function createAreaState(area, runBudget) {
  return { area, created: new Set(), written: new Set(), runsLeft: runBudget };
}

// root:      the worktree
// areaState: null for read-only subagents (planner, triager), or the writer's area state
// finalTool: the subagent's "submit" tool definition; the loop ends when it is called
export function createToolbox({ root, areaState, finalTool, log }) {
  const definitions = [...READ_TOOLS, ...(areaState ? WRITE_TOOLS : []), finalTool].map((t) => ({
    ...t,
    eager_input_streaming: true,
  }));
  const schemas = new Map(definitions.map((t) => [t.name, t.input_schema]));

  const handlers = {
    list_files({ dir }) {
      const { rel } = resolveInRoot(root, dir === '.' ? '.' : dir);
      const args = ['ls-files', '--cached', '--others', '--exclude-standard'];
      if (rel !== '.') args.push('--', rel);
      const files = execFileSync('git', args, { cwd: root, encoding: 'utf8', maxBuffer: 64 * 1024 * 1024 })
        .split('\n')
        .filter((f) => f && isReadable(f));
      const shown = files.slice(0, MAX_LIST).join('\n');
      return files.length > MAX_LIST
        ? `${shown}\n[${files.length - MAX_LIST} more files not shown; list a narrower directory]`
        : shown || '(no files)';
    },

    read_file({ path: p, offset = 1 }) {
      const { rel, abs } = resolveInRoot(root, p);
      if (!isReadable(rel)) throw new Error(`${rel} may not be read (secrets or generated output)`);
      if (!fs.existsSync(abs) || !fs.statSync(abs).isFile()) throw new Error(`${rel} does not exist`);
      if (fs.statSync(abs).size > MAX_FILE_BYTES) throw new Error(`${rel} is too large to read; use search_code`);
      const lines = fs.readFileSync(abs, 'utf8').split('\n');
      const start = Math.max(1, offset);
      const end = Math.min(lines.length, start + MAX_READ_LINES - 1);
      const body = lines
        .slice(start - 1, end)
        .map((line, i) => `${String(start + i).padStart(5)}| ${line}`)
        .join('\n');
      const more = end < lines.length ? `\n[lines ${end + 1}-${lines.length} not shown; call again with offset ${end + 1}]` : '';
      return `${rel} (lines ${start}-${end} of ${lines.length})\n${body}${more}`;
    },

    search_code({ pattern, dir }) {
      const args = ['grep', '-n', '-I', '-E', '--untracked', '-e', pattern];
      if (dir) args.push('--', resolveInRoot(root, dir).rel);
      let out = '';
      try {
        out = execFileSync('git', args, { cwd: root, encoding: 'utf8', maxBuffer: 64 * 1024 * 1024 });
      } catch (err) {
        if (err.status === 1) return '(no matches)'; // git grep exits 1 when nothing matches
        throw new Error(`search failed: ${(err.stderr || err.message).toString().slice(0, 500)}`);
      }
      const hits = out.split('\n').filter((l) => l && isReadable(l.split(':')[0]));
      const shown = hits.slice(0, MAX_SEARCH_LINES).join('\n');
      return hits.length > MAX_SEARCH_LINES
        ? `${shown}\n[${hits.length - MAX_SEARCH_LINES} more matches not shown; narrow the pattern or dir]`
        : shown || '(no matches)';
    },

    write_test_file({ path: p, content }) {
      const { area } = areaState;
      const { rel, abs } = resolveInRoot(root, p);
      if (!isWritable(area, rel)) {
        throw new Error(
          `${rel} is outside the ${area} test folders. Allowed: ${AREAS[area].writable.map((r) => r.source).join('  ')}`,
        );
      }
      const exists = fs.existsSync(abs);
      if (exists && isSpec(area, rel) && !areaState.created.has(rel)) {
        throw new Error(`${rel} is an existing spec file and cannot be changed. Put new tests in a new spec file.`);
      }
      const disabled = findDisabledTests(content);
      if (disabled.length) {
        throw new Error(
          `Tests may not be skipped or focused (.only/.skip/.todo/xit). Offending line(s): ${disabled
            .map((d) => `${d.line}: ${d.text}`)
            .join(' | ')}`,
        );
      }
      fs.mkdirSync(path.dirname(abs), { recursive: true });
      fs.writeFileSync(abs, content);
      if (!exists) areaState.created.add(rel);
      areaState.written.add(rel);
      log(`  wrote ${rel}`);
      return `Wrote ${rel} (${content.split('\n').length} lines).`;
    },

    async run_tests({ files }) {
      const { area } = areaState;
      if (areaState.runsLeft <= 0) throw new Error('No test runs left. Submit your tests now.');
      const rels = files.map((f) => resolveInRoot(root, f).rel);
      const notOwn = rels.filter((r) => !isSpec(area, r) || !areaState.created.has(r));
      if (notOwn.length) throw new Error(`Only spec files you created in this run can be run: ${notOwn.join(', ')}`);
      areaState.runsLeft -= 1;
      log(`  running ${rels.length} ${area} spec(s) (${areaState.runsLeft} run(s) left)`);
      const result = await runArea(area, root, rels);
      return `${formatRun(result)}\n\n(${areaState.runsLeft} test run(s) left)`;
    },
  };

  // Runs one tool_use block and returns the tool_result block to send back.
  // Errors become is_error results so the model can correct itself; they never crash the run.
  async function execute(block) {
    const errors = checkSchema(schemas.get(block.name) ?? { type: 'object' }, block.input);
    if (!schemas.has(block.name)) errors.unshift(`unknown tool ${block.name}`);
    if (errors.length) {
      // Same shape the API docs recommend for eager-streamed input that did not validate.
      return {
        type: 'tool_result',
        tool_use_id: block.id,
        is_error: true,
        content: JSON.stringify({ INVALID_INPUT: errors, received: block.input }),
      };
    }
    try {
      return { type: 'tool_result', tool_use_id: block.id, content: await handlers[block.name](block.input) };
    } catch (err) {
      return { type: 'tool_result', tool_use_id: block.id, is_error: true, content: `Error: ${err.message}` };
    }
  }

  return { definitions, execute, schemas };
}

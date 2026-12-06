// Policy for the testing agent: which files it may read and write, which handoffs it
// accepts, and how model-supplied tool input is checked.
//
// Everything here is plain functions with no I/O apart from path resolution, so the rules can
// be unit-tested (lib/policy.test.mjs) without calling the API or touching git. The agent loop
// never trusts the model's own judgement about paths: every read and write goes through
// these functions first.

import fs from 'node:fs';
import path from 'node:path';

// ---------------------------------------------------------------------------------------------
// Areas: where each kind of test lives in this monorepo.
// ---------------------------------------------------------------------------------------------

// The testing agent may only ever write test code. Each area lists:
//   specPattern  - files that are test specs (new ones may be created, existing ones are frozen)
//   writable     - every path the writer for that area may create or edit (specs + helpers)
// Backend:  Jest + supertest suites in backend/test/__tests__, builders next to them, fixtures.
// Frontend: Cypress component tests, their JSON fixtures and the builder classes.
export const AREAS = {
  backend: {
    specPattern: /^backend\/test\/__tests__\/.+\.test\.(js|ts)$/,
    writable: [
      /^backend\/test\/__tests__\/.+\.test\.(js|ts)$/,
      /^backend\/test\/__tests__\/builders\/[A-Za-z0-9_-]+\.(js|ts)$/,
      /^backend\/test\/fixtures\/[A-Za-z0-9_-]+\.(js|ts|json)$/,
    ],
  },
  frontend: {
    specPattern: /^frontend\/cypress\/component\/.+\.cy\.(ts|tsx)$/,
    writable: [
      /^frontend\/cypress\/component\/.+\.cy\.(ts|tsx)$/,
      /^frontend\/cypress\/fixtures\/[A-Za-z0-9_-]+\.json$/,
      /^frontend\/cypress\/builder\/[A-Za-z0-9_-]+\.ts$/,
    ],
  },
};

export const AREA_NAMES = Object.keys(AREAS);

// True for any path the testing agent could legitimately produce, in any area. Used to split
// the coding agent's diff into "source under test" and "tests", and to audit the worktree.
export const isTestPath = (rel) => AREA_NAMES.some((a) => isWritable(a, rel));

export const isWritable = (area, rel) => AREAS[area].writable.some((re) => re.test(rel));

export const isSpec = (area, rel) => AREAS[area].specPattern.test(rel);

export const areaOf = (rel) => AREA_NAMES.find((a) => isWritable(a, rel)) ?? null;

// ---------------------------------------------------------------------------------------------
// Reads: the subagents may read most of the repo, but never secrets or generated output.
// ---------------------------------------------------------------------------------------------

// backend/.env and frontend/.env.local exist in developers' working trees. The worktree the
// agent runs in is a fresh checkout, so they are normally absent there, but the rule is
// enforced anyway in case someone commits one. *.example files hold no secrets and stay readable.
const UNREADABLE = [
  /(^|\/)\.git(\/|$)/,
  /(^|\/)node_modules(\/|$)/,
  /(^|\/)(dist|build|coverage)\//,
  /(^|\/)storage\/logs\//,
  /(^|\/)backups\//,
];
const ENV_FILE = /(^|\/)\.env(\.[^/]*)?$/;

export const isReadable = (rel) =>
  !UNREADABLE.some((re) => re.test(rel)) && (!ENV_FILE.test(rel) || rel.endsWith('.example'));

// Turns a model-supplied path into a clean repo-relative POSIX path, or throws.
// Rejects absolute paths, "..", and anything that resolves (including through symlinks such
// as the node_modules links the agent creates) outside the worktree root.
export function resolveInRoot(root, p) {
  if (typeof p !== 'string' || !p.trim()) throw new Error('path must be a non-empty string');
  if (path.isAbsolute(p) || /^[a-zA-Z]:[\\/]/.test(p)) throw new Error('path must be relative to the repository root');
  const rel = path.posix.normalize(p.replace(/\\/g, '/')).replace(/^\.\//, '');
  if (rel === '..' || rel.startsWith('../')) throw new Error('path escapes the repository root');

  const abs = path.join(root, rel);
  const realRoot = fs.realpathSync(root);
  // For a file that does not exist yet (a new test), check its nearest existing parent.
  let probe = abs;
  while (!fs.existsSync(probe)) probe = path.dirname(probe);
  const realProbe = fs.realpathSync(probe);
  if (realProbe !== realRoot && !realProbe.startsWith(realRoot + path.sep)) {
    throw new Error('path resolves outside the repository root');
  }
  return { rel, abs };
}

// ---------------------------------------------------------------------------------------------
// Test hygiene: a writer must not make a run green by switching tests off.
// ---------------------------------------------------------------------------------------------

// Matches it.only / describe.skip / test.skip / context.only, xit( / xdescribe( / xtest(,
// and it.todo( - every way Jest and Mocha/Cypress offer to skip or focus tests.
const DISABLING = /\b(?:it|test|describe|context|specify)\s*\.\s*(?:only|skip|todo)\b|\b(?:xit|xtest|xdescribe|xcontext|xspecify)\s*\(/;

export const findDisabledTests = (content) =>
  content
    .split('\n')
    .map((line, i) => ({ line: i + 1, text: line.trim() }))
    .filter(({ text }) => DISABLING.test(text));

// ---------------------------------------------------------------------------------------------
// Minimal JSON-schema checker for tool input.
// ---------------------------------------------------------------------------------------------

// Tools are sent with eager_input_streaming, which means the API no longer validates the input
// for us and the SDK's tolerant parser can hand back a truncated object. So every tool input is
// checked against its schema here before it runs. Supports only the subset our schemas use:
// object/array/string/integer/boolean, properties, required, items, enum, minItems,
// additionalProperties:false.
export function checkSchema(schema, value, at = 'input') {
  const errors = [];
  const type = Array.isArray(value) ? 'array' : value === null ? 'null' : typeof value;

  if (schema.enum && !schema.enum.includes(value)) {
    errors.push(`${at} must be one of ${schema.enum.join(', ')}`);
    return errors;
  }
  switch (schema.type) {
    case 'object': {
      if (type !== 'object') return [`${at} must be an object`];
      for (const key of schema.required ?? []) {
        if (!(key in value)) errors.push(`${at}.${key} is required`);
      }
      for (const [key, v] of Object.entries(value)) {
        const sub = schema.properties?.[key];
        if (!sub) {
          if (schema.additionalProperties === false) errors.push(`${at}.${key} is not allowed`);
          continue;
        }
        errors.push(...checkSchema(sub, v, `${at}.${key}`));
      }
      break;
    }
    case 'array':
      if (type !== 'array') return [`${at} must be an array`];
      if (schema.minItems && value.length < schema.minItems) errors.push(`${at} needs at least ${schema.minItems} item(s)`);
      value.forEach((v, i) => errors.push(...checkSchema(schema.items ?? {}, v, `${at}[${i}]`)));
      break;
    case 'string':
      if (type !== 'string') errors.push(`${at} must be a string`);
      break;
    case 'integer':
      if (!Number.isInteger(value)) errors.push(`${at} must be an integer`);
      break;
    case 'boolean':
      if (type !== 'boolean') errors.push(`${at} must be a boolean`);
      break;
    default:
      break;
  }
  return errors;
}

// ---------------------------------------------------------------------------------------------
// The handoff contract (coding agent -> testing agent).
// ---------------------------------------------------------------------------------------------

const SHA = /^[0-9a-f]{7,40}$/;
const TICKET = /^[A-Z][A-Z0-9]*-\d+$/;
const AC_ID = /^AC\d+$/;

// Validates handoff.json and returns ONLY the fields the testing agent is allowed to see.
//
// Independence is deliberate: the coding agent may put its notes, reasoning, "deviations" or a
// list of files it claims to have changed into the handoff, and all of that is dropped here.
// The testing agent works from the planning agent's spec (ticket, summary, acceptance criteria,
// steps) plus the real git diff it computes itself, so the two agents do not share blind spots
// and the tests check what was asked for rather than what was built.
export function parseHandoff(raw) {
  const errors = [];
  const h = raw && typeof raw === 'object' ? raw : {};
  const plan = h.plan && typeof h.plan === 'object' ? h.plan : {};

  if (h.schemaVersion !== 1) errors.push('schemaVersion must be 1');
  if (typeof h.branch !== 'string' || !h.branch) errors.push('branch is required');
  if (!SHA.test(h.baseSha ?? '')) errors.push('baseSha must be a commit SHA');
  if (!SHA.test(h.headSha ?? '')) errors.push('headSha must be a commit SHA');
  if (!TICKET.test(plan.ticket ?? '')) errors.push('plan.ticket must look like "TS-81"');
  if (typeof plan.summary !== 'string' || !plan.summary.trim()) errors.push('plan.summary is required');

  const scope = Array.isArray(plan.scope) ? plan.scope : [];
  if (!scope.length || scope.some((s) => !AREA_NAMES.includes(s))) {
    errors.push(`plan.scope must be a non-empty subset of ${AREA_NAMES.join(', ')}`);
  }

  const acs = Array.isArray(plan.acceptanceCriteria) ? plan.acceptanceCriteria : [];
  if (!acs.length) errors.push('plan.acceptanceCriteria must not be empty');
  const seen = new Set();
  acs.forEach((ac, i) => {
    if (!AC_ID.test(ac?.id ?? '')) errors.push(`plan.acceptanceCriteria[${i}].id must look like "AC1"`);
    else if (seen.has(ac.id)) errors.push(`duplicate acceptance criterion id ${ac.id}`);
    else seen.add(ac.id);
    if (typeof ac?.text !== 'string' || !ac.text.trim()) errors.push(`plan.acceptanceCriteria[${i}].text is required`);
  });

  if (errors.length) return { errors };
  return {
    errors: [],
    handoff: {
      branch: h.branch,
      baseSha: h.baseSha,
      headSha: h.headSha,
      plan: {
        ticket: plan.ticket,
        summary: plan.summary.trim(),
        scope: [...new Set(scope)],
        acceptanceCriteria: acs.map(({ id, text }) => ({ id, text: text.trim() })),
        // Steps tell the planner where behaviour lives; only spec fields are kept.
        steps: (Array.isArray(plan.steps) ? plan.steps : []).map((s) => ({
          id: s?.id,
          area: s?.area,
          intent: s?.intent,
          files: Array.isArray(s?.files) ? s.files : [],
          satisfies: Array.isArray(s?.satisfies) ? s.satisfies : [],
        })),
        outOfScope: Array.isArray(plan.outOfScope) ? plan.outOfScope : [],
      },
    },
  };
}

// Git plumbing for the testing agent.
//
// The agent never works in the developer's (or the coding agent's) checkout. It makes its own
// detached worktree at the handoff's headSha, writes and runs tests there, and at the end
// commits only test files on top of headSha. That commit can be fast-forwarded onto the
// feature branch, because its parent is the branch's head.

import { execFileSync, spawnSync } from 'node:child_process';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';

// Raw output keeps leading and trailing whitespace (diffs, file contents); git() trims.
// stderr is captured (not printed): expected failures such as "path not in commit" from
// existsAtCommit() would otherwise spam the console. It is still on the thrown error.
export const gitRaw = (cwd, ...args) =>
  execFileSync('git', args, {
    cwd,
    encoding: 'utf8',
    maxBuffer: 256 * 1024 * 1024,
    stdio: ['ignore', 'pipe', 'pipe'],
  });
export const git = (cwd, ...args) => gitRaw(cwd, ...args).trim();

export const repoRootFrom = (cwd) => git(cwd, 'rev-parse', '--show-toplevel');

export function assertCommit(cwd, sha) {
  try {
    return git(cwd, 'rev-parse', '--verify', `${sha}^{commit}`);
  } catch {
    throw new Error(`commit ${sha} is not in this repository (fetch the feature branch first)`);
  }
}

// A fresh detached worktree under the OS temp dir (or ADLC_WORK_DIR). It sits outside the repo
// so the files it holds never show up in the developer's `git status`.
export function createWorktree(repoRoot, headSha, ticket) {
  const parent = process.env.ADLC_WORK_DIR || os.tmpdir();
  fs.mkdirSync(parent, { recursive: true });
  const dir = fs.mkdtempSync(path.join(parent, `adlc-test-${ticket}-`));
  git(repoRoot, 'worktree', 'add', '--detach', dir, headSha);
  return dir;
}

export function removeWorktree(repoRoot, dir) {
  try {
    git(repoRoot, 'worktree', 'remove', '--force', dir);
  } catch {
    // The worktree may hold node_modules symlinks or files git does not know about;
    // fall back to deleting it and pruning git's record of it.
    fs.rmSync(dir, { recursive: true, force: true });
    git(repoRoot, 'worktree', 'prune');
  }
}

// A worktree has no node_modules. Running `yarn install` for every test run would be slow
// (especially on /mnt/c under WSL), so when the change did not touch yarn.lock we symlink the
// main checkout's node_modules folders into the worktree. If yarn.lock changed (the coding agent
// added a dependency) the links would be wrong, so we do a real frozen install instead.
export function prepareDependencies(repoRoot, worktree, log) {
  const lockAtHead = git(worktree, 'rev-parse', 'HEAD:yarn.lock');
  const lockInRepo = fs.existsSync(path.join(repoRoot, 'yarn.lock'))
    ? git(repoRoot, 'hash-object', 'yarn.lock')
    : null;

  if (lockAtHead === lockInRepo) {
    for (const pkg of ['.', 'backend', 'frontend']) {
      const source = path.join(repoRoot, pkg, 'node_modules');
      const target = path.join(worktree, pkg, 'node_modules');
      if (fs.existsSync(source) && !fs.existsSync(target)) fs.symlinkSync(source, target, 'dir');
    }
    log('Dependencies: linked node_modules from the main checkout (yarn.lock unchanged).');
    return;
  }

  log('Dependencies: yarn.lock differs from the main checkout, running yarn install --frozen-lockfile ...');
  const result = spawnSync('yarn', ['install', '--frozen-lockfile'], {
    cwd: worktree,
    encoding: 'utf8',
    // Same switches CI uses: skip the Cypress binary download and husky's git hook install.
    env: { ...process.env, HUSKY: '0', CYPRESS_INSTALL_BINARY: '0' },
    maxBuffer: 64 * 1024 * 1024,
  });
  if (result.status !== 0) {
    throw new Error(`yarn install failed in the worktree:\n${(result.stderr || result.stdout).slice(-4000)}`);
  }
}

// Files the coding agent changed between baseSha and headSha, with renames detected.
export function changedFiles(cwd, baseSha, headSha) {
  const out = git(cwd, 'diff', '--name-status', '--find-renames', `${baseSha}...${headSha}`);
  if (!out) return [];
  return out.split('\n').map((line) => {
    const [status, a, b] = line.split('\t');
    return status.startsWith('R')
      ? { status: 'R', oldPath: a, path: b }
      : { status: status[0], path: a };
  });
}

export const diffText = (cwd, baseSha, headSha, paths) =>
  paths.length ? gitRaw(cwd, 'diff', '-U5', `${baseSha}...${headSha}`, '--', ...paths) : '';

export const diffStat = (cwd, baseSha, headSha, paths) =>
  paths.length ? git(cwd, 'diff', '--stat', `${baseSha}...${headSha}`, '--', ...paths) : '';

// Every path the working tree differs from HEAD in, including new untracked files.
// Used to prove that the agent changed nothing outside the test folders.
export function dirtyPaths(cwd) {
  const out = gitRaw(cwd, 'status', '--porcelain', '--untracked-files=all', '-z');
  return out
    .split('\0')
    .filter(Boolean)
    .map((entry) => entry.slice(3))
    // node_modules symlinks we created are not "changes" (and are gitignored anyway).
    .filter((p) => !/(^|\/)node_modules$/.test(p));
}

export const existsAtCommit = (cwd, sha, rel) => {
  try {
    git(cwd, 'cat-file', '-e', `${sha}:${rel}`);
    return true;
  } catch {
    return false;
  }
};

const sourcePathsOf = (sourceChanges) =>
  sourceChanges.flatMap((c) => (c.status === 'R' ? [c.path, c.oldPath] : [c.path]));

// Writes one path's content at `sha` into the working tree, or deletes it if it does not exist
// there. `git restore --worktree` is used instead of `git checkout <sha> -- path` because
// checkout also stages the file, and a staged leftover would end up in the tests commit.
function setWorktreeFile(cwd, sha, rel) {
  if (existsAtCommit(cwd, sha, rel)) git(cwd, 'restore', `--source=${sha}`, '--worktree', '--', rel);
  else fs.rmSync(path.join(cwd, rel), { force: true });
}

// Puts the source files of the change back to how they were at baseSha, leaving the new tests
// in place. Used for the "would these tests have caught a missing change?" check.
export function revertSources(cwd, baseSha, sourceChanges) {
  for (const rel of sourcePathsOf(sourceChanges)) setWorktreeFile(cwd, baseSha, rel);
}

// Undoes revertSources: every source path goes back to its headSha content (or is removed if
// it did not exist at headSha). Then proves it: no source path may differ from HEAD in the
// working tree or the index, or be left behind as an untracked file.
export function restoreSources(cwd, headSha, sourceChanges) {
  const touched = sourcePathsOf(sourceChanges);
  for (const rel of touched) setWorktreeFile(cwd, headSha, rel);
  const leftover = git(cwd, 'status', '--porcelain', '--untracked-files=all', '--', ...touched);
  if (leftover) throw new Error(`could not restore source files after the revert check:\n${leftover}`);
}

// Commits the given test files on top of headSha and points a branch at the result.
// HUSKY=0 matches CI: husky's pre-commit hook runs the whole repo's lint, which is the coding
// agent's and CI's job, not something to run once per test commit.
export function commitTests(cwd, files, message, branchName) {
  git(cwd, 'add', '--', ...files);
  execFileSync('git', ['commit', '-m', message], {
    cwd,
    encoding: 'utf8',
    env: { ...process.env, HUSKY: '0' },
  });
  const sha = git(cwd, 'rev-parse', 'HEAD');
  git(cwd, 'branch', '-f', branchName, sha);
  return sha;
}

import { execFileSync } from 'node:child_process';
import { dirname } from 'node:path';
import { fileURLToPath } from 'node:url';

const defaultCwd = dirname(fileURLToPath(import.meta.url));

function git(args, cwd) {
  try {
    return execFileSync('git', args, { cwd, encoding: 'utf8', timeout: 1500, stdio: ['ignore', 'pipe', 'ignore'] }).trim();
  } catch {
    return '';
  }
}

/**
 * Current git commit and branch for the running server, so the `/teacher/?debug=1` preview bar can confirm which
 * version is being tested. Returns empty strings when git metadata is unavailable; env vars override git lookup.
 */
export function readBuildInfo({ cwd = defaultCwd, env = process.env } = {}) {
  const commit = String(env.BUILD_COMMIT || '').trim() || git(['rev-parse', '--short', 'HEAD'], cwd);
  const branch = String(env.BUILD_BRANCH || '').trim() || git(['rev-parse', '--abbrev-ref', 'HEAD'], cwd);
  return { commit, branch };
}

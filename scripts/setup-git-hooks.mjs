// Points git at the repository's hooks in .githooks/, which block direct pushes
// to main (GitHub Free can't protect branches of a private repository).
// Runs from `pnpm install` as the `prepare` script; does nothing in CI or
// outside a git working tree.
import { execFileSync } from 'node:child_process';
import { existsSync } from 'node:fs';

if (!process.env.CI && existsSync('.git')) {
  try {
    execFileSync('git', ['config', 'core.hooksPath', '.githooks'], { stdio: 'ignore' });
  } catch {
    // git is missing or this isn't a working tree: nothing to set up.
  }
}

// CI, the migrations job (release-process §8): the migrations that shipped in a release are never
// edited, and every released schema upgrades to the one here. It reads the releases from their
// tags, so run it with them fetched, from the repository root: node scripts/check-migrations.mjs
import { execFileSync } from 'node:child_process';
import {
  copyFileSync,
  existsSync,
  mkdirSync,
  mkdtempSync,
  readdirSync,
  rmSync,
  writeFileSync,
} from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import {
  applyMigrations,
  closeDatabase,
  integrityProblems,
  loadMigrations,
  openDatabase,
  planMigrations,
} from '../packages/db/src/index.ts';

const MIGRATIONS = 'packages/db/migrations';
/** A database from each stable release, with synthetic data (release-process §8). */
const FIXTURES = 'test-fixtures/db';

const current = loadMigrations(MIGRATIONS);
const failures = [];
const work = mkdtempSync(path.join(os.tmpdir(), 'motoservice-migrations-'));
try {
  const releases = git('tag', '--list', 'v*', '--sort=v:refname').split('\n').filter(Boolean);
  if (releases.length === 0) {
    throw new Error(
      'No release tags (v*): fetch them first, as the CI checkout does with fetch-depth 0',
    );
  }
  // Releases ship the same migrations for long stretches: each set is checked once.
  const shipped = new Map();
  for (const release of releases) {
    const tree = treeOf(release);
    if (tree !== undefined) shipped.set(tree, [...(shipped.get(tree) ?? []), release]);
  }

  for (const [tree, tagged] of shipped) {
    const where = `shipped in ${tagged[0]}${tagged.length > 1 ? ` and ${tagged.length - 1} later releases` : ''}`;
    const dir = path.join(work, tree);
    extract(tree, dir);
    const released = loadMigrations(dir);
    released.forEach((migration, index) => {
      const now = current[index];
      if (now?.tag !== migration.tag || now.sha256 !== migration.sha256) {
        failures.push(
          `${migration.tag}, ${where}, was edited, moved or removed: a shipped migration never changes`,
        );
      }
    });
    upgrade(`The schema ${where}`, path.join(dir, 'upgrade.db'), (db) => {
      applyMigrations(db, planMigrations(db, released), 0);
    });
  }

  const fixtures = existsSync(FIXTURES)
    ? readdirSync(FIXTURES).filter((name) => name.endsWith('.sqlite'))
    : [];
  for (const name of fixtures) {
    const file = path.join(work, name);
    copyFileSync(path.join(FIXTURES, name), file);
    upgrade(`${FIXTURES}/${name}`, file, () => {});
  }

  console.log(
    `${current.length} migrations here; checked against ${releases.length} releases (${shipped.size} sets of migrations), and ${fixtures.length} fixtures`,
  );
} finally {
  rmSync(work, { recursive: true, force: true });
}
if (failures.length > 0) {
  for (const failure of failures) console.error(failure);
  process.exit(1);
}

/** Brings the database in FILE to a released schema with PREPARE, then to this one, and checks it. */
function upgrade(what, file, prepare) {
  const db = openDatabase(file);
  try {
    prepare(db);
    applyMigrations(db, planMigrations(db, current), 0);
    const problems = integrityProblems(db);
    if (problems.length > 0)
      failures.push(`${what} fails its integrity check once upgraded: ${problems.join('; ')}`);
  } catch (error) {
    failures.push(
      `${what} doesn't upgrade: ${error instanceof Error ? error.message : String(error)}`,
    );
  } finally {
    closeDatabase(db);
  }
}

/** The tree of the migrations folder in RELEASE, or nothing for a release from before it. */
function treeOf(release) {
  try {
    return git('rev-parse', '--verify', '--quiet', `${release}:${MIGRATIONS}`);
  } catch {
    return undefined;
  }
}

/** Writes the files of TREE, a migrations folder, into DIR. */
function extract(tree, dir) {
  for (const file of git('ls-tree', '-r', '--name-only', tree).split('\n').filter(Boolean)) {
    mkdirSync(path.join(dir, path.dirname(file)), { recursive: true });
    writeFileSync(path.join(dir, file), execFileSync('git', ['show', `${tree}:${file}`]));
  }
}

function git(...args) {
  return execFileSync('git', args, { encoding: 'utf8', stdio: ['ignore', 'pipe', 'pipe'] }).trim();
}

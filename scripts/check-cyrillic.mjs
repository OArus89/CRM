// Fails when Cyrillic text appears outside the places allowed to hold it:
// the string catalogs, test fixtures and Markdown documentation.
// Code, identifiers and comments are English (CLAUDE.md, Language rules).
import { execFileSync } from 'node:child_process';
import { readFileSync } from 'node:fs';

const CHECKED_EXTENSIONS =
  /\.(?:[cm]?[jt]sx?|kts?|java|gradle|xml|json|ya?ml|toml|properties|sh|ps1|css|html|sql)$/;

const ALLOWED_PATHS = [
  /^packages\/i18n\//,
  /^apps\/android\/(?:.+\/)?res\/values[^/]*\/strings\.xml$/,
  /(?:^|\/)fixtures\//,
  /^test-fixtures\//,
];

const CYRILLIC = /[\u0400-\u04FF]/;

const files = execFileSync(
  'git',
  ['ls-files', '-z', '--cached', '--others', '--exclude-standard'],
  { encoding: 'utf8' },
)
  .split('\0')
  .filter((file) => file && CHECKED_EXTENSIONS.test(file))
  .filter((file) => !ALLOWED_PATHS.some((allowed) => allowed.test(file)));

const problems = [];
for (const file of files) {
  let text;
  try {
    text = readFileSync(file, 'utf8');
  } catch {
    continue; // deleted in the working tree but still in the index
  }
  text.split('\n').forEach((line, index) => {
    const column = line.search(CYRILLIC);
    if (column !== -1) {
      problems.push(`${file}:${index + 1}:${column + 1}  ${line.trim().slice(0, 80)}`);
    }
  });
}

if (problems.length > 0) {
  console.error('Cyrillic text outside the string catalogs and test fixtures:');
  for (const problem of problems) console.error(`  ${problem}`);
  console.error(
    '\nMove UI text into packages/i18n (web) or res/values/strings.xml (Android);' +
      ' write code, identifiers and comments in English.',
  );
  process.exit(1);
}

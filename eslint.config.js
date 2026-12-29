// @ts-check
import js from '@eslint/js';
import prettier from 'eslint-config-prettier/flat';
import { defineConfig, globalIgnores } from 'eslint/config';
import globals from 'globals';
import tseslint from 'typescript-eslint';

const HOST_LAYER_MESSAGE =
  'OS-specific code lives only in apps/server/src/host/ and packaging/ (CLAUDE.md, Portable server code).';

export default defineConfig(
  globalIgnores(['**/dist/', '**/coverage/', 'apps/android/']),

  js.configs.recommended,
  tseslint.configs.recommendedTypeChecked,
  {
    languageOptions: {
      parserOptions: {
        projectService: { allowDefaultProject: ['*.js', '*.ts', 'scripts/*.mjs'] },
        tsconfigRootDir: import.meta.dirname,
      },
    },
  },
  {
    files: ['**/*.{js,mjs,cjs}'],
    extends: [tseslint.configs.disableTypeChecked],
    languageOptions: { globals: globals.node },
  },

  {
    files: ['**/*.{ts,tsx,mts,cts}'],
    rules: {
      '@typescript-eslint/consistent-type-imports': 'error',
      // A rejected promise must never be lost: a network error must not look like a saved change.
      '@typescript-eslint/no-floating-promises': 'error',
    },
  },
  {
    rules: {
      'no-restricted-syntax': [
        'error',
        {
          selector: "MemberExpression[object.name='process'][property.name='platform']",
          message: HOST_LAYER_MESSAGE,
        },
      ],
      'no-restricted-imports': [
        'error',
        {
          paths: [
            { name: 'node:child_process', message: HOST_LAYER_MESSAGE },
            { name: 'child_process', message: HOST_LAYER_MESSAGE },
          ],
        },
      ],
    },
  },
  {
    // The host layer, packaging, and repository tooling (which never ships in the server).
    files: ['apps/server/src/host/**', 'packaging/**', 'scripts/**'],
    rules: {
      'no-restricted-syntax': 'off',
      'no-restricted-imports': 'off',
    },
  },

  prettier,
);

// @ts-check
import js from '@eslint/js';
import prettier from 'eslint-config-prettier/flat';
import { defineConfig, globalIgnores } from 'eslint/config';
import react from 'eslint-plugin-react';
import reactHooks from 'eslint-plugin-react-hooks';
import globals from 'globals';
import tseslint from 'typescript-eslint';

const HOST_LAYER_MESSAGE =
  'OS-specific code lives only in apps/server/src/host/ and packaging/ (CLAUDE.md, Portable server code).';

export default defineConfig(
  globalIgnores([
    '**/dist/',
    '**/coverage/',
    'apps/android/',
    'packages/contracts/src/openapi.gen.ts',
    'e2e/playwright-report/',
    'e2e/test-results/',
  ]),

  js.configs.recommended,
  tseslint.configs.recommendedTypeChecked,
  {
    languageOptions: {
      parserOptions: {
        projectService: {
          allowDefaultProject: ['*.js', '*.ts', 'scripts/*.mjs', 'packages/db/drizzle.config.ts'],
        },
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
    // The host layer, the launcher (which supervises the server process), packaging, and
    // repository tooling and the e2e harness, which starts servers (neither ships in the server).
    files: ['apps/server/src/host/**', 'apps/launcher/**', 'packaging/**', 'scripts/**', 'e2e/**'],
    rules: {
      'no-restricted-syntax': 'off',
      'no-restricted-imports': 'off',
    },
  },

  {
    // The web client and its components (architecture §12).
    files: ['apps/web/src/**/*.{ts,tsx}', 'packages/ui/src/**/*.{ts,tsx}'],
    extends: [
      react.configs.flat.recommended,
      react.configs.flat['jsx-runtime'],
      reactHooks.configs.flat['recommended-latest'],
    ],
    languageOptions: { globals: globals.browser },
    settings: { react: { version: '19.3' } },
    rules: {
      // UI text comes only from packages/i18n (CLAUDE.md, Language rules): no string literals as
      // JSX children. scripts/check-cyrillic.mjs also catches Russian text in props.
      'react/jsx-no-literals': ['error', { noStrings: true, ignoreProps: true }],
      // TypeScript checks props.
      'react/prop-types': 'off',
      '@typescript-eslint/no-restricted-imports': [
        'error',
        {
          paths: [
            {
              name: '@motoservice/contracts',
              allowTypeImports: true,
              message:
                'Import only its types: its zod schemas would load zod, whose eval probe the CSP refuses.',
            },
          ],
        },
      ],
    },
  },

  prettier,
);

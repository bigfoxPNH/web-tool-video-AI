import js from '@eslint/js';
import reactHooks from 'eslint-plugin-react-hooks';
import reactRefresh from 'eslint-plugin-react-refresh';
import { defineConfig, globalIgnores } from 'eslint/config';
import globals from 'globals';
import tseslint from 'typescript-eslint';

/**
 * Layer boundaries are enforced by lint, not by convention:
 *
 *   pages/ + components/  ──►  state/ (store hook) + domain/contracts (types) + shared/
 *   state/                ──►  services/ + adapters/ + domain/
 *   services/ + adapters/ ──►  domain/ + shared/   (never React / antd)
 *   domain/               ──►  nothing (pure TypeScript)
 */
const UI_FORBIDDEN = [
  {
    group: [
      '**/services/**',
      '**/adapters/**',
      '**/adapters/ttsAdapter',
      '**/adapters/ttsAdapter.ts',
      '**/adapters/aiVoiceCanvasAdapter',
      '**/adapters/aiVoiceCanvasAdapter.ts',
      '**/adapters/proEditorCanvasAdapter',
      '**/adapters/proEditorCanvasAdapter.ts',
      '**/adapters/webCodecsAdapter',
      '**/adapters/webCodecsAdapter.ts',
      '**/services/smartEditPlanner',
      '**/services/smartEditPlanner.ts',
      '**/services/scriptBeatAnalyzer',
      '**/services/scriptBeatAnalyzer.ts',
      '**/services/sourceVideoAnalyzer',
      '**/services/sourceVideoAnalyzer.ts',
      '**/services/audioMasteringService',
      '**/services/audioMasteringService.ts',
      '**/services/zipExportService',
      '**/services/zipExportService.ts',
      '**/services/wakeLockService',
      '**/services/wakeLockService.ts',
      '**/services/productBatchFactoryService',
      '**/services/productBatchFactoryService.ts',
    ],
    message: 'UI layer must not touch services/adapters. Go through the store (state/).',
  },
  {
    group: [
      '**/domain/validators',
      '**/domain/validators.ts',
      '**/domain/csvScriptParser',
      '**/domain/csvScriptParser.ts',
    ],
    message: 'UI layer must not validate or parse scripts directly. Go through state/.',
  },
];

const FRAMEWORK_FORBIDDEN = [
  {
    group: ['react', 'react-dom', 'react-dom/*', 'antd', 'antd/*', '@ant-design/*'],
    message: 'Business logic must stay framework-agnostic (no React / Ant Design).',
  },
];

export default defineConfig([
  globalIgnores(['dist', 'coverage', 'node_modules']),
  {
    files: ['**/*.{ts,tsx}'],
    extends: [
      js.configs.recommended,
      tseslint.configs.recommended,
      reactHooks.configs.flat.recommended,
      reactRefresh.configs.vite,
    ],
    languageOptions: {
      ecmaVersion: 2023,
      globals: globals.browser,
    },
    rules: {
      '@typescript-eslint/consistent-type-imports': ['error', { prefer: 'type-imports' }],
      '@typescript-eslint/no-explicit-any': 'error',
      '@typescript-eslint/no-unused-vars': [
        'error',
        { argsIgnorePattern: '^_', varsIgnorePattern: '^_' },
      ],
      eqeqeq: ['error', 'always'],
      'no-console': ['warn', { allow: ['warn', 'error'] }],
    },
  },
  {
    files: [
      'src/app/**/*.tsx',
      'src/features/**/pages/**/*.tsx',
      'src/features/**/components/**/*.tsx',
    ],
    rules: {
      'no-restricted-imports': ['error', { patterns: UI_FORBIDDEN }],
    },
  },
  {
    files: ['src/domain/**/*.ts'],
    rules: {
      'no-restricted-imports': [
        'error',
        {
          patterns: [
            ...FRAMEWORK_FORBIDDEN,
            {
              group: ['**/services/**', '**/adapters/**', '**/features/**', '**/app/**'],
              message: 'domain/ is the innermost layer and must not import outer layers.',
            },
          ],
        },
      ],
    },
  },
  {
    files: ['src/services/**/*.ts', 'src/adapters/**/*.ts'],
    rules: {
      'no-restricted-imports': [
        'error',
        {
          patterns: [
            ...FRAMEWORK_FORBIDDEN,
            { group: ['**/features/**', '**/app/**'], message: 'No upward imports.' },
          ],
        },
      ],
    },
  },
  {
    files: ['tests/**/*.ts', '*.config.{ts,js}'],
    languageOptions: { globals: globals.node },
  },
]);

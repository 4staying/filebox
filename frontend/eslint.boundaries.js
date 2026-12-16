import tseslint from 'typescript-eslint'
import { defineConfig } from 'eslint/config'

// Run these independently in CI and as part of the full local lint.
export default defineConfig([
  {
    files: ['src/**/*.{ts,tsx}'],
    languageOptions: { parser: tseslint.parser },
  },
  {
    files: ['src/**/*.{ts,tsx}'],
    ignores: ['src/api/**', '**/*.test.{ts,tsx}'],
    rules: {
      'no-restricted-syntax': ['error', {
        selector: 'ImportSpecifier[imported.name=/^(fsList|fsStat)$/], MemberExpression[property.name=/^(fsList|fsStat)$/]',
        message: 'Use listDirectory or statPath from api/filesystem to handle Agent errors in HTTP 200 responses.',
      }],
    },
  },
  {
    files: ['src/app/**/*.tsx', 'src/components/**/*.{ts,tsx}'],
    rules: {
      'no-restricted-imports': ['error', {
        patterns: [{
          regex: '/(useWorkspaceNavigation|useWorkspaceSelection|useBrowsePosition|useWorkspacePreview|usePreviewTabs)(\\.[jt]sx?)?$',
          message: 'Receive workspace actions as props. Import their types from app/navigation or state/previewTabs.',
        }],
      }],
    },
  },
])

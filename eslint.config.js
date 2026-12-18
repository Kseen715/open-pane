import js from '@eslint/js';
import tseslint from 'typescript-eslint';

export default tseslint.config(
  { ignores: ['node_modules', '.claude-plugin/types'] },
  js.configs.recommended,
  ...tseslint.configs.recommended,
  // JSX compiles against the engine's globals, not React.
  { languageOptions: { globals: { h: 'readonly', Fragment: 'readonly' } } },
);

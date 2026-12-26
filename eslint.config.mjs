import js from '@eslint/js';
import tseslint from 'typescript-eslint';

// Reglas mínimas: errores reales, sin imponer estilo.
export default tseslint.config(
  { ignores: ['**/dist/**', '**/node_modules/**', '**/.pglite/**', '**/coverage/**'] },
  js.configs.recommended,
  ...tseslint.configs.recommended,
  {
    rules: {
      '@typescript-eslint/no-explicit-any': 'off',
      '@typescript-eslint/no-unused-vars': ['error', { argsIgnorePattern: '^_', varsIgnorePattern: '^_', caughtErrors: 'none', ignoreRestSiblings: true }],
      'no-empty': ['error', { allowEmptyCatch: true }],
    },
  },
  {
    // Sin esto, un lector de pantalla no sabe a qué columna o fila pertenece cada dato.
    files: ['apps/web/src/**/*.tsx'],
    rules: {
      'no-restricted-syntax': ['error', {
        selector: 'JSXOpeningElement[name.name="th"][selfClosing=false]:not(:has(> JSXAttribute[name.name=/^(scope|role)$/])):not(:has(> JSXSpreadAttribute))',
        message: 'Un <th> lleva scope="col" o scope="row"; los montos de una fila de totales, role="cell".',
      }],
    },
  },
  {
    files: ['**/*.js', '**/*.cjs'],
    languageOptions: { sourceType: 'commonjs', globals: { require: 'readonly', module: 'writable', process: 'readonly', console: 'readonly', __dirname: 'readonly' } },
    rules: { '@typescript-eslint/no-require-imports': 'off' },
  },
  {
    files: ['**/*.mjs'],
    languageOptions: { globals: { process: 'readonly', console: 'readonly', fetch: 'readonly', URL: 'readonly', URLSearchParams: 'readonly', Buffer: 'readonly', setTimeout: 'readonly' } },
  },
);

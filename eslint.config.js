// @ts-check
import tseslint from 'typescript-eslint';
import security from 'eslint-plugin-security';

export default tseslint.config(
  { ignores: ['node_modules/**', 'coverage/**', 'reports/**', '.stryker-tmp/**', '.codegraph/**', 'dist/**'] },
  ...tseslint.configs.strictTypeChecked,
  // SAST leve no lint: eval, regex perigosa, caminho de arquivo dinâmico etc. (veja docs/referencia/esteira-ci.md).
  security.configs.recommended,
  {
    languageOptions: { parserOptions: { projectService: true } },
    rules: {
      '@typescript-eslint/explicit-module-boundary-types': 'error',
      '@typescript-eslint/no-confusing-void-expression': ['error', { ignoreArrowShorthand: true }],
    },
  },
  {
    rules: {
      // Falso positivo em quase todo acesso indexado de código tipado (`noUncheckedIndexedAccess` já cobre);
      // injeção em objetos e poluição de protótipo ficam por conta do Semgrep e do CodeQL.
      'security/detect-object-injection': 'off',
    },
  },
  {
    // Os testes montam caminhos em diretórios temporários que eles mesmos criam.
    files: ['tests/**/*.ts', 'scripts/**/*.ts'],
    rules: { 'security/detect-non-literal-fs-filename': 'off', 'security/detect-non-literal-regexp': 'off' },
  },
  {
    // O armazenamento recebe o diretório de estado já validado (sem link simbólico, dono e modo conferidos).
    files: ['src/adapters/store.ts'],
    rules: { 'security/detect-non-literal-fs-filename': 'off' },
  },
  {
    // Lê só o arquivo de configuração do OpenCode e a tabela de qualidade, ambos de caminho fixo; e compara a
    // chave só com `undefined` ou `''` (presença), nunca com outro segredo.
    files: ['src/plugin/index.ts'],
    rules: { 'security/detect-non-literal-fs-filename': 'off', 'security/detect-possible-timing-attacks': 'off' },
  },
  { files: ['*.js', '*.config.ts'], ...tseslint.configs.disableTypeChecked },
);

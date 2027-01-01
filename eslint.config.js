import js from '@eslint/js';
import eslintConfigPrettier from 'eslint-config-prettier/flat';
import importX from 'eslint-plugin-import-x';
import perfectionist from 'eslint-plugin-perfectionist';
import globals from 'globals';
import tseslint from 'typescript-eslint';

export default tseslint.config(
  {
    ignores: [
      '**/dist/**',
      'coverage/**',
      '*.tsbuildinfo',
      'clients/ios/build/**',
      'clients/ios/{App,Keyboard}/Local/**',
    ],
  },

  js.configs.recommended,
  tseslint.configs.recommended,

  // 显式指定 tsconfig 根目录：仓库里还有 git worktree（如 .config/worktree），
  // eslint_d 这类常驻进程加载过多份配置后，typescript-eslint 会因为
  // 「存在多个候选 tsconfigRootDir」直接报解析错误，导致 --fix 静默失效。
  { languageOptions: { parserOptions: { tsconfigRootDir: import.meta.dirname } } },

  // 纯 JS 只有两种：server/web 下的跑在浏览器里，其余（现在只有根目录的配置文件）跑在 node 里。
  {
    files: ['**/*.{js,mjs,cjs}'],
    ignores: ['server/web/**'],
    languageOptions: { globals: { ...globals.node } },
  },
  {
    files: ['server/web/**/*.js'],
    languageOptions: { globals: { ...globals.browser } },
  },

  {
    plugins: { 'import-x': importX, perfectionist },
    rules: {
      // 把内联的 `import { type A, b }` 拆成独立的 `import type { A }`，
      // 保证 type 导入永远不和值导入混在同一条语句里。
      '@typescript-eslint/consistent-type-imports': [
        'error',
        { prefer: 'type-imports', fixStyle: 'separate-type-imports', disallowTypeAnnotations: true },
      ],
      // 禁止 `import { a, type B }` 这种行内 type，统一提升成 `import type { B }`。
      'import-x/consistent-type-specifier-style': ['error', 'prefer-top-level'],

      'perfectionist/sort-imports': [
        'error',
        {
          type: 'alphabetical',
          order: 'asc',
          ignoreCase: true,
          // 组与组之间空一行，组内不空行。Prettier 会保留这些空行。
          newlinesBetween: 1,
          newlinesInside: 0,
          // 允许把 side-effect 导入移动到第一组；关掉它们就会原地不动。
          sortSideEffects: true,
          // 全局路径别名：@/ ~/ #  以及 tsconfig.json paths 里声明的别名。
          internalPattern: ['^@/.+', '^~/.+', '^#.+'],
          tsconfig: { rootDir: '.' },
          groups: [
            // ── 1. 所有 type 导入（永远排在最前，且不与值导入混合）──
            ['type-builtin', 'type-external'], // 第三方包（含 node: 内置模块）
            ['type-tsconfig-path', 'type-internal'], // @ / ~ / # 等全局别名
            'type-parent', // ../
            ['type-sibling', 'type-index'], // ./
            'type-import', // 兜底：任何没落进上面四组的 type 导入

            // ── 2. 值导入 ──
            ['side-effect', 'side-effect-style'], // 只有 import、不导入任何变量
            ['value-builtin', 'value-external'], // 第三方包（含 node: 内置模块）
            ['value-tsconfig-path', 'value-internal'], // @ / ~ / # 等全局别名
            'value-parent', // ../
            ['value-sibling', 'value-index'], // ./

            'ts-equals-import',
            'unknown',
          ],
        },
      ],
    },
  },

  // 设置页跑在浏览器里：服务端的代码只能拿类型，拿了值就会把 node 的东西打包进网页。
  {
    files: ['server/web/settings/**'],
    rules: {
      '@typescript-eslint/no-restricted-imports': [
        'error',
        { patterns: [{ group: ['**/src/**', 'node:*'], allowTypeImports: true, message: '设置页里只能 import type' }] },
      ],
    },
  },

  // 必须放最后：关掉所有与 Prettier 排版冲突的规则。
  eslintConfigPrettier,
);

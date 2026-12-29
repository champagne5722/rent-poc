import { Linter } from 'eslint';

// 頁面結構規則的測試共用：給規則、一段 JSX 與選項，回報哪些訊息。走 ESLint 的 Linter，不碰規則內部。

export function lintWith(ruleName: string, rule: unknown, code: string, options: { allow?: number | readonly string[]; official?: readonly string[]; own?: boolean } = {}, filename = 'page.jsx') {
  const linter = new Linter();
  return linter.verify(
    code,
    [
      {
        files: ['**/*.jsx', '**/*.ts'],
        languageOptions: { parserOptions: { ecmaFeatures: { jsx: true } } },
        plugins: { rent: { rules: { [ruleName]: rule } } } as never,
        rules: { [`rent/${ruleName}`]: ['error', options] },
      },
    ],
    { filename },
  );
}

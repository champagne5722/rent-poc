import { posix } from 'node:path';
import ts from 'typescript';
import { describe, expect, it } from 'vitest';
import { listFiles, readRepoFile } from './source-scan';

// 規則層（src/lib/）不匯入畫面元件（src/components/）（#1541、ADR-0121 決議 4）。
// 舊後台頁會整套刪除；規則層匯入了畫面的檔，刪頁時規則會一起失效。需要共用的判斷、型別與文字放在 src/lib/，由畫面匯入。
// 別名路徑、相對路徑、只匯入型別、動態匯入、重新匯出、測試的 vi.mock 都算匯入。

const COMPONENTS = 'src/components/';
const TEMPLATES = 'src/components/reui/templates/';

/** 例外一：展示站與畫面檢查用的檔，用途就是列出或描述元件。每個資料夾只能匯入 allow 列出的來源（以 / 結尾是資料夾，其他是單一檔）。 */
const EXEMPT_DIRS: readonly { dir: string; allow: readonly string[]; reason: string }[] = [
  {
    dir: 'src/lib/design-system/',
    allow: [TEMPLATES, 'src/components/reui/showcase/', 'src/components/reui/blocks/', 'src/components/design-system-settings/', 'src/components/signature-editor/', 'src/components/shell/shell-data'],
    reason: '展示站的資料：描述版型、原型、獨立的簽名框編輯器與官方側邊欄。這些元件都保留。',
  },
  {
    dir: 'src/lib/ui-copy/',
    allow: [
      TEMPLATES,
      'src/components/design-system-settings/',
      'src/components/sublease-consent-link/',
      // 簽署人的兩個公開連結頁（#1537）：文案檢查要把畫面元件畫出來
      'src/components/paper-confirm/',
      'src/components/proxy-confirm/',
      // 舊框架的兩個基礎元件：檢查共用版型的文案時要用，刪 src/components/reui/ui/ 時跟著移除（ADR-0121 決議 5）
      'src/components/reui/ui/sidebar',
      'src/components/reui/ui/sheet',
      // 審核台的兩個舊元件：為了檢查文案而匯入，刪審核台的頁時跟著移除
      'src/components/CoOwnerConsentReviewPanel',
      'src/components/DeskQueue',
    ],
    reason: '文案檢查：把元件畫出來再檢查畫面上的文字。',
  },
  { dir: 'src/lib/ui-structure/', allow: ['src/components/reui/showcase/'], reason: '畫面結構的守門測試：檢查版型與展示站的目錄。' },
];

// 例外二：來源是會保留的版型（TEMPLATES）。只匯入型別時都可以；測試檔也可以匯入那裡的函式。

interface ImportRef {
  specifier: string;
  typeOnly: boolean;
  line: number;
}

const MOCK_CALLS = new Set(['mock', 'doMock', 'unmock', 'doUnmock', 'importActual', 'importMock']);

/** 列出一個檔案的全部匯入。用 TypeScript 的語法樹，所以跨行的寫法也抓得到，註解與一般字串不會誤判。 */
function importsOf(path: string, source: string): ImportRef[] {
  const file = ts.createSourceFile(path, source, ts.ScriptTarget.Latest, true);
  const out: ImportRef[] = [];
  const add = (node: ts.Node | undefined, typeOnly: boolean) => {
    if (!node) return;
    // 樣板字串帶變數時，取變數之前固定的那一段
    const specifier = ts.isStringLiteralLike(node) ? node.text : ts.isTemplateExpression(node) ? node.head.text : null;
    if (specifier !== null) out.push({ specifier, typeOnly, line: file.getLineAndCharacterOfPosition(node.getStart(file)).line + 1 });
  };
  const visit = (node: ts.Node): void => {
    if (ts.isImportDeclaration(node)) {
      const clause = node.importClause;
      const named = clause?.namedBindings;
      const allTypes = !!named && ts.isNamedImports(named) && !clause.name && named.elements.length > 0 && named.elements.every((e) => e.isTypeOnly);
      add(node.moduleSpecifier, !!clause && (clause.isTypeOnly || allTypes));
    } else if (ts.isExportDeclaration(node)) {
      const named = node.exportClause;
      const allTypes = !!named && ts.isNamedExports(named) && named.elements.length > 0 && named.elements.every((e) => e.isTypeOnly);
      add(node.moduleSpecifier, node.isTypeOnly || allTypes);
    } else if (ts.isImportEqualsDeclaration(node) && ts.isExternalModuleReference(node.moduleReference)) {
      add(node.moduleReference.expression, node.isTypeOnly);
    } else if (ts.isImportTypeNode(node) && ts.isLiteralTypeNode(node.argument)) {
      add(node.argument.literal, true);
    } else if (ts.isCallExpression(node)) {
      const callee = node.expression;
      const isImport = callee.kind === ts.SyntaxKind.ImportKeyword;
      const isRequire = ts.isIdentifier(callee) && callee.text === 'require';
      const isMock = ts.isPropertyAccessExpression(callee) && ts.isIdentifier(callee.expression) && callee.expression.text === 'vi' && MOCK_CALLS.has(callee.name.text);
      if (isImport || isRequire || isMock) add(node.arguments[0], false);
    }
    ts.forEachChild(node, visit);
  };
  visit(file);
  return out;
}

/** 把匯入的寫法換成從 repo 根目錄算起的路徑。套件名稱回 null。 */
function resolveSpecifier(from: string, specifier: string): string | null {
  if (specifier.startsWith('@/')) return posix.normalize(`src/${specifier.slice(2)}`);
  if (specifier.startsWith('.')) return posix.normalize(posix.join(posix.dirname(from), specifier));
  return null;
}

const matches = (target: string, allowed: string) => (allowed.endsWith('/') ? target.startsWith(allowed) : target.replace(/\.tsx?$/, '') === allowed);

function permitted(path: string, target: string, typeOnly: boolean): boolean {
  const exempt = EXEMPT_DIRS.find((e) => path.startsWith(e.dir));
  if (exempt?.allow.some((a) => matches(target, a))) return true;
  return target.startsWith(TEMPLATES) && (typeOnly || /\.test\.tsx?$/.test(path));
}

/** 這個檔違規的匯入，每一筆是「檔案:行號 匯入 來源」。 */
function violationsIn(path: string, source: string): string[] {
  // 匯入 src/components/ 的寫法一定含這個字；先篩掉其他檔，不必每個檔都建語法樹
  if (!source.includes('components')) return [];
  return importsOf(path, source).flatMap(({ specifier, typeOnly, line }) => {
    const target = resolveSpecifier(path, specifier);
    if (!target || !`${target}/`.startsWith(COMPONENTS) || permitted(path, target, typeOnly)) return [];
    return [`${path}:${line} 匯入 ${target}`];
  });
}

const sources = listFiles('src/lib', (p) => /\.(ts|tsx|mts|cts|mjs|cjs|js|jsx)$/.test(p));

describe('規則層不匯入畫面元件', () => {
  it('src/lib/ 有檔可查（自我檢查）', () => {
    expect(sources.length).toBeGreaterThan(500);
  });

  it('src/lib/ 沒有匯入 src/components/ 的檔', () => {
    const found = sources.flatMap((p) => violationsIn(p, readRepoFile(p)));
    expect(found, '規則層不得匯入畫面元件（#1541）。改法：把要共用的判斷、型別或文字搬到 src/lib/ 同一業務的資料夾，由畫面匯入。例外只有這個測試檔列出的兩種。').toEqual([]);
  });

  it('例外清單的每一個來源都還有檔在用（用不到時從清單移除）', () => {
    const unused = EXEMPT_DIRS.flatMap(({ dir, allow }) => {
      const targets = sources.filter((p) => p.startsWith(dir)).flatMap((p) => importsOf(p, readRepoFile(p)).map((i) => resolveSpecifier(p, i.specifier) ?? ''));
      return allow.filter((a) => !targets.some((t) => matches(t, a))).map((a) => `${dir} → ${a}`);
    });
    expect(unused).toEqual([]);
  });

  describe('判斷', () => {
    const rule = 'src/lib/repairs/rules.ts';
    const at = (line: number, target: string, path = rule) => [`${path}:${line} 匯入 ${target}`];

    it.each([
      ['別名路徑', `import { a } from '@/components/repairs/form-state';`],
      ['相對路徑', `import { a } from '../../components/repairs/form-state';`],
      ['只匯入型別', `import type { A } from '@/components/repairs/form-state';`],
      ['只為了執行而匯入', `import '@/components/repairs/form-state';`],
      ['重新匯出', `export { a } from '@/components/repairs/form-state';`],
      ['全部重新匯出', `export * from '../../components/repairs/form-state';`],
      ['重新匯出型別', `export type { A } from '@/components/repairs/form-state';`],
      ['動態匯入', `const m = () => import('@/components/repairs/form-state');`],
      ['型別裡的匯入', `type A = import('@/components/repairs/form-state').A;`],
      ['require', `const m = require('../../components/repairs/form-state');`],
      ['測試的替身', `vi.mock('@/components/repairs/form-state');`],
    ])('抓得到：%s', (_name, source) => {
      expect(violationsIn(rule, source)).toEqual(at(1, 'src/components/repairs/form-state'));
    });

    it('跨行的匯入抓得到，行號是來源那一行', () => {
      expect(violationsIn(rule, `import {\n  a,\n  b,\n} from '@/components/repairs/form-state';`)).toEqual(at(4, 'src/components/repairs/form-state'));
    });

    it('動態匯入的路徑帶變數時，看固定的那一段', () => {
      expect(violationsIn(rule, 'const m = (n: string) => import(`@/components/repairs/${n}`);')).toHaveLength(1);
    });

    it('註解、一般字串、別的資料夾與套件不算', () => {
      const source = `// import { a } from '@/components/x';\nconst s = "from '@/components/x'";\nimport { b } from '@/lib/components-list';\nimport { c } from 'some-components/x';`;
      expect(violationsIn(rule, source)).toEqual([]);
    });

    it('保留的版型：只匯入型別可以，匯入函式不行；測試檔可以匯入函式', () => {
      const fn = `import { formErrors } from '@/components/reui/templates/form-fields';`;
      expect(violationsIn(rule, `import type { FormValues } from '@/components/reui/templates/form-fields';`)).toEqual([]);
      expect(violationsIn(rule, `import { type FormValues } from '@/components/reui/templates/form-fields';`)).toEqual([]);
      expect(violationsIn(rule, `import { type FormValues, formErrors } from '@/components/reui/templates/form-fields';`)).toHaveLength(1);
      expect(violationsIn(rule, fn)).toEqual(at(1, 'src/components/reui/templates/form-fields'));
      expect(violationsIn('src/lib/repairs/rules.test.ts', fn)).toEqual([]);
    });

    it('展示站與畫面檢查的資料夾：只能匯入列出的來源', () => {
      const path = 'src/lib/design-system/view.ts';
      expect(violationsIn(path, `import { PatternCard } from '@/components/reui/showcase/PatternCard';`)).toEqual([]);
      expect(violationsIn(path, `import { SEND_TEXT } from '@/components/contract-doc/SendActions';`)).toEqual(at(1, 'src/components/contract-doc/SendActions', path));
      expect(violationsIn('src/lib/ui-copy/pages.ts', `import DeskQueue from '@/components/DeskQueue';`)).toEqual([]);
      // src/components/reui/ui/ 是舊框架的基礎元件（ADR-0121 決議 1），會刪除：不能整個資料夾放行
      const old = `import { Button } from '@/components/reui/ui/button';`;
      expect(violationsIn(path, old)).toEqual(at(1, 'src/components/reui/ui/button', path));
      expect(violationsIn('src/lib/ui-copy/pages.ts', old)).toHaveLength(1);
      expect(violationsIn('src/lib/ui-structure/patterns.guard.test.ts', old)).toHaveLength(1);
      expect(violationsIn('src/lib/ui-copy/pages.ts', `import DeskQueueRow from '@/components/DeskQueueRow';`)).toHaveLength(1);
    });
  });
});

import { existsSync } from 'node:fs';
import { join } from 'node:path';
import { ESLint } from 'eslint';
import { describe, expect, it } from 'vitest';
import { KNOWN_CLASS_CONSTANTS } from '../../../eslint-rules/ds-prototype-style.mjs';
import { designSystemScope, officialBlockClasses, prototypeScope, prototypeStyleExceptions } from '../../../eslint.config.mjs';
import { ROUTE_REGISTRY } from './route-registry.mjs';
import { globToRegExp, listFiles, readRepoFile } from './source-scan';

// 原型頁受樣式規則管（#1709）。規則本身的測試在 eslint-rules/ds-prototype-style.test.ts，這裡守範圍與放行名單：
// 使用者 2026-12-29：「確保都還在 ui 框架中，且有正確使用框架的風格檔，禁止自己改樣式」。

const SHOWCASE = '/settings/design-system';
const inScope = (globs: readonly string[]) => (path: string) => globs.some((glob) => globToRegExp(glob).test(path));
const covered = inScope([...designSystemScope, ...prototypeScope]);
/** 官方工具裝的元件由雜湊守（official-components.guard.test.ts），舊的 ReUI 元件原始碼不准新頁用。不往裡面追。 */
const VENDOR = /^src\/components\/reui\/(official|ui|filters|cascader|hooks)\//;

/** 不在範圍內、但原型用得到的檔。每一個寫理由；沒用到的要刪掉。 */
const OUTSIDE: Record<string, string> = {
  'src/components/reui/ReuiRoot.tsx': '後台外框的根容器，只放 data-theme，不是原型的內容',
  'src/components/reui/reui.css': '後台樣式的總入口，由根容器匯入；它載入的風格檔由 official-theme.guard.test.ts 比對',
};

/** 一個檔匯入的專案檔（@/ 與相對路徑），只看 src/app、src/components 與 src/lib/design-system。 */
export function importsOf(path: string, source: string, exists: (p: string) => boolean): string[] {
  const out: string[] = [];
  for (const m of source.matchAll(/(?:from\s+|import\s*\(?\s*)['"]([^'"]+)['"]/g)) {
    const base = m[1].startsWith('@/') ? `src/${m[1].slice(2)}` : m[1].startsWith('.') ? join(path, '..', m[1]).split('\\').join('/') : null;
    if (!base) continue;
    const file = [base, `${base}.tsx`, `${base}.ts`, `${base}/index.tsx`, `${base}/index.ts`].find((p) => /\.\w+$/.test(p) && exists(p));
    if (file && /^src\/(app|components|lib\/design-system)\//.test(file)) out.push(file);
  }
  return out;
}

/** 展示站每一頁實際用到的檔。 */
function reachable(): string[] {
  const exists = (p: string) => existsSync(join(process.cwd(), p));
  const queue = ROUTE_REGISTRY.filter((e) => e.status === 'migrated' && e.route.startsWith(SHOWCASE)).flatMap((e) => [e.page, ...e.mains]);
  const seen = new Set<string>();
  while (queue.length) {
    const path = queue.pop()!;
    if (seen.has(path) || VENDOR.test(path)) continue;
    seen.add(path);
    if (/\.(tsx?|mjs)$/.test(path)) queue.push(...importsOf(path, readRepoFile(path), exists));
  }
  return [...seen].sort();
}
/** 沒被樣式規則管到的檔。 */
const missing = (paths: readonly string[], isCovered: (p: string) => boolean) => paths.filter((p) => !isCovered(p) && !(p in OUTSIDE));

const RULES = ['rent/ds-no-raw-values', 'rent/ui-no-hardcoded-style', 'rent/ds-prototype-style'];
/** 繞過樣式檢查的註解：關掉全部，或關掉 rent/ 的規則。 */
const DISABLE = /eslint-disable(?:-next-line|-line)?(?!\S)(?:\s*(?:\*\/|--|$)|[^\n]*\brent\/)/m;

const files = reachable();
const scoped = prototypeScope.flatMap((glob) => (!glob.endsWith('/**') ? [glob] : listFiles(glob.replace(/\/\*\*$/, ''), (p) => !/\.test\.\w+$/.test(p))));

describe('原型用到的檔都受樣式規則管', () => {
  it('從每一頁的匯入往下追，沒有漏掉的檔', () => {
    expect(files.length).toBeGreaterThan(60);
    expect(files).toContain('src/components/asset-prototype/Blocks.tsx');
    expect(missing(files, covered), '這些檔不受樣式規則管。改法：把資料夾加進 eslint.config.mjs 的 prototypeScope').toEqual([]);
  });

  it('不在範圍內的檔有登記理由，沒用到的已刪掉', () => {
    for (const [path, reason] of Object.entries(OUTSIDE)) {
      expect(files, path).toContain(path);
      expect(reason.length, path).toBeGreaterThan(5);
    }
  });

  it('改壞會失敗：原型元件放到範圍外的資料夾', () => {
    expect(importsOf('src/a/B.tsx', `import X from '@/components/my-look/Card'; import { y } from "./C";`, () => true)).toEqual(['src/components/my-look/Card.tsx']);
    expect(missing(['src/components/my-look/Card.tsx'], covered)).toEqual(['src/components/my-look/Card.tsx']);
    // 從範圍拿掉一個資料夾也抓得到
    expect(missing(files, inScope([...designSystemScope, ...prototypeScope.filter((g) => !g.includes('asset-prototype'))])).length).toBeGreaterThan(0);
  });

  it('實際生效的設定：每個資料夾都開著三條規則與 style 屬性的規則，而且是錯誤等級', async () => {
    const eslint = new ESLint({ cwd: process.cwd() });
    const samples = ['src/components/asset-prototype/Blocks.tsx', 'src/components/design-system-settings/AssetHomePrototype.tsx', 'src/app/settings/design-system/prototypes/asset-home/page.tsx', 'src/lib/design-system/prototype-asset/seeds.ts', 'src/components/signature-editor/SignatureEditorDemo.tsx', 'src/components/paper-confirm/PrototypeFlow.tsx', 'src/components/second-admin/SecondAdminDemo.tsx'];
    for (const path of samples) {
      const config = (await eslint.calculateConfigForFile(path)) as { rules: Record<string, [number, { own?: boolean }?]> };
      for (const rule of [...RULES, ...(path.endsWith('.tsx') ? ['rent/no-inline-style'] : [])]) expect(config.rules[rule]?.[0], `${path} ${rule}`).toBe(2);
      if (/asset-prototype|second-admin\/|settings/.test(path)) expect(config.rules['rent/ds-prototype-style'][1]?.own, path).toBe(true);
    }
  });
});

describe('現有的原型通過官方元件的允許名單', () => {
  // 用實際生效的設定（含放行名單），只跑這一條規則；型別資訊用不到，關掉省記憶體。
  const eslint = new ESLint({
    cwd: process.cwd(),
    ruleFilter: ({ ruleId }) => ruleId === 'rent/ds-prototype-style',
    overrideConfig: { files: ['**/*.{ts,tsx}'], languageOptions: { parserOptions: { projectService: false } } },
  });
  const PAGES = ['asset-home', 'asset-sale', 'asset-money', 'asset-entry', 'asset-docs', 'asset-matters'].map((name) => `src/app/settings/design-system/prototypes/${name}/page.tsx`);

  it('資產主頁、賣掉這棟與展示站用到的每個檔都是零違反', async () => {
    for (const page of PAGES) expect(files).toContain(page);
    const results = await eslint.lintFiles(files.filter((p) => covered(p) && /\.(tsx?|mjs)$/.test(p)));
    expect(results.flatMap((r) => r.messages.map((m) => `${r.filePath}:${m.line} ${m.message.split('。')[0]}`))).toEqual([]);
  }, 60_000);

  it.each(['min-h-96', 'max-h-1', 'h-12'])('改壞會失敗：原型的官方按鈕加 %s', async (cls) => {
    const path = 'src/components/asset-prototype/ActButton.tsx';
    const broken = readRepoFile(path).replace('<Button variant={variant} aria-label={act.name}', `<Button className="${cls}" variant={variant} aria-label={act.name}`);
    expect(broken).not.toBe(readRepoFile(path));
    const [result] = await eslint.lintText(broken, { filePath: path });
    expect(result.messages.map((m) => m.message).join()).toContain(cls);
  }, 60_000);

  it('登記的匯入常數和原檔的值一致', () => {
    for (const [from, constants] of Object.entries(KNOWN_CLASS_CONSTANTS)) {
      const source = readRepoFile(`${from.replace(/^@\//, 'src/')}.tsx`);
      for (const [name, value] of Object.entries(constants)) expect(source, `${from} 的 ${name}`).toContain(`export const ${name} = '${value}';`);
    }
  });
});

describe('繞過規則的寫法', () => {
  it('原型資料夾沒有樣式檔', () => {
    expect(scoped.length).toBeGreaterThan(60);
    expect(scoped.filter((p) => /\.(css|scss|sass|less)$/.test(p)), '外觀的值只在 src/components/reui/theme-official.css').toEqual([]);
  });

  it('沒有用註解關掉樣式規則', () => {
    const all = [...new Set([...files, ...scoped])].filter((p) => /\.(tsx?|mjs)$/.test(p));
    expect(all.filter((p) => DISABLE.test(readRepoFile(p))), '改法：拿掉註解。真的需要例外時，寫進 eslint.config.mjs 的 prototypeStyleExceptions 並附理由').toEqual([]);
  });

  it('改壞會失敗：關掉全部或關掉 rent/ 規則的註解', () => {
    for (const bad of ['/* eslint-disable */', '// eslint-disable-next-line', '// eslint-disable-line -- 趕時間', '/* eslint-disable rent/ds-no-raw-values */', '{/* eslint-disable-next-line react/x, rent/no-inline-style -- 理由 */}']) expect(DISABLE.test(bad), bad).toBe(true);
    for (const fine of ['// eslint-disable-next-line react-hooks/exhaustive-deps -- 理由', '/* eslint-disable @typescript-eslint/no-explicit-any */']) expect(DISABLE.test(fine), fine).toBe(false);
  });
});

describe('放行名單', () => {
  it('原型的例外：只有登記的這幾個檔，每一個有理由，放行的寫法真的還在用', () => {
    expect(prototypeStyleExceptions.flatMap((e) => e.files).sort()).toEqual([
      'src/components/paper-confirm/OfficialConfirmScreen.tsx',
      'src/components/public-confirm/OfficialScreens.tsx',
      'src/components/signature-editor/EditorPages.tsx',
      'src/components/signature-editor/SeatSummary.tsx',
      'src/lib/design-system/brand.ts',
      'src/lib/design-system/official-shell.ts',
    ]);
    for (const { files: paths, reason, rules } of prototypeStyleExceptions) {
      expect(reason.length, paths[0]).toBeGreaterThan(10);
      const source = paths.map(readRepoFile).join('\n');
      for (const [level, options] of Object.values(rules) as [string, { official?: string[]; allow?: string[] | number }][]) {
        expect(level).toBe('error');
        for (const token of [...(options.official ?? []), ...(Array.isArray(options.allow) ? options.allow : [])]) expect(source, `${paths[0]} 已經沒有「${token}」，刪掉這一項`).toContain(token === 'el.style' ? '.style' : token);
      }
    }
  });

  it('官方範例的放行類別：沒有多的，每一個都還在用', () => {
    const blocks = listFiles('src/components/reui/blocks', (p) => p.endsWith('.tsx')).map(readRepoFile).join('\n').split(/[\s"'`]+/);
    expect(officialBlockClasses.filter((cls) => !blocks.includes(cls)), '沒用到的放行要刪掉').toEqual([]);
    // 清單變長代表官方範例多了任意值：先確認是官方原檔就有的，再改這個數字，並在 PR 寫出處
    expect(officialBlockClasses.length).toBe(17);
  });

  it('主元件可以多匯入的業務元件：只有登記的這幾個完整路徑', async () => {
    const eslint = new ESLint({ cwd: process.cwd() });
    const extra: Record<string, string[]> = {};
    for (const e of ROUTE_REGISTRY.filter((x) => x.status === 'migrated' && x.route.startsWith(SHOWCASE)))
      for (const main of e.mains) {
        const config = (await eslint.calculateConfigForFile(main)) as { rules: Record<string, [number, { allowImports?: string[] }?]> };
        const [level, options] = config.rules['rent/ds-page-composes-only'];
        expect(level, main).toBe(2);
        if (options?.allowImports?.length) extra[main.split('/').pop()!] = options.allowImports;
      }
    expect(extra).toEqual({
      'AssetHomePrototype.tsx': ['@/components/asset-prototype/use-asset-prototype'],
      'AssetSalePrototype.tsx': ['@/components/asset-prototype/use-asset-prototype'],
      'AssetMoneyPrototype.tsx': ['@/components/asset-prototype/use-asset-prototype'],
      'AssetEntryPrototype.tsx': ['@/components/asset-prototype/use-asset-prototype'],
      'AssetDocsPrototype.tsx': ['@/components/asset-prototype/use-asset-prototype'],
      'AssetMattersPrototype.tsx': ['@/components/asset-prototype/use-asset-prototype'],
      'PaperConfirmPrototype.tsx': ['@/components/paper-confirm/PrototypeFlow'],
      'SecondAdminPrototype.tsx': ['@/components/second-admin/SecondAdminDemo'],
      'SignatureEditorPrototype.tsx': ['@/components/signature-editor/SignatureEditorDemo'],
    });
  });
});

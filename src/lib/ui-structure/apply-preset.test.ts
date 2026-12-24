import { createHash } from 'node:crypto';
import { cpSync, mkdtempSync, readFileSync, readdirSync, rmSync, statSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join, relative } from 'node:path';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { applyPreset } from '../../../scripts/ui/apply-preset.mjs';

// 換官方外觀的指令（#1372）。官方工具與網路由假的介面代替；真的官方工具在 repo 的副本實測，耗時寫在 PR。
// 驗收條件：失敗時不改任何檔並寫出原因；對比不合格時以非零結束並寫出顏色與量到的對比；換外觀只動專用目錄與主題檔。

const REPO = process.cwd();
const OFFICIAL = 'src/components/reui/official';
const COPIED = ['package.json', OFFICIAL, 'src/components/reui/theme-official.css', 'src/lib/utils.ts'];

let root: string;
beforeEach(() => {
  root = mkdtempSync(join(tmpdir(), 'apply-preset-'));
  for (const path of COPIED) cpSync(join(REPO, path), join(root, path), { recursive: true });
});
afterEach(() => rmSync(root, { recursive: true, force: true }));

/** 目錄裡每個檔的雜湊：比對「沒有改任何檔」。 */
function snapshot(dir: string): Record<string, string> {
  const out: Record<string, string> = {};
  const walk = (d: string) => {
    for (const name of readdirSync(d)) {
      const full = join(d, name);
      if (statSync(full).isDirectory()) walk(full);
      else out[relative(dir, full)] = createHash('sha256').update(readFileSync(full)).digest('hex');
    }
  };
  walk(dir);
  return out;
}

const read = (path: string) => readFileSync(join(root, path), 'utf8');
const PRESET_CSS = readFileSync(join(REPO, OFFICIAL, 'fixtures/preset.css'), 'utf8');
const MANIFEST = JSON.parse(readFileSync(join(REPO, OFFICIAL, 'fixtures/preset.json'), 'utf8'));
/** 字型和目前不同的另一組設定：目前是 Inter 時用 bJ1（Noto Sans），不是時用 b27GcrRo（Inter）。 */
const [OTHER, OTHER_FONT] = MANIFEST.font.id === 'inter' ? ['bJ1', 'noto-sans'] : ['b27GcrRo', 'inter'];

/** 現在裝的官方元件：當作官方工具給目前這組設定（MANIFEST.code）的結果。 */
function installed() {
  const files: Record<string, string> = {};
  for (const sub of ['ui', 'hooks']) for (const name of readdirSync(join(REPO, OFFICIAL, sub))) files[`${sub}/${name}`] = readFileSync(join(REPO, OFFICIAL, sub, name), 'utf8');
  return files;
}

function fakeTool(overrides: Partial<Record<string, unknown>> = {}) {
  return {
    version: () => '4.24.1',
    checkNetwork: async () => null,
    stage: async () => ({ css: PRESET_CSS, componentsJson: { ...JSON.parse(readFileSync(join(REPO, OFFICIAL, 'components.json'), 'utf8')), style: MANIFEST.style }, files: installed() }),
    fetchFont: async () => ({
      ...MANIFEST.font,
      woff2: readFileSync(join(REPO, OFFICIAL, 'fonts', MANIFEST.font.file)),
      license: readFileSync(join(REPO, OFFICIAL, 'fonts/LICENSE')),
    }),
    ...overrides,
  };
}

const quiet = () => {
  const lines: string[] = [];
  return { lines, log: (line: string) => lines.push(line) };
};

describe('換官方外觀的指令：失敗時不改任何檔並寫出原因', () => {
  const cases: Array<[string, string, Record<string, unknown>, RegExp]> = [
    ['代碼不存在', 'zzzz', {}, /代碼不存在：zzzz/],
    ['官方工具版本和鎖定的不同', 'bJ1', { version: () => '4.25.0' }, /官方工具的版本是 4\.25\.0，package\.json 鎖定 4\.24\.1/],
    ['沒有網路', 'bJ1', { checkNetwork: async () => 'getaddrinfo ENOTFOUND ui.shadcn.com' }, /連不到官方元件庫.*ENOTFOUND/],
    ['官方工具失敗', 'bJ1', { stage: async () => { throw new Error('apply 結束碼 1'); } }, /官方工具執行失敗：apply 結束碼 1/],
    ['取不到字型', OTHER, { fetchFont: async () => { throw new Error('npm pack 結束碼 1'); } }, new RegExp(`取不到字型 ${OTHER_FONT}：npm pack 結束碼 1`)],
  ];
  for (const [title, code, overrides, message] of cases) {
    it(title, async () => {
      const before = snapshot(root);
      const { lines, log } = quiet();
      const exit = await applyPreset({ root, code, tool: fakeTool(overrides), log });
      expect(exit).not.toBe(0);
      expect(lines.join('\n')).toMatch(message);
      expect(lines.join('\n')).toContain('沒有改任何檔');
      expect(snapshot(root)).toEqual(before);
    });
  }

  it('新外觀的元件要用根目錄沒有的套件：寫出套件名稱', async () => {
    const before = snapshot(root);
    const { lines, log } = quiet();
    const files = { ...installed(), 'ui/button.tsx': 'import { Icon } from "@tabler/icons-react"\nexport const x = Icon\n' };
    const exit = await applyPreset({ root, code: 'bJ1', tool: fakeTool({ stage: async () => ({ ...(await fakeTool().stage()), files }) }), log });
    expect(exit).not.toBe(0);
    expect(lines.join('\n')).toMatch(/根目錄的 package\.json 沒有這些套件：@tabler\/icons-react/);
    expect(snapshot(root)).toEqual(before);
  });

  it('加深的顏色對比不合格：以非零結束，寫出顏色與量到的對比', async () => {
    const before = snapshot(root);
    const { lines, log } = quiet();
    const css = PRESET_CSS.replace(/(:root \{[\s\S]*?\n\s*--muted: )[^;]+;/, '$1oklch(0.75 0 0);');
    const exit = await applyPreset({ root, code: 'bJ1', tool: fakeTool({ stage: async () => ({ ...(await fakeTool().stage()), css }) }), log });
    expect(exit).not.toBe(0);
    expect(lines.join('\n')).toMatch(/--muted-foreground（oklch\(0\.53 0 0\)）在 --muted（oklch\(0\.75 0 0\)）上量到 \d\.\d\d:1，不到門檻 4\.60:1/);
    expect(snapshot(root)).toEqual(before);
  });
});

describe('換官方外觀的指令：成功時', () => {
  it('給目前這組設定（現在是 b27GcrRo）：每個檔都不變；字型取紀錄的版本，不取最新版', async () => {
    const before = snapshot(root);
    const asked: unknown[][] = [];
    const base = fakeTool();
    const exit = await applyPreset({ root, code: MANIFEST.code, tool: { ...base, fetchFont: async (...args: unknown[]) => (asked.push(args), base.fetchFont()) }, log: quiet().log });
    expect(exit).toBe(0);
    expect(snapshot(root)).toEqual(before);
    expect(asked).toEqual([[MANIFEST.font.id, MANIFEST.font.version]]);
  });

  it('換成別的字型：取最新版', async () => {
    const asked: unknown[][] = [];
    const base = fakeTool();
    await applyPreset({ root, code: OTHER, tool: { ...base, fetchFont: async (...args: unknown[]) => (asked.push(args), base.fetchFont()) }, log: quiet().log });
    expect(asked).toEqual([[OTHER_FONT, undefined]]);
  });

  it('給另一組：元件、設定、主題值、字型與雜湊都換掉，共用的工具檔不變，專用目錄沒有安裝殘留', async () => {
    const utils = read('src/lib/utils.ts');
    const files = { ...installed(), 'ui/button.tsx': `${installed()['ui/button.tsx']}\n// nova\n` };
    const css = PRESET_CSS.replace(/(:root \{[\s\S]*?\n\s*--primary: )[^;]+;/, '$1oklch(0.3 0.1 250);');
    const tool = fakeTool({
      stage: async () => ({ css, componentsJson: { style: 'radix-nova', iconLibrary: 'lucide', menuColor: 'inverted-translucent', menuAccent: 'subtle', tailwind: { baseColor: 'neutral' } }, files }),
      fetchFont: async () => ({ ...MANIFEST.font, id: 'noto-sans', family: 'Noto Sans', package: '@fontsource-variable/noto-sans', file: 'noto-sans-latin-wght-normal.woff2', woff2: Buffer.from('font'), license: Buffer.from('license') }),
    });
    const { lines, log } = quiet();
    const exit = await applyPreset({ root, code: 'bJ1', tool, log });
    expect(exit, lines.join('\n')).toBe(0);

    expect(read(`${OFFICIAL}/ui/button.tsx`)).toContain('// nova');
    const config = JSON.parse(read(`${OFFICIAL}/components.json`));
    expect(config).toMatchObject({ style: 'radix-nova', menuColor: 'inverted-translucent', aliases: { ui: '@/components/reui/official/ui' } });
    expect(read(`${OFFICIAL}/fixtures/preset.css`)).toBe(css);
    expect(JSON.parse(read(`${OFFICIAL}/fixtures/preset.json`))).toMatchObject({ code: 'bJ1', style: 'radix-nova', font: { id: 'noto-sans' } });
    const theme = read('src/components/reui/theme-official.css');
    expect(theme).toContain('--primary: oklch(0.3 0.1 250);');
    expect(theme).toContain("--official-font: 'Noto Sans Variable'");
    expect(theme).toContain("url('./official/fonts/noto-sans-latin-wght-normal.woff2')");
    expect(readdirSync(join(root, OFFICIAL, 'fonts')).sort()).toEqual(['LICENSE', 'noto-sans-latin-wght-normal.woff2']);
    expect(JSON.parse(read(`${OFFICIAL}/fixtures/hashes.json`))['ui/button.tsx']).toBe(createHash('sha256').update(files['ui/button.tsx']).digest('hex').slice(0, 16));

    expect(read('src/lib/utils.ts')).toBe(utils);
    expect(readdirSync(join(root, OFFICIAL))).not.toContain('node_modules');
    expect(readdirSync(join(root, OFFICIAL))).not.toContain('package-lock.json');
    expect(read(`${OFFICIAL}/package.json`)).toBe(readFileSync(join(REPO, OFFICIAL, 'package.json'), 'utf8'));
    // 只能從 CI 取得的東西：寫出接下來要做的步驟
    expect(lines.join('\n')).toMatch(/接下來在 CI 做/);
  });
});

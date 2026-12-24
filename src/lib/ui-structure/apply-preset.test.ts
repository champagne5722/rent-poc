import { createHash } from 'node:crypto';
import { cpSync, existsSync, mkdtempSync, readFileSync, readdirSync, rmSync, statSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join, relative } from 'node:path';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { applyPreset } from '../../../scripts/ui/apply-preset.mjs';
import { updateRecords } from '../../../scripts/ui/official-components.mjs';

// 換官方外觀的指令（#1372）。官方工具與網路由假的介面代替；真的官方工具在 repo 的副本實測，耗時寫在 PR。
// 驗收條件：失敗時不改任何檔並寫出原因；對比不合格時以非零結束並寫出顏色與量到的對比；換外觀只動專用目錄與主題檔。

const REPO = process.cwd();
const OFFICIAL = 'src/components/reui/official';
const COPIED = ['package.json', OFFICIAL, 'src/components/reui/theme-official.css', 'src/lib/utils.ts', 'scripts/ui/preset-pins.json'];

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

/**
 * 假的 fontsource：給版本時回那一版；沒給版本時回「最新版」9.9.9，內容和 repo 裡的字型檔不同。
 * 模擬上游的最新版已經不是 5.3.2 的情況。
 */
function fakeFont(id: string, version?: string) {
  if (id === MANIFEST.font.id && version === MANIFEST.font.version) return fakeTool().fetchFont();
  const family = id === 'inter' ? 'Inter' : 'Noto Sans';
  const v = version ?? '9.9.9';
  return { ...MANIFEST.font, id, family, package: `@fontsource-variable/${id}`, version: v, file: `${id}-latin-wght-normal.woff2`, woff2: Buffer.from(`${id} ${v}`), license: Buffer.from(`license ${v}`) };
}

describe('換官方外觀的指令：寫檔途中失敗', () => {
  it('已改的檔還原、這次新增的檔移除，結束碼非零並寫出原因；repo 目錄的雜湊和執行前相同', async () => {
    const before = snapshot(root);
    const { lines, log } = quiet();
    // 假的官方工具：多一個新元件檔、少一個舊檔、改一個檔；假的 fontsource 給的授權檔不是檔案內容，寫到授權檔時失敗。
    // 失敗前已經刪了舊檔、改了元件、設定、樣式檔、紀錄，刪了舊字型、寫了新字型
    const kept = installed();
    delete kept['ui/tooltip.tsx'];
    const files = { ...kept, 'ui/button.tsx': `${kept['ui/button.tsx']}\n// nova\n`, 'ui/extra/new-part.tsx': kept['ui/card.tsx'] };
    const tool = fakeTool({
      stage: async () => ({ ...(await fakeTool().stage()), files, componentsJson: { ...(await fakeTool().stage()).componentsJson, style: 'radix-nova' } }),
      fetchFont: async () => ({ ...fakeFont('noto-sans', '5.2.9'), license: 42 }),
    });
    const exit = await applyPreset({ root, code: 'bJ1', tool, log });
    expect(exit).not.toBe(0);
    const out = lines.join('\n');
    expect(out).toMatch(/寫檔途中失敗：.*data/);
    expect(out).toMatch(/已還原：改過或刪掉的 \d+ 個檔寫回原本的內容，這次新增的 \d+ 個檔已移除/);
    expect(snapshot(root)).toEqual(before);
    expect(existsSync(join(root, OFFICIAL, 'ui/extra')), '這次新增的資料夾也移除').toBe(false);
  });
});

describe('換官方外觀的指令：定案外觀 b27GcrRo 的字型版本固定', () => {
  /** 官方工具：b27GcrRo 給現在裝的元件與樣式檔，其他代碼給改過的。 */
  const stage = async ({ code }: { code: string }) =>
    code === 'b27GcrRo'
      ? fakeTool().stage()
      : { ...(await fakeTool().stage()), css: PRESET_CSS.replace(/(:root \{[\s\S]*?\n\s*--primary: )[^;]+;/, '$1oklch(0.3 0.1 250);'), componentsJson: { ...(await fakeTool().stage()).componentsJson, style: 'radix-nova' } };

  it('換成 bJ1 再換回 b27GcrRo：每個檔和換之前相同，字型取固定紀錄的 5.3.2，不取最新版', async () => {
    expect(MANIFEST.code).toBe('b27GcrRo');
    const before = snapshot(root);
    const asked: unknown[][] = [];
    const tool = fakeTool({ stage, fetchFont: async (id: string, version?: string) => (asked.push([id, version]), fakeFont(id, version)) });
    const away = quiet();
    expect(await applyPreset({ root, code: 'bJ1', tool, log: away.log }), away.lines.join('\n')).toBe(0);
    expect(JSON.parse(read(`${OFFICIAL}/fixtures/preset.json`)).font.id).toBe('noto-sans');
    const back = quiet();
    expect(await applyPreset({ root, code: 'b27GcrRo', tool, log: back.log }), back.lines.join('\n')).toBe(0);
    expect(asked).toEqual([['noto-sans', undefined], ['inter', '5.3.2']]);
    expect(snapshot(root)).toEqual(before);
  });

  it('換回時元件檔和固定紀錄的雜湊不同（上游更新了元件）：寫出是哪些檔，不只印成功；固定紀錄不被改', async () => {
    const pins = read('scripts/ui/preset-pins.json');
    const files = { ...installed(), 'ui/button.tsx': `${installed()['ui/button.tsx']}\n// 上游改過\n` };
    const tool = fakeTool({ stage: async () => ({ ...(await fakeTool().stage()), files }) });
    const { lines, log } = quiet();
    expect(await applyPreset({ root, code: 'b27GcrRo', tool, log })).toBe(0);
    const out = lines.join('\n');
    expect(out).toMatch(/有 1 個元件檔和固定紀錄不同/);
    expect(out).toMatch(/下列 1 個元件檔和 scripts\/ui\/preset-pins\.json 記的 b27GcrRo 雜湊不同[^\n]*\n {2}- src\/components\/reui\/official\/ui\/button\.tsx\n/);
    expect(out).toContain('official-components.guard.test.ts 會失敗');
    expect(read('scripts/ui/preset-pins.json')).toBe(pins);
  });

  it('元件檔和固定紀錄相同時，不寫注意事項', async () => {
    const { lines, log } = quiet();
    expect(await applyPreset({ root, code: 'b27GcrRo', tool: fakeTool(), log })).toBe(0);
    expect(lines.join('\n')).not.toContain('雜湊不同');
  });

  it('安裝或升級元件後的 --update：目前是定案外觀時，元件雜湊與固定紀錄一起更新', () => {
    writeFileSync(join(root, OFFICIAL, 'ui/new-part.tsx'), 'export const x = 1\n');
    expect(updateRecords(root)).toEqual([`${OFFICIAL}/fixtures/hashes.json`, 'scripts/ui/preset-pins.json']);
    const hashes = JSON.parse(read(`${OFFICIAL}/fixtures/hashes.json`));
    expect(hashes['ui/new-part.tsx']).toMatch(/^[0-9a-f]{16}$/);
    expect(JSON.parse(read('scripts/ui/preset-pins.json')).b27GcrRo.components).toEqual(hashes);
  });

  it('下載到的字型檔和固定紀錄的雜湊不同：改任何檔之前停下，寫出原因', async () => {
    const before = snapshot(root);
    const { lines, log } = quiet();
    const tool = fakeTool({ fetchFont: async () => ({ ...(await fakeTool().fetchFont()), woff2: Buffer.from('被換掉的字型檔') }) });
    const exit = await applyPreset({ root, code: 'b27GcrRo', tool, log });
    expect(exit).not.toBe(0);
    expect(lines.join('\n')).toMatch(/字型 inter 5\.3\.2 的字型檔雜湊 [0-9a-f]{64} 和紀錄的 7607354f[0-9a-f]{56}（scripts\/ui\/preset-pins\.json）不同/);
    expect(lines.join('\n')).toContain('沒有改任何檔');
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

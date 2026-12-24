import { createHash } from 'node:crypto';
import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { decodePreset } from 'shadcn/preset';
import { describe, expect, it } from 'vitest';
import { PASS_CONTRAST, deriveOfficialTheme, fontStack, readThemeBlock, renderThemeBlock } from '../../../scripts/ui/official-preset.mjs';
import { readRepoFile } from './source-scan';
import { REUI_THEME_FILE, isTokenRule, parseCssRules, tokenValues } from './reui-theme';

// 官方外框的頁（data-official，#1222、ADR-0119）的值等於官方設定（目前是使用者選的 b27GcrRo）。
// 依據：使用者 2026-12-23「都先用預設的就好 --preset b27GcrRo」。
// 主題值由換外觀的指令（npm run ui:preset，#1372）從官方工具產生的樣式檔轉出。畫面上的 px 由 e2e/flows/design-system-reui.e2e.ts 的 OFFICIAL 量測。

const OFFICIAL_FILE = 'src/components/reui/theme-official.css';
const PRESET_FILE = 'src/components/reui/official/fixtures/preset.css';
const MANIFEST = JSON.parse(readRepoFile('src/components/reui/official/fixtures/preset.json'));
const PINS = JSON.parse(readRepoFile('scripts/ui/preset-pins.json'));
const OFFICIAL_ROOT = ':root:has([data-official])';
const rules = parseCssRules(readRepoFile(OFFICIAL_FILE));
const own = tokenValues(rules);
const presetCss = readRepoFile(PRESET_FILE);
const derived = deriveOfficialTheme(presetCss);
const sha256 = (data: string | Buffer) => createHash('sha256').update(data).digest('hex');
const HOW = '改法：主題值不手改。要換外觀執行 npm run ui:preset -- <官方設定代碼>（docs/agents/ui.md「換官方外觀的指令」）';

describe('官方外觀的主題值由指令產生', () => {
  it('官方樣式檔與字型檔就是指令取得的那一份（雜湊等於 preset.json 的紀錄）', () => {
    expect(sha256(presetCss), HOW).toBe(MANIFEST.sha256.css);
    expect(sha256(readFileSync(join(process.cwd(), 'src/components/reui/official/fonts', MANIFEST.font.file))), HOW).toBe(MANIFEST.sha256.font);
  });

  it('preset.json 記的官方工具版本等於根目錄 package.json 鎖定的版本', () => {
    const pkg = JSON.parse(readRepoFile('package.json'));
    const locked = pkg.devDependencies?.shadcn ?? pkg.dependencies?.shadcn;
    expect(locked, 'package.json 沒有鎖定 shadcn 的版本').toMatch(/^\d+\.\d+\.\d+$/);
    expect(MANIFEST.shadcn, `${HOW}。升級官方工具後要重新執行指令`).toBe(locked);
  });

  it('定案外觀 b27GcrRo 的字型有固定紀錄（scripts/ui/preset-pins.json，指令只讀不寫），和官方設定的字型相同', () => {
    const pin = PINS.b27GcrRo?.font;
    expect(pin, 'scripts/ui/preset-pins.json 沒有 b27GcrRo 的字型紀錄').toBeDefined();
    expect(pin.id).toBe(decodePreset('b27GcrRo')?.font);
    expect(pin.version).toMatch(/^\d+\.\d+\.\d+$/);
    expect(pin.sha256).toMatch(/^[0-9a-f]{64}$/);
  });

  it('目前的設定有固定紀錄時，字型的版本與字型檔的雜湊等於固定紀錄', () => {
    const pin = PINS[MANIFEST.code]?.font;
    if (!pin) return;
    expect({ id: MANIFEST.font.id, version: MANIFEST.font.version, sha256: MANIFEST.sha256.font }, '字型和固定紀錄不同。改法：執行 npm run ui:preset -- ' + MANIFEST.code + '，不要改 scripts/ui/preset-pins.json').toEqual(pin);
  });

  it('主題檔裡「官方設定的值」區段等於由官方樣式檔轉出的結果', () => {
    expect(readThemeBlock(readRepoFile(OFFICIAL_FILE)), HOW).toBe(renderThemeBlock(presetCss, MANIFEST));
  });

  it('自我檢查：手改一個值抓得到', () => {
    const edited = readRepoFile(OFFICIAL_FILE).replace('--primary: oklch(', '--primary: oklch(0.3 0.1 250); --x: oklch(');
    expect(readThemeBlock(edited)).not.toBe(renderThemeBlock(presetCss, MANIFEST));
  });
});

describe('官方外框的頁：主題值照官方設定', () => {
  it('只套在帶 data-official 的頁', () => {
    expect(rules.length).toBeGreaterThan(1);
    for (const rule of rules) for (const selector of rule.selector.split(/,(?![^()]*\))/)) expect(selector.trim().startsWith(OFFICIAL_ROOT), selector).toBe(true);
  });

  it('顏色與圓角等於官方工具產生的值，不同的只有加深的兩個', () => {
    const names = Object.keys(derived.tokens);
    expect(names.length).toBeGreaterThan(25);
    expect(Object.fromEntries(names.map((name) => [name, own[name]]))).toEqual(derived.tokens);
    expect(derived.checks.map((c) => c.name)).toEqual(['--muted-foreground', '--destructive']);
  });

  it('加深的兩個顏色在各自的底色上至少 4.5:1，含色域換算的餘量（PASS_CONTRAST）', () => {
    for (const check of derived.checks) expect(check.ratio, `${check.name} 在${check.on}`).toBeGreaterThanOrEqual(PASS_CONTRAST);
  });

  it('元件直接讀的圓角變數，算法等於官方', () => {
    for (const name of ['--radius-xl', '--radius-4xl']) expect(presetCss).toContain(`${name}: ${own[name]};`);
  });

  it('字型是官方設定的字型，檔案附在專用目錄；根字級是瀏覽器預設（16px），html 與 body 都套', () => {
    expect(own['--official-font']).toBe(fontStack(MANIFEST.font));
    expect(readRepoFile(OFFICIAL_FILE)).toContain(`url('./official/fonts/${MANIFEST.font.file}')`);
    const root = rules.find((r) => !isTokenRule(r));
    expect(root?.selector.split(',').map((s) => s.trim())).toEqual([OFFICIAL_ROOT, `${OFFICIAL_ROOT} body`]);
    expect(root?.declarations).toEqual([
      { name: 'font-size', value: 'var(--official-root-size)' },
      { name: 'line-height', value: 'var(--ui-line-height)' },
      { name: 'font-family', value: 'var(--official-font)' },
    ]);
    expect(own['--official-root-size']).toBe('100%');
  });

  it('後台改過的 Tailwind 預設值都寫回來', () => {
    expect(own).toMatchObject({
      '--spacing': '0.25rem',
      '--text-xs': '0.75rem',
      '--text-sm': '0.875rem',
      '--text-base': '1rem',
      '--text-2xl': '1.5rem',
      '--font-weight-medium': '500',
    });
  });

  it('彈出層的字級規則不套在官方外框的頁：卡片內容（card-content）要繼承卡片的 text-sm', () => {
    const popup = parseCssRules(readRepoFile('src/components/reui/reui.css')).filter((r) => r.selector.includes("[data-slot$='-content']") && r.declarations.some((d) => d.name === 'font-size'));
    expect(popup.length).toBe(1);
    expect(popup[0].selector).toContain(':root:not(:has([data-official]))');
  });

  it('在 theme-reui.css 之後載入，才蓋得過它的值', () => {
    const css = readRepoFile('src/components/reui/reui.css');
    expect(css.indexOf("@import './theme-official.css'")).toBeGreaterThan(css.indexOf("@import './theme-reui.css'"));
  });
});

describe('ReUI 主題的統一尺寸不套在官方外框的頁', () => {
  // 改尺寸、字級或字重的元件規則，選擇器必須排除 data-official；只有展示站自己的元件（官方範例沒有）可以不排除
  const SIZE = /^(height|width|min-height|padding.*|font-size|font-weight|line-height|align-self|grid-row)$/;
  const OWN_PARTS = /\[data-slot='(breadcrumb-link|field-label|setting-link|item|item-group|filter-bar)'\]|\[data-type='|data-density\]|header:has\(> \[data-slot='sidebar-trigger'\]\)/;
  const sized = parseCssRules(readRepoFile(REUI_THEME_FILE)).filter((r) => !isTokenRule(r) && r.declarations.some((d) => SIZE.test(d.name)));

  it('官方範例用到的元件，尺寸規則都排除 data-official', () => {
    expect(sized.length).toBeGreaterThan(10);
    const leaks = sized.flatMap((r) => r.selector.split(/,\s*\n/)).map((s) => s.trim()).filter((s) => !s.includes(':where(:not(:has([data-official])))') && !OWN_PARTS.test(s));
    expect(leaks, '這些規則會蓋掉官方元件的尺寸。改法：選擇器開頭寫 :root:has([data-theme=\'reui\']):where(:not(:has([data-official])))').toEqual([]);
  });
});

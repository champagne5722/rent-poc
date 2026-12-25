import { describe, expect, it } from 'vitest';
import { toXyz } from '../../../scripts/ci/demo-acceptance-color.mjs';
import { readRepoFile } from '@/lib/ui-structure/source-scan';
import { parseCssRules, tokenValues } from '@/lib/ui-structure/reui-theme';
import { parseThemeVars } from '@/lib/ui-structure/theme-file';
import { BOX_STYLE, OVERLAP_STYLE } from './box-style';

// 簽名框的顏色（#1536）：合約編輯頁與官方外觀的頁都要有定義、分得出出租人與承租人，框內的字至少 4.5:1。
// 值從樣式檔解析：代號改名或拿掉時這裡失敗，不會默默退回別的顏色。

const reui = readRepoFile('src/components/reui/reui.css');
const inline = parseThemeVars(reui.slice(reui.indexOf('@theme inline')));
const root = parseThemeVars(reui.slice(reui.indexOf('\n:root {')));
const linear = parseThemeVars(readRepoFile('src/components/reui/theme-linear.css'));
const reuiTheme = parseThemeVars(readRepoFile('src/components/reui/theme-reui.css'));
const official = tokenValues(parseCssRules(readRepoFile('src/components/reui/theme-official.css')));
/** legacy-antd-theme.yaml 的顏色由根版型寫成 --color-<名稱>。還沒換主題的頁靠它。 */
const design = Object.fromEntries([...readRepoFile('src/lib/legacy-antd-theme.yaml').matchAll(/^ {2}([a-z0-9-]+): "(#[0-9a-f]{6})"$/gim)].map((m) => [`--color-${m[1]}`, m[2]]));

const PAGES: Record<string, Record<string, string>> = {
  合約編輯頁: { ...design, ...root },
  // 不放 legacy-antd-theme.yaml：它刪掉之後，官方外觀的頁仍要有顏色
  官方外觀的頁: { ...root, ...linear, ...reuiTheme, ...official },
};

/** Tailwind 的顏色名稱（例如 warning）在某一頁解析出來的值。沒有定義時丟出錯誤。 */
function valueOf(name: string, vars: Record<string, string>): string {
  let value = inline[`--color-${name}`];
  if (!value) throw new Error(`reui.css 的 @theme inline 沒有 --color-${name}`);
  for (let i = 0; i < 8; i++) {
    const m = /^var\((--[\w-]+)(?:,\s*(.+))?\)$/.exec(value);
    if (!m) return value;
    const next = vars[m[1]] ?? m[2];
    if (!next) throw new Error(`${m[1]} 沒有定義`);
    value = next;
  }
  return value;
}
const luminance = (color: string) => {
  const xyz = toXyz(color);
  if (!xyz) throw new Error(`認不得的顏色 ${color}`);
  return xyz[1];
};
const contrast = (a: number, b: number) => (Math.max(a, b) + 0.05) / (Math.min(a, b) + 0.05);
const colorOf = ({ box }: { box: string }) => /^border-([a-z-]+) /.exec(box)![1];
/** 選到的框底色最深（24%）。用純黑疊在白紙上當下限，任何顏色的框都不會比它暗。 */
const DARKEST_BOX = 0.538;

it('框內不另外指定字色，用一般的文字色；reui.css 會掃這個資料夾產生類別', () => {
  const pages = readRepoFile('src/components/signature-editor/EditorPages.tsx');
  const inBox = pages.slice(pages.indexOf('<Rnd'), pages.indexOf('</Rnd>'));
  expect(inBox).toContain('text-xs');
  expect(inBox.match(/\btext-(?!xs\b)[\w[(-]+/g)).toBeNull();
  expect(reui).toContain("@source '../signature-editor';");
});

describe.each(Object.entries(PAGES))('%s', (_page, vars) => {
  const styles = Object.entries({ ...BOX_STYLE, overlap: OVERLAP_STYLE });

  it.each(styles)('%s 的框：代號有定義，邊線在白紙上至少 3:1，底色和邊線同一個顏色', (_signer, style) => {
    const color = colorOf(style);
    expect(style).toEqual({ box: `border-${color} bg-${color}/12`, selected: `bg-${color}/24` });
    expect(contrast(luminance(valueOf(color, vars)), 1)).toBeGreaterThanOrEqual(3);
  });

  it('框內的字在選到的框上至少 4.5:1', () => {
    expect(contrast(luminance(valueOf('foreground', vars)), DARKEST_BOX)).toBeGreaterThanOrEqual(4.5);
  });

  it('承租人的框是警告色（琥珀色），和出租人的主色分得出來', () => {
    const [a, b] = [BOX_STYLE.party_a, BOX_STYLE.party_b].map((style) => valueOf(colorOf(style), vars));
    expect(b).toBe('#a3560b');
    expect(contrast(luminance(a), luminance(b))).toBeGreaterThanOrEqual(1.5);
  });
});

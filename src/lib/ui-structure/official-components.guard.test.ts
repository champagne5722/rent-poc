import { readdirSync } from 'node:fs';
import { join } from 'node:path';
import { describe, expect, it } from 'vitest';
import { currentHashes, recordedHashes } from '../../../scripts/ui/official-components.mjs';
import { readRepoFile, stripComments } from './source-scan';

// 官方元件由官方工具安裝，不手抄、不手改（ADR-0119）。
// 依據：使用者 2026-12-23「我不要再有第二次自己重做然後什麼都不對的狀況」。

const OFFICIAL = 'src/components/reui/official';
const BLOCK = 'src/components/reui/blocks/sidebar-07';
const SOURCE = `${OFFICIAL}/fixtures/sidebar-07`;

/** className 裡的類別：字串與 cn()、樣板字串裡的字串都算。 */
function classesOf(source: string): Set<string> {
  const out = new Set<string>();
  for (const m of stripComments(source).matchAll(/className=(?:"([^"]*)"|\{([^}]*)\})/g)) {
    const texts = m[1] !== undefined ? [m[1]] : [...m[2].matchAll(/["'`]([^"'`]*)["'`]/g)].map((s) => s[1]);
    for (const text of texts) for (const name of text.split(/\s+/).filter(Boolean)) out.add(name);
  }
  return out;
}
const minus = (a: Set<string>, b: Set<string>) => [...a].filter((x) => !b.has(x)).sort();

describe('官方元件檔', () => {
  it('和官方工具安裝時一模一樣，沒有手改、多出或少掉的檔', () => {
    expect(currentHashes(), '改法：還原檔案。要換元件時用官方工具安裝，再執行 node scripts/ui/official-components.mjs --update（docs/agents/ui.md「使用官方元件」）').toEqual(recordedHashes());
  });

  it('目前是定案外觀（scripts/ui/preset-pins.json 有它）時，元件檔等於固定紀錄：換走再換回時上游改過的元件不會悄悄通過', () => {
    const code = JSON.parse(readRepoFile(`${OFFICIAL}/fixtures/preset.json`)).code;
    const pin = JSON.parse(readRepoFile('scripts/ui/preset-pins.json'))[code];
    if (!pin) return;
    expect(currentHashes(), `元件檔和 ${code} 的固定紀錄不同。改法：用 git diff 看差異；接受上游的改動時執行 node scripts/ui/official-components.mjs --update，不接受時用 git checkout 還原`).toEqual(pin.components);
  });

  it('專用目錄的設定是換外觀的指令最後套用的樣式（preset.json），裝進專用目錄', () => {
    const config = JSON.parse(readRepoFile(`${OFFICIAL}/components.json`));
    expect(config.style).toBe(JSON.parse(readRepoFile(`${OFFICIAL}/fixtures/preset.json`)).style);
    expect(config.aliases.ui).toBe('@/components/reui/official/ui');
  });
});

describe('外框照官方的 sidebar-07', () => {
  // 和官方原檔的差異，逐項登記。left：拿掉的（沒有功能的項目用的類別）；added：加上的
  const DIFF: Record<string, { added: string[]; left: string[] }> = {
    'nav-main.tsx': { added: [], left: [] },
    // 拿掉每列的「⋯」與最後的 More：沒有對應的功能。收成圖示時照樣顯示這幾組，否則主要選單會整組消失
    'nav-projects.tsx': { added: [], left: ['aria-expanded:bg-muted', 'group-data-[collapsible=icon]:hidden', 'sr-only', 'text-sidebar-foreground/70', 'w-fit'] },
    // 登出失敗時，在選單裡寫出原因
    'nav-user.tsx': { added: ['px-2', 'text-destructive'], left: [] },
    // 拿掉組織切換的選單：一個帳號只有一個組織
    'team-switcher.tsx': { added: [], left: ['bg-transparent', 'border', 'data-[state=open]:bg-sidebar-accent', 'data-[state=open]:text-sidebar-accent-foreground', 'gap-2', 'ml-auto', 'p-2', 'rounded-md', 'size-4', 'size-6', 'text-muted-foreground', 'w-fit'] },
    // 內容區自己捲動，頁首與側欄不跟著捲；三個灰色佔位塊換成真的內容
    'page.tsx': {
      added: ['focus-visible:ring-3', 'focus-visible:ring-inset', 'focus-visible:ring-ring/50', 'h-svh', 'min-h-0', 'min-h-full', 'min-w-0', 'outline-none', 'overflow-hidden', 'overflow-y-auto', 'overscroll-y-contain'],
      left: ['aspect-video', 'auto-rows-min', 'bg-muted/50', 'grid', 'md:grid-cols-3', 'md:min-h-min', 'min-h-screen', 'rounded-xl'],
    },
  };
  const ours = (file: string) => (file === 'page.tsx' ? 'page-shell.tsx' : file);

  it('官方的每個檔都有比對（app-sidebar.tsx 沒有樣式類別，不比）', () => {
    expect(readdirSync(join(process.cwd(), SOURCE)).map((f) => f.replace(/\.txt$/, '')).sort()).toEqual(['app-sidebar.tsx', ...Object.keys(DIFF)].sort());
    expect(classesOf(readRepoFile(`${SOURCE}/app-sidebar.tsx.txt`)).size).toBe(0);
    expect(classesOf(readRepoFile(`${BLOCK}/app-sidebar.tsx`)).size).toBe(0);
  });

  for (const [file, diff] of Object.entries(DIFF)) {
    it(`${file}：樣式類別和官方原檔相同，不同的都有登記`, () => {
      const [mine, official] = [classesOf(readRepoFile(`${BLOCK}/${ours(file)}`)), classesOf(readRepoFile(`${SOURCE}/${file}.txt`))];
      expect(official.size).toBeGreaterThan(0);
      expect({ added: minus(mine, official), left: minus(official, mine) }).toEqual(diff);
    });
  }

  it('自我檢查：改了一個類別抓得到', () => {
    expect(minus(classesOf('<a className="h-16 px-4" />'), classesOf('<a className="h-12 px-4" />'))).toEqual(['h-16']);
    expect([...classesOf('<a className={cn("a", x && `b c`)} />')]).toEqual(['a', 'b', 'c']);
  });
});

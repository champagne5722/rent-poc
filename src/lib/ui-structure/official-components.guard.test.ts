import { cpSync, mkdtempSync, readdirSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { describe, expect, it } from 'vitest';
import { currentHashes, fingerprint, hashesOf, installProblems, recordedHashes, recordedInstalls } from '../../../scripts/ui/official-components.mjs';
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

  it('涵蓋整個目錄：元件、hook、設定、字型與官方原檔', () => {
    const files = Object.keys(recordedHashes());
    for (const file of ['ui/button.tsx', 'hooks/use-mobile.ts', 'theme.css', 'components.json', 'fonts/inter-latin-wght-normal.woff2', 'fixtures/preset-b27GcrRo.css']) expect(files, file).toContain(file);
  });

  it('雜湊和最後一次安裝的紀錄相同，每一筆寫了官方工具的指令與原因', () => {
    expect(installProblems(recordedHashes(), recordedInstalls())).toEqual([]);
  });

  describe('改壞會失敗', () => {
    /** 複製一份官方目錄，改掉再算雜湊。 */
    const after = (change: (dir: string) => void) => {
      const dir = mkdtempSync(join(tmpdir(), 'official-'));
      try {
        cpSync(join(process.cwd(), OFFICIAL), dir, { recursive: true });
        change(dir);
        return hashesOf(dir);
      } finally {
        rmSync(dir, { recursive: true, force: true });
      }
    };

    it('手改元件、改官方原檔、換字型、多一個檔、少一個檔', () => {
      expect(after(() => {})).toEqual(recordedHashes());
      for (const file of ['ui/button.tsx', 'fixtures/preset-b27GcrRo.css', 'fonts/inter-latin-wght-normal.woff2', 'theme.css', 'components.json']) {
        expect(after((dir) => writeFileSync(join(dir, file), 'x')), file).not.toEqual(recordedHashes());
      }
      expect(after((dir) => writeFileSync(join(dir, 'ui/my-button.tsx'), 'x'))).not.toEqual(recordedHashes());
      expect(after((dir) => rmSync(join(dir, 'ui/button.tsx')))).not.toEqual(recordedHashes());
    });

    it('手改之後只重算雜湊：沒有新的安裝紀錄', () => {
      const edited = { ...recordedHashes(), 'ui/button.tsx': '0000000000000000' };
      expect(installProblems(edited, recordedInstalls())).toEqual(['雜湊改了，但沒有新的安裝紀錄']);
    });

    it('補了紀錄，但不是官方工具的指令，或沒有寫原因', () => {
      const edited = { ...recordedHashes(), 'ui/button.tsx': '0000000000000000' };
      const record = (command: string, reason: string) => [...recordedInstalls(), { date: '2026-12-29', command, reason, fingerprint: fingerprint(edited) }];
      expect(installProblems(edited, record('手動改了圓角', '按鈕要方一點才好看'))).toHaveLength(1);
      expect(installProblems(edited, record('npx --no-install shadcn add button', ''))).toHaveLength(1);
      expect(installProblems(edited, record('npx --no-install shadcn add button --overwrite', '升級按鈕元件'))).toHaveLength(1);
      expect(installProblems(edited, record('npx --no-install shadcn add button', '升級按鈕元件'))).toEqual([]);
      expect(installProblems(edited, [])).toEqual(['沒有安裝紀錄']);
    });
  });

  it('專用目錄的設定是使用者選的樣式，裝進專用目錄', () => {
    const config = JSON.parse(readRepoFile(`${OFFICIAL}/components.json`));
    expect(config.style).toBe('radix-rhea');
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
    // 切換的選單換成切換身分（#1392）：選項沒有各自的標誌，也沒有「新增」那一項
    'team-switcher.tsx': { added: [], left: ['bg-transparent', 'border', 'rounded-md', 'size-4', 'size-6'] },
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

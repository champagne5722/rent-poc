import { readdirSync, readFileSync, statSync } from 'node:fs';
import { join, relative } from 'node:path';
import { describe, expect, it } from 'vitest';

// 守住畫面檔與顯示文字不寫死「甲方」「乙方」（MIL-204 畫面段、MIL-232，ADR-0030 決議 7）。
// 畫面與訊息顯示當事人時用法定稱謂，從 `src/lib/labels` 的 `signerRoleTitle`、`partyLabels` 或席位的 `areaLabel` 取字。
// 掃描範圍：src/components、src/app 與 src/lib 的非測試檔。只掃字串與 JSX 文字，註解不算，
// 因為註解說明的是資料模型裡的位置名稱（`party_a`、`party_b`）。
// 簽署進度、確認頁的簽署順序說明、伺服器訊息與之後產生的通知都在掃描範圍內（MIL-232）。

const SRC = join(__dirname, '..');
const SCAN_DIRS = ['components', 'app', 'lib'];

/**
 * 已核准的例外，以檔案為單位，逐行列出允許的程式碼行（去掉前後空白後完全相同）。
 * 每個檔案必須寫明理由。檔案裡出現清單以外的行就失敗，清單裡的行不再出現也失敗。
 */
const APPROVED_EXCEPTIONS: Record<string, { reason: string; lines: string[] }> = {
  'lib/labels/index.ts': {
    reason:
      '稱謂的單一來源。TERMS.partyA、TERMS.partyB 只給舊版範本（v1）的契約內容與黃金檔用，那是已簽合約的原文，不得改變（ADR-0005）。畫面不得讀它們。',
    lines: ["partyA: '甲方',", "partyB: '乙方',"],
  },
  'lib/types.ts': {
    reason:
      '合約狀態標籤沒有合約類型：合約列表的狀態分頁與徽章混合四種合約，無法取單一法定稱謂。另開票處理（MIL-232 留言的待決題目）。「乙方簽署」只顯示舊資料的事件，新事件用「簽署人簽署」。',
    lines: ["awaiting_tenant: '待乙方簽',", "awaiting_landlord: '待甲方簽',", "tenant_signed: '乙方簽署',"],
  },
};

const FORBIDDEN = /甲方|乙方/;

function sourceFiles(dir: string): string[] {
  return readdirSync(dir).flatMap((name) => {
    const path = join(dir, name);
    if (statSync(path).isDirectory()) return name === 'node_modules' ? [] : sourceFiles(path);
    return /\.(ts|tsx)$/.test(name) && !/\.test\.tsx?$/.test(name) ? [path] : [];
  });
}

/** 去掉區塊註解與行註解。行註解要求 `//` 前面是行首或空白，避免誤砍網址。 */
function stripComments(source: string): string {
  return source
    .replace(/\/\*[\s\S]*?\*\//g, '')
    .split('\n')
    .map((line) => line.replace(/(^|\s)\/\/.*$/, '$1'))
    .join('\n');
}

/** 檔案裡含「甲方」「乙方」的程式碼行，去掉前後空白。 */
function forbiddenLines(path: string): string[] {
  return stripComments(readFileSync(path, 'utf8'))
    .split('\n')
    .map((line) => line.trim())
    .filter((line) => FORBIDDEN.test(line));
}

describe('畫面與顯示文字不出現「甲方」「乙方」（MIL-204、MIL-232）', () => {
  const files = SCAN_DIRS.flatMap((dir) => sourceFiles(join(SRC, dir)));

  it('掃得到檔案', () => {
    expect(files.length).toBeGreaterThan(200);
  });

  it('src/components、src/app 與 src/lib 的字串與 JSX 文字沒有甲方、乙方（核准的例外除外）', () => {
    const offenders = files.flatMap((path) => {
      const file = relative(SRC, path);
      const allowed = APPROVED_EXCEPTIONS[file]?.lines ?? [];
      return forbiddenLines(path)
        .filter((line) => !allowed.includes(line))
        .map((line) => `${file}: ${line}`);
    });
    expect(offenders).toEqual([]);
  });

  it('例外清單的行都還存在，沒有的要移除', () => {
    const stale = Object.entries(APPROVED_EXCEPTIONS).flatMap(([file, { lines }]) => {
      const present = forbiddenLines(join(SRC, file));
      return lines.filter((line) => !present.includes(line)).map((line) => `${file}: ${line}`);
    });
    expect(stale).toEqual([]);
  });

  it('每個例外都寫了理由', () => {
    for (const [file, { reason, lines }] of Object.entries(APPROVED_EXCEPTIONS)) {
      expect(reason.length, file).toBeGreaterThan(10);
      expect(lines.length, file).toBeGreaterThan(0);
    }
  });

  it('掃描會抓到字串裡的甲方，也不會誤抓註解', () => {
    const hit = (code: string) => stripComments(code).split('\n').some((line) => FORBIDDEN.test(line));
    expect(hit("const a = '甲方';")).toBe(true);
    expect(hit('<span>乙方</span>')).toBe(true);
    expect(hit('// 甲方\nconst a = 1;')).toBe(false);
    expect(hit('/* 乙方 */ const a = 1;')).toBe(false);
    expect(hit('{/* 乙方 */}')).toBe(false);
  });
});

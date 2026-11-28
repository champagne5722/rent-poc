import { readdirSync, readFileSync, statSync } from 'node:fs';
import { join, relative } from 'node:path';
import { describe, expect, it } from 'vitest';

// 守住畫面檔不寫死「甲方」「乙方」（MIL-204 畫面段，ADR-0030 決議 7）。
// 畫面顯示當事人時用法定稱謂，從 `src/lib/labels` 的 `signerRoleTitle`、`partyLabels` 或席位的 `areaLabel` 取字。
// 只掃字串與 JSX 文字。註解不算，因為註解說明的是資料模型裡的位置名稱。
// 進度文字（簽署進度的點、確認頁的簽署順序說明、通知）由 `src/lib` 產生，不在這個掃描範圍，主控決定不改。

const SRC = join(__dirname, '..');
const SCREEN_DIRS = ['components', 'app'];

/** 已核准的例外。沒有時留空。每一項必須寫明理由。 */
const APPROVED_EXCEPTIONS: Record<string, string> = {};

const FORBIDDEN = /甲方|乙方/;

function screenFiles(dir: string): string[] {
  return readdirSync(dir).flatMap((name) => {
    const path = join(dir, name);
    if (statSync(path).isDirectory()) return name === 'node_modules' ? [] : screenFiles(path);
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

describe('畫面檔不出現「甲方」「乙方」（MIL-204）', () => {
  const files = SCREEN_DIRS.flatMap((dir) => screenFiles(join(SRC, dir)));

  it('掃得到畫面檔', () => {
    expect(files.length).toBeGreaterThan(50);
  });

  it('src/components 與 src/app 的字串與 JSX 文字沒有甲方、乙方', () => {
    const offenders = files
      .filter((path) => FORBIDDEN.test(stripComments(readFileSync(path, 'utf8'))))
      .map((path) => relative(SRC, path))
      .filter((file) => !(file in APPROVED_EXCEPTIONS));
    expect(offenders).toEqual([]);
  });

  it('例外清單裡的檔案都還有違規，沒有的要移除', () => {
    const stale = Object.keys(APPROVED_EXCEPTIONS).filter(
      (file) => !FORBIDDEN.test(stripComments(readFileSync(join(SRC, file), 'utf8'))),
    );
    expect(stale).toEqual([]);
  });

  it('掃描會抓到字串裡的甲方，也不會誤抓註解', () => {
    expect(FORBIDDEN.test(stripComments("const a = '甲方';"))).toBe(true);
    expect(FORBIDDEN.test(stripComments('<span>乙方</span>'))).toBe(true);
    expect(FORBIDDEN.test(stripComments('// 甲方\nconst a = 1;'))).toBe(false);
    expect(FORBIDDEN.test(stripComments('/* 乙方 */ const a = 1;'))).toBe(false);
    expect(FORBIDDEN.test(stripComments('{/* 乙方 */}'))).toBe(false);
  });
});

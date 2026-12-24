import { existsSync, readdirSync } from 'node:fs';
import { join } from 'node:path';
import { describe, expect, it } from 'vitest';
import { readRepoFile } from './source-scan';

// 三頁原型認可後，文件只留一種說法（#1389，ADR-0119 決議 8 到 10）。
// 依據：使用者 2026-12-24 認可案件列表、表單、案件詳情三頁原型（#1128 留言 8024045878）。
// 這支測試守住三件事：提示範本在 repo 裡而且不指到 repo 外；畫面規則指到範本；版面的舊說法不再出現在現行的規則文件。

const PROMPTS = 'docs/ui/prototype-prompts';
const TEMPLATES = ['list.md', 'detail.md', 'form.md', 'case-list-acceptance.md'];

/** 現行的規則文件：做畫面的人照它們做。調研報告（docs/research/）是當時的紀錄，不在這裡。 */
const RULE_DOCS = [
  '.claude/skills/backoffice-ui/SKILL.md',
  ...readdirSync('.claude/skills/backoffice-ui/references').map((f) => `.claude/skills/backoffice-ui/references/${f}`),
  'docs/agents/ui.md',
  'docs/agents/usability.md',
  'docs/ui/backoffice-framework.md',
  'docs/ui/composite-components.md',
  'docs/ui/linear-patterns.md',
  'docs/ui/linear-parity.md',
  'docs/ui/list-spec.md',
  ...TEMPLATES.map((f) => `${PROMPTS}/${f}`),
];

/** 和認可的原型相反的寫法：詳情與建立的右側屬性欄、主要動作在屬性欄上方或「下一步」的動作欄、列表的建立動作在頁首、屬性放進頁籤，以及改寫 ADR-0119 決議 8 的說法。 */
const CONTRARY = [
  '工作區加屬性欄',
  '置中窄欄',
  '置中的窄欄',
  '右側屬性欄',
  '屬性欄上方',
  '「下一步」區的動作欄',
  '「下一步」的動作欄',
  '主要動作在它的動作欄',
  '右側只放次要動作',
  '建立動作在頁首',
  '屬性放在主題對應的頁籤',
  '不寫負責的人',
];

/**
 * 允許清單：記錄還沒換的頁的現況時，得用準確的舊詞，不逼文件繞開它。
 * 只限 legacy-patterns.md（舊寫法的現況與移除條件），規則仍寫在 page-types.md。
 */
const ALLOWED: Record<string, readonly string[]> = {
  '.claude/skills/backoffice-ui/references/legacy-patterns.md': ['工作區加屬性欄', '置中窄欄', '屬性欄上方'],
};

/** ADR-0119 決議 8「正式頁和原型的差別」的內容詞。別的文件寫到它們就是在重寫決議 8。 */
const DIFFERENCE_WORDS = ['「原型，假資料」標示', '切換狀況的按鈕'];
const ADR_0119 = 'docs/adr/0119-composition-pages-use-official-shadcn-preset-and-blocks-installed-by-cli-in-their-own-directory.md';

describe('原型的提示範本', () => {
  it.each(TEMPLATES)('%s 在 repo 裡', (file) => {
    expect(existsSync(join(PROMPTS, file)), `改法：把範本放進 ${PROMPTS}/`).toBe(true);
  });

  it.each(TEMPLATES)('%s 不指到 repo 外', (file) => {
    const text = readRepoFile(join(PROMPTS, file));
    expect(text, '改法：範本只寫 repo 裡的路徑').not.toMatch(/~\/|\/Users\/|ui-trial/);
  });

  it('docs/agents/ui.md 指到每一份範本', () => {
    const ui = readRepoFile('docs/agents/ui.md');
    for (const file of TEMPLATES) expect(ui, `改法：在 docs/agents/ui.md 寫出 ${PROMPTS}/${file}`).toContain(`${PROMPTS}/${file}`);
  });
});

describe('版面只有一種說法', () => {
  it.each(RULE_DOCS)('%s 沒有和認可的原型相反的寫法', (file) => {
    const text = readRepoFile(file);
    const allowed = ALLOWED[file] ?? [];
    const found = CONTRARY.filter((phrase) => text.includes(phrase) && !allowed.includes(phrase));
    expect(found, '改法：照 backoffice-ui 的 references/page-types.md「官方外觀的版型」改寫').toEqual([]);
  });

  it('「現在輪到誰」先不加：只在 ADR-0119 寫一次，其他文件引用', () => {
    const owners = RULE_DOCS.filter((file) => readRepoFile(file).includes('現在輪到誰'));
    expect(owners, '改法：引用 ADR-0119 決議 8，不重寫').toEqual([]);
    expect(readRepoFile(ADR_0119)).toContain('現在輪到誰');
  });

  it('正式頁和原型的差別：只在 ADR-0119 決議 8 寫一次，其他文件引用', () => {
    const owners = RULE_DOCS.filter((file) => DIFFERENCE_WORDS.some((word) => readRepoFile(file).includes(word)));
    expect(owners, '改法：引用 ADR-0119 決議 8，不重寫').toEqual([]);
    for (const word of DIFFERENCE_WORDS) expect(readRepoFile(ADR_0119)).toContain(word);
  });

  it('允許清單裡的舊詞確實還在用，沒用到就從清單刪掉', () => {
    for (const [file, phrases] of Object.entries(ALLOWED)) {
      const text = readRepoFile(file);
      for (const phrase of phrases) expect(text, `改法：${file} 不再用「${phrase}」時，從 ALLOWED 刪掉`).toContain(phrase);
    }
  });
});

// 附件一的內容標記拆成畫面要畫的片段（#855）。純函式。標記的寫法在 definition.ts。

export type AnnexToken =
  | { type: 'text'; text: string }
  | { type: 'break' }
  /** 勾選。`single` 是同一個鍵有好幾個值、只能選一個。`label` 是勾選框後面的官方文字，後面直接接填寫處時是空字串。 */
  | { type: 'choice'; key: string; value: string; label: string; single: boolean }
  /** 填寫處。`label` 取自前面最近的文字，給輔助科技讀。 */
  | { type: 'input'; key: string; label: string };

const MARK = /\[([^\]=]+)=([^\]]+)\]|\{([^}]+)\}|\n/g;

const lastPhrase = (text: string) => text.split(/[。；，、：:\n]/).map((s) => s.trim()).filter(Boolean).at(-1) ?? '';

export function annexTokens(content: string): AnnexToken[] {
  const tokens: AnnexToken[] = [];
  let cursor = 0;
  let before = '';
  const marks = [...content.matchAll(MARK)];
  marks.forEach((mark, index) => {
    const pushText = (text: string) => {
      if (text === '') return;
      before = text;
      tokens.push({ type: 'text', text });
    };
    pushText(content.slice(cursor, mark.index));
    cursor = mark.index + mark[0].length;
    if (mark[0] === '\n') {
      tokens.push({ type: 'break' });
      return;
    }
    if (mark[3] !== undefined) {
      tokens.push({ type: 'input', key: mark[3], label: lastPhrase(before) || lastPhrase(content.slice(cursor).split(MARK)[0] ?? '') });
      return;
    }
    // 勾選框後面到下一個標記之間的文字就是它的標籤
    const end = marks[index + 1]?.index ?? content.length;
    const label = content.slice(cursor, end);
    cursor = end;
    if (label !== '') before = label;
    tokens.push({ type: 'choice', key: mark[1]!, value: mark[2]!, label, single: mark[2] !== 'on' });
  });
  const rest = content.slice(cursor);
  if (rest !== '') tokens.push({ type: 'text', text: rest });
  return tokens;
}

// #683：決定查核報告的格式檢查。S2-07 的程式用它算摘要值前，先確認報告格式完整。
// 格式：三個類別標題（## 漏了、## 多了、## 不符），類別內是 `### <類別>-<n>` 條目或單獨一行「無」。
// 每個條目有四個欄位：產出原文、決定原文、出處、判定（確定或不確定）。

export const CATEGORIES = ['漏了', '多了', '不符'];
export const FIELDS = ['產出原文', '決定原文', '出處', '判定'];

export function parseAuditReport(text) {
  const errors = [];
  const counts = {};
  const items = [];
  const sections = new Map();
  let current = null;
  for (const line of String(text).split('\n')) {
    const h = line.match(/^## (.+?)\s*$/);
    if (h) {
      current = h[1];
      sections.set(current, []);
    } else if (current) {
      sections.get(current).push(line);
    }
  }

  for (const cat of CATEGORIES) {
    if (!sections.has(cat)) {
      errors.push(`缺少類別：${cat}`);
      continue;
    }
    const body = sections.get(cat).join('\n').trim();
    if (body === '無') {
      counts[cat] = 0;
      continue;
    }
    const blocks = body.split(/^(?=### )/m).filter((b) => b.trim());
    let n = 0;
    for (const block of blocks) {
      const head = block.match(/^### (\S*)/);
      if (!head) {
        errors.push(`${cat}：內容必須是「無」或以「### ${cat}-<編號>」開頭的條目`);
        continue;
      }
      n += 1;
      const expected = `${cat}-${n}`;
      if (head[1] !== expected) {
        errors.push(`${cat}：第 ${n} 條的編號必須是 ${expected}，實際是「${head[1]}」，缺編號或不連號`);
      }
      const fields = {};
      for (const f of FIELDS) {
        const m = block.match(new RegExp(`^- ${f}：(.+)$`, 'm'));
        if (m && m[1].trim()) fields[f] = m[1].trim();
        else errors.push(`${expected}：缺少欄位「${f}」`);
      }
      if (fields['判定'] && !['確定', '不確定'].includes(fields['判定'])) {
        errors.push(`${expected}：判定只能是「確定」或「不確定」`);
      }
      items.push({ id: head[1], category: cat, ...fields });
    }
    counts[cat] = n;
  }
  return { ok: errors.length === 0, errors, counts, items };
}

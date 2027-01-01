// 產品說明（PRD）從哪裡來，只在這一個檔。補在哪個檔還沒定案，定了之後只改這裡。
//   目標：PRODUCT.md（正本）。進度就是使用者的需求完成幾件，所以不列商業指標。
//   功能、使用者做得到的事（也就是怎樣算完成）：docs/agents/feature-list.json（正本）。
//   為誰解決什麼、第一版不做什麼、依據的法規：正本還沒有這幾段，先讀 prd-draft.json 的草稿，每一句寫出依據與是不是使用者定的。

const cells = (line) => line.split('|').slice(1, -1).map((c) => c.trim());
const plain = (s) => s.replace(/（[^（）]*(?:（[^（）]*）[^（）]*)*）/g, '').replace(/[`*「」]/g, '').trim();

function table(markdown, heading) {
  const part = markdown.split(new RegExp(`^#{2,3} ${heading}[^\\n]*\\n`, 'm'))[1]?.split(/^#{1,3} /m)[0] || '';
  return part.split('\n').filter((l) => l.startsWith('|')).slice(2).map(cells);
}

export function readPrd(product, draft) {
  const goals = table(product, 'Product Goals').map(([id, quote, scope]) => ({ id: Number(id), quote: plain(quote), scope: plain(scope).split('。')[0] })).filter((g) => g.id);
  return { goals, ...draft };
}

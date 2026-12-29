// 商業設計：這套系統為什麼這樣設計（一間房子的一生、誰負責、規則從哪來、取捨、六個情境）。看板的「產品」視角只讀這一層。純函式。
// 正本要寫進產品說明（PRODUCT.md）。寫進去之前讀草稿檔 business-draft.json；寫進去之後這裡自動改讀產品說明，草稿檔就可以刪。
// 產品說明裡的寫法：一個「## 商業設計」的章節，章節裡放一段 json，欄位和草稿檔相同（給寫的人看的說明在交付資料夾的「商業設計格式.md」）。欄位少了就整份不採用、照舊讀草稿，並提醒，不拿半份資料畫頁面。

const NEEDED = ['title', 'core', 'why', 'life', 'chains', 'deciders', 'invariants', 'events', 'sources', 'tradeoffs', 'cases'];

/** 產品說明裡「## 商業設計」那一節的 json；沒有那一節是 null，讀不懂是 undefined。 */
function fromProduct(product) {
  const lines = String(product ?? '').split('\n');
  const start = lines.findIndex((l) => /^##\s+商業設計\s*$/.test(l));
  if (start < 0) return null;
  const end = lines.findIndex((l, i) => i > start && /^##\s/.test(l));
  const block = lines.slice(start + 1, end < 0 ? undefined : end).join('\n').match(/```json\s*\n([\s\S]*?)\n```/);
  try { const data = JSON.parse(block[1]); return NEEDED.every((k) => data[k]) ? data : undefined; } catch { return undefined; }
}

/** from：product 是產品說明、draft 是草稿。warning 是產品說明有那一節但讀不懂時的提醒。 */
export function readBusiness(product, draft) {
  const own = fromProduct(product);
  // 選填的欄位沒寫就是空的，頁面那一段不顯示內容
  const data = { gaps: '', platform: '', sourceNotes: [], notDoing: '', ...(own ?? draft) };
  delete data.說明;
  return { ...data, from: own ? 'product' : 'draft', warning: own === undefined ? '產品說明裡的商業設計讀不懂，先用草稿' : null };
}

/** 圖上一塊對到哪幾件事：「步驟:自己出租」是那一步的每一件，其餘是事情的編號。 */
export const needsOf = (refs, at) => refs.flatMap((r) => (r.startsWith('步驟:') ? at(r.slice(3)) : [r]));

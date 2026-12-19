// 刊登的 API 錯誤訊息對到表單的哪些欄位（訊息原文見 src/lib/listings/input.ts）。對不到時是空陣列：訊息只靠 role=alert 讀出。
export type ListingField = 'title' | 'rent' | 'deposit' | 'fee' | 'from' | 'age' | 'use' | 'location' | 'description';

const RULES: [RegExp, ListingField[]][] = [
  [/不得含「/, ['title', 'description']],
  [/標題/, ['title']],
  [/押金/, ['deposit']],
  [/租金/, ['rent']],
  [/管理費/, ['fee']],
  [/可入住日/, ['from']],
  [/屋齡/, ['age']],
  [/法定用途/, ['use']],
  [/位置/, ['location']],
  [/說明/, ['description']],
];

export function listingErrorFields(message: string): ListingField[] {
  const found = RULES.find(([pattern]) => pattern.test(message));
  return found ? found[1] : [];
}

// 台灣手機號碼的格式檢查與正規化（#534）。#539、#550、#543 共用。第一版只收台灣手機號碼，境外號碼走紙本。
//
// 正規化的表示法是「+886」加去掉開頭 0 的 9 碼，例如 `+886912345678`。
// 理由：它與簽署模組的 `toVerifySource`（`signing-module/verification.ts`）輸出相同，可直接當點點簽的 `verify_source`。

const NORMALIZED = /^\+8869\d{8}$/;

/**
 * 輸入接受 `0912345678`、`0912-345-678`、`0912 345 678`、`+886912345678`、`+886 912 345 678`。
 * 空白、連字號、括號與句點忽略。境外號碼、位數不對、`+8860912...` 這種多帶 0 的寫法一律回 null。
 */
export function normalizeTaiwanMobile(input: string): string | null {
  const compact = input.replace(/[\s\-().]/g, '');
  if (/^09\d{8}$/.test(compact)) return `+886${compact.slice(1)}`;
  if (NORMALIZED.test(compact)) return compact;
  return null;
}

export function isNormalizedTaiwanMobile(value: string): boolean {
  return NORMALIZED.test(value);
}

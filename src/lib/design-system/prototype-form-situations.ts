// 表單類原型（登錄物件、新增案件對話框）共用的五種狀況（#1354）。
// 放在不匯入任何原型的中性模組：prototype-cases、prototype-case-create、prototype-property-new 三處都從這裡取，不各抄一份。

export const FORM_SITUATIONS = [
  { id: 'normal', label: '一般' },
  { id: 'invalid', label: '欄位錯誤' },
  { id: 'submitting', label: '送出中' },
  { id: 'failed', label: '送出失敗' },
  { id: 'forbidden', label: '沒有權限' },
] as const;

export type FormSituation = (typeof FORM_SITUATIONS)[number]['id'];

/** 網址參數換成狀況；沒有或不認得時是一般。 */
export function formSituationOf(param: string | string[] | undefined): FormSituation {
  return FORM_SITUATIONS.find((s) => s.id === param)?.id ?? 'normal';
}

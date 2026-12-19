// 送出後的錯誤要讓輔助科技知道是哪個欄位的問題：欄位加 aria-invalid，並用 aria-describedby 指向錯誤訊息（usability-baseline）。
export function errorProps(invalid: boolean, errorId: string): { 'aria-invalid'?: true; 'aria-describedby'?: string } {
  return invalid ? { 'aria-invalid': true, 'aria-describedby': errorId } : {};
}

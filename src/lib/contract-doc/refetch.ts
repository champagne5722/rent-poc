import type { ContractFileKind, ContractFileStatus } from '../types';

// 已完成合約的簽署文件有沒有缺（#942）。純函式，沒有 I/O。
// 完成當下簽署模組會保存已簽 PDF 與 Audit Trail File，結果一律入庫：成功記 saved，失敗記 failed 與原因。
// 服務商沒有的種類（模擬簽署與紙本簽署的 Audit Trail File）簽署模組不保存、也沒有紀錄，所以「沒有紀錄」只對已簽 PDF 算缺，
// 不然補抓永遠補不出來，按鈕不會消失。已簽 PDF 每種服務商都有。

export function filesNeedRefetch(files: ReadonlyArray<{ kind: ContractFileKind; status: ContractFileStatus }>): boolean {
  const signedPdf = files.find((f) => f.kind === 'signed_pdf');
  if (!signedPdf || signedPdf.status !== 'saved') return true;
  return files.some((f) => f.status !== 'saved');
}

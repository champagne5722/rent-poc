import { countFieldsBySeat, evaluateRouting, seatViewsMissingStatusAnnex } from '../signature-routing';
import { statusAnnexSignatureMissingMessage } from '../status-annex';
import type { PdfPageMap } from '../pdf-layout';
import type { Contract } from '../types';

// 送簽前缺項裡的簽名框（#950）。純函式，沒有 I/O，client 與 server 都能引用。
// 草稿續編頁的簽署區、文件頁與案件詳情的「送簽前還差」共用這一個函式，不各寫一份。
// - 每個簽署席位至少一個簽名框（ADR-0021 決議 5），依簽署順序列出，稱謂用法定稱謂。
// - 規則列要求在現況確認附件頁簽章的席位，附件頁也要有框（MIL-71）。附件頁的頁碼要讀過 PDF 才知道，
//   所以只有呼叫端傳入 pages 時才檢查；送簽 API 在送出時仍會用實際產出的 PDF 檢查一次。
// - 只有線上簽署需要簽名框：紙本印出的 PDF 有「立契約書人」簽署欄（#785），還沒選簽署方式時不列（#1137）。

export function signatureBoxBlockers(contract: Contract, pages: Pick<PdfPageMap, 'statusAnnexPage'> | null | undefined): string[] {
  if (contract.status !== 'draft' || contract.signing_method !== 'online') return [];
  const routing = evaluateRouting((contract.fields as { routing?: unknown }).routing, contract.contract_type);
  if (!routing.ok) return [];
  const noBox = countFieldsBySeat(contract.signature_fields ?? [], routing.seats).filter((c) => c.count === 0);
  const missing = noBox.map((c) => `${c.seat.areaLabel}還沒有簽名框`);
  // 席位沒有任何框時，附件頁的框一定也缺，不重複列
  const noBoxIds = new Set(noBox.map((c) => c.seat.ruleId));
  const annexSeats = pages ? seatViewsMissingStatusAnnex(routing.seats, contract.signature_fields ?? [], pages.statusAnnexPage) : [];
  const annex = annexSeats.filter((s) => !noBoxIds.has(s.ruleId)).map((s) => statusAnnexSignatureMissingMessage(s.areaLabel));
  return [...missing, ...annex];
}

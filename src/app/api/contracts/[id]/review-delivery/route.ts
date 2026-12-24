import { NextRequest } from 'next/server';
import { authorizeIgnoringState } from '@/lib/authorize';
import { appendAudit } from '@/lib/audit';
import { getContract, saveDraft, setReviewDelivery } from '@/lib/contracts';
import { contractIdOf, contractNotFound, type ContractRouteCtx } from '@/lib/contracts/route';
import { refreshFieldsForSend } from '@/lib/contracts/send-check';
import { jsonError, jsonOk } from '@/lib/http';
import { inOrgTx, readJson } from '@/lib/org-route';
import { REVIEW_DELIVERY_BEFORE_CHANGE_CODE, reviewDeliveryDateIssue, reviewSignableOn } from '@/lib/review-period';

const isRecord = (value: unknown): value is Record<string, unknown> =>
  typeof value === 'object' && value !== null && !Array.isArray(value);

const NOT_DRAFT = '僅草稿可記錄交付日；已送簽的合約請先撤回';

/** 帶入平台的欄位（更正後的 Email、核對過的屋主姓名、業者登記名稱等）之後才發現日期早於下限：丟出去讓交易回滾，Email 帶入與交付日清空都不留在資料庫（#1312）。 */
class DeliveryBeforeChange extends Error {}

// 記錄交付契約全文的日期（MIL-242，審閱期）。業者把契約全文交給對方之後，在草稿填交付的日期（台北日期）。
// 滿三個曆日才能線上送簽，閘門在送簽前的檢查（合約訂閱者的 beforeSend），不在這裡。
// - 日期由業者填，不得晚於今天：契約可能已在平台外交付，平台記錄業者聲明的日期。
// - 記錄過交付日之後內容又改動的草稿，交付日不得早於最後一次改動的日期（changed_after_delivery_on，台北日期，#1312）：對方必須看過改動後的條款。
//   還沒記錄過交付日的草稿沒有下限，業者得填平台外更早的日期。資料庫的觸發器 contracts_review_delivery_guard 用同一條規則擋（23514），這裡先回 400 並說明最早能填的日期。
// - 填寫的時間與填寫的人由資料庫的觸發器寫。請求裡的其他欄位（含任何時間）一律不看。
// - 只有草稿能填。草稿的契約內容（fields）改動後交付日由觸發器清空，要重新交付；只移動、新增或刪除簽名框不清空（#1071，審閱對象是條款內容）。
// - 租賃、轉租、委託管理受閘門管。包租也能記錄，但不擋送簽。
export async function POST(request: NextRequest, { params }: ContractRouteCtx) {
  const id = await contractIdOf(params);
  if (!id) return contractNotFound();
  const body = await readJson(request);
  if (!isRecord(body)) return jsonError(400, '請求內容格式有誤');
  const issue = reviewDeliveryDateIssue(body.delivered_on, new Date());
  if (issue) return jsonError(400, issue, 'review_delivery_date_invalid');
  const deliveredOn = body.delivered_on as string;

  try {
    return await recordDelivery(id, deliveredOn);
  } catch (error) {
    // inOrgTx 回傳 400 會提交交易，觸發器已清空的交付日會留下，畫面卻仍顯示舊日期；丟例外才回滾
    if (error instanceof DeliveryBeforeChange) return jsonError(400, error.message, REVIEW_DELIVERY_BEFORE_CHANGE_CODE);
    throw error;
  }
}

function recordDelivery(id: string, deliveredOn: string): Promise<Response> {
  return inOrgTx(async (tx) => {
    await authorizeIgnoringState(tx, 'contract.draft_send', { type: 'contract', id });
    const locked = await getContract(tx, id, 'update');
    if (!locked) return contractNotFound();
    if (locked.status !== 'draft') return jsonError(409, NOT_DRAFT);
    // 送簽前會重新帶入的欄位，在記錄之前先帶入（送簽用同一份 refreshFieldsForSend）：乙方在案件更正過的 email、屋主核對過的姓名（#1268、#1286），
    // 業者的登記名稱與簽署人姓名（#1287）等。交付的全文就是會送出的內容；送簽時才帶入會清空交付日，業者要再交付一次
    const fields = await refreshFieldsForSend(tx, locked);
    const partiesRefreshed = JSON.stringify(fields) !== JSON.stringify(locked.fields);
    if (partiesRefreshed) await saveDraft(tx, id, { fields, signature_fields: locked.signature_fields });
    // 下限用寫入之後的：帶入更正後的 Email 或核對過的姓名也是內容改動。第一次記錄時還沒有交付日，觸發器不設下限，平台外的舊日期照樣能填；記錄過之後帶入，下限是今天
    const changedOn = partiesRefreshed ? ((await getContract(tx, id))?.changed_after_delivery_on ?? null) : (locked.changed_after_delivery_on ?? null);
    const beforeChange = reviewDeliveryDateIssue(deliveredOn, new Date(), changedOn);
    if (beforeChange) {
      // 沒有帶入任何欄位時沒有寫入，直接回應；帶入過就必須回滾
      if (partiesRefreshed) throw new DeliveryBeforeChange(beforeChange);
      return jsonError(400, beforeChange, REVIEW_DELIVERY_BEFORE_CHANGE_CODE);
    }
    if (!(await setReviewDelivery(tx, id, deliveredOn))) return jsonError(409, NOT_DRAFT);
    // 同一天再填一次是空操作，不重複寫稽核事件
    if (partiesRefreshed || locked.review_delivered_on !== deliveredOn) {
      // payload 不放姓名、地址、租金：canonical 寫入後刪不掉（ADR-0019 決議 5）
      await appendAudit(tx, {
        action: 'contract.review_delivery',
        object: { type: 'contract', id },
        payload: { deliveredOn },
      });
    }
    const saved = await getContract(tx, id);
    return jsonOk({
      data: {
        id,
        review_delivered_on: saved?.review_delivered_on ?? deliveredOn,
        review_delivered_at: saved?.review_delivered_at ?? null,
        review_signable_on: reviewSignableOn(deliveredOn),
      },
    });
  });
}

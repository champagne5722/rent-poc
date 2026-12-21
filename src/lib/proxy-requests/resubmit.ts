import { appendAudit } from '../audit';
import { latestConsent } from '../consent';
import { getFileStore, type FileStore } from '../file-store';
import { deleteTranscriptFiles } from '../mandate-requests/files';
import { submitMandateRequest } from '../mandate-requests/owner-repository';
import { isUlid } from '../pg/ulid';
import type { OrgTx } from '../pg/with-tx';
import { PRINCIPAL_NOTICE_TYPE } from './route-support';

// 代辦申請的補送（MIL-258 資料段二）。補送排程（jobs/timers/proxy-resubmit.ts）呼叫這個檔。
//
// 為什麼要補送：代辦帳號沒有人能登入，屋主確認之後不會回來送出申請。物件經平台營運者核對成立之後，
// 由平台在代辦帳號的組織脈絡，呼叫既有的 submitMandateRequest 替屋主送出。送出函式與它的閘一行都沒有改。
//
// 安全邊界：
// 1. 只處理 registry.proxy_requests_ready_to_submit 回的申請：屋主已確認、沒有否認、還沒失效、謄本沒有轉不成、
//    物件已成立（registry.submittable_unit_ids）。沒確認的申請永遠不會被送出。
// 2. 送出前再讀一次同意紀錄：屋主確認時同意的「申請送出者資料告知」版本，原樣傳給送出函式。沒有同意紀錄就不送。
// 3. 送出函式在補送當下還會自己判一次閘（物件成立、租賃單位沒被佔用、沒失效）。這裡不重寫那些判斷。
// 4. 稽核事件 request.proxy_submit 寫在代辦帳號的鏈，行為者明確指定為系統，物件是申請。
//    送出函式自己也寫 request.submit，行為者是脈絡裡的代辦帳號 party。
// 5. 不寄信，不寫任何給屋主的通知。業者收到的站內通知由送出函式寫（與屋主自己送出相同）。

/** 補送的結果。 */
export type ResubmitResult =
  /** 已送出。afterCommit 刪除業者代傳的謄本原檔，必須在交易提交之後呼叫。 */
  | { kind: 'submitted'; unitCount: number; afterCommit: () => Promise<void> }
  /** 申請已經不符合條件（剛送出、剛失效、剛被否認、物件剛失效）。什麼都沒做。 */
  | { kind: 'not_ready' }
  /** 租賃單位被別的有效申請或委託佔用。申請維持待屋主確認，下一次掃描再試。 */
  | { kind: 'units_occupied' };

/** 掃描：這個組織有哪些代辦申請現在可以補送。不是代辦帳號的組織回空陣列。 */
export async function listReadyProxyRequestIds(tx: OrgTx, now: Date): Promise<string[]> {
  const { rows } = await tx.query<{ request_id: string }>('SELECT request_id FROM registry.proxy_requests_ready_to_submit(NULL, $1)', [now]);
  return rows.map((r) => r.request_id);
}

/**
 * 在代辦帳號的組織脈絡內，替屋主送出一份代辦申請。tx 必須是 { kind: 'org', orgId }（沒有成員身分）。
 * 同交易寫送出函式的稽核與通知，以及 request.proxy_submit。
 * store 是代傳謄本所在的檔案儲存，排程與 route 不傳，用正式設定的 general 用途。
 * 資料有問題時丟例外，整個交易回滾，下一次掃描再試：沒有屋主同意紀錄、送出函式回「物件尚未成立」或「租賃單位不存在」。
 */
export async function resubmitProxyRequest(tx: OrgTx, requestId: string, now: Date, store?: FileStore): Promise<ResubmitResult> {
  const { rows } = await tx.query<{ party_id: string; unit_id: string }>(
    'SELECT party_id, unit_id FROM registry.proxy_requests_ready_to_submit($1, $2)',
    [requestId, now],
  );
  const target = rows[0];
  if (!target) return { kind: 'not_ready' };
  if (!isUlid(target.party_id) || !isUlid(target.unit_id)) throw new Error(`代辦申請 ${requestId} 的編號格式不合`);

  // 送出函式要求成員身分（app.party_id）。補送的行為者就是這個申請的代辦帳號，party 取自資料庫，不來自呼叫端。
  // 交易範圍的設定，與 withTx 設定脈絡的做法相同，交易結束即消失
  await tx.query(`SELECT set_config('app.party_id', $1, true)`, [target.party_id]);

  const consent = await latestConsent(tx, {
    notice: PRINCIPAL_NOTICE_TYPE,
    subject: { partyId: target.party_id },
    relatedTo: { type: 'mandate_request', id: requestId },
  });
  if (!consent || consent.decision !== 'agree') {
    throw new Error(`代辦申請 ${requestId} 沒有屋主對申請送出者資料告知的同意紀錄，不補送`);
  }

  const result = await submitMandateRequest(tx, requestId, [target.unit_id], now, consent.noticeVersion);
  switch (result.outcome) {
    case 'submitted': {
      const unitCount = result.unitCount ?? 1;
      await appendAudit(tx, {
        action: 'request.proxy_submit',
        object: { type: 'mandate_request', id: requestId },
        payload: { unit_count: unitCount },
        actor: { type: 'system' },
      });
      const releasedKey = result.releasedObjectKey;
      return {
        kind: 'submitted',
        unitCount,
        afterCommit: async () => {
          if (releasedKey) await deleteTranscriptFiles(store ?? getFileStore('general'), [releasedKey]);
        },
      };
    }
    case 'units_occupied':
      return { kind: 'units_occupied' };
    case 'not_found':
    case 'expired':
    case 'not_pending':
    case 'no_units':
      return { kind: 'not_ready' };
    case 'unit_not_found':
    case 'property_not_established':
      // 掃描剛確認過這兩項，仍然不成立代表資料在兩步之間變了或不一致。丟例外讓交易回滾，下一次掃描再試
      throw new Error(`代辦申請 ${requestId} 補送被送出函式拒絕：${result.outcome}`);
  }
}

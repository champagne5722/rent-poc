import { getContract } from '../contracts';
import { jsonError } from '../http';
import type { OrgTx } from '../pg/with-tx';
import { findSignTask, type SignTaskRecord } from '../signing-module/sign-task-store';
import type { Contract } from '../types';
import { getPaperSigningByTask, type PaperSigningRow } from './repository';
import { buildConfirmationSnapshot, type ConfirmationSnapshot } from './snapshot';

// 紙本簽署業者端共用的部分（MIL-249）：固定的拒絕碼、組織交易內載入合約與紙本任務、組確認頁的資料快照。
// 業者端的 route 都在 inOrgTx 開頭先 authorize，再用這裡的函式。這些函式不做權限判斷。

/**
 * 拒絕的固定碼與訊息。畫面用 code 決定顯示的文字，訊息是給 API 使用者看的原因。
 * 400 是請求本身有問題，404 是找不到，409 是目前的狀態不允許。
 */
export const HOST_REFUSALS = {
  form_invalid: { status: 400, message: '請求必須是表單資料' },
  file_required: { status: 400, message: '請選擇掃描檔' },
  file_too_large: { status: 400, message: '掃描檔不得超過 10 MB' },
  not_pdf: { status: 400, message: '掃描檔必須是 PDF' },
  signed_on_invalid: { status: 400, message: '簽署日必須是 YYYY-MM-DD 的日期' },
  signed_on_future: { status: 400, message: '簽署日不得晚於今天' },
  declarations_required: { status: 400, message: '三項聲明必須全部勾選' },
  declaration_stale: { status: 409, message: '聲明的文字已更新，請重新整理頁面並閱讀後再上傳' },
  not_paper_task: { status: 409, message: '這份合約不是用紙本方式送簽' },
  task_not_in_progress: { status: 409, message: '簽署任務已結束，或案件不在簽署中' },
  paper_not_supported: { status: 409, message: '這份合約的分流條件不支援紙本簽署' },
  paper_no_counterparty: { status: 409, message: '這份合約沒有需要確認的對方，不能用紙本簽署' },
  scan_already_uploaded: { status: 409, message: '掃描檔已上傳，一個紙本任務只能上傳一次。傳錯檔請先撤回，再複製成新草稿' },
  scan_not_uploaded: { status: 409, message: '還沒有上傳掃描檔' },
  seat_not_found: { status: 404, message: '找不到這個對方席位' },
  link_not_found: { status: 404, message: '找不到這個確認連結' },
  seat_already_answered: { status: 409, message: '這個席位的對方已經確認或否認，不能重發連結' },
  link_not_active: { status: 409, message: '這個連結已經作廢、已經有結果，不能再作廢' },
} as const;

export type HostRefusalCode = keyof typeof HOST_REFUSALS;

/** 在交易內丟出，route 在交易外接住並轉成回應。交易照常回滾。 */
export class PaperHostRefusal extends Error {
  constructor(readonly code: HostRefusalCode) {
    super(HOST_REFUSALS[code].message);
    this.name = 'PaperHostRefusal';
  }
}

export function hostRefusalResponse(code: HostRefusalCode, extra: Record<string, string | number | boolean> = {}): Response {
  const { status, message } = HOST_REFUSALS[code];
  return jsonError(status, message, { extra: { code, ...extra } });
}

/** 執行 fn。fn 丟出 PaperHostRefusal 時回對應的回應，其他錯誤原樣丟出。 */
export async function withHostRefusals(fn: () => Promise<Response>): Promise<Response> {
  try {
    return await fn();
  } catch (error) {
    if (error instanceof PaperHostRefusal) return hostRefusalResponse(error.code);
    throw error;
  }
}

export interface PaperContext {
  contract: Contract;
  task: SignTaskRecord;
  /** 主辦方（今天的經手方）的組織名稱，確認頁顯示的「業者」，也是個資告知裡的蒐集者。 */
  practiceName: string;
  /** 掃描檔還沒上傳時是 null。 */
  signing: PaperSigningRow | null;
}

/**
 * 載入合約、紙本任務與紙本簽署登記。合約不存在（含別的組織的）回 null。
 * 合約沒有簽署任務，或任務不是紙本，丟 not_paper_task。任務狀態不在這裡判斷，呼叫端自己用 requireInProgress。
 * 要寫入時傳 lock：鎖住簽署任務列，上傳、重發與作廢依序處理，也與撤回互斥。
 */
export async function loadPaperContext(tx: OrgTx, contractId: string, options: { lock?: boolean } = {}): Promise<PaperContext | null> {
  const contract = await getContract(tx, contractId);
  if (!contract) return null;
  const task = await findSignTask(tx, { type: 'contract', id: contractId }, { lock: options.lock });
  if (!task || task.provider !== 'paper') throw new PaperHostRefusal('not_paper_task');
  // 主辦方是今天的經手方，不是資料所在的組織：屋主接手的案件，資料留在前一手業者的組織，確認頁與個資告知要寫屋主（#1594）
  const { rows } = await tx.query<{ name: string }>('SELECT name FROM control.orgs WHERE id = org.acting_org()');
  return { contract, task, practiceName: rows[0]?.name ?? '', signing: await getPaperSigningByTask(tx, task.id) };
}

export function requireInProgress(context: Pick<PaperContext, 'task'>): void {
  if (context.task.status !== 'in_progress') throw new PaperHostRefusal('task_not_in_progress');
}

/** 確認頁的資料快照。取自合約與主辦方的組織，不取自請求本文。 */
export function snapshotFor(context: Pick<PaperContext, 'contract' | 'practiceName'>, seatRole: 'party_a' | 'party_b'): ConfirmationSnapshot {
  return buildConfirmationSnapshot({
    contractType: context.contract.contract_type,
    fields: context.contract.fields,
    practiceName: context.practiceName,
    seatRole,
  });
}

/**
 * 讀請求本文，最多 limit 個位元組。超過回 null，不讀完：沒有 Content-Length（分塊傳輸）的請求也擋得住，
 * 不會把任意大的本文讀進記憶體。呼叫端已經過權限檢查，這是對已登入使用者的保護。
 */
export async function readBodyWithLimit(request: Request, limit: number): Promise<Uint8Array | null> {
  const declared = Number(request.headers.get('content-length'));
  if (Number.isFinite(declared) && declared > limit) return null;
  if (!request.body) return new Uint8Array(0);
  const reader = request.body.getReader();
  const chunks: Uint8Array[] = [];
  let total = 0;
  for (;;) {
    const { done, value } = await reader.read();
    if (done) break;
    total += value.byteLength;
    // 超過上限就停止讀取。不呼叫 cancel：伺服器回應之後會自己丟掉沒讀完的本文，cancel 在部分實作會讓來源再丟一次錯
    if (total > limit) return null;
    chunks.push(value);
  }
  const bytes = new Uint8Array(total);
  let offset = 0;
  for (const chunk of chunks) {
    bytes.set(chunk, offset);
    offset += chunk.byteLength;
  }
  return bytes;
}

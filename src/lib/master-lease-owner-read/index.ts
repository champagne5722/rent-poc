import type { ActionId } from '../access';
import { Forbidden } from '../authorize';
import { withCaseMemberTx, type CaseMemberTx } from '../case-store/member-tx';
import { sha256Hex, parseObjectKey, type FileStore } from '../file-store';
import type { RequestContext } from '../request-context';
import { findSignedPdf } from '../tenant/queries';

// 屋主讀包租合約本文（MIL-211 資料段二甲）。只讀，只給已簽完的包租合約的已簽 PDF。
// MIL-211 資料段一留言決定 4（屋主只讀已簽 PDF）已被 ADR-0117 改寫：屋主另可在新版文件頁讀縮減檢視（法定稱謂與簽署進度，
// src/lib/contract-doc/member-load.ts）。這支下載函式的行為不變，仍然只給已簽 PDF。
//
// 誰能呼叫：屋主，也就是包租案件現在有效的 `lessor` 成員。包租案件的 `lessor` 由申請帶入，是屋主，不是主辦組織的人員。
// 為什麼不用 `GET /api/contracts/[id]`：那一支以合約為授權物件，只解析主辦組織自己的合約，屋主得 404。這一支以案件為授權物件，
// 走 withCaseMemberTx（ADR-0016 決議 16）：成員資格、動作 `contract.download_signed` 與案件狀態先檢查，再切到案件所在的組織讀。
// 動作表原本就讓包租案件的 `lessor` 讀合約，所以不新增動作，也不放寬任何人的權限。
//
// 限制：
// - 只限包租案件，而且呼叫者必須有 `lessor` 關係。主辦組織的人員（practitioner 等關係）、別種案件的出租人、承租人一律拒絕。
// - 只給已簽完的合約的已簽 PDF。草稿與簽署中的合約不給：屋主在簽署連結看合約，平台不另開預覽。
// - 不給合約欄位的 JSON，也不給簽署連結與簽署任務。
// - 一切讀不到的情況（不是成員、不是屋主、不是包租案件、沒有合約、合約沒簽完、檔案不在、內容與 SHA-256 不符）都回 null，
//   route 回與「合約不存在」逐位元相同的回應。呼叫者因此無法由回應得知別的組織有沒有這份合約。
// 檔案經 FileStore 在交易外讀（ADR-0012 決議 10）。

export type OwnerContractContext = Extract<RequestContext, { kind: 'org' | 'party' }>;

export interface MasterLeaseSignedPdf {
  bytes: Uint8Array;
  fileName: string;
  contentType: string;
}

const ACTION: ActionId = 'contract.download_signed';

async function requireOwnerOfMasterLease(tx: CaseMemberTx): Promise<void> {
  const object = { type: 'case', id: tx.caseId } as const;
  if (!tx.relations.includes('lessor')) throw new Forbidden('not_a_member', ACTION, object);
  const { rows } = await tx.query(`SELECT 1 FROM org.cases WHERE id = $1 AND case_kind = 'master_lease'`, [tx.caseId]);
  if (rows.length === 0) throw new Forbidden('not_a_member', ACTION, object);
}

export async function loadMasterLeaseSignedPdfForOwner(
  rc: OwnerContractContext,
  caseId: string,
  files: FileStore,
): Promise<MasterLeaseSignedPdf | null> {
  let found;
  try {
    found = await withCaseMemberTx(rc, { caseId, action: ACTION }, async (tx) => {
      await requireOwnerOfMasterLease(tx);
      return findSignedPdf(tx);
    });
  } catch (error) {
    if (error instanceof Forbidden) return null;
    throw error;
  }
  if (found.kind !== 'file') return null;
  const { record } = found;
  const bytes = await files.read(parseObjectKey(record.objectKey));
  if (!bytes) return null;
  if (sha256Hex(bytes) !== record.sha256) {
    console.error(`[master-lease-owner-read] ${record.objectKey} 的內容與紀錄的 SHA-256 不符，不提供下載`);
    return null;
  }
  return { bytes, fileName: record.fileName, contentType: record.contentType };
}

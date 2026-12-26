import { checkAccess } from '../authorize';
import type { OrgTx } from '../pg/with-tx';

// 登入者對一份合約的操作權限（#914、#942、#944）。文件頁與案件詳情的主要動作（#945）共用這一份，
// 所以兩個畫面對同一份合約給的操作一致。呼叫端必須先在同一個交易 bindAccessContext。

export interface DocPermissions {
  /** 能不能寫這份合約（身分、關係與委託通過，不看案件狀態）。viewer 與沒有寫入關係的案件成員是 false。 */
  canWrite: boolean;
  /** 能不能撤回（contract.void）。委託結束之後不能寫，但仍然能撤回：放棄案件要求先撤回送簽（#1668）。 */
  canVoid: boolean;
  /** 能不能重寄簽署通知與取得簽署連結。 */
  canSign: boolean;
  /** 能不能補抓簽署文件：只有主辦組織的 admin、staff。 */
  canRefetch: boolean;
}

/** 委託已經結束：能撤回，但不能寫，撤回之後不能複製為新草稿（#1675）。唯讀的人兩者都沒有，不算。 */
export const isCopyClosed = ({ canWrite, canVoid }: Pick<DocPermissions, 'canWrite' | 'canVoid'>): boolean => canVoid && !canWrite;

export async function readDocPermissions(tx: OrgTx, id: string): Promise<DocPermissions> {
  const object = { type: 'contract', id } as const;
  // 寫入權限看身分、關係與委託有沒有效，不看案件狀態（狀態由操作區依合約狀態對照）。委託排在案件狀態之前檢查，所以委託結束之後不會是 state_not_allowed（#1676）
  const write = await checkAccess(tx, 'contract.draft_send', object);
  const canWrite = write.allowed || write.forbidden.reason === 'state_not_allowed';
  // 撤回用它自己的動作（和撤回 API 檢查的相同），不借用 contract.draft_send：委託結束之後只凍結送簽，不凍結撤回（mandate-freeze.ts）
  const voiding = await checkAccess(tx, 'contract.void', object);
  const canVoid = voiding.allowed || voiding.forbidden.reason === 'state_not_allowed';
  // 重寄與簽署連結的放行用它們自己的動作（和兩支 API 檢查的相同），不借用 contract.draft_send：
  // 簽署人的 email 是否下發，不得隨「送簽」的權限走。動作表日後把它們分開時，這裡不用改
  let canSign = true;
  for (const action of ['contract.resend', 'contract.sign_link'] as const) {
    const result = await checkAccess(tx, action, object);
    canSign = canSign && (result.allowed || result.forbidden.reason === 'state_not_allowed');
  }
  // 補抓只給主辦組織的 admin、staff（動作 contract.refetch_files，和補抓 API 同一條規則；API 用 ignoreCaseState，這裡也不看案件狀態）
  const refetch = await checkAccess(tx, 'contract.refetch_files', object);
  const canRefetch = refetch.allowed || refetch.forbidden.reason === 'state_not_allowed';
  return { canWrite, canVoid, canSign, canRefetch };
}

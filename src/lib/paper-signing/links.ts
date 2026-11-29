import { appendAudit } from '../audit';
import { signerRoleTitle } from '../labels';
import type { OrgTx } from '../pg/with-tx';
import { loadPaperContext, PaperHostRefusal, requireInProgress, snapshotFor } from './host';
import {
  ConfirmationAlreadyAnsweredError,
  listCounterpartSeats,
  reissueConfirmationLink,
  revokeConfirmationLink,
} from './repository';
import type { IssuedSeatLink } from './upload';

// 業者端管理確認連結（MIL-249）：替一個席位重發、作廢一個連結。組織交易內呼叫，route 先 authorize。
// 明碼只在重發的這次回應出現，之後沒有任何地方能還原（資料庫只存雜湊）。平台不寄信。
// 兩個操作都先鎖簽署任務並要求任務在進行中：撤回、拒簽、完成之後連結本來就無效，不再發新的。

/**
 * 替一個對方席位重發確認連結。這個席位目前未作廢的連結會先作廢，舊碼立刻無效。
 * 席位不是這個紙本任務的對方席位回 null（route 回 404）。席位已確認或否認時丟 seat_already_answered。
 * 快照在伺服端用合約與主辦組織組，請求本文沒有任何欄位能指定。
 */
export async function reissueSeatLink(tx: OrgTx, contractId: string, signerId: string): Promise<IssuedSeatLink | null> {
  const context = await loadPaperContext(tx, contractId, { lock: true });
  if (!context) return null;
  requireInProgress(context);
  if (!context.signing) throw new PaperHostRefusal('scan_not_uploaded');
  const seat = (await listCounterpartSeats(tx, context.signing.id)).find((s) => s.signerId === signerId);
  if (!seat) throw new PaperHostRefusal('seat_not_found');
  try {
    const link = await reissueConfirmationLink(tx, {
      paperSigningId: context.signing.id,
      signerId: seat.signerId,
      snapshot: snapshotFor(context, seat.role),
    });
    await appendAudit(tx, {
      action: 'paper_signing.link_issue',
      object: { type: 'contract', id: contractId },
      payload: {
        paperSigningId: context.signing.id,
        confirmationId: link.confirmationId,
        replacedConfirmationId: link.replacedConfirmationId,
      },
    });
    return {
      confirmationId: link.confirmationId,
      signerId: seat.signerId,
      role: seat.role,
      roleTitle: signerRoleTitle(seat.role, context.contract.contract_type),
      name: seat.name,
      code: link.code,
      path: link.path,
      expiresAt: link.expiresAt,
    };
  } catch (error) {
    if (error instanceof ConfirmationAlreadyAnsweredError) throw new PaperHostRefusal('seat_already_answered');
    throw error;
  }
}

export interface RevokedLink {
  confirmationId: string;
  signerId: string;
}

/**
 * 作廢一個確認連結。連結不屬於這個合約的紙本任務回 link_not_found（別的合約與別的組織的連結看起來一樣）。
 * 已作廢或已有結果的連結丟 link_not_active：結果寫入後不能作廢。
 */
export async function revokeSeatLink(tx: OrgTx, contractId: string, confirmationId: string): Promise<RevokedLink | null> {
  const context = await loadPaperContext(tx, contractId, { lock: true });
  if (!context) return null;
  requireInProgress(context);
  if (!context.signing) throw new PaperHostRefusal('scan_not_uploaded');
  const { rows } = await tx.query<{ signer_id: string; revoked_at: Date | null; outcome: string | null }>(
    `SELECT signer_id, revoked_at, outcome FROM org.paper_confirmations
      WHERE org_id = current_setting('app.org_id', true) AND id = $1 AND paper_signing_id = $2`,
    [confirmationId, context.signing.id],
  );
  const link = rows[0];
  if (!link) throw new PaperHostRefusal('link_not_found');
  if (link.revoked_at !== null || link.outcome !== null) throw new PaperHostRefusal('link_not_active');
  if (!(await revokeConfirmationLink(tx, confirmationId))) throw new PaperHostRefusal('link_not_active');
  await appendAudit(tx, {
    action: 'paper_signing.link_revoke',
    object: { type: 'contract', id: contractId },
    payload: { paperSigningId: context.signing.id, confirmationId },
  });
  return { confirmationId, signerId: link.signer_id };
}

import { appendAudit } from '../audit';
import { sha256Hex } from '../file-store/file-store';
import { newUlid } from '../pg/ulid';
import type { OrgTx } from '../pg/with-tx';
import { isCalendarDate, reviewGateApplies, reviewSignableOn, taipeiDateOf } from '../review-period';
import { signerRoleTitle } from '../labels';
import { paperHostRoleOfFacts, type PaperHostRoleResult } from './host-role';
import {
  loadPaperContext,
  PaperHostRefusal,
  requireInProgress,
  snapshotFor,
  type HostRefusalCode,
  type PaperContext,
} from './host';
import { issueConfirmationLink, listCounterpartSeats, recordPaperSigning, type CounterpartSeat } from './repository';
import { paperScanKey, PAPER_SCAN_MAX_BYTES } from './scan-key';
import { PAPER_DECLARATION_TEXTS, PAPER_DECLARATION_VERSION } from './texts';
import type { PaperHostRole } from '../signature-routing';
import { loadContractRoutingFacts } from '../signature-routing/repository';

// 業者上傳紙本契約的掃描檔（MIL-249，spec MIL-207）。
// 順序固定：驗證請求 → 檢查合約與任務 → 寫檔案（signed-document 的 FileStore）→ 同一個組織交易內寫紙本簽署登記、
// 替每位對方席位發確認連結。資料庫寫入失敗時留下的孤兒檔可以接受，不寫清除排程。孤兒檔的鍵含新產生的編號，不會蓋掉任何已登記的檔案。
// 紙本簽署登記的 ID 由伺服端產生：掃描檔的鍵含它，請求本文沒有任何欄位能指定。

/** 警示的固定碼。警示不擋上傳（紙本已經簽了，平台擋不住），業者端的畫面顯示它。 */
export const PAPER_WARNING_CODES = {
  /** 簽署日早於可簽日（消費者保護法第 11 條之 1，審閱期三個曆日）。 */
  signedBeforeSignable: 'signed_before_signable_date',
  /** 適用審閱期的契約沒有記錄交付日，無法比對簽署日。 */
  reviewDeliveryMissing: 'review_delivery_not_recorded',
} as const;

export type PaperWarningCode = (typeof PAPER_WARNING_CODES)[keyof typeof PAPER_WARNING_CODES];

export interface PaperWarning {
  code: PaperWarningCode;
  message: string;
  /** 可簽日（YYYY-MM-DD）。只有 signed_before_signable_date 有。 */
  signableOn?: string;
}

export const PAPER_WARNING_MESSAGES = {
  signedBeforeSignable: (signableOn: string) =>
    `簽署日早於可簽日。契約全文交付後要滿三個曆日才能簽署，最早可簽日是 ${signableOn}。紙本已經簽署，平台不擋上傳，請業者自行確認`,
  reviewDeliveryMissing: '這份合約沒有記錄交付契約全文的日期，平台無法比對簽署日是否滿三個曆日。紙本已經簽署，平台不擋上傳',
} as const;

/**
 * 簽署日與審閱期的比對。紙本不擋，只回警示（消費者保護法第 11 條之 1，研究 docs/research/paper-signing-settlement-expiry-law.md 第四題）。
 * 受審閱期管的契約（租賃、轉租、委託管理）沒有交付日時，無法比對，回另一個警示。包租與其他類型不適用，沒有警示。
 */
export function paperSigningWarnings(
  contract: Pick<PaperContext['contract'], 'contract_type' | 'review_delivered_on'>,
  signedOn: string,
): PaperWarning[] {
  if (!reviewGateApplies(contract.contract_type)) return [];
  if (!contract.review_delivered_on) {
    return [{ code: PAPER_WARNING_CODES.reviewDeliveryMissing, message: PAPER_WARNING_MESSAGES.reviewDeliveryMissing }];
  }
  const signableOn = reviewSignableOn(contract.review_delivered_on);
  // 兩個都是台北日期的 YYYY-MM-DD，字串比較就是日期比較
  if (signedOn < signableOn) {
    return [
      { code: PAPER_WARNING_CODES.signedBeforeSignable, message: PAPER_WARNING_MESSAGES.signedBeforeSignable(signableOn), signableOn },
    ];
  }
  return [];
}

/** 上傳表單要顯示的聲明：文字與版本取自這裡，畫面不另寫。 */
export const PAPER_UPLOAD_FORM = {
  maxBytes: PAPER_SCAN_MAX_BYTES,
  declarationVersion: PAPER_DECLARATION_VERSION,
  declarationTexts: PAPER_DECLARATION_TEXTS,
} as const;

export interface PaperUploadRaw {
  signedOn: unknown;
  declaredScanComplete: unknown;
  declaredCounterpartyInformed: unknown;
  declaredAuthorized: unknown;
  /** 業者看到的聲明版本。沒帶時視為目前的版本；帶了就必須與目前的相同。 */
  declarationVersion: unknown;
  /** 掃描檔的內容。沒有選檔案是 null。 */
  bytes: Uint8Array | null;
}

export type PaperUploadValidated =
  | { ok: true; signedOn: string; bytes: Uint8Array }
  | { ok: false; code: HostRefusalCode };

/** `%PDF-` 檔頭。不信任副檔名與 Content-Type，只看檔案開頭的五個位元組。 */
export function hasPdfHeader(bytes: Uint8Array): boolean {
  return bytes.length >= 5 && bytes[0] === 0x25 && bytes[1] === 0x50 && bytes[2] === 0x44 && bytes[3] === 0x46 && bytes[4] === 0x2d;
}

/**
 * 驗證請求。只看請求本身，不碰資料庫。
 * - 簽署日必填，是存在的日曆日，不得晚於台北日期的今天（資料庫的觸發器也擋，這裡讓使用者看到原因碼）。
 * - 三項聲明必須全部為 true（布林 true 或字串 "true"），資料庫也有 CHECK。
 * - 檔案必填、非空、10 MB 以內、檔頭是 %PDF-。
 */
export function validatePaperUpload(raw: PaperUploadRaw, now: Date): PaperUploadValidated {
  if (raw.bytes === null || raw.bytes.length === 0) return { ok: false, code: 'file_required' };
  if (raw.bytes.length > PAPER_SCAN_MAX_BYTES) return { ok: false, code: 'file_too_large' };
  if (!hasPdfHeader(raw.bytes)) return { ok: false, code: 'not_pdf' };
  if (!isCalendarDate(raw.signedOn)) return { ok: false, code: 'signed_on_invalid' };
  if (raw.signedOn > taipeiDateOf(now)) return { ok: false, code: 'signed_on_future' };
  const isTrue = (value: unknown) => value === true || value === 'true';
  if (!isTrue(raw.declaredScanComplete) || !isTrue(raw.declaredCounterpartyInformed) || !isTrue(raw.declaredAuthorized)) {
    return { ok: false, code: 'declarations_required' };
  }
  if (raw.declarationVersion !== undefined && raw.declarationVersion !== null && raw.declarationVersion !== PAPER_DECLARATION_VERSION) {
    return { ok: false, code: 'declaration_stale' };
  }
  return { ok: true, signedOn: raw.signedOn, bytes: raw.bytes };
}

export interface PreparedUpload {
  context: PaperContext;
  hostRole: PaperHostRole;
  /** 需要確認的對方席位（還沒有紙本簽署登記，依任務的簽署人與主辦席位算出）。 */
  seats: CounterpartSeat[];
}

/**
 * 這份合約的主辦方席位，照案件今天的經手規則算（`loadContractRoutingFacts`）。屋主接手的代管租賃案件，屋主是出租人（#1594）。
 * 已經上傳過掃描檔的任務不重算：席位存在紙本簽署登記的 `host_role`。
 */
async function paperHostRoleOfContract(tx: OrgTx, contractId: string): Promise<PaperHostRoleResult> {
  const loaded = await loadContractRoutingFacts(tx, contractId);
  if (!loaded.ok) return { ok: false, reason: loaded.reason };
  return paperHostRoleOfFacts(loaded.facts);
}

/**
 * 寫檔案之前的檢查，在組織交易內。通過回準備好的資料，不通過丟 PaperHostRefusal。合約不存在回 null。
 * 任務必須是紙本、進行中、還沒有紙本簽署登記。分流規則表必須有這個合約的主辦席位，而且至少有一位對方。
 */
export async function prepareUpload(tx: OrgTx, contractId: string): Promise<PreparedUpload | null> {
  const context = await loadPaperContext(tx, contractId);
  if (!context) return null;
  requireInProgress(context);
  if (context.signing) throw new PaperHostRefusal('scan_already_uploaded');
  const resolved = await paperHostRoleOfContract(tx, context.contract.id);
  if (!resolved.ok) throw new PaperHostRefusal('paper_not_supported');
  const seats = await counterpartSeatsOfTask(tx, context.task.id, resolved.hostRole);
  if (seats.length === 0) throw new PaperHostRefusal('paper_no_counterparty');
  return { context, hostRole: resolved.hostRole, seats };
}

/**
 * 簽署任務的對方席位：簽署人的角色是當事人（party_a 或 party_b），而且不是主辦方自己的席位。
 * 與資料庫判斷「全部確認」的條件相同（org.answer_paper_confirmation、org.paper_signings_before_insert）。
 */
export async function counterpartSeatsOfTask(tx: OrgTx, signTaskId: string, hostRole: PaperHostRole): Promise<CounterpartSeat[]> {
  const { rows } = await tx.query<{ id: string; role: 'party_a' | 'party_b'; name: string }>(
    `SELECT s.id, s.role, s.name FROM org.signers s
      WHERE s.org_id = current_setting('app.org_id', true) AND s.sign_task_id = $1
        AND s.role IN ('party_a', 'party_b') AND s.role IS DISTINCT FROM $2::text
      ORDER BY s.position`,
    [signTaskId, hostRole],
  );
  return rows.map((r) => ({ signerId: r.id, role: r.role, name: r.name }));
}

export interface IssuedSeatLink {
  confirmationId: string;
  signerId: string;
  role: 'party_a' | 'party_b';
  /** 這個席位的法定稱謂，例如「承租人」。 */
  roleTitle: string;
  name: string;
  /** 連結碼的明碼。只在產生的這次回應出現。 */
  code: string;
  /** 站內路徑 /confirm/<碼>。 */
  path: string;
  expiresAt: Date;
}

export interface CommittedUpload {
  paperSigningId: string;
  signedOn: string;
  scan: { byteSize: number; sha256: string };
  links: IssuedSeatLink[];
  warnings: PaperWarning[];
}

/** 新的紙本簽署登記編號。掃描檔的鍵含它，所以要在寫檔案之前產生。 */
export function newPaperSigningId(): string {
  return newUlid();
}

/**
 * 寫入紙本簽署登記，替每位對方席位發出確認連結，寫稽核事件。同一個組織交易。
 * 先鎖簽署任務並重查狀態：兩個同時的上傳依序處理，後到的看到已有登記，回 scan_already_uploaded。撤回與上傳互斥。
 * 上傳者取自交易脈絡（資料庫觸發器要求它等於 app.party_id）。host_role 由伺服端的規則表決定，不接受請求傳入。
 * orgId 是目前請求的組織，只用來組掃描檔的鍵，必須與寫檔案時用的鍵相同。
 */
export async function commitUpload(
  tx: OrgTx,
  input: { orgId: string; contractId: string; paperSigningId: string; signedOn: string; bytes: Uint8Array },
): Promise<CommittedUpload | null> {
  const context = await loadPaperContext(tx, input.contractId, { lock: true });
  if (!context) return null;
  requireInProgress(context);
  if (context.signing) throw new PaperHostRefusal('scan_already_uploaded');
  const resolved = await paperHostRoleOfContract(tx, context.contract.id);
  if (!resolved.ok) throw new PaperHostRefusal('paper_not_supported');
  if ((await counterpartSeatsOfTask(tx, context.task.id, resolved.hostRole)).length === 0) {
    throw new PaperHostRefusal('paper_no_counterparty');
  }

  const sha256 = sha256Hex(input.bytes);
  await recordPaperSigning(tx, {
    id: input.paperSigningId,
    signTaskId: context.task.id,
    signedOn: input.signedOn,
    declarations: { scanComplete: true, counterpartyInformed: true, authorized: true },
    declarationVersion: PAPER_DECLARATION_VERSION,
    hostRole: resolved.hostRole,
    scan: { key: paperScanKey(input.orgId, input.paperSigningId), sha256, byteSize: input.bytes.length },
  });

  const links: IssuedSeatLink[] = [];
  for (const seat of await listCounterpartSeats(tx, input.paperSigningId)) {
    const link = await issueConfirmationLink(tx, {
      paperSigningId: input.paperSigningId,
      signerId: seat.signerId,
      snapshot: snapshotFor(context, seat.role),
    });
    links.push({
      confirmationId: link.confirmationId,
      signerId: seat.signerId,
      role: seat.role,
      roleTitle: signerRoleTitle(seat.role, context.contract.contract_type),
      name: seat.name,
      code: link.code,
      path: link.path,
      expiresAt: link.expiresAt,
    });
  }

  // payload 不放連結碼、姓名、地址與檔名：canonical 寫入後刪不掉（ADR-0019 決議 5）
  await appendAudit(tx, {
    action: 'paper_signing.upload',
    object: { type: 'contract', id: input.contractId },
    payload: { paperSigningId: input.paperSigningId, byteSize: input.bytes.length, signedOn: input.signedOn, linkCount: links.length },
  });
  return {
    paperSigningId: input.paperSigningId,
    signedOn: input.signedOn,
    scan: { byteSize: input.bytes.length, sha256 },
    links,
    warnings: paperSigningWarnings(context.contract, input.signedOn),
  };
}

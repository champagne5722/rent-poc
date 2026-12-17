import { createHash } from 'node:crypto';
import { appendAudit } from '../audit';
import type { MandatorContact } from '../mandator-contact-rules';
import { KIND_LABEL } from '../mandate-requests/messages';
import type { ControlTx } from '../pg/with-tx';
import type { MandateRequestKind } from '../types';
import { buildingTextOf } from './building-text';
import { hashProxyCode } from './code';

// 代辦申請公開入口的資料層（MIL-258，migration 0090_proxy_requests）。沒有登入、沒有組織脈絡，只用 control 交易。
// 全部經 registry 的定義者函式。無效的原因一律回零列（這裡回 null），route 對 null 一律回同一個 404。
// 公開讀取不寫任何資料，所以屋主有沒有開過連結，業者看不出來。

/** 確認頁的資料。鍵的集合固定，測試逐鍵比對。不含物件是否在平台、核對狀態與別人的申請。 */
export interface ProxyLinkView {
  kind: MandateRequestKind;
  kind_label: string;
  practice: { name: string; tax_id: string };
  /** 業者代填的屋主姓名。 */
  owner_name: string;
  property: { address: string; building_text: string | null };
}

/** 確認頁資料。碼無效、過期、已作廢、已確認、已否認、碼屬於一般申請都回 null。 */
export async function viewProxyLink(tx: ControlTx, code: string, now: Date): Promise<ProxyLinkView | null> {
  const { rows } = await tx.query<{
    kind: MandateRequestKind;
    practice_name: string;
    tax_id: string;
    owner_name: string;
    property_address: string;
    anchor_key: unknown;
  }>('SELECT kind, practice_name, tax_id, owner_name, property_address, anchor_key FROM registry.proxy_link_view($1, $2)', [hashProxyCode(code), now]);
  const r = rows[0];
  if (!r) return null;
  return {
    kind: r.kind,
    kind_label: KIND_LABEL[r.kind],
    practice: { name: r.practice_name, tax_id: r.tax_id },
    owner_name: r.owner_name,
    property: { address: r.property_address, building_text: buildingTextOf(r.anchor_key) },
  };
}

/** 使用者代理字串的 SHA-256。沒有標頭時雜湊空字串。只取前 512 個字元。不存 IP 與原文。 */
export function userAgentSha256(userAgent: string | null): string {
  return createHash('sha256').update((userAgent ?? '').slice(0, 512), 'utf8').digest('hex');
}

/**
 * 屋主否認。碼無效時回 false。成功時連結立刻無效，不建立任何屋主的資料。
 * 同交易寫稽核事件 request.proxy_decline：control 脈絡的事件寫在平台的鏈，不寫業者的鏈
 * （業者能讀自己的鏈，寫進去會透露否認）。payload 只放申請 ID。
 */
export async function declineProxyLink(tx: ControlTx, code: string, now: Date): Promise<boolean> {
  const { rows } = await tx.query<{ request_id: string }>('SELECT * FROM registry.proxy_decline($1, $2)', [hashProxyCode(code), now]);
  const r = rows[0];
  if (!r) return false;
  await appendAudit(tx, {
    action: 'request.proxy_decline',
    object: { type: 'mandate_request', id: r.request_id },
    payload: {},
    actor: { type: 'system' },
  });
  return true;
}

/** 代傳謄本在 FileStore 的位置。只給伺服器端程式，不得回給前端。 */
export interface TranscriptLocation {
  objectKey: string;
  sha256: string;
}

/** 確認之前讀代傳謄本的位置（registry.proxy_confirm_peek）。碼無效回 null。沒有任何寫入。 */
export async function peekTranscript(tx: ControlTx, code: string, now: Date): Promise<TranscriptLocation | null> {
  const { rows } = await tx.query<{ object_key: string; sha256: string }>('SELECT object_key, sha256 FROM registry.proxy_confirm_peek($1, $2)', [
    hashProxyCode(code),
    now,
  ]);
  return rows[0] ? { objectKey: rows[0].object_key, sha256: rows[0].sha256 } : null;
}

/** 補填頁的資料（MIL-265）。屋主已確認，業者請屋主補填戶籍地址、通訊地址與聯絡電話。不含已填的值。 */
export interface ProxyContactLinkView {
  kind: MandateRequestKind;
  kind_label: string;
  practice: { name: string; tax_id: string };
  owner_name: string;
  /** 業者代填的物件地址。申請送出之後代填資料已清掉，這時是 null。 */
  property_address: string | null;
}

/** 補填頁的資料。碼無效、過期、已用過、申請已結束或合約已送出，都回 null。沒有任何寫入。 */
export async function viewProxyContactLink(tx: ControlTx, code: string, now: Date): Promise<ProxyContactLinkView | null> {
  const { rows } = await tx.query<{ kind: MandateRequestKind; practice_name: string; tax_id: string; owner_name: string; property_address: string | null }>(
    'SELECT kind, practice_name, tax_id, owner_name, property_address FROM registry.proxy_contact_link_view($1, $2)',
    [hashProxyCode(code), now],
  );
  const r = rows[0];
  if (!r) return null;
  return {
    kind: r.kind,
    kind_label: KIND_LABEL[r.kind],
    practice: { name: r.practice_name, tax_id: r.tax_id },
    owner_name: r.owner_name,
    property_address: r.property_address,
  };
}

/**
 * 屋主補填三項。碼無效時回 false。成功時連結立刻失效（只能用一次），業者的稽核鏈由資料庫函式寫一筆事件。
 * noticeVersion 是屋主讀過並同意的代辦告知版本，呼叫端已核對是現行版本，資料庫記錄版本與時間。三項的值不進稽核事件。
 */
export async function fillProxyContactLink(tx: ControlTx, code: string, contact: MandatorContact, noticeVersion: string, now: Date): Promise<boolean> {
  const { rows } = await tx.query<{ request_id: string }>('SELECT * FROM registry.proxy_contact_fill($1, $2::jsonb, $3, $4)', [
    hashProxyCode(code),
    JSON.stringify(contact),
    noticeVersion,
    now,
  ]);
  return rows.length > 0;
}

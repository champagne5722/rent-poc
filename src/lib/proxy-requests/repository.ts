import { appendAudit } from '../audit';
import type { MandateRequestDraft, MandateRequestKind, MandateRequestStatus } from '../types';
import { KIND_LABEL } from '../mandate-requests/messages';
import { newUlid } from '../pg/ulid';
import type { OrgTx } from '../pg/with-tx';
import { generateProxyCode, hashProxyCode, proxyConfirmLinkPath } from './code';
import { PROXY_CHECK_FAILED_NEXT_STEP, PROXY_STAGE_LABEL, type ProxyStage } from './stage';

// 代辦申請的業者端資料存取（MIL-258）。每個函式的政策（誰能呼叫、回什麼、為什麼）寫在 migration 0090_proxy_requests 的函式註解。
// 時間由呼叫端傳入，這裡不呼叫 new Date()。稽核事件寫在業者自己的鏈，payload 只放 ID 與種類，不放碼、屋主姓名與代填內容。

/**
 * 屋主的戶籍地址、通訊地址與聯絡電話填了沒有（MIL-265）。只有狀態，業者在這裡讀不到內容。
 * not_needed 不是委託管理申請，awaiting 屋主還沒確認（確認時一併填），filled 已填，
 * missing 屋主已確認但沒填（舊申請）而且申請仍然開著，業者能請屋主補填，closed 沒填但申請已結束或合約已送出。
 */
export type ProxyOwnerContactState = 'not_needed' | 'awaiting' | 'filled' | 'missing' | 'closed';

/** 業者讀到的代辦申請。階段只有四個值。不含屋主有沒有開過連結、有沒有否認、核對未通過的原因與個案。 */
export interface ProxyRequestView {
  id: string;
  kind: MandateRequestKind;
  kind_label: string;
  stage: ProxyStage;
  stage_label: string;
  /** 核對未通過時才有：給業者看的下一步。其他階段是 null。 */
  next_step: string | null;
  /** 申請本身的有效狀態。待屋主確認的申請連結失效後是 expired。 */
  status: MandateRequestStatus;
  /** 業者自己填的屋主姓名。 */
  owner_name: string;
  created_at: string;
  link_expires_at: string;
  /** 業者有沒有作廢連結。這是業者自己的動作，與屋主的行為無關。 */
  link_revoked: boolean;
  has_transcript: boolean;
  /** 屋主填三項的狀態。列表與讀單一申請都有值（列表在同一個查詢裡一次查出整頁，#1579）。 */
  owner_contact?: ProxyOwnerContactState;
}

export interface ProxyRequestCreated extends ProxyRequestView {
  /** 確認連結的站內路徑。碼只在這次回應出現，之後沒有地方能取回。 */
  link_path: string;
}

interface ProxyRow {
  request_id: string;
  kind: MandateRequestKind;
  stage: ProxyStage;
  status: MandateRequestStatus;
  owner_name: string;
  created_at: Date;
  link_expires_at: Date;
  link_revoked: boolean;
  has_transcript: boolean;
  /** 只有列表查詢帶；單筆讀取另外查。 */
  owner_contact?: ProxyOwnerContactState | null;
}

function toView(row: ProxyRow): ProxyRequestView {
  return {
    id: row.request_id,
    kind: row.kind,
    kind_label: KIND_LABEL[row.kind],
    stage: row.stage,
    stage_label: PROXY_STAGE_LABEL[row.stage],
    next_step: row.stage === 'check_failed' ? PROXY_CHECK_FAILED_NEXT_STEP : null,
    status: row.status,
    owner_name: row.owner_name,
    created_at: row.created_at.toISOString(),
    link_expires_at: row.link_expires_at.toISOString(),
    link_revoked: row.link_revoked,
    has_transcript: row.has_transcript,
    ...(row.owner_contact ? { owner_contact: row.owner_contact } : {}),
  };
}

const COLUMNS = 'request_id, kind, stage, status, owner_name, created_at, link_expires_at, link_revoked, has_transcript';

/**
 * 業者自己的代辦申請，最新的 200 筆，每筆帶屋主填三項的狀態。
 * 一個查詢查完整頁：在同一句 SQL 裡對每一列呼叫 registry.proxy_contact_status，查詢次數不隨筆數增加（#1579）。
 */
export async function listProxyRequests(tx: OrgTx, now: Date): Promise<ProxyRequestView[]> {
  const { rows } = await tx.query<ProxyRow>(
    `SELECT ${COLUMNS}, (SELECT c.status FROM registry.proxy_contact_status(p.request_id, $1) c) AS owner_contact
       FROM registry.proxy_requests_for_practice(NULL, $1) p`,
    [now],
  );
  return rows.map(toView);
}

/** 業者讀自己的一份代辦申請，含屋主填三項的狀態。別的組織的、一般申請與不存在的申請都回 null。 */
export async function getProxyRequest(tx: OrgTx, id: string, now: Date): Promise<ProxyRequestView | null> {
  const { rows } = await tx.query<ProxyRow>(`SELECT ${COLUMNS} FROM registry.proxy_requests_for_practice($1, $2)`, [id, now]);
  if (!rows[0]) return null;
  const state = await tx.query<{ status: ProxyOwnerContactState }>('SELECT status FROM registry.proxy_contact_status($1, $2)', [id, now]);
  return { ...toView(rows[0]), ...(state.rows[0] ? { owner_contact: state.rows[0].status } : {}) };
}

/**
 * 業者建立代辦申請。碼在這裡產生，只回傳這一次，資料庫只收到雜湊。
 * 呼叫者的組織沒有通過驗證的對應業別時回 null，什麼都沒寫。這個函式不建任何屋主的組織、使用者或 party。
 * 同交易寫稽核事件 request.proxy_create。
 */
export async function createProxyRequest(
  tx: OrgTx,
  input: { kind: MandateRequestKind; draft: MandateRequestDraft; ownerName: string; now: Date },
): Promise<ProxyRequestCreated | null> {
  const id = newUlid();
  const code = generateProxyCode();
  const { rows } = await tx.query('SELECT * FROM registry.create_proxy_request($1, $2, $3, $4::jsonb, $5, $6)', [
    id,
    input.kind,
    hashProxyCode(code),
    JSON.stringify(input.draft),
    input.ownerName,
    input.now,
  ]);
  if (rows.length === 0) return null;
  await appendAudit(tx, { action: 'request.proxy_create', object: { type: 'mandate_request', id }, payload: { kind: input.kind } });
  const view = await getProxyRequest(tx, id, input.now);
  if (!view) throw new Error('剛建立的代辦申請讀不到');
  return { ...view, link_path: proxyConfirmLinkPath(code) };
}

/** no_transcript：還沒代傳謄本（#1521）。 */
export type RevokeProxyLinkOutcome = 'revoked' | 'already_revoked' | 'not_found' | 'not_open' | 'no_transcript';

/** 業者作廢確認連結。作廢後舊碼立刻無效。成功時同交易寫稽核事件 request.proxy_link_revoke。 */
export async function revokeProxyLink(tx: OrgTx, id: string, now: Date): Promise<RevokeProxyLinkOutcome> {
  const { rows } = await tx.query<{ outcome: RevokeProxyLinkOutcome }>('SELECT * FROM registry.revoke_proxy_link($1, $2)', [id, now]);
  const outcome = rows[0].outcome;
  if (outcome === 'revoked') {
    await appendAudit(tx, { action: 'request.proxy_link_revoke', object: { type: 'mandate_request', id }, payload: {} });
  }
  return outcome;
}

export type ReissueProxyLinkResult =
  | { outcome: 'reissued'; link_path: string; link_expires_at: string }
  | { outcome: 'not_found' }
  | { outcome: 'not_open' }
  /** 還沒代傳謄本（#1521）。 */
  | { outcome: 'no_transcript' };

/**
 * 業者重發確認連結。舊碼立刻無效，新碼 7 天有效。新碼的明碼只回傳這一次。
 * 成功時同交易寫稽核事件 request.proxy_link_issue，payload 不放碼。
 */
export async function reissueProxyLink(tx: OrgTx, id: string, now: Date): Promise<ReissueProxyLinkResult> {
  const code = generateProxyCode();
  const { rows } = await tx.query<{ outcome: 'reissued' | 'not_found' | 'not_open' | 'no_transcript'; link_expires_at: Date | null }>(
    'SELECT * FROM registry.reissue_proxy_link($1, $2, $3)',
    [id, hashProxyCode(code), now],
  );
  const row = rows[0];
  if (row.outcome !== 'reissued') return { outcome: row.outcome };
  await appendAudit(tx, { action: 'request.proxy_link_issue', object: { type: 'mandate_request', id }, payload: {} });
  return { outcome: 'reissued', link_path: proxyConfirmLinkPath(code), link_expires_at: row.link_expires_at!.toISOString() };
}

export type IssueProxyContactLinkResult =
  | { outcome: 'issued'; link_path: string; link_expires_at: string }
  | { outcome: 'not_found' }
  | { outcome: 'not_open' };

/**
 * 業者請屋主補填戶籍地址、通訊地址與聯絡電話（MIL-265）。用在屋主已確認、但缺這三項的申請。
 * 產生補填連結：舊的補填連結立刻無效，新碼 7 天有效，只能用一次。新碼的明碼只回傳這一次。
 * 成功時同交易寫稽核事件 request.proxy_contact_link_issue，payload 不放碼。
 */
export async function issueProxyContactLink(tx: OrgTx, id: string, now: Date): Promise<IssueProxyContactLinkResult> {
  const code = generateProxyCode();
  const { rows } = await tx.query<{ outcome: 'issued' | 'not_found' | 'not_open'; link_expires_at: Date | null }>(
    'SELECT * FROM registry.issue_proxy_contact_link($1, $2, $3)',
    [id, hashProxyCode(code), now],
  );
  const row = rows[0];
  if (row.outcome === 'not_found') return { outcome: 'not_found' };
  if (row.outcome === 'not_open') return { outcome: 'not_open' };
  await appendAudit(tx, { action: 'request.proxy_contact_link_issue', object: { type: 'mandate_request', id }, payload: {} });
  return { outcome: 'issued', link_path: proxyConfirmLinkPath(code), link_expires_at: row.link_expires_at!.toISOString() };
}

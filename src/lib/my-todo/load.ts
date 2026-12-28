import { undeliveredCases } from '../before-start-cancellation/notices';
import { bindAccessContext, checkAccess } from '../authorize';
import type { CaseKind } from '../case-model';
import { requestContext } from '../current-request-context';
import { listInquiries } from '../inquiries/repository';
import { listOwnerRequests } from '../mandate-requests/owner-repository';
import { listPracticeRequests } from '../mandate-requests/repository';
import { withTx } from '../pg/database';
import type { OrgTx } from '../pg/with-tx';
import { listProxyRequests } from '../proxy-requests/repository';
import { toDbContext, type RequestContext } from '../request-context';
import { taipeiDateOf } from '../review-period';
import { getSubleaseOwnerNoticeStatus } from '../sublease-owner-notice/reads';
import { subleaseNoticeTodoReason } from '../sublease-owner-notice/todo';
import type { MyTodoRow } from './row';
import { buildRealTodoRows, type RealTodoFact } from './real-todo';

// 「我的待辦」的資料載入（#910）。新版首頁在 server component 呼叫它。
// 看得到的範圍由登入者與資料的關係決定，全部靠資料庫的列級安全（RLS）與既有的讀取函式：
//   · 案件：自己組織主辦、承辦人是自己的草稿。承辦人欄是 org.cases.assignee_member_id
//   · 申請：業者那一方看收到的申請與代辦中等屋主確認的申請；屋主那一方看自己送出的與等自己確認的
//   · 詢問：自己組織刊登收到、還沒處理的詢問
//   · 轉租通知出租人：自己組織主辦、承辦人是自己或還沒有承辦人的轉租案件，通知還沒完成（寄送失敗、期限前 7 日、已過期限）
//   · 起租前解除的通知沒有到承租人：自己組織主辦、承辦人是自己或還沒有承辦人的案件（#1561）
// 唯讀成員（viewer）沒有待辦。這個檔案沒有任何寫入。
// 其他送簽後、進行中與已結案的待辦還沒接：示範資料第二批沒有寫進資料庫（見 real-todo.ts 檔頭）。轉租通知出租人是例外，已接上。

type OrgRc = Extract<RequestContext, { kind: 'org' }>;

export type MyTodoLoad = { kind: 'ok'; rows: MyTodoRow[] } | { kind: 'forbidden' };

interface DraftRow {
  id: string;
  case_kind: CaseKind;
  title: string;
  org_name: string;
  counterparty: string | null;
  created_on: string;
  term_start: string | null;
  term_end: string | null;
  delivered_on: string | null;
}

/**
 * 自己組織主辦、承辦人是自己、還在草稿的案件。
 * 承辦人欄存的是成員編號（org_memberships.id），所以用 party 換成員編號比對，寫法與 insertCase 相同。
 * 對方當事人依案件種類取一個席位：租賃與轉租的承租人、包租的出租人、委託管理與委託租賃的委託人。
 */
async function draftCaseFacts(tx: OrgTx, partyId: string): Promise<RealTodoFact[]> {
  const { rows } = await tx.query<DraftRow>(
    `SELECT k.id, k.case_kind, k.title, o.name AS org_name,
            to_char(k.created_at AT TIME ZONE 'Asia/Taipei', 'YYYY-MM-DD') AS created_on,
            to_char(k.term_start, 'YYYY-MM-DD') AS term_start, to_char(k.term_end, 'YYYY-MM-DD') AS term_end,
            to_char(c.review_delivered_on, 'YYYY-MM-DD') AS delivered_on,
            (SELECT string_agg(p.display_name, '、' ORDER BY m.id)
               FROM org.case_members m JOIN control.parties p ON p.id = m.party_id
              WHERE m.case_id = k.id AND upper_inf(m.valid_period)
                AND m.relation = ANY (CASE k.case_kind
                      WHEN 'lease' THEN ARRAY['lessee', 'co_lessee'] WHEN 'sublease' THEN ARRAY['lessee', 'co_lessee']
                      WHEN 'master_lease' THEN ARRAY['lessor'] ELSE ARRAY['mandator'] END)) AS counterparty
       FROM org.cases k
       JOIN control.orgs o ON o.id = k.org_id
       LEFT JOIN org.contracts c ON c.id = org.case_contract_id(k.org_id, k.id)
      WHERE k.org_id = current_setting('app.org_id', true)
        AND k.state = 'draft'
        AND k.assignee_member_id = (SELECT om.id FROM control.org_memberships om JOIN control.users u ON u.id = om.user_id
                                     WHERE om.org_id = k.org_id AND u.party_id = $1 LIMIT 1)
      ORDER BY k.id`,
    [partyId],
  );
  return rows.map((r) => ({
    type: 'case_draft' as const,
    id: r.id,
    caseKind: r.case_kind,
    hostOrgName: r.org_name,
    place: r.title,
    counterparty: r.counterparty,
    createdOn: r.created_on,
    termStart: r.term_start,
    termEnd: r.term_end,
    deliveredOn: r.delivered_on,
  }));
}

/**
 * 轉租簽完後通知出租人還沒完成的案件（#1086）。自己組織主辦、承辦人是自己或還沒有承辦人、合約已簽完且案件還在進行中。
 * 已寄出或已有系統外書面紀錄的案件在 SQL 先排除（已通知，不會有待辦），其餘才逐案讀狀態。
 * 期限與待辦條件由 getSubleaseOwnerNoticeStatus 與 subleaseNoticeTodoReason 決定，這裡不重算。
 * 每個案件先用 sublease_owner_notice.read 檢查權限，沒有權限的略過。
 */
export async function subleaseNoticeFacts(tx: OrgTx, partyId: string, now: Date): Promise<RealTodoFact[]> {
  const { rows } = await tx.query<{ id: string; title: string }>(
    `SELECT k.id, k.title
       FROM org.cases k
       JOIN org.contracts c ON c.id = org.case_contract_id(k.org_id, k.id) AND c.org_id = k.org_id AND c.case_id = k.id
                           AND c.contract_type = 'sublease' AND c.status = 'completed'
      WHERE k.org_id = current_setting('app.org_id', true)
        AND k.case_kind = 'sublease'
        AND k.state IN ('active', 'move_out', 'settling')
        AND NOT EXISTS (SELECT 1 FROM org.sublease_owner_notices n
                         WHERE n.org_id = k.org_id AND n.case_id = k.id AND n.origin = 'external_record')
        AND NOT EXISTS (SELECT 1 FROM org.sublease_owner_notices n
                          JOIN org.notification_emails e ON e.org_id = n.org_id AND e.id = n.notification_email_id
                         WHERE n.org_id = k.org_id AND n.case_id = k.id AND e.sent_at IS NOT NULL)
        AND (k.assignee_member_id IS NULL
             OR k.assignee_member_id = (SELECT om.id FROM control.org_memberships om JOIN control.users u ON u.id = om.user_id
                                         WHERE om.org_id = k.org_id AND u.party_id = $1 LIMIT 1))
      ORDER BY k.id`,
    [partyId],
  );
  const today = taipeiDateOf(now);
  const facts: RealTodoFact[] = [];
  for (const k of rows) {
    if (!(await checkAccess(tx, 'sublease_owner_notice.read', { type: 'case', id: k.id })).allowed) continue;
    const status = await getSubleaseOwnerNoticeStatus(tx, k.id, now);
    const reason = subleaseNoticeTodoReason(status, today);
    if (reason === null || status.completedOn === null || status.dueOn === null) continue;
    facts.push({ type: 'sublease_notice', id: k.id, reason, place: k.title, completedOn: status.completedOn, dueOn: status.dueOn, failureReason: status.notices[0]?.failureReason ?? null });
  }
  return facts;
}

/** 起租前解除的通知沒有到承租人的案件（#1561）。沒有權限的略過。 */
async function cancellationNoticeFacts(tx: OrgTx, partyId: string): Promise<RealTodoFact[]> {
  const facts: RealTodoFact[] = [];
  for (const { caseId, place, event, expiresOn, people } of await undeliveredCases(tx, partyId)) {
    if (!(await checkAccess(tx, 'before_start_cancellation.read', { type: 'case', id: caseId })).allowed) continue;
    facts.push({ type: 'cancellation_notice', id: caseId, event, place, expiresOn, people: people.map((p) => ({ name: p.name, reasonText: p.reasonText })) });
  }
  return facts;
}

const unitsText = (count: number | null) => (count === null || count === 0 ? '物件尚未登錄' : `${count} 個租賃單位`);
const dayOf = (iso: string) => taipeiDateOf(new Date(iso));

async function requestFacts(tx: OrgTx, rc: OrgRc, now: Date): Promise<RealTodoFact[]> {
  const facts: RealTodoFact[] = [];
  if (rc.hasPracticeEntity && (await checkAccess(tx, 'request.read', { type: 'org' })).allowed) {
    for (const r of await listPracticeRequests(tx, now)) {
      if (r.status === 'pending_practice' && r.submitted_at) {
        facts.push({ type: 'request_inbox', id: r.id, kindLabel: r.kind_label, place: unitsText(r.unit_count), submittedOn: dayOf(r.submitted_at) });
      }
    }
    if ((await checkAccess(tx, 'proxy_request.read', { type: 'org' })).allowed) {
      for (const p of await listProxyRequests(tx, now)) {
        if (p.status === 'pending_owner' && !p.link_revoked && new Date(p.link_expires_at) > now) {
          facts.push({ type: 'request_waiting_owner', id: p.id, kindLabel: p.kind_label, ownerName: p.owner_name, createdOn: dayOf(p.created_at) });
        }
      }
    }
  }
  // 自己當屋主的那一方。有執業主體的組織也可能持有資產，所以兩邊都讀，由資料的關係決定有沒有列
  if ((await checkAccess(tx, 'request.read', { type: 'org' })).allowed) {
    for (const r of await listOwnerRequests(tx, now)) {
      if (r.status === 'pending_practice' && r.submitted_at) {
        facts.push({ type: 'request_pending', id: r.id, kindLabel: r.kind_label, practiceName: r.practice.name, place: unitsText(r.unit_ids.length), submittedOn: dayOf(r.submitted_at) });
      } else if (r.status === 'pending_owner' && r.draft) {
        facts.push({ type: 'request_owner_confirm', id: r.id, kindLabel: r.kind_label, practiceName: r.practice.name, createdOn: dayOf(r.created_at) });
      }
    }
  }
  return facts;
}

async function inquiryFacts(tx: OrgTx): Promise<RealTodoFact[]> {
  if (!(await checkAccess(tx, 'property.read', { type: 'org' })).allowed) return [];
  return (await listInquiries(tx))
    .filter((i) => i.status === 'new')
    .map((i) => ({ type: 'inquiry' as const, id: i.id, listingTitle: i.listing_title, name: i.name, message: i.message, receivedOn: dayOf(i.created_at) }));
}

/** 一個登入者的待辦事實。tx 必須已用 bindAccessContext 綁好這個登入者。 */
export async function loadMyTodoFacts(tx: OrgTx, rc: OrgRc, now: Date): Promise<RealTodoFact[]> {
  if (rc.role === 'viewer') return [];
  const canListCases = (await checkAccess(tx, 'case.list', { type: 'org' })).allowed;
  const cases = canListCases ? await draftCaseFacts(tx, rc.partyId) : [];
  const notices = canListCases ? await subleaseNoticeFacts(tx, rc.partyId, now) : [];
  const cancellations = canListCases ? await cancellationNoticeFacts(tx, rc.partyId) : [];
  return [...cases, ...notices, ...cancellations, ...(await requestFacts(tx, rc, now)), ...(await inquiryFacts(tx))];
}

/**
 * 載入我的待辦。沒登入時丟 Unauthenticated，由頁面導向登入。不是組織身分（承租人、營運者）回 forbidden。各來源沒有權限時略過，不報錯。
 * 只給 server component 用。
 */
export async function loadMyTodo(now: Date = new Date()): Promise<MyTodoLoad> {
  const rc = await requestContext();
  if (rc.kind !== 'org') return { kind: 'forbidden' };
  const facts = await withTx(toDbContext(rc), async (tx) => {
    bindAccessContext(tx, rc);
    return loadMyTodoFacts(tx, rc, now);
  });
  return { kind: 'ok', rows: buildRealTodoRows(facts, taipeiDateOf(now)) };
}

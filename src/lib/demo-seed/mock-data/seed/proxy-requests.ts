import { claimedNameOf } from '../parties';
import type { Account } from '../../../auth/account-service';
import { currentNotice, NOTICE_CATALOG } from '../../../consent';
import { getFileStore } from '../../../file-store';
import { parseMandatorContact } from '../../../mandator-contact-rules';
import { parseDraft } from '../../../mandate-requests/draft';
import { getOwnerRequest } from '../../../mandate-requests/owner-repository';
import { attachTranscriptFlow } from '../../../mandate-requests/practice-files';
import { withTx } from '../../../pg/database';
import { setSeedClock } from '../../../pg/seed-clock';
import { unattendedOrg } from '../../../pg/with-tx';
import { confirmProxyRequest } from '../../../proxy-requests/confirm';
import { createProxyRequest, listProxyRequests, reissueProxyLink } from '../../../proxy-requests/repository';
import { resubmitProxyRequest } from '../../../proxy-requests/resubmit';
import { PROXY_NOTICE_VERSION, PROXY_STATEMENT_VERSION } from '../../../proxy-requests/texts';
import type { MandateRequestDraft } from '../../../types';
import type { PropertyRec } from '../properties';
import type { RequestRec } from '../requests';
import { DEMO_ADDRESS, DEMO_PHONE } from './contract-fields';
import { adminContextOf, blocked, orgContextOf, record, type OrgHandle, type SeedCtx } from './ctx';
import { at } from './move-out';
import { anchorKeyFor, anchorKeyOf, approveOwnership, nameOf, nodeStatusOf, TRANSCRIPT } from './properties';
import { acceptAs } from './requests';
import { allowed, asOrg, asOrgNow, operatorRunsAt, StepBlocked } from './support';

// 代辦申請（RQ-03、RQ-07，#1207）。先後照正式流程（ADR-0033、migration 0090_proxy_requests）：
// 1. 業者建立申請（代填物件資料與屋主姓名），代傳謄本。
// 2. 屋主打開確認連結，讀過告知後自己確認，並填戶籍地址、通訊地址與聯絡電話。代辦帳號、它的組織與物件在這一步建立。
// 3. 平台營運者核對謄本，物件成立。
// 4. 平台替屋主送出申請（與網站判定之後的補送同一個函式），業者接受。案件 M-01 由 cases.ts 從已接受的申請建立。
// RQ-07 停在第 1 步。每一步的權限檢查與 route 相同。
// 確認連結的碼只在記憶體用一次：不進步驟紀錄、不進錯誤訊息。
// 能重複執行：用建立時間認出已建的申請，從停下的那一步接著做。
// 例外：確認的交易提交之後、謄本轉給屋主組織之前中斷時，正式流程沒有重轉的函式，這一筆記成做不到。

const ORG = { type: 'org' } as const;

/** RQ-07 的標的還沒有成立物件，規格沒有給地址。這是代填資料用的示範值，建號避開規格物件用的 99001 到 99020。 */
const UNREGISTERED = { city: '新北市', district: '中和區', address: '景平路（示範）210 號 3 樓', areaPing: 26, buildingNo: '99107' } as const;

/** 每一步的時間。規格只給送出日與決定日，同一天的先後由這裡定。秒數是申請代號，同一天的兩筆申請因此分得開。 */
export function proxyTimesOf(rq: RequestRec) {
  const created = at(rq.submittedOn, 9);
  created.setSeconds(Number(rq.code.slice(3)));
  return {
    created,
    attached: at(rq.submittedOn, 9, 10),
    confirmed: at(rq.submittedOn, 10),
    reviewed: at(rq.submittedOn, 11),
    submitted: at(rq.submittedOn, 11, 5),
    accepted: at(rq.decidedOn ?? rq.submittedOn, 12),
  };
}

/** 代辦申請，依送出日由舊到新。 */
export function proxyRequests(ctx: SeedCtx): RequestRec[] {
  return (ctx.data.requests as readonly RequestRec[]).filter((r) => r.proxyFor).sort((a, b) => a.submittedOn.localeCompare(b.submittedOn));
}

const propertyOf = (ctx: SeedCtx, rq: RequestRec): PropertyRec | undefined => (ctx.data.properties as readonly PropertyRec[]).find((p) => p.code === rq.properties[0]);

const ownerNameOf = (ctx: SeedCtx, rq: RequestRec): string => ctx.data.parties.find((p) => p.code === rq.proxyFor)!.name;

/** 業者代填的物件資料，格式檢查與 route 相同。 */
export function proxyDraftOf(ctx: SeedCtx, rq: RequestRec): MandateRequestDraft {
  const property = propertyOf(ctx, rq);
  const name = property ? nameOf(property) : `${UNREGISTERED.city}${UNREGISTERED.district}${UNREGISTERED.address}`;
  const parsed = parseDraft({
    name,
    address: name,
    type: '整層住家',
    size: property ? property.areaPing : UNREGISTERED.areaPing,
    default_rent: property ? property.units[0].defaultRent : null,
    note: rq.note,
    anchor: { key: property ? anchorKeyOf(property) : anchorKeyFor(rq.code, UNREGISTERED.city, UNREGISTERED.district, UNREGISTERED.buildingNo) },
  });
  if (!parsed.ok || !parsed.draft) throw new Error(`${rq.code} 代填資料不合格：${parsed.ok ? '沒有內容' : parsed.error}`);
  return parsed.draft;
}

/**
 * 業者看到的這一筆申請。用建立時間認，建立時間依脈絡的位移平移：位移相同時哪一天執行都認得出來。
 * 整份重跑種子時位移跟著執行日變，換一天就當成還沒建；補示範資料固定用示範站建置日的位移（RQ-07 用第一次補的那天），所以換一天也接得下去（#1214）。
 * 狀態以 when 的時間判斷：同一個執行日裡隔多久重跑，結果都相同。
 */
async function findProxy(ctx: SeedCtx, rq: RequestRec, when: Date) {
  const created = proxyTimesOf(rq).created.toISOString();
  return withTx(orgContextOf(ctx, rq.to), async (tx) => (await listProxyRequests(tx, when)).find((r) => r.created_at === created) ?? null);
}

/** 屋主的確認建立的代辦帳號與組織。同名的代辦帳號可能不只一個，所以用申請認。 */
async function proxyOwnerOf(ctx: SeedCtx, rq: RequestRec, requestId: string, when: Date): Promise<OrgHandle | null> {
  const orgName = `${ownerNameOf(ctx, rq)}（代辦帳號）`;
  const found = await withTx({ kind: 'control' }, async (tx) =>
    (await tx.query<Account & { orgId: string }>(
      `SELECT o.id AS "orgId", u.id AS "userId", p.id AS "partyId", p.display_name AS "displayName"
         FROM control.orgs o JOIN control.org_memberships m ON m.org_id = o.id JOIN control.users u ON u.id = m.user_id JOIN control.parties p ON p.id = u.party_id
        WHERE o.name = $1 AND m.role = 'admin' ORDER BY o.created_at`,
      [orgName],
    )).rows,
  );
  for (const { orgId, ...admin } of found) {
    // 上面的查詢只取角色是 admin 的成員
    if (await withTx(adminContextOf({ orgId, admin }), (tx) => getOwnerRequest(tx, requestId, when))) return { orgId, admin };
  }
  return null;
}

/** 業者代傳謄本：權限先過，再寫檔登記。 */
async function attachTranscript(ctx: SeedCtx, rq: RequestRec, requestId: string): Promise<void> {
  const when = proxyTimesOf(rq).attached;
  await asOrgNow(ctx, rq.to, allowed('request.attach_file', ORG), async () => undefined);
  const { orgId, partyId, role } = orgContextOf(ctx, rq.to);
  const result = await attachTranscriptFlow({ orgId, partyId, role }, requestId, { claimedOwner: claimedNameOf(ctx.data.parties.find((p) => p.code === rq.proxyFor)!), acquiredAt: rq.submittedOn }, TRANSCRIPT, { store: storeOf(ctx), now: when });
  if (result.status !== 'attached') throw new StepBlocked(`代傳謄本被擋下（${result.status}）`);
}

const storeOf = (ctx: SeedCtx) => ctx.deps.store ?? getFileStore('general');
const codeOf = (linkPath: string) => linkPath.split('/').pop()!;

/** 屋主用確認連結確認：讀過的三份告知與確認文字都是現行版本，聯絡資料由屋主填。 */
async function confirmAsOwner(ctx: SeedCtx, rq: RequestRec, code: string): Promise<void> {
  const contact = parseMandatorContact({ registeredAddress: DEMO_ADDRESS, mailingAddress: DEMO_ADDRESS, phone: DEMO_PHONE });
  if (!contact.ok) throw new Error(`${rq.code} 屋主的聯絡資料不合格：${contact.message}`);
  const result = await confirmProxyRequest(
    code,
    {
      noticeVersion: PROXY_NOTICE_VERSION,
      statementVersion: PROXY_STATEMENT_VERSION,
      transcriptNoticeVersion: currentNotice(NOTICE_CATALOG, 'transcript_id_pii').version,
      principalNoticeVersion: currentNotice(NOTICE_CATALOG, 'request_principal_sharing').version,
      mandatorContact: contact.value,
      userAgent: null,
    },
    { store: storeOf(ctx), now: proxyTimesOf(rq).confirmed },
  );
  if (result.status !== 'confirmed') throw new StepBlocked(`屋主確認被擋下（${result.status}）`);
}

/** 平台營運者核對通過，再由平台替屋主送出。 */
async function reviewAndSubmit(ctx: SeedCtx, rq: RequestRec, requestId: string, owner: OrgHandle, property: PropertyRec, propertyId: string): Promise<void> {
  const { reviewed, submitted } = proxyTimesOf(rq);
  const { nodeStatus } = await nodeStatusOf(ctx, property, propertyId);
  if (nodeStatus === 'pending_verification') await approveOwnership(ctx, property, propertyId, operatorRunsAt(ctx.operator!.account.userId, reviewed), reviewed);
  else if (nodeStatus !== 'verified') throw new StepBlocked(`物件的核對狀態是「${nodeStatus}」，不能送出`);
  const result = await withTx(unattendedOrg(owner.orgId), async (tx) => {
    await setSeedClock(tx, submitted);
    return resubmitProxyRequest(tx, requestId, submitted, storeOf(ctx));
  });
  if (result.kind !== 'submitted') throw new StepBlocked(`平台送出被擋下（${result.kind}）`);
  await result.afterCommit();
}

/** 把代辦帳號、組織、物件與租賃單位記進脈絡，之後的案件與檢查才找得到。 */
async function registerOwner(ctx: SeedCtx, rq: RequestRec, owner: OrgHandle, property: PropertyRec): Promise<string> {
  ctx.orgs.set(property.org, owner);
  const email = ctx.data.accounts.find((a) => a.memberships.some((m) => m.org === property.org))!.email;
  ctx.accounts.set(email, owner.admin);
  const [row] = await withTx(adminContextOf(owner), async (tx) =>
    (await tx.query<{ id: string; unit_id: string }>(`SELECT id, rental_unit_id AS unit_id FROM org.properties WHERE org_id = current_setting('app.org_id', true) AND name = $1 ORDER BY created_at LIMIT 1`, [nameOf(property)])).rows,
  );
  if (!row) throw new Error(`${rq.code} 確認之後找不到物件`);
  ctx.properties.set(property.code, { propertyId: row.id, units: new Map([[property.units[0].code, { unitId: row.unit_id, propertyId: row.id }]]) });
  return row.id;
}

async function advance(ctx: SeedCtx, rq: RequestRec): Promise<boolean> {
  const times = proxyTimesOf(rq);
  let code: string | null = null;
  let view = await findProxy(ctx, rq, times.accepted);
  let changed = false;
  if (!view) {
    const created = await asOrg(ctx, rq.to, times.created, 'proxy_request.create', allowed('proxy_request.create', ORG), (tx) =>
      createProxyRequest(tx, { kind: rq.kind, draft: proxyDraftOf(ctx, rq), ownerName: ownerNameOf(ctx, rq), now: times.created }),
    );
    if (!created) throw new StepBlocked('建立申請被擋下（業別未通過核對）');
    code = codeOf(created.link_path);
    view = created;
    changed = true;
  }
  const requestId = view.id;
  ctx.requests.set(rq.code, requestId);
  if (view.stage === 'awaiting_owner' && !view.has_transcript) {
    await attachTranscript(ctx, rq, requestId);
    changed = true;
  }
  const property = propertyOf(ctx, rq);
  if (rq.status === 'awaiting_owner_confirm' || !property) return changed;

  if (view.stage === 'awaiting_owner') {
    if (code === null) {
      // 上一次執行中斷，碼沒有留下來：業者重發連結，舊碼失效
      const issued = await asOrg(ctx, rq.to, times.attached, 'proxy_request.link', allowed('proxy_request.link', ORG), (tx) => reissueProxyLink(tx, requestId, times.attached));
      if (issued.outcome !== 'reissued') throw new StepBlocked(`重發確認連結被擋下（${issued.outcome}）`);
      code = codeOf(issued.link_path);
    }
    await confirmAsOwner(ctx, rq, code);
    changed = true;
  }
  const owner = await proxyOwnerOf(ctx, rq, requestId, times.accepted);
  if (!owner) throw new Error(`${rq.code} 找不到代辦帳號的組織`);
  const propertyId = await registerOwner(ctx, rq, owner, property);
  if (view.stage !== 'submitted') {
    await reviewAndSubmit(ctx, rq, requestId, owner, property, propertyId);
    changed = true;
  }
  if ((await findProxy(ctx, rq, times.accepted))?.status === 'pending_practice') {
    await asOrg(ctx, rq.to, times.accepted, 'request.accept', allowed('request.accept', ORG), (tx) => acceptAs(ctx, tx, rq, requestId, times.accepted));
    changed = true;
  }
  return changed;
}

/** 一筆代辦申請做到規格的狀態。已經做到就沿用。 */
export async function seedProxyRequest(ctx: SeedCtx, rq: RequestRec): Promise<void> {
  const label = `代辦申請：${rq.code}`;
  try {
    record(ctx, label, await advance(ctx, rq));
  } catch (error) {
    if (!(error instanceof StepBlocked)) throw error;
    blocked(ctx, label, `${error.message}。`);
  }
}

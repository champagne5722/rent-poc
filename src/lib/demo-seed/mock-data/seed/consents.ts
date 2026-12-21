import { sha256Hex, buildObjectKey, getFileStore } from '../../../file-store';
import { listConsents, listRequestConsents, newConsentId, recordNoticeConsent, registerRequestConsent, noticeState } from '../../../co-owner-consent/repository';
import { CONSENT_EXTENSIONS, CONSENT_FILE_AREA } from '../../../co-owner-consent/rules';
import { uploadConsentFlow } from '../../../co-owner-consent/flows';
import { decideCoOwnerConsentFlow } from '../../../ownership/co-owner-desk';
import { getPropertyRoster } from '../../../ownership/roster-repository';
import { currentNotice, NOTICE_CATALOG } from '../../../consent';
import { withTx } from '../../../pg/database';
import { setSeedClock } from '../../../pg/seed-clock';
import { listQueue } from '../../../practice-entities/desk';
import { deskTicket } from '../../../practice-entities/ticket';
import type { CaseRec, LeaseCase } from '../cases';
import { createAtOf } from './case-flow';
import { allowed, asOrg, operatorRunsAt, StepBlocked } from './support';
import { accountOf, blocked, orgOf, record, type SeedCtx } from './ctx';
import { unitHandle } from './properties';

// 共有人同意書（build-order：case_consents）。共有的租賃單位，業者主辦的委託管理與委託租賃要先有共有人的同意，合約才送得出去。
// 做法與屋主在畫面上走的相同：屋主組織同意個資告知，上傳同意書（涵蓋簽約人以外的所有列），平台營運者核對通過。
// 同意書是示範用的空白 PDF，檔案內容不含任何個資。每個租賃單位一份；已有通過的同意書就不再建。

const CONSENT_PDF = () => new TextEncoder().encode('%PDF-1.7\n示範資料，不是真實的同意書。');

export async function ensureCoOwnerConsents(ctx: SeedCtx, rec: CaseRec, at: Date): Promise<void> {
  if (!rec.fromRequest) return;
  const requestId = ctx.requests.get(rec.fromRequest);
  if (!requestId) return;
  const property = ctx.data.properties.find((p) => p.units.some((u) => rec.units.includes(u.code)));
  if (!property?.holding || property.holding.holders.length < 2) return;
  const owner = orgOf(ctx, property.org);
  const ownerCtx = { kind: 'org' as const, orgId: owner.orgId, partyId: owner.admin.partyId };
  const store = ctx.deps.store ?? getFileStore('general');
  const operator = ctx.operator!;
  const runs = operatorRunsAt(operator.account.userId, at);
  for (const code of rec.units) {
    if (!property.units.some((u) => u.code === code)) continue;
    const unit = unitHandle(ctx, code);
    // 已有通過的同意書就不再建
    const have = await withTx(ownerCtx, async (tx) => (await listRequestConsents(tx, requestId, unit.unitId)).filter((c) => c.status === 'verified' || c.status === 'pending_review').length);
    if (have > 0) continue;
    const roster = await withTx(ownerCtx, async (tx) => {
      const { rows } = await tx.query<{ id: string }>('SELECT id FROM org.properties WHERE rental_unit_id = $1 AND org_id = current_setting(\'app.org_id\', true) AND archived_at IS NULL LIMIT 1', [unit.unitId]);
      return rows[0] ? getPropertyRoster(tx, rows[0].id) : null;
    });
    if (!roster) continue;
    const covered = roster.rows.filter((r) => !r.is_mine).map((r) => ({ rowNo: r.row_no, holderMasked: r.holder_masked }));
    if (covered.length === 0) continue;
    const id = newConsentId();
    const objectKey = buildObjectKey(owner.orgId, CONSENT_FILE_AREA, `${id}.${CONSENT_EXTENSIONS['application/pdf']}`);
    const bytes = CONSENT_PDF();
    await store.write(objectKey, bytes, { contentType: 'application/pdf' });
    const registered = await withTx(ownerCtx, async (tx) => {
      await setSeedClock(tx, at);
      if (!(await noticeState(tx, owner.admin.partyId)).agreed) await recordNoticeConsent(tx, owner.admin.partyId, 'agree', currentNotice(NOTICE_CATALOG, 'co_owner_consent_pii').version);
      return registerRequestConsent(tx, requestId, unit.unitId, 'consent_letter', covered, { id, objectKey, sha256: sha256Hex(bytes), byteSize: bytes.length, contentType: 'application/pdf', fileName: '示範同意書.pdf' });
    });
    if (registered.outcome !== 'registered') throw new Error(`${rec.code} 同意書登記失敗：${registered.outcome} ${registered.detail ?? ''}`);
    const item = (await runs.platform(deskTicket('queue'), (tx) => listQueue(tx, 'open', ctx.now))).find((i) => i.subjectId === id);
    if (!item) throw new Error(`${rec.code} 找不到待核對的同意書`);
    const decided = await decideCoOwnerConsentFlow(runs, item.id, {
      verdict: 'verify',
      is_template: true,
      sign_lease: true,
      sign_pii: true,
      no_id_number: true,
      grants_lease: true,
      template_version: 'v2',
      period_start: at.toISOString().slice(0, 10),
    });
    if (decided.status !== 'verified') throw new Error(`${rec.code} 同意書核對失敗：${JSON.stringify(decided)}`);
  }
  void accountOf;
}

/** 屋主自己主辦的租約，紙本同意書還在等平台核對的（L-02）。 */
export function pendingPaperConsentRecs(ctx: SeedCtx): LeaseCase[] {
  return (ctx.data.cases as readonly CaseRec[]).filter((c): c is LeaseCase => c.kind === 'lease' && c.state === 'draft' && Boolean(c.consents?.some((x) => x.method === 'paper' && x.status === 'pending_review')));
}

/** 上傳的時間：建案後一小時。規格沒有給日期。 */
export function paperConsentAtOf(ctx: SeedCtx, rec: LeaseCase): Date {
  return new Date(createAtOf(ctx, rec).getTime() + 3_600_000);
}

/** 租約的紙本同意書：屋主同意個資告知，上傳涵蓋紙本共有人那幾列的同意書，平台營運者不判定。合約已有同意書就不再建。 */
export async function uploadPaperConsent(ctx: SeedCtx, rec: LeaseCase): Promise<void> {
  const label = `共有人同意書：${rec.code}（待核對）`;
  const caseId = ctx.cases.get(rec.code);
  const property = ctx.data.properties.find((p) => p.units.some((u) => rec.units.includes(u.code)))!;
  const owner = orgOf(ctx, rec.host);
  const actor = { orgId: owner.orgId, partyId: owner.admin.partyId };
  const signers: readonly string[] = rec.consents!.filter((c) => c.method === 'paper' && c.status === 'pending_review').map((c) => ctx.data.parties.find((p) => p.code === c.party)!.name);
  const current = await withTx({ kind: 'org', ...actor }, async (tx) => {
    const { rows } = await tx.query<{ id: string }>(`SELECT id FROM org.contracts WHERE case_id = $1 AND org_id = current_setting('app.org_id', true) ORDER BY created_at DESC, id DESC LIMIT 1`, [caseId ?? null]);
    if (!rows[0]) return null;
    const roster = await getPropertyRoster(tx, ctx.properties.get(property.code)!.propertyId);
    return { contractId: rows[0].id, consents: await listConsents(tx, rows[0].id), covered: roster?.rows.filter((r) => signers.includes(r.holder_masked)) ?? [] };
  });
  if (!current) {
    blocked(ctx, label, `案件 ${rec.code} 沒有合約草稿。`);
    return;
  }
  if (current.consents.length > 0) {
    record(ctx, label, false);
    return;
  }
  const { contractId } = current;
  const contract = { type: 'contract', id: contractId } as const;
  const when = paperConsentAtOf(ctx, rec);
  try {
    await asOrg(ctx, rec.host, when, 'co_owner_consent.consent_notice', allowed('co_owner_consent.consent_notice', contract), async (tx) => {
      if (!(await noticeState(tx, actor.partyId)).agreed) await recordNoticeConsent(tx, actor.partyId, 'agree', currentNotice(NOTICE_CATALOG, 'co_owner_consent_pii').version);
    });
    await asOrg(ctx, rec.host, when, 'co_owner_consent.upload', allowed('co_owner_consent.upload', contract), async () => undefined);
    const uploaded = await uploadConsentFlow(
      actor,
      contractId,
      {
        kind: 'consent_letter',
        coveredRows: JSON.stringify(current.covered.map((r) => ({ row_no: r.row_no, holder_masked: r.holder_masked }))),
        upload: { fileName: '示範同意書.pdf', contentType: 'application/pdf', bytes: CONSENT_PDF() },
      },
      { store: ctx.deps.store ?? getFileStore('general') },
    );
    if (uploaded.status !== 'registered') throw new StepBlocked(`上傳同意書被擋下（${uploaded.status}）`);
    record(ctx, label, true);
  } catch (error) {
    if (!(error instanceof StepBlocked)) throw error;
    blocked(ctx, label, `${error.message}。`);
  }
}

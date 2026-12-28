import { afterAll, beforeAll, beforeEach, describe, expect, it } from 'vitest';
import { PLATFORM_ORG_ID } from '../auth/config';
import { currentNoticeVersion } from '../consent';
import { withTx } from '../pg/database';
import type { OrgTx } from '../pg/with-tx';
import { endEmploymentFlow, recordConsentFlow, recordCredentialCheckFlow, registerCertificateFlow } from '../practitioners';
import { getPractitionerMe } from '../practitioners/me';
import type { RequestContext } from '../request-context';
import { getMyRegistration, recordCheckFlow, resolveClaimFlow, submitLicenseFlow } from './index';
import { pdf, setupPracticeKit, type Account, type PracticeKit } from './test-kit';

// 業者註冊之後看得到、做得到的事，不得因為「統編有沒有被別的組織登錄」而不同（ADR-0012 決議 8、ADR-0017 決議 11、ADR-0022 決議 4）。
// 統編已被登錄時，註冊改送認領，組織還沒有執業主體。這裡用兩個剛註冊的業者走同樣的步驟，每一步都逐項比對：
// fresh 的統編沒人登錄，claimant 的統編已被 first 登錄。

let t: PracticeKit;
beforeAll(async () => {
  t = await setupPracticeKit();
});
afterAll(() => t.close());
beforeEach(() => t.reset());

const TAKEN = '11111111';
const FREE = '22222222';
type Kind = 'management' | 'master_lease' | 'brokerage';

async function newcomers(kinds: Kind[] = ['management', 'master_lease'], entityType: 'company' | 'firm' = 'company', firstKinds: Kind[] = kinds) {
  const first = await t.practiceAccount('first@example.com', { name: '先登錄的公司', taxId: TAKEN, entityType, kinds: firstKinds });
  const fresh = await t.practiceAccount('fresh@example.com', { name: '新業者', taxId: FREE, entityType, kinds });
  const claimant = await t.practiceAccount('claimant@example.com', { name: '新業者', taxId: TAKEN, entityType, kinds });
  // 前提：claimant 真的走了認領
  expect(await t.registry('SELECT 1 FROM registry.practice_entities WHERE org_id = $1', [claimant.orgId])).toHaveLength(0);
  return { first, fresh, claimant };
}

const inOrg = <R>(a: Account, fn: (tx: OrgTx) => Promise<R>) => withTx({ kind: 'org', orgId: a.orgId, partyId: a.partyId }, (tx) => fn(tx));
const registration = (a: Account) => inOrg(a, getMyRegistration);
const me = (a: Account) => inOrg(a, (tx) => getPractitionerMe(tx, { kind: 'org', ...a } as unknown as Extract<RequestContext, { kind: 'org' }>));
const submit = (a: Account, kind: Kind, over: Record<string, unknown> = {}) =>
  submitLicenseFlow(a, { kind, permitNo: `測試字第 1 號`, files: [pdf()], ...over }, t.deps);
const agree = (a: Account) => recordConsentFlow(a, { decision: 'agree', version: currentNoticeVersion('certificate_pii') });
const certificate = (a: Account, serial: string, over: Record<string, unknown> = {}) =>
  registerCertificateFlow(
    a,
    { certificateKind: 'rental_housing_manager', certYear: '112', certWord: '內授營', certSerial: serial, issuedOn: '2024-03-01', validUntil: '2028-03-01', files: [pdf('證書.pdf')], ...over },
    t.deps,
  );

/** 兩個業者自己填的統編、顯示名稱與證號、系統給的 ID、到分鐘以下的時間本來就不同，其餘逐項比對。 */
function comparable(value: unknown): unknown {
  return JSON.parse(
    JSON.stringify(value, (key, v) => {
      if (/^(id|.*Id|taxId)$/.test(key)) return v === null ? null : 'ID';
      if (/submittedAt|resolvedAt/.test(key)) return v === null ? null : 'T';
      if (key === 'serial' || key === 'displayName') return 'N';
      return v;
    }),
  );
}
const same = (claimant: unknown, fresh: unknown) => expect(comparable(claimant)).toEqual(comparable(fresh));

const claimItem = async (claimant: Account) =>
  (await t.registry<{ id: string }>(`SELECT id FROM registry.review_items WHERE type = 'entity_claim' AND status = 'open' AND payload ->> 'claimant_org_id' = $1`, [claimant.orgId]))[0].id;
const licenseItem = async (a: Account, kind: Kind) =>
  (
    await t.registry<{ id: string }>(
      `SELECT r.id FROM registry.review_items r JOIN registry.practice_licenses l ON l.id = r.subject_id JOIN registry.practice_entities e ON e.id = l.entity_id
        WHERE r.type = 'license' AND r.status = 'open' AND l.kind = $1 AND e.org_id = $2`,
      [kind, a.orgId],
    )
  )[0].id;
const mailsTo = (email: string) => t.mailer.sent.filter((m) => m.to === email && m.kind !== 'auth.otp').map((m) => ({ subject: m.subject, text: m.text, kind: m.kind }));

const REASON = '登記證影本不清楚，請重新上傳';
const INTERNAL = '內部判定：商工登記的負責人是另一家的代表人';
const mismatch = { channel: 'document_review', querySource: '證明文件', result: 'mismatch', note: REASON };
const match = { channel: 'gcis_manual', querySource: '商工登記公示資料查詢', result: 'match', note: '', businessItemCodes: ['H706011', 'H703100', 'H704031'], registrationStatus: '核准設立' };

describe('剛註冊的業者', () => {
  it.each(['company', 'firm'] as const)('問自己組織的每一支查詢，結果相同（%s）', async (entityType) => {
    const { fresh, claimant } = await newcomers(entityType === 'firm' ? ['brokerage'] : ['management', 'master_lease'], entityType);
    same(await registration(claimant), await registration(fresh));
    same(await me(claimant), await me(fresh));
    for (const sql of [
      'SELECT registry.org_form() AS r',
      'SELECT registry.manager_capability() AS r',
      'SELECT registry.manager_scope() AS r',
      'SELECT titleholder_id FROM registry.default_movable_holders()',
      `SELECT * FROM registry.convert_org_form('family', NULL)`,
    ]) {
      const ask = (a: Account) => inOrg(a, async (tx) => (await tx.query(sql)).rows);
      expect(await ask(claimant), sql).toEqual(await ask(fresh));
    }
  });

  it('一註冊就能登錄證書與任職，兩者看到的相同；審核台都收到待核對的任職', async () => {
    const { fresh, claimant } = await newcomers();
    for (const a of [fresh, claimant]) await agree(a);
    const a = await certificate(fresh, '111111');
    const b = await certificate(claimant, '222222');
    expect(a).toMatchObject({ status: 'registered', employment: { status: 'created' } });
    same(b, a);
    same(await me(claimant), await me(fresh));
    expect((await me(claimant)).orgEmployments).toHaveLength(1);
    // 補件（重送同一張證書）也相同
    same(await certificate(claimant, '222223'), await certificate(fresh, '111112'));
    same(await me(claimant), await me(fresh));
    expect(await t.registry(`SELECT 1 FROM registry.review_items WHERE type = 'employment' AND status = 'open'`)).toHaveLength(2);
  });

  it('待核對的任職不能結束，兩者的回應相同；第一家業者看不到任職的人', async () => {
    const { first, fresh, claimant } = await newcomers();
    const results = [];
    for (const [a, serial] of [[fresh, '111111'], [claimant, '222222']] as const) {
      await agree(a);
      await certificate(a, serial);
      const [employment] = (await me(a)).myEmployments;
      results.push(await endEmploymentFlow(a, employment.id, { endedOn: '2030-01-01' }, t.deps));
    }
    same(results[1], results[0]);
    expect((await me(first)).orgEmployments).toEqual([]);
  });

  it('證號在別家已有已驗證的任職時，兩者都被擋，訊息相同', async () => {
    const { fresh, claimant } = await newcomers();
    const other = await t.practiceAccount('other@example.com', { name: '別家', taxId: '33333333', kinds: ['management'] });
    await agree(other);
    await certificate(other, '777777');
    await t.registry(`UPDATE registry.practitioner_employments SET state = 'verified'`);
    for (const a of [fresh, claimant]) await agree(a);
    const a = await certificate(fresh, '777777');
    expect(a.status).toBe('blocked');
    same(await certificate(claimant, '777777'), a);
  });
});

describe('送件、補件與結案', () => {
  async function decided(kinds: Kind[]) {
    const accounts = await newcomers();
    const op = await t.operatorAccount();
    for (const a of [accounts.fresh, accounts.claimant]) for (const kind of kinds) expect((await submit(a, kind)).status).toBe('submitted');
    for (const kind of kinds) expect((await recordCheckFlow(op.run, await licenseItem(accounts.fresh, kind), mismatch, t.deps)).status).toBe('recorded');
    const resolved = await resolveClaimFlow(op.run, await claimItem(accounts.claimant), { decision: 'keep_registrant', note: INTERNAL, applicantNote: REASON }, t.deps);
    expect(resolved.status).toBe('resolved');
    return { ...accounts, op };
  }

  it('只送一個業別就結案：只有送件的業別要補件，沒送件的維持尚未送件，信件相同', async () => {
    const { fresh, claimant } = await decided(['management']);
    const mine = await registration(claimant);
    expect(mine?.licenses.map((l) => [l.kind, l.phase, l.lastNote])).toEqual([
      ['management', 'needs_resubmission', REASON],
      ['master_lease', 'not_submitted', null],
    ]);
    same(mine, await registration(fresh));
    expect(mailsTo('fresh@example.com')).toHaveLength(1);
    expect(mailsTo('claimant@example.com')).toEqual(mailsTo('fresh@example.com'));
  });

  it('兩個業別都送件再結案：頁面與信件相同，看不出是同一次結案', async () => {
    const { fresh, claimant } = await decided(['management', 'master_lease']);
    same(await registration(claimant), await registration(fresh));
    expect(mailsTo('fresh@example.com')).toHaveLength(2);
    expect(mailsTo('claimant@example.com')).toEqual(mailsTo('fresh@example.com'));
  });

  it('只補一個業別：另一個仍然待補件，原本的理由還在', async () => {
    const { fresh, claimant, op } = await decided(['management', 'master_lease']);
    for (const a of [fresh, claimant]) expect((await submit(a, 'management')).status).toBe('submitted');
    const mine = await registration(claimant);
    expect(mine?.licenses.map((l) => l.phase)).toEqual(['awaiting_review', 'needs_resubmission']);
    same(mine, await registration(fresh));
    // 第二次結案只影響這次補的業別，也只寄一封信
    const again = { ...mismatch, note: '第二次的理由' };
    await recordCheckFlow(op.run, await licenseItem(fresh, 'management'), again, t.deps);
    await resolveClaimFlow(op.run, await claimItem(claimant), { decision: 'keep_registrant', note: INTERNAL, applicantNote: again.note }, t.deps);
    same(await registration(claimant), await registration(fresh));
    expect((await registration(claimant))?.licenses.map((l) => l.lastNote)).toEqual(['第二次的理由', REASON]);
    expect(mailsTo('claimant@example.com')).toEqual(mailsTo('fresh@example.com'));
  });

  it('還沒送件就結案：頁面不變，不寄信', async () => {
    const { fresh, claimant } = await newcomers();
    const op = await t.operatorAccount();
    await resolveClaimFlow(op.run, await claimItem(claimant), { decision: 'keep_registrant', note: INTERNAL, applicantNote: REASON }, t.deps);
    same(await registration(claimant), await registration(fresh));
    expect(mailsTo('claimant@example.com')).toEqual([]);
  });

  it('內部理由不給申請人：頁面、信件與申請人自己的稽核都沒有；沒寫給申請人的說明就不能結案', async () => {
    const { claimant } = await decided(['management']);
    const events = await inOrg(claimant, async (tx) => (await tx.query('SELECT action, payload FROM audit.events')).rows);
    expect(JSON.stringify([await registration(claimant), mailsTo('claimant@example.com'), events])).not.toContain(INTERNAL);
    await submit(claimant, 'management');
    const op = await t.operatorAccount();
    const item = await claimItem(claimant);
    expect(await resolveClaimFlow(op.run, item, { decision: 'keep_registrant', note: INTERNAL }, t.deps)).toMatchObject({ status: 'invalid', field: 'applicantNote' });
    // 寫給申請人的說明不得提到統編已有人登錄或別的組織
    for (const applicantNote of ['這個統編已經由其他公司登錄', '請聯絡先登錄的公司', '維持原登錄者']) {
      expect(await resolveClaimFlow(op.run, item, { decision: 'keep_registrant', note: INTERNAL, applicantNote }, t.deps), applicantNote).toMatchObject({ status: 'invalid', field: 'applicantNote' });
    }
  });

  it('前一版程式結案（沒有另外寫給申請人的說明）：申請人看到固定的一句，不是內部理由', async () => {
    const { claimant } = await newcomers();
    await submit(claimant, 'management');
    const item = await claimItem(claimant);
    await withTx({ kind: 'operator', operatorId: (await t.operatorAccount()).userId, orgId: PLATFORM_ORG_ID, ticketId: 'desk:x' }, (tx) =>
      tx.query(`SELECT * FROM registry.resolve_entity_claim($1, 'keep_registrant', $2, ARRAY[]::text[], ARRAY[]::text[], 'c', 1)`, [item, INTERNAL]),
    );
    expect((await registration(claimant))?.licenses[0]).toMatchObject({ phase: 'needs_resubmission', lastNote: '送件的資料需要補正，請確認內容後重新送件' });
  });

  it('證明檔的數量上限相同：每個業別各自計算', async () => {
    const { fresh, claimant } = await newcomers();
    const files = Array.from({ length: 5 }, () => pdf());
    const outcome = async (a: Account) => {
      const out: string[] = [];
      for (const kind of ['management', 'master_lease', 'management', 'master_lease', 'management'] as const) {
        out.push(await submit(a, kind, { files }).then((r) => r.status, (e: { code?: string }) => `error ${e.code}`));
      }
      return out;
    };
    const a = await outcome(fresh);
    expect(a).toEqual(['submitted', 'submitted', 'submitted', 'submitted', 'error 54000']);
    expect(await outcome(claimant)).toEqual(a);
  });
});

describe('歸屬改給認領方', () => {
  /** first 有三個業別：management 失效過、master_lease 送過件、brokerage 認領方沒有申請；另有一位待核對與一位已驗證的人員。 */
  async function transferred() {
    const { first, fresh, claimant } = await newcomers(['management', 'master_lease'], 'company', ['management', 'master_lease', 'brokerage']);
    const op = await t.operatorAccount();
    await submit(first, 'management', { permitNo: '前一家的字號' });
    await recordCheckFlow(op.run, await licenseItem(first, 'management'), match, t.deps);
    await submit(first, 'brokerage', { permitNo: '前一家的字號' });
    await recordCheckFlow(op.run, await licenseItem(first, 'brokerage'), match, t.deps);
    await t.registry(`UPDATE registry.practice_licenses SET state = 'lapsed' WHERE state = 'verified'`);
    await agree(first);
    await certificate(first, '999999');
    for (const a of [fresh, claimant]) {
      await submit(a, 'master_lease');
      await agree(a);
    }
    await certificate(fresh, '111111');
    await certificate(claimant, '222222');
    const before = await registration(claimant);
    expect((await resolveClaimFlow(op.run, await claimItem(claimant), { decision: 'to_claimant', note: INTERNAL }, t.deps)).status).toBe('resolved');
    return { first, fresh, claimant, op, before };
  }

  it('新的登錄方看到的和改歸屬之前一樣，也和一般登錄者一樣：沒有前一家的失效業別、多出的業別與人員', async () => {
    const { fresh, claimant, before } = await transferred();
    const after = await registration(claimant);
    expect(after).toEqual(before);
    same(after, await registration(fresh));
    same(await me(claimant), await me(fresh));
    const kinds = (a: Account) => inOrg(a, async (tx) => (await tx.query('SELECT license_kinds FROM registry.list_practice_entities(NULL)')).rows);
    expect(await kinds(claimant)).toEqual(await kinds(fresh));
  });

  it('之後能加送前一家有過的業別，和第一次申請相同', async () => {
    const { fresh, claimant } = await transferred();
    const a = await submit(fresh, 'brokerage');
    expect(a).toEqual({ status: 'submitted', kind: 'brokerage', from: null });
    expect(await submit(claimant, 'brokerage')).toEqual(a);
    same(await registration(claimant), await registration(fresh));
  });

  it('改歸屬之前已有結論、還沒補件的業別維持待補件，不變成待核對', async () => {
    const { fresh, claimant } = await newcomers();
    const op = await t.operatorAccount();
    for (const a of [fresh, claimant]) await submit(a, 'management');
    await recordCheckFlow(op.run, await licenseItem(fresh, 'management'), mismatch, t.deps);
    await resolveClaimFlow(op.run, await claimItem(claimant), { decision: 'keep_registrant', note: INTERNAL, applicantNote: REASON }, t.deps);
    for (const a of [fresh, claimant]) await submit(a, 'master_lease');
    await resolveClaimFlow(op.run, await claimItem(claimant), { decision: 'to_claimant', note: INTERNAL }, t.deps);
    const mine = await registration(claimant);
    expect(mine?.licenses.map((l) => [l.phase, l.lastNote])).toEqual([['needs_resubmission', REASON], ['awaiting_review', null]]);
    same(mine, await registration(fresh));
    // 補件後照一般流程核對
    await submit(claimant, 'management');
    expect((await recordCheckFlow(op.run, await licenseItem(claimant, 'management'), { ...match, businessItemCodes: ['H706011'] }, t.deps)).status).toBe('recorded');
    expect((await registration(claimant))?.licenses[0].phase).toBe('verified');
  });

  it('前一家待核對的任職一起結束，認領期間登錄的任職掛到執業主體，平台能核對成已驗證', async () => {
    const { first, claimant, op } = await transferred();
    expect((await me(first)).orgEmployments).toMatchObject([{ state: 'lapsed' }]);
    const open = await t.registry<{ id: string; org_id: string; entity_id: string | null }>(
      `SELECT r.id, m.org_id, m.entity_id FROM registry.review_items r JOIN registry.practitioner_employments m ON m.id = r.subject_id
        WHERE r.type = 'employment' AND r.status = 'open' AND m.org_id = ANY ($1)`,
      [[first.orgId, claimant.orgId]],
    );
    expect(open).toMatchObject([{ org_id: claimant.orgId, entity_id: expect.any(String) }]);
    expect(await recordCredentialCheckFlow(op.run, open[0].id, { ...match, channel: 'resim_manual', validUntil: '' }, t.deps)).toMatchObject({ status: 'recorded', to: 'verified' });
    expect((await me(claimant)).orgEmployments).toMatchObject([{ state: 'verified', isSelf: true }]);
  });

  it('前一家已驗證的人員不出現在新的登錄方的指派名單，也不算成它的人員；自己登錄的會出現', async () => {
    const { first, claimant } = await newcomers();
    const op = await t.operatorAccount();
    for (const [a, serial] of [[first, '999999'], [claimant, '222222']] as const) {
      await agree(a);
      await certificate(a, serial);
    }
    await t.registry(`UPDATE registry.practitioner_employments SET state = 'verified' WHERE org_id = $1`, [first.orgId]);
    await resolveClaimFlow(op.run, await claimItem(claimant), { decision: 'to_claimant', note: INTERNAL }, t.deps);
    const [{ id }] = await t.registry<{ id: string }>('SELECT id FROM registry.practice_entities WHERE org_id = $1', [claimant.orgId]);
    const names = await inOrg(claimant, async (tx) => {
      const { rows } = await tx.query<{ v: { practitioners: Array<{ name: string }> } }>('SELECT registry.signing_view($1, NULL) AS v', [id]);
      return rows[0].v.practitioners.map((p) => p.name);
    });
    expect(names).toEqual(['claimant']);
    expect((await me(claimant)).orgEmployments).toHaveLength(1);
  });

  it('歸屬還沒判定時，任職不能核對成相符；不符照常登錄', async () => {
    const { claimant } = await newcomers();
    const op = await t.operatorAccount();
    await agree(claimant);
    await certificate(claimant, '222222');
    const item = (await t.registry<{ id: string }>(`SELECT id FROM registry.review_items WHERE type = 'employment' AND status = 'open'`))[0].id;
    expect(await recordCredentialCheckFlow(op.run, item, { ...match, channel: 'resim_manual', validUntil: '' }, t.deps)).toEqual({ status: 'claim_pending' });
    expect(await recordCredentialCheckFlow(op.run, item, { ...mismatch, channel: 'resim_manual' }, t.deps)).toMatchObject({ status: 'recorded', to: 'pending' });
    expect((await me(claimant)).myEmployments).toMatchObject([{ phase: 'needs_resubmission' }]);
  });
});

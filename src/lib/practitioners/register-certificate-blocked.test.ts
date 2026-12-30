import { afterAll, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest';
import { currentNoticeVersion } from '../consent';
import { withTx } from '../pg/database';
import type { OrgTx } from '../pg/with-tx';
import { pdf, setupPracticeKit, type Account, type PracticeKit } from '../practice-entities/test-kit';
import { recordConsentFlow, registerCertificateFlow } from './index';

// #1720 失敗卻留下一半 7：登錄證書時，證書列與證據檔的登記已經寫入，接著建任職被專任規則擋下
// （兩個步驟之間，別的請求剛好把別家的任職核對成已驗證）。原本交易照樣提交，流程再把剛上傳的檔案刪掉：
// 資料庫留下一張沒有任職的證書，登記的證據檔卻不存在。
//
// 這個時序要兩條連線才排得出來，PGlite 只有一條。這裡在同一個交易的兩個步驟之間，用擁有者身分直接寫入
// 「別家的任職已驗證」，資料庫函式看到的資料和真的並行時相同。真的兩條連線的行為由 exclusivity.pg.test.ts 驗。

const hook = vi.hoisted(() => ({ beforeCreateEmployment: null as null | (() => Promise<void>) }));

vi.mock('./applicant', async (importOriginal) => {
  const original = await importOriginal<typeof import('./applicant')>();
  return {
    ...original,
    registerCertificate: (tx: OrgTx, input: Parameters<typeof original.registerCertificate>[1]) =>
      original.registerCertificate(
        {
          kind: tx.kind,
          query: async (sql: string, params?: unknown[]) => {
            if (sql.includes('registry.create_employment') && hook.beforeCreateEmployment) await hook.beforeCreateEmployment();
            return tx.query(sql, params);
          },
        } as OrgTx,
        input,
      ),
  };
});

let t: PracticeKit;
beforeAll(async () => {
  t = await setupPracticeKit();
});
afterAll(() => t.close());
beforeEach(async () => {
  hook.beforeCreateEmployment = null;
  await t.reset();
});

const certForm = () => ({
  certificateKind: 'rental_housing_manager',
  certYear: '112',
  certWord: '內授營',
  certSerial: '123456',
  issuedOn: '2024-03-01',
  validUntil: '2028-03-01',
  files: [pdf('證書.pdf')],
});
const agree = (a: Account) => recordConsentFlow(a, { decision: 'agree', version: currentNoticeVersion('certificate_pii') });
const auditOf = (orgId: string) =>
  withTx({ kind: 'org', orgId }, async (tx) => (await tx.query<{ action: string; payload: Record<string, unknown> }>('SELECT action, payload FROM audit.events ORDER BY seq')).rows);

describe('登錄證書：證書寫入之後，建任職才被專任規則擋下（#1720）', () => {
  it('整筆登錄不成立：不留證書、任職與證據檔的登記，上傳的檔案也不留；只留阻擋的稽核事件', async () => {
    const a = await t.practiceAccount('a@example.com');
    const b = await t.practiceAccount('b@example.com', { name: '乙公司', taxId: '22222222' });
    await agree(a);
    expect(await registerCertificateFlow(a, certForm(), t.deps)).toMatchObject({ status: 'registered' });
    await agree(b);
    const filesBefore = t.storeFiles().filter((f) => f.includes(b.orgId));
    const auditBefore = (await auditOf(b.orgId)).length;

    // 乙送件：證書通過第一次專任判定（甲的任職還沒驗證）。建任職之前，甲的任職被核對成已驗證
    hook.beforeCreateEmployment = async () => {
      hook.beforeCreateEmployment = null;
      await t.kit.asOwner((db) => db.query(`UPDATE registry.practitioner_employments m SET state = 'verified' FROM registry.practice_entities e WHERE e.id = m.entity_id AND e.org_id = $1`, [a.orgId]));
    };
    const result = await registerCertificateFlow(b, certForm(), t.deps);

    expect(result).toEqual({ status: 'blocked', message: '此證號已有在職紀錄' });
    expect(await t.registry('SELECT 1 FROM registry.practitioners WHERE party_id = $1', [b.partyId])).toEqual([]);
    expect(await t.registry(`SELECT 1 FROM vault.credential_evidence WHERE org_id = $1`, [b.orgId])).toEqual([]);
    expect(await t.registry(`SELECT 1 FROM registry.practitioner_employments m JOIN registry.practice_entities e ON e.id = m.entity_id WHERE e.org_id = $1`, [b.orgId])).toEqual([]);
    expect(t.storeFiles().filter((f) => f.includes(b.orgId))).toEqual(filesBefore);
    // 阻擋仍然留稽核事件（P0-05 AC6），而且只有這一筆：送件的事件隨登錄一起收回
    expect((await auditOf(b.orgId)).slice(auditBefore).map((e) => e.action)).toEqual(['rule.full_time_block']);
  });
});

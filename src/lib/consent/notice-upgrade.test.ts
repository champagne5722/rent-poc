import { afterAll, afterEach, beforeAll, beforeEach, describe, expect, it } from 'vitest';
import type { TestDb } from '../pg/test-harness';
import { ORG_A, createTestDb, openFixture, orgCtx, type AuditFixture } from '../audit/audit-test-kit';
import { createConsentApi, type RecordConsentInput } from './consent';
import { NOTICE_CATALOG, type NoticeCatalog, type NoticeType } from './notices';

// MIL-262 驗收條件 8：已同意舊版的人，下一次受限動作時必須重新同意。
// 做法是沿用 latestConsent 的 isCurrentVersion：舊版的同意仍是最新決定，但不是目前版本，各流程把它當成沒同意。
// 這裡用真實的目錄，證明四份升版的告知都是這樣：同意舊版 → 不是目前版本；同意新版 → 是目前版本。

const UPGRADED: ReadonlyArray<{ notice: NoticeType; oldVersion: number; newVersion: number }> = [
  { notice: 'transcript_id_pii', oldVersion: 2, newVersion: 3 },
  { notice: 'certificate_pii', oldVersion: 1, newVersion: 2 },
  { notice: 'co_owner_consent_pii', oldVersion: 1, newVersion: 2 },
  { notice: 'request_principal_sharing', oldVersion: 1, newVersion: 2 },
];

/** 升版之前的目錄：每份告知只留舊版。 */
const beforeUpgrade = (): NoticeCatalog => {
  const catalog = { ...NOTICE_CATALOG } as Record<NoticeType, NoticeCatalog[NoticeType]>;
  for (const { notice, oldVersion } of UPGRADED) catalog[notice] = NOTICE_CATALOG[notice].filter((v) => v.version <= oldVersion);
  return catalog;
};

describe('告知升版後，已同意舊版的人必須重新同意（MIL-262）', () => {
  let testDb: TestDb;
  let f: AuditFixture;
  beforeAll(async () => {
    testDb = await createTestDb();
  });
  afterAll(() => testDb.close());
  beforeEach(async () => {
    f = await openFixture(testDb);
  });
  afterEach(() => f.close());

  const subject = { email: 'owner@example.com' };
  const base = (notice: NoticeType): RecordConsentInput => ({ notice, subject, decision: 'agree', source: 'in_app' });

  it.each(UPGRADED)('$notice：舊版 v$oldVersion 的同意不是目前版本，同意新版 v$newVersion 後才是', async ({ notice, oldVersion, newVersion }) => {
    const before = createConsentApi(beforeUpgrade());
    const after = createConsentApi(NOTICE_CATALOG);
    await f.withTx(orgCtx(ORG_A), (tx) => before.recordConsent(tx, base(notice)));

    const stale = await f.withTx(orgCtx(ORG_A), (tx) => after.latestConsent(tx, { notice, subject }));
    expect(stale).toMatchObject({ decision: 'agree', noticeVersion: oldVersion, isCurrentVersion: false });

    await f.withTx(orgCtx(ORG_A), (tx) => after.recordConsent(tx, base(notice)));
    const fresh = await f.withTx(orgCtx(ORG_A), (tx) => after.latestConsent(tx, { notice, subject }));
    expect(fresh).toMatchObject({ decision: 'agree', noticeVersion: newVersion, isCurrentVersion: true });
  });
});

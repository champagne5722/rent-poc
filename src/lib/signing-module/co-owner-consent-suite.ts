import { describe, expect, it } from 'vitest';
import { createCoOwnerConsentSubscriber } from '../co-owner-consent/signing-subscriber';
import { newUlid } from '../pg/ulid';
import type { OrgTx } from '../pg/with-tx';
import { SIGNER_ROLES } from '../types';
import { createMockProvider } from './mock-adapter';
import type { SigningModule } from './module';
import { SIGNING_SUBJECT_TYPES, type SignableDocument, type Signer, type SigningSubject } from './provider';
import type { SigningSubscribers } from './subscriber';
import { createDocumentSubjectStub } from './test-subjects.fixture';

// 簽署標的 co_owner_consent 與簽署人角色 co_owner 的測試本體（#536，規格 #505 決議 17、18、19）。
// PGlite 與真實 PostgreSQL 共用同一份：
// - co-owner-consent.test.ts：PGlite。
// - co-owner-consent.pg.test.ts：真實 PostgreSQL（有 TEST_DATABASE_URL 才執行）。
// 兩邊各自提供資料庫與模組的組裝方式，斷言只寫這一份。

export interface CoOwnerConsentSuiteEnv {
  /** 組裝簽署模組，服務商固定用 mock。 */
  moduleWith(subscribers: SigningSubscribers): SigningModule;
  /** 在測試組織的脈絡內執行，受 RLS 限制。 */
  inOrg<T>(fn: (tx: OrgTx) => Promise<T>): Promise<T>;
  /** 用擁有者身分查詢，能讀系統目錄。只給測試觀察，不經 RLS。 */
  ownerQuery(sql: string, params?: unknown[]): Promise<Record<string, unknown>[]>;
  /** 測試組織的編號。 */
  orgId: string;
}

const document: SignableDocument = {
  fileName: '共有人同意書-測試',
  pdf: new Uint8Array([37, 80, 68, 70]),
  pageSize: { width: 595.28, height: 841.89 },
};

// 簽署人表只放遮罩姓名與別名，測試也用同樣的形狀
const signer: Signer = { role: 'co_owner', name: '王*明', email: 'alias-abc123@example.com', signatureFields: [] };

const literalsOf = (definition: string): string[] => [...definition.matchAll(/'([a-z_]+)'/g)].map((m) => m[1]);

export function defineCoOwnerConsentSuite(env: CoOwnerConsentSuiteEnv): void {
  const constraintLiterals = async (name: string): Promise<string[]> => {
    const rows = await env.ownerQuery('SELECT pg_get_constraintdef(oid) AS def FROM pg_constraint WHERE conname = $1', [name]);
    expect(rows).toHaveLength(1);
    return literalsOf(String(rows[0].def));
  };

  const insertTask = (subjectType: string, subjectId = newUlid()) =>
    env.inOrg(async (tx) => {
      const id = newUlid();
      await tx.query(
        `INSERT INTO org.sign_tasks (id, org_id, provider, provider_task_ref, subject_type, subject_id)
         VALUES ($1, $2, 'mock', $3, $4, $5)`,
        [id, env.orgId, `ref-${id}`, subjectType, subjectId],
      );
      return id;
    });

  const insertSigner = (taskId: string, role: string) =>
    env.inOrg(async (tx) => {
      const id = newUlid();
      await tx.query(
        `INSERT INTO org.signers (id, org_id, sign_task_id, position, role, name, email)
         VALUES ($1, $2, $3, 0, $4, '王*明', 'alias-abc123@example.com')`,
        [id, env.orgId, taskId, role],
      );
      return id;
    });

  const insertOutbox = (action: string, subjectType: string) =>
    env.inOrg((tx) =>
      tx.query(`INSERT INTO org.outbox (id, org_id, action, subject_type, subject_id) VALUES ($1, $2, $3, $4, $5)`, [
        newUlid(),
        env.orgId,
        action,
        subjectType,
        newUlid(),
      ]),
    );

  describe('簽署標的與簽署人角色的 CHECK', () => {
    it('簽署任務的 CHECK 清單與 SIGNING_SUBJECT_TYPES 一致', async () => {
      expect((await constraintLiterals('sign_tasks_subject_type_check')).sort()).toEqual([...SIGNING_SUBJECT_TYPES].sort());
    });

    it('outbox 的 CHECK 清單與 SIGNING_SUBJECT_TYPES 一致（send_email 除外）', async () => {
      const literals = await constraintLiterals('outbox_sign_subject_type_check');
      expect(literals.filter((l) => l !== 'send_email').sort()).toEqual([...SIGNING_SUBJECT_TYPES].sort());
    });

    it('簽署人表的 role CHECK 清單與 SIGNER_ROLES 一致', async () => {
      expect((await constraintLiterals('signers_role_check')).sort()).toEqual([...SIGNER_ROLES].sort());
    });

    it('簽署任務接受每一種已登記的標的，拒絕未登記的種類', async () => {
      for (const type of SIGNING_SUBJECT_TYPES) await expect(insertTask(type)).resolves.toBeTruthy();
      await expect(insertTask('unregistered_kind')).rejects.toThrow(/sign_tasks_subject_type_check/);
    });

    it('outbox 接受每一種已登記的標的，拒絕簽署動作用未登記的種類，send_email 不受影響', async () => {
      for (const type of SIGNING_SUBJECT_TYPES) await insertOutbox('create_sign_task', type);
      await insertOutbox('void_sign_task', 'co_owner_consent');
      await expect(insertOutbox('create_sign_task', 'unregistered_kind')).rejects.toThrow(/outbox_sign_subject_type_check/);
      await expect(insertOutbox('resend_sign_task', 'unregistered_kind')).rejects.toThrow(/outbox_sign_subject_type_check/);
      await insertOutbox('send_email', 'notification_email');
    });

    it('簽署人表接受 co_owner，拒絕未登記的角色', async () => {
      const taskId = await insertTask('co_owner_consent');
      await expect(insertSigner(taskId, 'co_owner')).resolves.toBeTruthy();
      await expect(insertSigner(taskId, 'stranger')).rejects.toThrow(/signers_role_check/);
    });

    it('既有三種角色照常寫入', async () => {
      for (const role of ['party_a', 'party_b', 'practitioner']) {
        const taskId = await insertTask('contract');
        await expect(insertSigner(taskId, role)).resolves.toBeTruthy();
      }
    });
  });

  describe('共有人不寫簽章紀錄與簽署失效紀錄', () => {
    it('簽章紀錄的 CHECK 拒絕 co_owner_consent，形狀 CHECK（0103）沒有放行', async () => {
      const taskId = await insertTask('co_owner_consent');
      const signerId = await insertSigner(taskId, 'co_owner');
      await expect(
        env.inOrg((tx) =>
          tx.query(
            `INSERT INTO org.signature_records
               (id, org_id, subject_type, contract_id, other_subject_id, signer_id, rule_id, statute_ref, rule_version,
                practitioner_id, employment_id, entity_id, license_kind, snapshot_at_send)
             VALUES ($1, $2, 'co_owner_consent', NULL, $3, $4, 'r', 'x', 1, 'p', 'e', 'n', 'master_lease', '{}'::jsonb)`,
            [newUlid(), env.orgId, newUlid(), signerId],
          ),
        ),
      ).rejects.toThrow(/signature_records_subject_type_check|signature_records_subject_shape/);
    });

    it('簽署失效紀錄的 CHECK 拒絕 co_owner_consent', async () => {
      const taskId = await insertTask('co_owner_consent');
      const signerId = await insertSigner(taskId, 'co_owner');
      await expect(
        env.inOrg((tx) =>
          tx.query(
            `INSERT INTO org.signing_lapses (id, org_id, subject_type, contract_id, other_subject_id, signer_id, rule_id, state, event_at)
             VALUES ($1, $2, 'co_owner_consent', NULL, $3, $4, 'r', 'void_pending', now())`,
            [newUlid(), env.orgId, newUlid(), signerId],
          ),
        ),
      ).rejects.toThrow(/signing_lapses_subject_type_check|signing_lapses_subject_shape/);
    });
  });

  describe('簽署模組以 co_owner_consent 與 co_owner 走完', () => {
    function setup() {
      const stub = createDocumentSubjectStub('co_owner_consent');
      const signing = env.moduleWith({ co_owner_consent: stub.subscriber });
      const subject: SigningSubject = { type: 'co_owner_consent', id: newUlid() };
      stub.add(subject.id);
      return { signing, stub, subject };
    }

    it('用 mock 服務商建立簽署任務，簽署人只有一位 co_owner', async () => {
      const { signing, stub, subject } = setup();
      expect(createMockProvider().id).toBe('mock');

      await signing.send(subject, document, [signer]);

      expect(stub.statusOf(subject.id)).toBe('signing');
      const progress = await signing.getProgress(subject);
      expect(progress).toMatchObject({ status: 'in_progress', currentSigner: { role: 'co_owner' } });
      expect(progress?.signers).toHaveLength(1);
    });

    it('簽署完成：訂閱者收到完成事件，已簽 PDF 保存', async () => {
      const { signing, stub, subject } = setup();
      await signing.send(subject, document, [signer]);

      await signing.simulateEvent(subject, 'signed');
      await signing.simulateEvent(subject, 'completed');

      expect(stub.statusOf(subject.id)).toBe('completed');
      expect(stub.log.map((entry) => entry[0])).toEqual(['sent', 'signer_signed', 'completed', 'afterCompleted']);
      const files = await signing.listFiles(subject);
      expect(files.find((f) => f.kind === 'signed_pdf')).toMatchObject({ status: 'saved' });
    });

    it('拒簽：訂閱者收到拒簽事件', async () => {
      const { signing, stub, subject } = setup();
      await signing.send(subject, document, [signer]);

      await signing.simulateEvent(subject, 'declined');

      expect(stub.statusOf(subject.id)).toBe('declined');
    });

    it('全程不寫簽章紀錄與簽署失效紀錄', async () => {
      const { signing, subject } = setup();
      await signing.send(subject, document, [signer]);
      await signing.simulateEvent(subject, 'signed');
      await signing.simulateEvent(subject, 'completed');

      const counts = await env.ownerQuery(
        `SELECT (SELECT count(*) FROM org.signature_records WHERE subject_type = 'co_owner_consent')::int AS records,
                (SELECT count(*) FROM org.signing_lapses WHERE subject_type = 'co_owner_consent')::int AS lapses`,
      );
      expect(counts).toEqual([{ records: 0, lapses: 0 }]);
    });
  });

  describe('空的訂閱者', () => {
    it('每個方法都不丟例外', async () => {
      const subscriber = createCoOwnerConsentSubscriber();
      const subject: SigningSubject = { type: 'co_owner_consent', id: newUlid() };
      const outcome = { type: 'completed' } as never;
      await env.inOrg(async (tx) => {
        await expect(subscriber.exists(tx, subject)).resolves.toBe(false);
        await expect(subscriber.currentStatus(tx, subject)).resolves.toBeTypeOf('string');
        await expect(subscriber.isCompleted(tx, subject)).resolves.toBe(false);
        await expect(
          subscriber.onSent(tx, subject, { signers: [signer], verification: { methods: [], signerCount: 1 } }),
        ).resolves.toBeUndefined();
        await expect(subscriber.onOutcome(tx, subject, outcome, { eventAt: new Date().toISOString() })).resolves.toBeUndefined();
        await expect(subscriber.voidWithoutTask(tx, subject)).resolves.toBeUndefined();
      });
      await expect(subscriber.afterCompleted(subject)).resolves.toBeUndefined();
    });

    it('登記後簽署模組找得到它：標的不存在，所以送簽回 404，不丟別的例外', async () => {
      const signing = env.moduleWith({ co_owner_consent: createCoOwnerConsentSubscriber() });
      const subject: SigningSubject = { type: 'co_owner_consent', id: newUlid() };

      // 空的訂閱者的 exists 是 false。同意簽署要求的表由後續的票建立，在那之前沒有標的送得出簽署任務
      await expect(signing.send(subject, document, [signer])).rejects.toMatchObject({
        name: 'SigningRefusal',
        status: 404,
        message: '共有人同意書不存在',
      });
    });

    it('沒有註冊訂閱者的種類仍回 404「不支援的簽署標的」', async () => {
      const signing = env.moduleWith({});
      await expect(signing.send({ type: 'co_owner_consent', id: newUlid() }, document, [signer])).rejects.toMatchObject({
        status: 404,
        message: '不支援的簽署標的',
      });
    });
  });
}

import { describe, expect, it, vi } from 'vitest';
import type { SigningSubject, SignableDocument, Signer, SigningProvider } from './provider';
import type { SigningModule, SigningModuleDeps } from './module';
import { SignerVerificationError } from './verification';

// 簽署人驗證設定的模組層測試本體（#533，ADR-0098）。PGlite 與真實 PostgreSQL 共用同一份：
// - module.verification.test.ts：PGlite。
// - module.verification.pg.test.ts：真實 PostgreSQL（有 TEST_DATABASE_URL 才執行）。
// 兩邊各自提供資料庫與模組的組裝方式，斷言只寫這一份。

export interface VerificationSuiteEnv {
  /** 組裝簽署模組。options 是這些測試要改的設定。 */
  moduleWith(provider: SigningProvider, options?: Pick<SigningModuleDeps, 'signerVerification' | 'onVerifyQuotaExhausted'>): SigningModule;
  /** 建一份已記錄交付日、能送簽的草稿合約。 */
  newDraft(): Promise<SigningSubject>;
  statusOf(contractId: string): Promise<string | undefined>;
  /** 用擁有者身分查詢，能讀所有 schema 的表。只給測試觀察，不經 RLS。 */
  query(sql: string): Promise<Record<string, unknown>[]>;
}

const document: SignableDocument = {
  fileName: '租賃合約-測試物件',
  pdf: new Uint8Array([37, 80, 68, 70]),
  pageSize: { width: 595.28, height: 841.89 },
};

// 特徵值：兩個不會自然出現在資料裡的手機號碼。掃描時找的是號碼的數字部分
const PHONE_B = '0955123456';
const PHONE_A = '+886966654321';
const SENTINELS = ['955123456', '966654321'];

const signers: Signer[] = [
  { role: 'party_b', name: '王租客', email: 'tenant@example.com', phone: PHONE_B, signatureFields: [] },
  { role: 'party_a', name: '林房東', email: 'landlord@example.com', phone: PHONE_A, signatureFields: [] },
];
const withoutPhones = signers.map(({ phone: _phone, ...rest }) => rest);

function stubProvider(overrides: Partial<SigningProvider> = {}): SigningProvider {
  return {
    id: 'dottedsign',
    mode: 'live',
    sendsVerification: true,
    unsupported: {},
    createTask: async () => ({ taskRef: `ds-${Math.random().toString(36).slice(2)}` }),
    getSignLink: async () => 'https://sign.example/abc',
    resend: async () => {},
    voidTask: async () => {},
    downloadFile: async () => new Uint8Array([37, 80, 68, 70]),
    parseWebhook: () => ({ kind: 'ignored' }),
    ...overrides,
  };
}

export function defineVerificationSuite(env: VerificationSuiteEnv): void {
  const outboxCount = async () => (await env.query('SELECT 1 FROM org.outbox')).length;

  describe('設定與席位覆寫合成每位簽署人的驗證方式', () => {
    it('設定是空清單：簽署人沒有驗證方式，沒有選項，手機號碼原樣交給 adapter', async () => {
      const subject = await env.newDraft();
      const createTask = vi.fn<SigningProvider['createTask']>(async () => ({ taskRef: 'ds-1' }));
      await env.moduleWith(stubProvider({ createTask })).send(subject, document, signers);

      expect(createTask).toHaveBeenCalledWith({
        subject,
        document,
        signers: signers.map((s) => ({ ...s, verifyMethods: [] })),
      });
    });

    it('設定是 ["sms"]：每位簽署人帶 sms 與自己的手機號碼', async () => {
      const subject = await env.newDraft();
      const createTask = vi.fn<SigningProvider['createTask']>(async () => ({ taskRef: 'ds-2' }));
      await env.moduleWith(stubProvider({ createTask }), { signerVerification: ['sms'] }).send(subject, document, signers);

      const sent = createTask.mock.calls[0]![0];
      expect(sent.signers.map((s) => [s.verifyMethods, s.phone])).toEqual([
        [['sms'], PHONE_B],
        [['sms'], PHONE_A],
      ]);
    });

    it('設定是 ["email"]：每位簽署人帶 email，不要求手機號碼', async () => {
      const subject = await env.newDraft();
      const createTask = vi.fn<SigningProvider['createTask']>(async () => ({ taskRef: 'ds-3' }));
      await env.moduleWith(stubProvider({ createTask }), { signerVerification: ['email'] }).send(subject, document, withoutPhones);

      const sent = createTask.mock.calls[0]![0];
      expect(sent.signers.map((s) => s.verifyMethods)).toEqual([['email'], ['email']]);
    });

    it('席位有覆寫時用覆寫，沒有時用設定', async () => {
      const subject = await env.newDraft();
      const createTask = vi.fn<SigningProvider['createTask']>(async () => ({ taskRef: 'ds-4' }));
      const mixed: Signer[] = [{ ...signers[0]!, verifyMethods: ['email'] }, signers[1]!];
      await env.moduleWith(stubProvider({ createTask }), { signerVerification: ['sms'] }).send(subject, document, mixed);

      const sent = createTask.mock.calls[0]![0];
      expect(sent.signers.map((s) => s.verifyMethods)).toEqual([['email'], ['sms']]);
    });
  });

  describe('建立任務的選項由呼叫者帶入', () => {
    it('邀請信、提醒、轉交與驗證時機原樣交給 adapter', async () => {
      const subject = await env.newDraft();
      const createTask = vi.fn<SigningProvider['createTask']>(async () => ({ taskRef: 'ds-5' }));
      const taskOptions = { informable: false, reminders: false, allowForward: false, verifyOccasion: 'read' } as const;
      await env.moduleWith(stubProvider({ createTask })).send(subject, document, signers, { taskOptions });

      expect(createTask).toHaveBeenCalledWith(expect.objectContaining({ options: taskOptions }));
    });
  });

  describe('失敗封閉', () => {
    it('會送驗證、設定含 sms、簽署人缺手機號碼：送簽失敗並指出缺哪一位，不建立任務', async () => {
      const subject = await env.newDraft();
      const createTask = vi.fn<SigningProvider['createTask']>(async () => ({ taskRef: 'never' }));
      const signing = env.moduleWith(stubProvider({ createTask }), { signerVerification: ['sms'] });
      // 真實 PostgreSQL 版不在每個測試之間重建資料庫，所以比較前後的差
      const outboxBefore = await outboxCount();
      const missing = [signers[0]!, { ...signers[1]!, phone: undefined }];

      const error = (await signing.send(subject, document, missing).catch((e: unknown) => e)) as Error;

      expect(error).toMatchObject({ name: 'SigningRefusal', status: 400 });
      expect(error.message).toContain('第 2 位簽署人（角色 party_a）沒有手機號碼');
      expect(error.message).not.toContain('第 1 位');
      for (const secret of ['王租客', '林房東', 'tenant@example.com', 'landlord@example.com', ...SENTINELS]) {
        expect(error.message).not.toContain(secret);
      }
      expect(createTask).not.toHaveBeenCalled();
      expect(await outboxCount()).toBe(outboxBefore);
      expect(await env.statusOf(subject.id)).toBe('draft');
      await expect(signing.getProgress(subject)).resolves.toBeNull();
    });

    it('服務商不送驗證（沙盒）：設定含 sms 也不要求手機號碼，送簽成功', async () => {
      const subject = await env.newDraft();
      const signing = env.moduleWith(stubProvider({ sendsVerification: false }), { signerVerification: ['sms'] });
      await expect(signing.send(subject, document, withoutPhones)).resolves.toMatchObject({ mode: 'live' });
    });

    it('400428：送簽失敗，合約維持草稿，不通知營運者，不降級重送', async () => {
      const subject = await env.newDraft();
      const error = new SignerVerificationError('400428', '點點簽拒絕簽署人驗證設定，送簽失敗');
      const createTask = vi.fn<SigningProvider['createTask']>(async () => {
        throw error;
      });
      const onVerifyQuotaExhausted = vi.fn(async () => {});
      const signing = env.moduleWith(stubProvider({ createTask }), { signerVerification: ['sms'], onVerifyQuotaExhausted });

      await expect(signing.send(subject, document, signers)).rejects.toBe(error);

      expect(createTask).toHaveBeenCalledTimes(1);
      expect(onVerifyQuotaExhausted).not.toHaveBeenCalled();
      expect(await env.statusOf(subject.id)).toBe('draft');
      await expect(signing.getProgress(subject)).resolves.toBeNull();
    });

    it('403068：送簽失敗，合約維持草稿，通知平台營運者一次', async () => {
      const subject = await env.newDraft();
      const error = new SignerVerificationError('403068', '點點簽的驗證額度已用完，送簽失敗');
      const onVerifyQuotaExhausted = vi.fn(async () => {});
      const signing = env.moduleWith(
        stubProvider({
          createTask: async () => {
            throw error;
          },
        }),
        { signerVerification: ['sms'], onVerifyQuotaExhausted },
      );
      vi.spyOn(console, 'error').mockImplementation(() => {});

      await expect(signing.send(subject, document, signers)).rejects.toBe(error);

      expect(onVerifyQuotaExhausted).toHaveBeenCalledTimes(1);
      expect(await env.statusOf(subject.id)).toBe('draft');
    });

    it('通知營運者失敗時，送簽仍以原本的錯誤失敗，通知失敗只記 log', async () => {
      const subject = await env.newDraft();
      const error = new SignerVerificationError('403068', '點點簽的驗證額度已用完，送簽失敗');
      const logs = vi.spyOn(console, 'error').mockImplementation(() => {});
      const signing = env.moduleWith(
        stubProvider({
          createTask: async () => {
            throw error;
          },
        }),
        {
          signerVerification: ['sms'],
          onVerifyQuotaExhausted: async () => {
            throw new Error('通知通道壞了');
          },
        },
      );

      await expect(signing.send(subject, document, signers)).rejects.toBe(error);
      expect(logs.mock.calls.flat().join('\n')).toContain('通知通道壞了');
    });
  });

  describe('手機號碼只在記憶體', () => {
    it('送簽成功後，所有表、log 與送給訂閱者的簽署人都沒有手機號碼', async () => {
      const subject = await env.newDraft();
      const logs = [
        vi.spyOn(console, 'log').mockImplementation(() => {}),
        vi.spyOn(console, 'info').mockImplementation(() => {}),
        vi.spyOn(console, 'warn').mockImplementation(() => {}),
        vi.spyOn(console, 'error').mockImplementation(() => {}),
      ];
      const signing = env.moduleWith(stubProvider(), { signerVerification: ['sms'] });
      await signing.send(subject, document, signers);
      await signing.getProgress(subject);

      // 掃描所有 schema 的所有表。電話寫進任何一張表都會被找到
      const tables = await env.query(
        `SELECT n.nspname || '.' || c.relname AS name FROM pg_class c JOIN pg_namespace n ON n.oid = c.relnamespace
          WHERE c.relkind IN ('r', 'p') AND n.nspname IN ('org', 'audit', 'control', 'registry', 'vault') ORDER BY 1`,
      );
      expect(tables.length).toBeGreaterThan(10);
      const dump: string[] = [];
      for (const { name } of tables) {
        const rows = await env.query(`SELECT to_jsonb(t)::text AS row FROM ${String(name)} t`);
        dump.push(...rows.map((r) => `${String(name)} ${String(r.row)}`));
      }
      const text = dump.join('\n');
      expect(text).toContain('tenant@example.com'); // 掃描確實讀得到簽署人表
      for (const sentinel of SENTINELS) expect(text).not.toContain(sentinel);

      const logText = logs.flatMap((l) => l.mock.calls.flat().map(String)).join('\n');
      for (const sentinel of SENTINELS) expect(logText).not.toContain(sentinel);
    });

    it('簽署人表的列沒有任何電話欄位', async () => {
      const subject = await env.newDraft();
      const signing = env.moduleWith(stubProvider(), { signerVerification: ['sms'] });
      await signing.send(subject, document, signers);

      const rows = await env.query(
        `SELECT to_jsonb(s)::text AS row FROM org.signers s JOIN org.sign_tasks t ON t.id = s.sign_task_id WHERE t.subject_id = '${subject.id}'`,
      );
      expect(rows).toHaveLength(2);
      for (const { row } of rows) expect(String(row)).not.toMatch(/phone|mobile|tel/i);
    });
  });
}

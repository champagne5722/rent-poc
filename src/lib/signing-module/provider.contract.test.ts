import crypto from 'crypto';
import { describe, expect, it } from 'vitest';
import { createDottedSignProvider } from './dottedsign-adapter';
import { createMockProvider } from './mock-adapter';
import { createPaperProvider } from './paper-adapter';
import type { SignableDocument, Signer, SigningProvider } from './provider';
import { ulidOf } from '../test-ids';

// 兩個 adapter 共用這組契約測試：Mock 的行為必須可信，所以它與點點簽 adapter 走同一份斷言。
// 每個 adapter 提供 provider，並提供「把 raw body 包成該服務商會接受的 headers」。
interface ContractSetup {
  provider: SigningProvider;
  headersFor(rawBody: string): Headers;
  // 沒有 webhook 的服務商（紙本）：任何內容都回忽略，不解析事件
  noWebhook?: boolean;
}

const document: SignableDocument = {
  fileName: '租賃合約-測試物件',
  pdf: new Uint8Array([37, 80, 68, 70]),
  pageSize: { width: 595.28, height: 841.89 },
};

const signers: Signer[] = [
  {
    role: 'party_b',
    name: '王租客',
    email: 'tenant@example.com',
    signatureFields: [{ id: 'f1', signer: 'party_b', page: 0, x: 0.1, y: 0.8, w: 0.2, h: 0.1 }],
  },
  {
    role: 'party_a',
    name: '林房東',
    email: 'landlord@example.com',
    signatureFields: [{ id: 'f2', signer: 'party_a', page: 0, x: 0.6, y: 0.8, w: 0.2, h: 0.1 }],
  },
];

const subject = { type: 'contract', id: ulidOf(7) } as const;

const taskPayload = (action: string, extra: Record<string, unknown> = {}) =>
  JSON.stringify({ resource_id: 470, resource_type: 'task', action_name: action, ...extra });

function describeProviderContract(name: string, setup: () => ContractSetup) {
  describe(`SigningProvider 契約：${name}`, () => {
    const parse = (rawBody: string) => {
      const { provider, headersFor } = setup();
      return provider.parseWebhook(rawBody, headersFor(rawBody));
    };

    it('建立任務回傳非空的服務商任務編號，每次都不同', async () => {
      const { provider } = setup();
      const first = await provider.createTask({ subject, document, signers });
      const second = await provider.createTask({ subject, document, signers });
      expect(first.taskRef).toEqual(expect.any(String));
      expect(first.taskRef).not.toBe('');
      expect(second.taskRef).not.toBe(first.taskRef);
    });

    it('一位簽署人帶多個角色的簽署區域時，也能建立任務', async () => {
      const { provider } = setup();
      const { taskRef } = await provider.createTask({
        subject,
        document,
        signers: [
          {
            role: 'practitioner',
            name: '陳管理',
            email: 'manager@example.com',
            concurrentRoles: ['party_a'],
            verifyMethods: ['email'],
            signatureFields: [
              { id: 'f1', signer: 'practitioner', page: 0, x: 0.1, y: 0.8, w: 0.2, h: 0.1 },
              { id: 'f2', signer: 'party_a', page: 1, x: 0.6, y: 0.8, w: 0.2, h: 0.1 },
            ],
          },
        ],
      });
      expect(taskRef).not.toBe('');
    });

    it('撤回已建立的任務會成功', async () => {
      const { provider } = setup();
      const { taskRef } = await provider.createTask({ subject, document, signers });
      await expect(provider.voidTask(taskRef)).resolves.toBeUndefined();
    });

    it('取簽署連結：有宣告不支援時以宣告的訊息拒絕，否則回傳連結', async () => {
      const { provider } = setup();
      const { taskRef } = await provider.createTask({ subject, document, signers });
      const result = provider.getSignLink(taskRef, 'tenant@example.com', 'https://app.example/contracts/7');
      if (provider.unsupported.signLink) {
        await expect(result).rejects.toThrow(provider.unsupported.signLink);
      } else {
        await expect(result).resolves.toMatch(/^https:\/\//);
      }
    });

    it('重寄：有宣告不支援時以宣告的訊息拒絕，否則成功', async () => {
      const { provider } = setup();
      const { taskRef } = await provider.createTask({ subject, document, signers });
      const result = provider.resend(taskRef, signers[0].email);
      if (provider.unsupported.resend) {
        await expect(result).rejects.toThrow(provider.unsupported.resend);
      } else {
        await expect(result).resolves.toBeUndefined();
      }
    });

    it('下載已簽 PDF 回傳非空的位元組', async () => {
      const { provider } = setup();
      const { taskRef } = await provider.createTask({ subject, document, signers });
      const bytes = await provider.downloadFile(taskRef, 'signed_pdf');
      expect(bytes).toBeInstanceOf(Uint8Array);
      expect(bytes.length).toBeGreaterThan(0);
    });

    it('下載 Audit Trail File：有宣告不支援時以宣告的訊息拒絕，否則回傳位元組', async () => {
      const { provider } = setup();
      const { taskRef } = await provider.createTask({ subject, document, signers });
      const result = provider.downloadFile(taskRef, 'audit_trail');
      const unsupported = provider.unsupported.files?.audit_trail;
      if (unsupported) {
        await expect(result).rejects.toThrow(unsupported);
      } else {
        await expect(result).resolves.toBeInstanceOf(Uint8Array);
      }
    });

    if (setup().noWebhook) {
      it.each([
        ['空 body', ''],
        ['點點簽形狀的事件', taskPayload('completed')],
        ['不是 JSON', 'not-json'],
      ])('沒有 webhook 的服務商：%s一律回忽略', (_label, rawBody) => {
        expect(parse(rawBody)).toEqual({ kind: 'ignored' });
      });
      return;
    }

    it('空 body 是驗證 ping，不需要簽章', () => {
      const { provider } = setup();
      expect(provider.parseWebhook('', new Headers())).toEqual({ kind: 'ping' });
    });

    it.each(['signed', 'completed', 'declined', 'voided'] as const)('%s 解析成簽署事件，服務商任務編號是字串', (action) => {
      expect(parse(taskPayload(action))).toEqual({
        kind: 'event',
        taskRef: '470',
        event: { type: action },
      });
    });

    it('帶 event_email 與 other_info.reason 時放進簽署事件', () => {
      expect(
        parse(taskPayload('declined', { event_email: 'tenant@example.com', other_info: { reason: '租金認知有落差' } }))
      ).toEqual({
        kind: 'event',
        taskRef: '470',
        event: { type: 'declined', email: 'tenant@example.com', reason: '租金認知有落差' },
      });
    });

    it('event_datetime 是秒數時，轉成 ISO 8601 的事件時間', () => {
      expect(parse(taskPayload('signed', { event_datetime: 1794072431 }))).toMatchObject({
        event: { type: 'signed', occurredAt: '2026-11-07T17:27:11.000Z' },
      });
    });

    it.each([['字串', '2026-11-08T01:27:11+08:00'], ['null', null], ['物件', {}]])(
      'event_datetime 是%s時不帶事件時間',
      (_label, event_datetime) => {
        const parsed = parse(taskPayload('signed', { event_datetime }));
        expect(parsed).toEqual({ kind: 'event', taskRef: '470', event: { type: 'signed' } });
      }
    );

    it('body 不是 JSON 時回無效，狀態碼 400', () => {
      expect(parse('not-json')).toEqual({ kind: 'invalid', status: 400, reason: 'invalid json' });
    });

    it.each([
      ['非 task 資源', JSON.stringify({ resource_id: 1, resource_type: 'folder', action_name: 'signed' })],
      ['缺 resource_id', JSON.stringify({ resource_type: 'task', action_name: 'signed' })],
      ['缺 action_name', JSON.stringify({ resource_id: 1, resource_type: 'task' })],
      ['未處理的事件 viewed', taskPayload('viewed')],
      ['物件原型上的名稱 constructor', taskPayload('constructor')],
      ['JSON null', 'null'],
    ])('%s 回忽略', (_label, rawBody) => {
      expect(parse(rawBody)).toEqual({ kind: 'ignored' });
    });
  });
}

describeProviderContract('Mock', () => ({
  provider: createMockProvider(),
  headersFor: () => new Headers(),
}));

// 點點簽 adapter 只換掉 HTTP 傳輸層，不打網路
describeProviderContract('點點簽', () => {
  const clientSecret = 'test-secret';
  let nextTaskId = 470;
  const request = async (path: string) => {
    if (path === '/v1/sign_tasks') return { data: { task_id: nextTaskId++ } };
    if (path.startsWith('/v1/sign_tasks/share_link')) {
      return { data: { share_link: 'https://sandbox.dottedsign.com/task?code=abc' } };
    }
    if (path.startsWith('/v1/sign_tasks/download_link')) {
      return { data: { task: 'https://s3.example/task.pdf', audit_trail: 'https://s3.example/audit.pdf' } };
    }
    return { data: { task_id: 470 } };
  };
  const fetchFile = async (url: string) => new Response(new TextEncoder().encode(`pdf-from-${url}`));
  return {
    provider: createDottedSignProvider({ request, clientSecret, fetchFile }),
    headersFor: (rawBody) =>
      new Headers({ signature: crypto.createHmac('sha256', clientSecret).update(rawBody).digest('hex') }),
  };
});

// 紙本 adapter：沒有外部服務，已簽的 PDF 由注入的函式讀回掃描檔
describeProviderContract('紙本', () => ({
  provider: createPaperProvider({ readScan: async () => new Uint8Array([37, 80, 68, 70]) }),
  headersFor: () => new Headers(),
  noWebhook: true,
}));

// 簽署人驗證（#533，ADR-0098 決議 6）：「會送驗證」的服務商用同一套失敗封閉與選項規則。
// 會送驗證的是 mock，以及全域開關已開的點點簽。紙本與開關沒開的點點簽不送驗證，也不要求手機號碼。
interface VerificationSetup {
  provider: SigningProvider;
  sendsVerification: boolean;
  // 目前為止實際建立（或送出建立請求）的任務數
  createdTasks(): number;
}

const verifyTarget = (overrides: Partial<Signer> = {}): Signer[] => [
  { ...signers[0]!, verifyMethods: ['sms'], phone: '0955123456', ...overrides },
  { ...signers[1]!, verifyMethods: ['email'] },
];

function describeVerificationContract(name: string, setup: () => VerificationSetup) {
  describe(`SigningProvider 驗證契約：${name}`, () => {
    const { sendsVerification } = setup();

    if (sendsVerification) {
      it('驗證方式含 sms 且有手機號碼時建立任務成功', async () => {
        const { provider, createdTasks } = setup();
        await expect(provider.createTask({ subject, document, signers: verifyTarget() })).resolves.toMatchObject({ taskRef: expect.any(String) });
        expect(createdTasks()).toBe(1);
      });

      it.each([
        ['沒有手機號碼', undefined, '第 1 位簽署人（角色 party_b）沒有手機號碼'],
        ['手機號碼是空白', '   ', '第 1 位簽署人（角色 party_b）沒有手機號碼'],
        ['手機號碼格式不正確', '12345', '第 1 位簽署人（角色 party_b）的手機號碼格式不正確'],
      ])('驗證方式含 sms 而%s：失敗封閉，不建立任務，訊息寫角色與序號', async (_label, phone, expected) => {
        const { provider, createdTasks } = setup();
        const error = await provider
          .createTask({ subject, document, signers: verifyTarget({ phone }) })
          .then(() => null, (e: unknown) => e as Error);

        expect(error?.message).toContain(expected);
        for (const secret of ['王租客', 'tenant@example.com', '12345']) expect(error?.message).not.toContain(secret);
        expect(createdTasks()).toBe(0);
      });

      it('只有 email 驗證時不要求手機號碼', async () => {
        const { provider } = setup();
        await expect(provider.createTask({ subject, document, signers: signers.map((s) => ({ ...s, verifyMethods: ['email' as const] })) })).resolves.toBeDefined();
      });
    } else {
      it('不送驗證：驗證方式含 sms 而沒有手機號碼也不擋', async () => {
        const { provider } = setup();
        await expect(provider.createTask({ subject, document, signers: verifyTarget({ phone: undefined }) })).resolves.toBeDefined();
      });
    }

    it('宣告自己會不會送驗證', () => {
      expect(setup().provider.sendsVerification).toBe(sendsVerification);
    });

    it('建立任務的選項（邀請信、提醒、轉交、驗證時機）都接受', async () => {
      const { provider } = setup();
      await expect(
        provider.createTask({
          subject,
          document,
          signers: verifyTarget(),
          options: { informable: false, reminders: false, allowForward: false, verifyOccasion: 'read' },
        }),
      ).resolves.toMatchObject({ taskRef: expect.any(String) });
    });
  });
}

describeVerificationContract('Mock', () => {
  const provider = createMockProvider();
  let created = 0;
  const createTask = provider.createTask.bind(provider);
  provider.createTask = async (input) => {
    const result = await createTask(input);
    created += 1;
    return result;
  };
  return { provider, sendsVerification: true, createdTasks: () => created };
});

function dottedSignVerification(verifySigners: boolean): VerificationSetup {
  let requests = 0;
  const provider = createDottedSignProvider({
    clientSecret: 'test-secret',
    verifySigners,
    request: async () => {
      requests += 1;
      return { data: { task_id: 470 + requests } };
    },
  });
  return { provider, sendsVerification: verifySigners, createdTasks: () => requests };
}
describeVerificationContract('點點簽（全域開關已開）', () => dottedSignVerification(true));
describeVerificationContract('點點簽（全域開關沒開，沙盒）', () => dottedSignVerification(false));

describeVerificationContract('紙本', () => ({
  provider: createPaperProvider({ readScan: async () => null }),
  sendsVerification: false,
  createdTasks: () => 0,
}));

import { describe, expect, it } from 'vitest';
import type { SignatureField } from '../types';
import { createDottedSignProvider, toDsCoord, type DottedSignRequest } from './dottedsign-adapter';
import type { SignableDocument, Signer } from './provider';
import { SignerVerificationError, withoutPhone } from './verification';
import { ulidOf } from '../test-ids';

const A4 = { width: 595.28, height: 841.89 };

// 期望值以 A4（595.28 × 841.89 points）手算：
// 相對比例（原點左上、y 向下）→ 點點簽 [left-x, bottom-y, right-x, top-y]（原點左下）
describe('toDsCoord（簽署區域座標轉換）', () => {
  const field = (f: Partial<SignatureField>): SignatureField => ({
    id: 'f1',
    signer: 'party_b',
    page: 0,
    x: 0,
    y: 0,
    w: 1,
    h: 1,
    ...f,
  });

  it('整頁區域對應整頁 points', () => {
    expect(toDsCoord(field({}), A4)).toEqual([0, 0, 595.28, 841.89]);
  });

  it('左上四分之一頁：y 軸翻轉為左下原點', () => {
    // left = 0.25×595.28 = 148.82, right = 0.75×595.28 = 446.46
    // top = (1−0.25)×841.89 = 631.42, bottom = (1−0.75)×841.89 = 210.47（四捨五入到小數 2 位）
    expect(toDsCoord(field({ x: 0.25, y: 0.25, w: 0.5, h: 0.5 }), A4)).toEqual([148.82, 210.47, 446.46, 631.42]);
  });

  it('頁面尺寸由文件決定', () => {
    expect(toDsCoord(field({}), { width: 100, height: 200 })).toEqual([0, 0, 100, 200]);
  });
});

// 擷取 adapter 送出的請求，不打網路
function capture(response: unknown = { data: { task_id: 470 } }) {
  const calls: { path: string; method?: string; body?: unknown }[] = [];
  const request: DottedSignRequest = async (path, init) => {
    calls.push({
      path,
      method: init?.method,
      body: init?.body ? JSON.parse(String(init.body)) : undefined,
    });
    return response;
  };
  return { calls, provider: createDottedSignProvider({ request, clientSecret: 'test-secret' }) };
}

const failing = (message: string) =>
  createDottedSignProvider({
    request: async () => {
      throw new Error(message);
    },
    clientSecret: 'test-secret',
  });

describe('建立任務的請求組裝', () => {
  const document: SignableDocument = {
    fileName: '租賃合約-A.棟#3/2F',
    pdf: new Uint8Array([37, 80, 68, 70]),
    pageSize: A4,
  };
  const signers: Signer[] = [
    {
      role: 'party_b',
      name: '王租客',
      email: 'tenant@example.com',
      signatureFields: [{ id: 'f1', signer: 'party_b', page: 2, x: 0.1, y: 0.8, w: 0.2, h: 0.1 }],
    },
    {
      role: 'party_a',
      name: '林房東',
      email: 'landlord@example.com',
      signatureFields: [{ id: 'f2', signer: 'party_a', page: 2, x: 0, y: 0, w: 1, h: 1 }],
    },
  ];

  it('一位簽署人帶多個角色的簽署區域時，組成同一個 stage 的多個 field_settings', async () => {
    const { calls, provider } = capture();
    await provider.createTask({
      subject: { type: 'contract', id: ulidOf(7) },
      document,
      signers: [
        {
          role: 'practitioner',
          name: '陳管理',
          email: 'manager@example.com',
          concurrentRoles: ['party_a'],
          signatureFields: [
            { id: 'f1', signer: 'practitioner', page: 0, x: 0, y: 0, w: 1, h: 1 },
            { id: 'f2', signer: 'party_a', page: 1, x: 0, y: 0, w: 1, h: 1 },
          ],
        },
      ],
    });

    const body = calls[0].body as { stages: { field_settings: { page: number }[] }[] };
    expect(body.stages).toHaveLength(1);
    expect(body.stages[0].field_settings.map((f) => f.page)).toEqual([0, 1]);
    // 兼任角色是平台自己的資料，不送給點點簽，也不會送出驗證設定
    expect(Object.keys(body.stages[0]).sort()).toEqual(['email', 'field_settings', 'name', 'stage_type']);
  });

  it('依序簽署、立即開始，stages 順序等於簽署序列，檔名清洗掉特殊字元', async () => {
    const { calls, provider } = capture();
    const { taskRef } = await provider.createTask({ subject: { type: 'contract', id: ulidOf(7) }, document, signers });

    expect(taskRef).toBe('470');
    expect(calls).toEqual([
      {
        path: '/v1/sign_tasks',
        method: 'POST',
        body: {
          file_name: '租賃合約-A棟32F',
          base64_file: 'JVBERg==',
          has_order: true,
          start: true,
          stages: [
            {
              name: '王租客',
              email: 'tenant@example.com',
              stage_type: 'sign',
              field_settings: [
                {
                  field_type: 'signature',
                  page: 2,
                  coord: [59.53, 84.19, 178.58, 168.38],
                  options: { force: true },
                },
              ],
            },
            {
              name: '林房東',
              email: 'landlord@example.com',
              stage_type: 'sign',
              field_settings: [
                { field_type: 'signature', page: 2, coord: [0, 0, 595.28, 841.89], options: { force: true } },
              ],
            },
          ],
        },
      },
    ]);
  });
});

// 驗證設定（MIL-65、ADR-0098）。是否送驗證由部署決定：全域開關 DOTTEDSIGN_VERIFY_SIGNERS 沒開時不送（Mock 與 sandbox 停用驗證）。
// 開關已開時，送的是簽署人自己的驗證方式（簽署模組已把簽署人驗證設定合進來）。沒有驗證方式就不送，沒有退回 email 的行為。
// 判定不從金鑰字串推斷，由環境變數提供。
describe('簽署人驗證設定', () => {
  const document: SignableDocument = {
    fileName: '租賃合約',
    pdf: new Uint8Array([37, 80, 68, 70]),
    pageSize: A4,
  };
  // 特徵值：測試掃描請求本文與錯誤訊息，手機號碼不得出現在不該出現的位置
  const PHONE_A = '0912345678';
  const PHONE_B = '+886987654321';
  const signers: Signer[] = [
    { role: 'party_b', name: '王租客', email: 'tenant@example.com', verifyMethods: ['sms'], phone: PHONE_A, signatureFields: [] },
    { role: 'practitioner', name: '陳管理', email: 'manager@example.com', verifyMethods: ['email'], signatureFields: [] },
    { role: 'party_a', name: '林房東', email: 'landlord@example.com', verifyMethods: ['sms', 'email'], phone: PHONE_B, signatureFields: [] },
  ];
  const subject = { type: 'contract', id: ulidOf(7) } as const;

  function verifying(verifySigners: boolean | undefined, request: DottedSignRequest) {
    return createDottedSignProvider({ request, clientSecret: 'test-secret', verifySigners });
  }
  interface TaskBody {
    stages: { verify_methods?: Record<string, unknown>[]; stage_setting?: Record<string, unknown> }[];
    task_setting?: Record<string, unknown>;
  }
  const bodyOf = (init?: RequestInit) => JSON.parse(String(init?.body)) as TaskBody;
  async function sent(provider: ReturnType<typeof verifying>, input: Partial<Parameters<typeof provider.createTask>[0]> = {}) {
    await provider.createTask({ subject, document, signers, ...input });
  }
  function recording(verifySigners: boolean | undefined) {
    const holder: { body?: TaskBody; raw?: string } = {};
    const provider = verifying(verifySigners, async (_path, init) => {
      holder.raw = String(init?.body);
      holder.body = bodyOf(init);
      return { data: { task_id: 470 } };
    });
    return { provider, holder };
  }

  // 取出失敗的原因。沒有失敗時讓測試失敗
  const failure = async (promise: Promise<unknown>): Promise<Error> =>
    (await promise.then(
      () => {
        throw new Error('預期失敗，但成功了');
      },
      (e: unknown) => e,
    )) as Error;

  it('送驗證時，每位簽署人帶自己的驗證方式。sms 帶 verify_source，email 不帶', async () => {
    const { provider, holder } = recording(true);
    await sent(provider);

    expect(holder.body?.stages.map((s) => s.verify_methods)).toEqual([
      [{ verify_type: 'sms', verify_source: '+886912345678' }],
      [{ verify_type: 'email' }],
      [{ verify_type: 'sms', verify_source: '+886987654321' }, { verify_type: 'email' }],
    ]);
  });

  it('設定是空清單（簽署人沒有驗證方式）時不送 verify_methods，沒有退回 email 的行為', async () => {
    const { provider, holder } = recording(true);
    await sent(provider, { signers: signers.map((s) => ({ ...withoutPhone(s), verifyMethods: undefined })) });

    expect(holder.body?.stages.every((s) => !('verify_methods' in s))).toBe(true);
    expect(holder.raw).not.toContain('verify_');
  });

  it('設定是 email 時只帶 email，不送 verify_source', async () => {
    const { provider, holder } = recording(true);
    await sent(provider, { signers: signers.map((s) => ({ ...s, verifyMethods: ['email'] as const }) as Signer) });

    expect(holder.body?.stages.map((s) => s.verify_methods)).toEqual(Array(3).fill([{ verify_type: 'email' }]));
    expect(holder.raw).not.toContain('verify_source');
  });

  it.each([[undefined], [false]])('全域開關沒開（%s）時，stage 沒有 verify_methods，即使簽署人帶了驗證方式', async (flag) => {
    const { provider, holder } = recording(flag);
    await sent(provider);

    expect(holder.body?.stages.every((s) => !('verify_methods' in s))).toBe(true);
  });

  it('全域開關沒開時，sms 缺手機號碼也不擋（沙盒不要求手機號碼）', async () => {
    const { provider } = recording(false);
    await expect(sent(provider, { signers: [{ ...signers[0], phone: undefined }] })).resolves.toBeUndefined();
  });

  it('驗證時機 read 與 sign 帶在每個驗證方式上，沒給時不送 occasion', async () => {
    const read = recording(true);
    await sent(read.provider, { options: { verifyOccasion: 'read' } });
    expect(read.holder.body?.stages.flatMap((s) => s.verify_methods ?? []).every((m) => m.occasion === 'read')).toBe(true);

    const sign = recording(true);
    await sent(sign.provider, { options: { verifyOccasion: 'sign' } });
    expect(sign.holder.body?.stages.flatMap((s) => s.verify_methods ?? []).every((m) => m.occasion === 'sign')).toBe(true);

    const none = recording(true);
    await sent(none.provider);
    expect(none.holder.raw).not.toContain('occasion');
  });

  it('建立任務的選項：關閉邀請信、關閉提醒、轉交關閉，各自帶進對應欄位', async () => {
    const { provider, holder } = recording(true);
    await sent(provider, { options: { informable: false, reminders: false, allowForward: false } });

    expect(holder.body?.stages.every((s) => JSON.stringify(s.stage_setting) === '{"informable":false,"forward_enable":false}')).toBe(true);
    expect(holder.body?.task_setting).toEqual({ forget_remind: false, expire_remind: false });
  });

  it('沒給選項時不送 stage_setting 與 task_setting，維持現行行為', async () => {
    const { provider, holder } = recording(true);
    await sent(provider);

    expect(holder.body?.stages.every((s) => !('stage_setting' in s))).toBe(true);
    expect(holder.body).not.toHaveProperty('task_setting');
  });

  it('失敗封閉：sms 缺手機號碼時，不送出任何請求，訊息寫簽署角色與序號，不寫姓名、email 與號碼', async () => {
    let requests = 0;
    const provider = verifying(true, async () => {
      requests += 1;
      return { data: { task_id: 470 } };
    });
    const error = await failure(
      provider.createTask({ subject, document, signers: [signers[1], { ...signers[0], phone: undefined }, { ...signers[2], phone: '  ' }] }),
    );

    expect(requests).toBe(0);
    expect(error.message).toContain('第 2 位簽署人（角色 party_b）沒有手機號碼');
    expect(error.message).toContain('第 3 位簽署人（角色 party_a）沒有手機號碼');
    expect(error.message).not.toContain('第 1 位');
    for (const secret of ['王租客', '林房東', 'tenant@example.com', 'landlord@example.com']) {
      expect(error.message).not.toContain(secret);
    }
  });

  it('失敗封閉：手機號碼格式不正確時也失敗，不送出請求', async () => {
    let requests = 0;
    const provider = verifying(true, async () => {
      requests += 1;
      return { data: { task_id: 470 } };
    });
    await expect(provider.createTask({ subject, document, signers: [{ ...signers[0], phone: '12345' }] })).rejects.toThrow(
      /第 1 位簽署人（角色 party_b）的手機號碼格式不正確/,
    );
    expect(requests).toBe(0);
  });

  it.each([
    ['400428', '點點簽 API /v1/sign_tasks 失敗（400）：{"error_code":400428,"error_key":"invalid_verify_params"}'],
    ['403068', '點點簽 API /v1/sign_tasks 失敗（403）：{"error_code":403068,"error_key":"over_verify_method_usage"}'],
  ])('送了驗證卻收到 %s 時，送簽失敗並說明原因，不降級重送', async (code, message) => {
    let attempts = 0;
    const provider = verifying(true, async () => {
      attempts += 1;
      throw new Error(message);
    });

    const error = await provider.createTask({ subject, document, signers }).catch((e: unknown) => e);
    expect(error).toBeInstanceOf(SignerVerificationError);
    expect((error as SignerVerificationError).code).toBe(code);
    expect((error as Error).message).toContain('不會自動改成不驗證');
    expect((error as Error).message).toContain(message);
    await expect(provider.createTask({ subject, document, signers })).rejects.toThrow(/不會自動改成不驗證/);
    expect(attempts).toBe(2);
  });

  it('服務商的錯誤回應帶回手機號碼時，丟出的訊息已移除號碼', async () => {
    const provider = verifying(true, async () => {
      throw new Error(`點點簽 API /v1/sign_tasks 失敗（400）：invalid verify_source ${PHONE_A} and 886987654321`);
    });
    const error = await failure(provider.createTask({ subject, document, signers }));
    for (const digits of ['912345678', '987654321']) expect(error.message).not.toContain(digits);
  });

  it('沒送驗證時收到的錯誤原樣往外拋，不加驗證說明', async () => {
    const message = '點點簽 API /v1/sign_tasks 失敗（400）：{"error_code":400428}';
    const provider = verifying(false, async () => {
      throw new Error(message);
    });
    await expect(provider.createTask({ subject, document, signers })).rejects.toThrow(
      expect.objectContaining({ message })
    );
  });

  it('簽署人都沒有驗證方式時，收到 400428 也原樣往外拋（不是驗證設定造成的）', async () => {
    const message = '點點簽 API /v1/sign_tasks 失敗（400）：{"error_code":400428}';
    const provider = verifying(true, async () => {
      throw new Error(message);
    });
    await expect(sent(provider, { signers: [{ ...signers[1], verifyMethods: undefined }] })).rejects.toThrow(
      expect.objectContaining({ message }),
    );
  });

  it('送了驗證時，其他錯誤也原樣往外拋', async () => {
    const provider = verifying(true, async () => {
      throw new Error('點點簽 API /v1/sign_tasks 失敗（500）');
    });
    await expect(provider.createTask({ subject, document, signers })).rejects.toThrow(
      expect.objectContaining({ message: '點點簽 API /v1/sign_tasks 失敗（500）' })
    );
  });

  it('sendsVerification 反映全域開關', () => {
    expect(verifying(true, async () => ({})).sendsVerification).toBe(true);
    expect(verifying(false, async () => ({})).sendsVerification).toBe(false);
    expect(verifying(undefined, async () => ({})).sendsVerification).toBe(false);
  });
});

describe('webhook 簽章', () => {
  const rawBody = '{"resource_id":470,"resource_type":"task","action_name":"signed","event_email":"Tenant@example.com"}';
  // 以 openssl 預先算好：printf '%s' <rawBody> | openssl dgst -sha256 -hmac test-secret
  const signature = '45f0e7ec8d02c864fba5e448d0c31302a15d8602db79001c25f520387283c8cb';
  const { provider } = capture();

  it('正確的 HMAC-SHA256 hex 簽章會解析出事件，email 保持原樣', () => {
    expect(provider.parseWebhook(rawBody, new Headers({ signature }))).toEqual({
      kind: 'event',
      taskRef: '470',
      event: { type: 'signed', email: 'Tenant@example.com' },
    });
  });

  it('沒有簽章 header 時回無效，狀態碼 401', () => {
    expect(provider.parseWebhook(rawBody, new Headers())).toEqual({
      kind: 'invalid',
      status: 401,
      reason: 'invalid signature',
    });
  });

  it('簽章不符時回無效，狀態碼 401', () => {
    const wrong = signature.replace(/^4/, '5');
    expect(provider.parseWebhook(rawBody, new Headers({ signature: wrong }))).toMatchObject({
      kind: 'invalid',
      status: 401,
    });
  });

  it('簽章長度不符時回無效，不拋例外', () => {
    expect(provider.parseWebhook(rawBody, new Headers({ signature: 'short' }))).toMatchObject({
      kind: 'invalid',
      status: 401,
    });
  });

  it('body 不是 JSON 且簽章錯誤時，先回簽章錯誤', () => {
    expect(provider.parseWebhook('not-json', new Headers({ signature }))).toMatchObject({
      kind: 'invalid',
      status: 401,
    });
  });
});

describe('主動查任務狀態（#1126）', () => {
  it('GET /v1/sign_tasks?task_id=，completed 轉成 completed 事件，事件時間用 last_modified_at（Unix 秒數）', async () => {
    const { calls, provider } = capture({ data: { status: 'completed', last_modified_at: 1797217910 } });
    await expect(provider.fetchTerminalEvent!('930')).resolves.toEqual({ type: 'completed', occurredAt: new Date(1797217910 * 1000).toISOString() });
    expect(calls).toEqual([{ path: '/v1/sign_tasks?task_id=930', method: undefined, body: undefined }]);
  });

  it('declined、voided 也是終局狀態', async () => {
    await expect(capture({ data: { status: 'declined' } }).provider.fetchTerminalEvent!('1')).resolves.toEqual({ type: 'declined' });
    await expect(capture({ data: { status: 'voided' } }).provider.fetchTerminalEvent!('1')).resolves.toEqual({ type: 'voided' });
  });

  it.each(['draft', 'waiting', 'expired', 'deleted', undefined])('%s 不是要套用的終局狀態，回 null', async (status) => {
    await expect(capture({ data: { status } }).provider.fetchTerminalEvent!('1')).resolves.toBeNull();
  });

  it('請求失敗時往外拋，由呼叫端記錄', async () => {
    await expect(failing('點點簽 429').fetchTerminalEvent!('1')).rejects.toThrow('點點簽 429');
  });
});

describe('簽署連結、重寄與撤回', () => {
  it('簽署連結的 query 用 task_ids，帶編碼後的 email 與導回網址', async () => {
    const { calls, provider } = capture({ data: { share_link: 'https://sandbox.dottedsign.com/task?code=abc' } });
    await expect(provider.getSignLink('470', 'a+b@example.com', 'https://app.example/contracts/7')).resolves.toBe(
      'https://sandbox.dottedsign.com/task?code=abc'
    );
    expect(calls[0].path).toBe(
      '/v1/sign_tasks/share_link?task_ids=470&email=a%2Bb%40example.com&redirect_url=https%3A%2F%2Fapp.example%2Fcontracts%2F7'
    );
  });

  it('點點簽沒回連結時回報錯誤', async () => {
    const { provider } = capture({ data: {} });
    await expect(provider.getSignLink('470', 'a@example.com')).rejects.toThrow('點點簽未回傳簽署連結');
  });

  it('撤回以 POST 送整數 task_id', async () => {
    const { calls, provider } = capture();
    await provider.voidTask('470');
    expect(calls).toEqual([{ path: '/v1/sign_tasks/void', method: 'POST', body: { task_id: 470 } }]);
  });

  // #1026 根因：舊程式打 /v1/sign_tasks/resend（「重送任務」，只有已結束的任務能用，沙盒的進行中任務 access_info.resend 一律 false，回 403036）。
  // 重寄通知信的端點是 /v1/sign_tasks/email_request，帶 task_id 與簽署人 email。
  it('重寄通知信打 email_request，帶整數 task_id 與當前簽署人的 email', async () => {
    const { calls, provider } = capture({ email_infos: [{ email: 'wang@example.com' }] });
    await provider.resend('470', 'wang@example.com');
    expect(calls).toEqual([
      { path: '/v1/sign_tasks/email_request', method: 'POST', body: { task_id: 470, email: 'wang@example.com' } },
    ]);
  });

  it('重寄不得打「重送任務」的 /v1/sign_tasks/resend', async () => {
    const { calls, provider } = capture({ email_infos: [] });
    await provider.resend('470', 'wang@example.com');
    expect(calls.map((c) => c.path)).not.toContain('/v1/sign_tasks/resend');
  });

  it('重寄的錯誤原樣往外拋，不改寫成 sandbox 不支援', async () => {
    await expect(failing('點點簽 API /v1/sign_tasks/email_request 失敗（403）：{"error_key":"task_not_accessible"}').resend('470', 'a@example.com')).rejects.toThrow(
      'task_not_accessible'
    );
    await expect(failing('點點簽 API 失敗（500）').resend('470', 'a@example.com')).rejects.toThrow('點點簽 API 失敗（500）');
  });
});

// 下載走 /v1/sign_tasks/download_link 取預簽連結，再下載連結本體。兩段都替換掉，不打網路。
describe('下載文件', () => {
  const links = { data: { task: 'https://s3.example/task.pdf', audit_trail: 'https://s3.example/audit.pdf' } };

  function downloading(response: unknown, fetchFile = async (url: string) => new Response(`bytes-of-${url}`)) {
    const paths: string[] = [];
    const fetched: string[] = [];
    const provider = createDottedSignProvider({
      request: async (path) => {
        paths.push(path);
        return response;
      },
      clientSecret: 'test-secret',
      fetchFile: async (url) => {
        fetched.push(url);
        return fetchFile(url);
      },
    });
    return { provider, paths, fetched };
  }

  it.each([
    ['signed_pdf', 'task', 'https://s3.example/task.pdf'],
    ['audit_trail', 'audit_trail', 'https://s3.example/audit.pdf'],
  ] as const)('%s 對應官方 file_types[]=%s，下載回應中的連結', async (kind, fileType, link) => {
    const { provider, paths, fetched } = downloading(links);
    const bytes = await provider.downloadFile('470', kind);
    expect(paths).toEqual([`/v1/sign_tasks/download_link?task_id=470&file_types[]=${fileType}`]);
    expect(fetched).toEqual([link]);
    expect(new TextDecoder().decode(bytes)).toBe(`bytes-of-${link}`);
  });

  it('task_id 會做 URL 編碼', async () => {
    const { provider, paths } = downloading(links);
    await provider.downloadFile('4 7/0', 'signed_pdf');
    expect(paths[0]).toBe('/v1/sign_tasks/download_link?task_id=4%207%2F0&file_types[]=task');
  });

  it.each([
    ['缺少該種類的 key', { data: { audit_trail: 'https://s3.example/audit.pdf' } }],
    ['回應沒有 data', {}],
    ['回應是 null', null],
  ])('%s 時回報點點簽未回傳下載連結', async (_label, response) => {
    const { provider } = downloading(response);
    await expect(provider.downloadFile('470', 'signed_pdf')).rejects.toThrow('點點簽未回傳已簽 PDF的下載連結');
  });

  it('預簽連結回應非 2xx 時帶狀態碼', async () => {
    const { provider } = downloading(links, async () => new Response('denied', { status: 403 }));
    await expect(provider.downloadFile('470', 'audit_trail')).rejects.toThrow('下載連結回應 403');
  });

  it('取連結失敗時原樣往外拋', async () => {
    await expect(failing('點點簽 API 失敗（500）').downloadFile('470', 'signed_pdf')).rejects.toThrow(
      '點點簽 API 失敗（500）'
    );
  });
});

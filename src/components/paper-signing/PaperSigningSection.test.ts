// @vitest-environment node
import { createElement } from 'react';
import { renderToStaticMarkup } from 'react-dom/server';
import { App as AntApp } from 'antd';
import { describe, expect, it, vi } from 'vitest';
import { PAPER_DECLARATION_TEXTS, PAPER_DECLARATION_VERSION } from '@/lib/paper-signing/texts';
import { PAPER_SIGNING_TEXT } from '@/lib/labels/paper-signing-labels';
import type { PaperSeatData, PaperStatusData, PaperWarningData } from './paper-signing-api';
import { PaperSigningBody, type PaperSigningBodyProps } from './PaperSigningSection';
import SigningMethodPicker from './SigningMethodPicker';
import { shouldPollPaperStatus, shouldReadPaperStatus } from './usePaperSigning';
import type { IssuedLinkView } from './paper-signing-view';

// 紙本簽署區塊的畫面（MIL-250 畫面段甲，驗收條件 1 到 5）：待上傳掃描檔、待對方確認、確認連結只顯示一次、警示、送簽方式的選擇。
// 專案沒有 DOM 測試環境，用 react-dom/server 輸出標記檢查畫面文字。

const MAX_BYTES = 10 * 1024 * 1024;

const seat = (over: Partial<PaperSeatData> = {}): PaperSeatData => ({
  signer_id: 'S1',
  role: 'party_b',
  role_title: '承租人',
  name: '王承租',
  status: 'pending',
  confirmation_id: 'K1',
  expires_at: '2026-12-07T04:00:00.000Z',
  outcome_at: null,
  notice_version: null,
  statement_version: null,
  ...over,
});

function status(stage: PaperStatusData['stage'], seats: PaperSeatData[] = [], over: Partial<PaperStatusData> = {}): PaperStatusData {
  return {
    contract_id: 'C1',
    task_status: 'in_progress',
    stage,
    signing: null,
    seats,
    upload:
      stage === 'awaiting_scan'
        ? { max_bytes: MAX_BYTES, declaration_version: PAPER_DECLARATION_VERSION, declaration_texts: PAPER_DECLARATION_TEXTS }
        : null,
    event_resend: 'none',
    ...over,
  };
}

function render(data: PaperStatusData, extra: Partial<PaperSigningBodyProps> = {}): string {
  const props: PaperSigningBodyProps = {
    contractId: 'C1',
    status: data,
    issued: [],
    warnings: [],
    busy: null,
    onUploaded: vi.fn(),
    onCopy: vi.fn(),
    onReissue: vi.fn(),
    onRevoke: vi.fn(),
    ...extra,
  };
  return renderToStaticMarkup(createElement(AntApp, null, createElement(PaperSigningBody, props)));
}

describe('待上傳掃描檔', () => {
  const html = render(status('awaiting_scan', [seat({ status: 'no_link', confirmation_id: null, expires_at: null })]));

  it('標示階段，並寫明接下來的做法', () => {
    expect(html).toContain('紙本簽署');
    expect(html).toContain('待上傳掃描檔');
    expect(html).toContain(PAPER_SIGNING_TEXT.scanIntro);
  });

  it('有列印用 PDF 的下載連結，指向既有的合約 PDF route', () => {
    expect(html).toContain('下載列印用 PDF');
    expect(html).toContain('href="/api/contracts/C1/pdf"');
  });

  it('上傳表單有檔案、簽署日與三項聲明。上限與聲明的文字取自 API', () => {
    expect(html).toMatch(/<input[^>]*type="file"[^>]*name="file"|<input[^>]*name="file"[^>]*type="file"/);
    expect(html).toContain('只收 PDF，檔案不得超過 10 MB。');
    expect(html).toMatch(/<input[^>]*type="date"[^>]*name="signed_on"|<input[^>]*name="signed_on"[^>]*type="date"/);
    for (const text of PAPER_DECLARATION_TEXTS) expect(html).toContain(text);
    expect(html.match(/type="checkbox"/g)).toHaveLength(3);
    expect(html).toContain('上傳掃描檔');
  });

  it('聲明的文字隨 API 變動，畫面沒有自己的一份', () => {
    const changed = render(
      status('awaiting_scan', [], {
        upload: { max_bytes: 5 * 1024 * 1024, declaration_version: 'v-next' as unknown as typeof PAPER_DECLARATION_VERSION, declaration_texts: ['新的聲明一。', '新的聲明二。', '新的聲明三。'] as unknown as typeof PAPER_DECLARATION_TEXTS },
      }),
    );
    expect(changed).toContain('新的聲明二。');
    expect(changed).toContain('檔案不得超過 5 MB');
    expect(changed).not.toContain(PAPER_DECLARATION_TEXTS[0]);
  });

  it('簽署日的上限是台北日期的今天，預設空白', () => {
    expect(html).toMatch(/<input[^>]*type="date"[^>]*value=""/);
    expect(html).toMatch(/max="\d{4}-\d{2}-\d{2}"/);
  });

  it('提示傳錯檔時撤回後複製成新草稿，沒有替換掃描檔', () => {
    expect(html).toContain('傳錯檔時，請先撤回合約，再複製成新草稿重做。系統不提供替換掃描檔。');
  });

  it('還沒有連結，所以不顯示確認連結與對方的狀態表', () => {
    expect(html).not.toContain('確認連結');
    expect(html).not.toContain('對方的確認狀態');
  });
});

describe('待對方確認', () => {
  const seats = [
    seat(),
    seat({ signer_id: 'S2', role: 'party_a', role_title: '出租人', name: '林屋主', status: 'confirmed', confirmation_id: 'K2', outcome_at: '2026-11-30T02:30:00.000Z' }),
    seat({ signer_id: 'S3', name: '陳共有', status: 'declined', confirmation_id: 'K3', outcome_at: '2026-11-30T03:00:00.000Z' }),
    seat({ signer_id: 'S4', name: '李逾期', status: 'expired', confirmation_id: 'K4' }),
    seat({ signer_id: 'S5', name: '張無連結', status: 'no_link', confirmation_id: null, expires_at: null }),
  ];
  const html = render(status('awaiting_confirmation', seats));

  it('標示「待對方確認」，並用「對方已確認」計數', () => {
    expect(html).toContain('待對方確認');
    expect(html).toContain('對方已確認 1 位，共 5 位。');
  });

  it('每位對方一列：稱謂、姓名、狀態、期限、結果時間', () => {
    for (const label of ['承租人 王承租', '出租人 林屋主', '承租人 陳共有', '承租人 李逾期', '承租人 張無連結']) {
      expect(html).toContain(label);
    }
    for (const label of ['待確認', '已確認', '已否認', '已過期', '沒有連結']) expect(html).toContain(label);
    // 台北時間：2026-12-07 04:00 UTC 是 12:00
    expect(html).toContain('2026-12-07 12:00');
    expect(html).toContain('2026-11-30 10:30');
    for (const head of ['對方', '狀態', '期限', '確認或否認的時間', '操作']) expect(html).toContain(head);
  });

  it('待確認的列有重發與作廢，已確認與已否認沒有，沒有連結與已過期只有重發', () => {
    expect(html).toContain('aria-label="重發連結（承租人 王承租）"');
    expect(html).toContain('aria-label="作廢連結（承租人 王承租）"');
    expect(html).not.toContain('（出租人 林屋主）');
    expect(html).not.toContain('（承租人 陳共有）');
    expect(html).toContain('aria-label="重發連結（承租人 李逾期）"');
    expect(html).not.toContain('作廢連結（承租人 李逾期）');
    expect(html).toContain('aria-label="重發連結（承租人 張無連結）"');
    expect(html).not.toContain('作廢連結（承租人 張無連結）');
  });

  it('進行中的動作讓全部按鈕停用', () => {
    const busy = render(status('awaiting_confirmation', seats), { busy: 'reissue:S1' });
    expect(busy).toMatch(/<button[^>]*disabled[^>]*aria-label="重發連結（承租人 王承租）"|<button[^>]*aria-label="重發連結（承租人 王承租）"[^>]*disabled/);
  });

  it('不顯示上傳表單，仍提示傳錯檔的處理', () => {
    expect(html).not.toContain('type="file"');
    expect(html).toContain('系統不提供替換掃描檔');
  });

  it('不稱電子簽署或已簽署', () => {
    expect(html).not.toMatch(/電子簽署|已簽署/);
  });
});

describe('確認連結只顯示一次', () => {
  const links: IssuedLinkView[] = [
    { signerId: 'S1', confirmationId: 'K1', roleTitle: '承租人', name: '王承租', url: 'https://rent.example.com/confirm/abc123', expiresAt: '2026-12-07T04:00:00.000Z' },
  ];
  const html = render(status('awaiting_confirmation', [seat()]), { issued: links });

  it('寫明只顯示這一次、請現在複製並交給對方，以及平台不寄信', () => {
    expect(html).toContain('連結只顯示這一次，請現在複製並交給對方。');
    expect(html).toContain('平台不寄信，請你自己把連結交給對方。');
  });

  it('顯示完整網址、期限與複製的按鈕', () => {
    expect(html).toContain('https://rent.example.com/confirm/abc123');
    expect(html).toContain('2026-12-07 12:00');
    expect(html).toContain('aria-label="複製連結（承租人 王承租）"');
  });

  it('沒有新連結時，畫面不含任何網址（讀狀態的回應沒有明碼）', () => {
    const none = render(status('awaiting_confirmation', [seat()]));
    expect(none).not.toContain('/confirm/');
    expect(none).not.toContain('連結只顯示這一次');
  });
});

describe('警示與其他狀態', () => {
  it('上傳回應的警示用 API 的文字，不擋', () => {
    const warnings: PaperWarningData[] = [
      { code: 'signed_before_signable_date', message: '簽署日早於可簽日。最早可簽日是 2026-12-01', signable_on: '2026-12-01' },
      { code: 'review_delivery_not_recorded', message: '這份合約沒有記錄交付契約全文的日期' },
    ];
    const html = render(status('awaiting_confirmation', [seat()]), { warnings });
    expect(html).toContain('簽署日早於可簽日。最早可簽日是 2026-12-01');
    expect(html).toContain('這份合約沒有記錄交付契約全文的日期');
    expect(html).toContain('ant-alert-warning');
  });

  it('補送事件失敗時提示，下次讀取會再試', () => {
    expect(render(status('awaiting_confirmation', [seat()], { event_resend: 'failed' }))).toContain(PAPER_SIGNING_TEXT.eventResendFailed);
  });

  it('讀取失敗：頂端顯示原因與重新讀取，仍顯示上次的狀態', () => {
    const html = render(status('awaiting_confirmation', [seat()]), { loadError: '無法連線到伺服器，請檢查網路後再試。', onReload: vi.fn() });
    expect(html).toContain('無法連線到伺服器');
    expect(html).toContain('重新讀取');
    expect(html).toContain('承租人 王承租');
  });

  it('已完成、已否認、已撤回', () => {
    const done = render(status('completed', [seat({ status: 'confirmed' })]));
    expect(done).toContain('對方已全部確認');
    expect(done).not.toContain('傳錯檔');
    expect(render(status('declined', [seat({ status: 'declined' })]))).toContain('掃描檔仍然保留');
    expect(render(status('voided', []))).toContain('已撤回');
  });
});

describe('送簽方式的選擇', () => {
  const renderPicker = (value: 'online' | 'paper') =>
    renderToStaticMarkup(createElement(AntApp, null, createElement(SigningMethodPicker, { value, onChange: vi.fn() })));

  it('有線上與紙本兩個選項，預設的線上被選取', () => {
    const html = renderPicker('online');
    expect(html).toContain('簽署方式');
    expect(html).toContain('線上簽署');
    expect(html).toContain('紙本簽署');
    expect(html).toMatch(/<input[^>]*type="radio"[^>]*value="online"[^>]*checked|<input[^>]*checked[^>]*value="online"/);
    expect(html).not.toContain('列印合約 PDF');
  });

  it('選紙本：說明列印、雙方簽章、上傳掃描檔三步，並寫明平台不寄信', () => {
    const html = renderPicker('paper');
    expect(html).toContain('列印合約 PDF。');
    expect(html).toContain('雙方在紙本上簽章。');
    expect(html).toContain('上傳掃描檔，並把確認連結交給每位對方。');
    expect(html).toContain('平台不寄信');
    expect(html).toMatch(/<input[^>]*type="radio"[^>]*value="paper"[^>]*checked|<input[^>]*checked[^>]*value="paper"/);
  });

  it('送簽中選擇停用', () => {
    const html = renderToStaticMarkup(createElement(AntApp, null, createElement(SigningMethodPicker, { value: 'online', onChange: vi.fn(), disabled: true })));
    expect(html).toMatch(/<input(?=[^>]*type="radio")(?=[^>]*disabled)[^>]*>/);
  });
});

// 結案之後重新載入：區塊仍在，業者查得到每位對方何時確認或否認（舉證用的紀錄）。
describe('結案之後重新載入', () => {
  const signing = {
    id: 'P1',
    signed_on: '2026-11-28',
    scan_byte_size: 2 * 1024 * 1024,
    scan_sha256: 'abc',
    declaration_version: PAPER_DECLARATION_VERSION,
    uploaded_at: '2026-11-29T01:30:00.000Z',
  };
  const seats = [
    seat({ status: 'confirmed', outcome_at: '2026-11-30T02:30:00.000Z' }),
    seat({ signer_id: 'S2', role_title: '出租人', name: '林屋主', status: 'declined', confirmation_id: 'K2', outcome_at: '2026-11-30T03:00:00.000Z' }),
  ];

  for (const stage of ['completed', 'declined', 'voided'] as const) {
    it(`${stage}：顯示階段、掃描檔摘要與每位對方的狀態與時間，沒有表單與按鈕`, () => {
      const html = render(status(stage, seats, { signing }));
      expect(html).toContain('紙本簽署');
      expect(html).toContain(PAPER_STAGE_LABELS_FOR_TEST[stage]);
      // 掃描檔的摘要：簽署日、上傳時間（台北時間）、大小
      expect(html).toContain('2026 年 11 月 28 日');
      expect(html).toContain('2026-11-29 09:30');
      expect(html).toContain('2.0 MB');
      // 每位對方的狀態與確認或否認的時間
      expect(html).toContain('承租人 王承租');
      expect(html).toContain('出租人 林屋主');
      expect(html).toContain('已確認');
      expect(html).toContain('已否認');
      expect(html).toContain('2026-11-30 10:30');
      expect(html).toContain('2026-11-30 11:00');
      // 不能再操作
      expect(html).not.toContain('type="file"');
      expect(html).not.toContain('重發連結');
      expect(html).not.toContain('作廢連結');
      expect(html).not.toContain('操作');
      expect(html).not.toContain('傳錯檔');
    });
  }

  it('進行中的階段仍有操作欄，掃描檔摘要在待對方確認時也顯示', () => {
    const html = render(status('awaiting_confirmation', [seat()], { signing }));
    expect(html).toContain('操作');
    expect(html).toContain('重發連結');
    expect(html).toContain('2.0 MB');
  });

  it('不是草稿就讀一次，草稿不讀。輪詢只在簽署中且是紙本', () => {
    expect(shouldReadPaperStatus({ isDraft: false })).toBe(true);
    expect(shouldReadPaperStatus({ isDraft: true })).toBe(false);
    expect(shouldPollPaperStatus({ signing: true, isPaper: true })).toBe(true);
    expect(shouldPollPaperStatus({ signing: true, isPaper: false })).toBe(false);
    // 結案之後不輪詢
    expect(shouldPollPaperStatus({ signing: false, isPaper: true })).toBe(false);
  });
});

const PAPER_STAGE_LABELS_FOR_TEST = { completed: '對方已全部確認', declined: '對方已否認', voided: '已撤回' } as const;

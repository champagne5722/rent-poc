// @vitest-environment node
import { createElement } from 'react';
import { renderToStaticMarkup } from 'react-dom/server';
import { App as AntApp } from 'antd';
import { describe, expect, it, vi } from 'vitest';
import { OWNER_NOTICE_RECORD_TEXT, OWNER_NOTICE_TEXT } from '@/lib/labels/lease-family-labels';
import type { SubleaseOwnerNoticeRecord, SubleaseOwnerNoticeStatus } from '@/lib/sublease-owner-notice/reads';
import type { RecordState } from './NoticeRecordAction';
import { SubleaseOwnerNoticePanelBody, type NoticeLoad, type ResendState } from './SubleaseOwnerNoticePanel';

// 案件詳情的「通知屋主」區塊（MIL-211 畫面段甲）：已寄出、失敗、不適用、補寄被限流。
// 專案沒有 DOM 測試環境，用 react-dom/server 輸出標記檢查畫面。ConfirmButton 換成會把屬性寫成 data 屬性的替身，才看得到確認視窗的文字。

vi.mock('../inspection/ConfirmButton', async () => {
  const { createElement: h } = await import('react');
  return {
    default: (props: { label: string; title: string; body: string; okText: string; cancelText: string; disabled?: boolean; loading: boolean; error?: string | null }) =>
      h(
        'button',
        {
          type: 'button',
          'data-confirm': 'true',
          'data-title': props.title,
          'data-body': props.body,
          'data-ok': props.okText,
          'data-cancel': props.cancelText,
          'data-disabled': String(props.disabled === true),
          'data-loading': String(props.loading),
          'data-error': props.error ?? '',
        },
        props.label,
      ),
  };
});

const notice = (over: Partial<SubleaseOwnerNoticeRecord> = {}): SubleaseOwnerNoticeRecord => ({
  id: '01HZ0000000000000000000001',
  origin: 'contract_completed',
  queuedAt: '2026-12-01T01:00:00.000Z',
  sentAt: '2026-12-01T01:00:05.000Z',
  delivery: 'sent',
  failureReason: null,
  recipientEmail: 'owner@example.com',
  subject: '轉租通知主旨',
  bodyText: '次承租人：李小姐\n通訊地址：台北市某路 1 號',
  ...over,
});

const data = (over: Partial<SubleaseOwnerNoticeStatus> = {}): SubleaseOwnerNoticeStatus => ({
  applicable: true,
  completedOn: '2026-12-01',
  dueOn: '2026-12-31', state: 'pending', channel: 'electronic',
  notified: false,
  hasOwner: true,
  ownerCanReceiveEmail: true,
  resendRecipient: 'owner@example.com',
  externalRecord: null,
  notices: [],
  ...over,
});

const idle: ResendState = { busy: false, failure: null, onResend: async () => true };
const idleRecord: RecordState = { busy: false, failure: null, onSubmit: async () => true, onDismissFailure: () => undefined };

function render(load: NoticeLoad, options: { canSend?: boolean; canRecord?: boolean; resend?: Partial<ResendState>; today?: string } = {}): string {
  const html = renderToStaticMarkup(
    createElement(AntApp, null, createElement(SubleaseOwnerNoticePanelBody, {
        caseId: '01HZ0000000000000000000009',
        load,
        canSend: options.canSend ?? true,
        canRecord: options.canRecord ?? true,
        resend: { ...idle, ...options.resend },
        record: idleRecord,
        today: options.today ?? '2026-12-05',
      })),
  );
  return html.replace(/&quot;/g, '"').replace(/&amp;/g, '&');
}

const ready = (over: Partial<SubleaseOwnerNoticeStatus> = {}): NoticeLoad => ({ status: 'ready', data: data(over) });

describe('不適用或讀不到', () => {
  it('applicable 是假：整塊不顯示', () => {
    expect(render(ready({ applicable: false, completedOn: null, dueOn: null }))).not.toContain(OWNER_NOTICE_TEXT.title);
  });

  it('GET 回 404（不是主辦組織、沒有權限）：整塊不顯示', () => {
    expect(render({ status: 'hidden' })).not.toContain(OWNER_NOTICE_TEXT.title);
  });

  it('網路失敗或伺服器錯誤：顯示固定說明', () => {
    expect(render({ status: 'error' })).toContain(OWNER_NOTICE_TEXT.loadFailed);
  });

  it('載入中：只有標題，沒有狀態文字', () => {
    const html = render({ status: 'loading' });
    expect(html).toContain(OWNER_NOTICE_TEXT.title);
    expect(html).not.toContain(OWNER_NOTICE_TEXT.resendButton);
  });
});

describe('錨點（待辦連結的目的地，#1086）', () => {
  it('載入中、讀取失敗、已就緒三種畫面都帶 id=sublease-owner-notice', () => {
    expect(render({ status: 'loading' })).toContain('id="sublease-owner-notice"');
    expect(render({ status: 'error' })).toContain('id="sublease-owner-notice"');
    expect(render(ready({ notices: [notice()] }))).toContain('id="sublease-owner-notice"');
  });
});

describe('已寄出', () => {
  const sent = ready({ notified: true, notices: [notice()] });
  const html = render(sent);

  it('寫「已寄出通知」與寄出時間，不寫「已完成法定通知」', () => {
    expect(html).toContain('已寄出通知，最近一次寄出時間 2026-12-01 09:00。');
    expect(html).not.toContain('法定通知');
  });

  it('列出簽完日、通知期限與寄送紀錄，信件原文用收合的 details', () => {
    expect(html).toContain('2026-12-01');
    expect(html).toContain('2026-12-31');
    expect(html).toContain(OWNER_NOTICE_TEXT.originLabel.contract_completed);
    expect(html).toContain('owner@example.com');
    expect(html).toMatch(/<details[^>]*>\s*<summary>信件原文<\/summary>/);
    expect(html).not.toMatch(/<details[^>]* open/);
  });

  it('有寫入權限：補寄按鈕附確認視窗，確認視窗寫明信中含次承租人資料與每日上限', () => {
    expect(html).toContain('data-confirm="true"');
    expect(html).toContain(`data-title="${OWNER_NOTICE_TEXT.resendConfirmTitle}"`);
    expect(html).toContain('次承租人的姓名與通訊地址');
    expect(html).toContain('24 小時內最多補寄 3 次');
    expect(html).toContain('data-disabled="false"');
  });

  it('沒有寫入權限：不顯示補寄按鈕', () => {
    expect(render(sent, { canSend: false })).not.toContain(OWNER_NOTICE_TEXT.resendButton);
  });
});

describe('尚未寄出', () => {
  it('期限內：顯示期限', () => {
    expect(render(ready())).toContain(OWNER_NOTICE_TEXT.notYet('2026-12-31'));
  });

  it('逾期：用錯誤提示，附補寄按鈕', () => {
    const html = render(ready(), { today: '2027-01-02' });
    expect(html).toContain(OWNER_NOTICE_TEXT.overdue('2026-12-31'));
    expect(html).toContain('ant-alert-error');
    expect(html).toContain(OWNER_NOTICE_TEXT.resendButton);
  });

  it('已排入未寄出：說明已排入寄送，紀錄列寫排入時間', () => {
    const html = render(ready({ notices: [notice({ sentAt: null })] }));
    expect(html).toContain(OWNER_NOTICE_TEXT.queuedOnly);
    expect(html).toContain('排入時間 2026-12-01 09:00，尚未寄出');
  });
});

describe('沒有能收到通知的屋主', () => {
  it('警示請另以書面通知屋主，補寄按鈕停用', () => {
    const html = render(ready({ ownerCanReceiveEmail: false }));
    expect(html).toContain(OWNER_NOTICE_TEXT.noOwner);
    expect(html).toContain('ant-alert-warning');
    expect(html).toContain('data-disabled="true"');
  });
});

describe('記錄書面通知（MIL-259）', () => {
  const RECORD_BUTTON = `<span>${OWNER_NOTICE_RECORD_TEXT.button}</span>`;
  const external = { id: 'x', notifiedOn: '2026-12-03', method: 'hand_delivery_signed' as const, note: '當面交給屋主本人', hasEvidence: true, evidenceName: '簽收單.pdf', recordedAt: '2026-12-04T01:00:00.000Z' };

  it('有權限、還沒記錄：顯示「記錄書面通知」入口', () => {
    expect(render(ready())).toContain(RECORD_BUTTON);
    expect(render(ready({ ownerCanReceiveEmail: false }))).toContain(RECORD_BUTTON);
  });

  it('沒有記錄的權限：不顯示入口', () => {
    expect(render(ready(), { canRecord: false })).not.toContain(RECORD_BUTTON);
  });

  it('已記錄：寫「已記錄書面通知」與日期，列出方式、備註、憑證下載，不再顯示入口，不寫「已送達」', () => {
    const html = render(ready({ notified: true, externalRecord: external }));
    expect(html).toContain('已記錄書面通知，通知日期 2026-12-03。');
    expect(html).toContain(OWNER_NOTICE_RECORD_TEXT.recordedHelp);
    expect(html).toContain('當面交付並簽收');
    expect(html).toContain('當面交給屋主本人');
    expect(html).toContain('下載 簽收單.pdf');
    expect(html).toContain('/api/cases/01HZ0000000000000000000009/sublease-owner-notice/evidence');
    expect(html).not.toContain(RECORD_BUTTON);
    expect(html).not.toContain('已送達');
  });

  it('已記錄、沒有備註與憑證：寫沒有備註、沒有附憑證', () => {
    const html = render(ready({ notified: true, externalRecord: { ...external, note: null, hasEvidence: false, evidenceName: null } }));
    expect(html).toContain(OWNER_NOTICE_RECORD_TEXT.recordNoNote);
    expect(html).toContain(OWNER_NOTICE_RECORD_TEXT.recordNoEvidence);
  });

  it('屋主收不到 email 又已記錄：不再顯示沒有屋主的警示', () => {
    const html = render(ready({ ownerCanReceiveEmail: false, notified: true, externalRecord: external }));
    expect(html).not.toContain(OWNER_NOTICE_TEXT.noOwner);
  });
});

describe('補寄的狀態', () => {
  it('送出中：按鈕 loading，防連點', () => {
    expect(render(ready(), { resend: { busy: true } })).toContain('data-loading="true"');
  });

  it('被限流（429）：固定文字傳給確認視窗，頁面上不重複顯示', () => {
    const html = render(ready(), { resend: { failure: '24 小時內最多補寄 3 次，已達上限，請稍後再試。' } });
    expect(html).toContain('data-error="24 小時內最多補寄 3 次，已達上限，請稍後再試。"');
    expect(html).not.toContain('ant-alert-error');
  });
});

describe('稱謂與個資', () => {
  it('畫面文字不印甲方、乙方', () => {
    expect(render(ready({ notified: true, notices: [notice()] }))).not.toMatch(/甲方|乙方/);
  });
});

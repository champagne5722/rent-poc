// @vitest-environment node
import { describe, expect, it } from 'vitest';
import { PROXY_REQUEST_TEXT as T } from '@/lib/labels/proxy-request-labels';
import { PROXY_CHECK_FAILED_NEXT_STEP, PROXY_STAGE_LABEL } from '@/lib/proxy-requests/stage';
import {
  PROXY_NEW_HREF,
  proxyActions,
  proxyContactListHref,
  proxyDetailHref,
  proxyDisplay,
  proxyLinkIsOpen,
  proxyNeedsOwnerContact,
  proxyNextStep,
  proxyTag,
  type ProxyRequestView,
} from './proxy-request-view';

// 代辦申請業者端畫面的純函式（MIL-258 畫面段甲）：階段標籤、下一步、能做的動作、連結位址。

const ID = '01HZZZZZZZZZZZZZZZZZZZZZZZ';

const view = (extra: Partial<ProxyRequestView> = {}): ProxyRequestView => ({
  id: ID,
  kind: 'management',
  kind_label: '委託管理申請',
  stage: 'awaiting_owner',
  stage_label: PROXY_STAGE_LABEL.awaiting_owner,
  next_step: null,
  status: 'pending_owner',
  owner_name: '王小明',
  created_at: '2026-11-30T02:00:00.000Z',
  link_expires_at: '2026-12-07T02:00:00.000Z',
  link_revoked: false,
  has_transcript: true,
  ...extra,
});

describe('階段與顯示狀態', () => {
  it('四個階段各自對到階段名稱，名稱取自 stage.ts', () => {
    expect(proxyTag(view()).label).toBe('待屋主確認');
    expect(proxyTag(view({ stage: 'checking', stage_label: PROXY_STAGE_LABEL.checking })).label).toBe('屋主已確認，平台核對中');
    expect(proxyTag(view({ stage: 'check_failed', stage_label: PROXY_STAGE_LABEL.check_failed })).label).toBe('核對未通過');
    expect(proxyTag(view({ stage: 'submitted', status: 'accepted' })).label).toBe('已接受');
  });

  it('申請已失效時，不管階段是哪一個，都顯示已失效', () => {
    for (const stage of ['awaiting_owner', 'checking'] as const) {
      expect(proxyDisplay(view({ stage, status: 'expired' }))).toBe('expired');
      expect(proxyTag(view({ stage, status: 'expired' })).label).toBe('已失效');
    }
  });

  it('只有待屋主確認而且沒失效時，連結才是開著的', () => {
    expect(proxyLinkIsOpen(view())).toBe(true);
    expect(proxyLinkIsOpen(view({ status: 'expired' }))).toBe(false);
    expect(proxyLinkIsOpen(view({ stage: 'checking' }))).toBe(false);
    expect(proxyLinkIsOpen(view({ stage: 'check_failed' }))).toBe(false);
    expect(proxyLinkIsOpen(view({ stage: 'submitted', status: 'accepted' }))).toBe(false);
  });
});

describe('能做的動作', () => {
  it('待屋主確認、有謄本、連結有效：能重發與作廢，不能傳謄本', () => {
    expect(proxyActions(view())).toEqual({ upload: false, reissue: true, revoke: true, recreate: false, openRequest: false, contact: false });
  });

  it('待屋主確認、還沒代傳謄本：只能傳謄本。連結從未顯示，所以不顯示重發與作廢', () => {
    expect(proxyActions(view({ has_transcript: false }))).toEqual({ upload: true, reissue: false, revoke: false, recreate: false, openRequest: false, contact: false });
  });

  it('連結已作廢：只能重發，不能再作廢', () => {
    expect(proxyActions(view({ link_revoked: true }))).toEqual({ upload: false, reissue: true, revoke: false, recreate: false, openRequest: false, contact: false });
  });

  it('屋主已確認、平台核對中：沒有任何動作', () => {
    expect(proxyActions(view({ stage: 'checking' }))).toEqual({ upload: false, reissue: false, revoke: false, recreate: false, openRequest: false, contact: false });
  });

  it('核對未通過與已失效：出口是重新建立', () => {
    expect(proxyActions(view({ stage: 'check_failed' })).recreate).toBe(true);
    expect(proxyActions(view({ status: 'expired' })).recreate).toBe(true);
    expect(proxyActions(view({ status: 'expired' })).reissue).toBe(false);
  });

  it('已送出：到一般申請的詳情頁', () => {
    expect(proxyActions(view({ stage: 'submitted', status: 'pending_practice' }))).toEqual({
      upload: false,
      reissue: false,
      revoke: false,
      recreate: false,
      openRequest: true,
      contact: false,
    });
  });
});

describe('下一步', () => {
  it('待屋主確認：業者把連結交給屋主', () => {
    const next = proxyNextStep(view());
    expect(next.headline).toBe(T.nextAwaitingHeadline);
    expect(next.owner).toBe(T.ownerPractice);
  });

  it('沒有謄本時先請業者傳謄本，連結已作廢時請業者重發', () => {
    expect(proxyNextStep(view({ has_transcript: false })).headline).toBe(T.nextNoTranscriptHeadline);
    expect(proxyNextStep(view({ link_revoked: true })).headline).toBe(T.nextRevokedHeadline);
  });

  it('核對中：負責人是平台，不需要業者處理', () => {
    const next = proxyNextStep(view({ stage: 'checking' }));
    expect(next.owner).toBe(T.ownerPlatform);
    expect(next.detail).toContain('不需要你處理');
  });

  it('核對未通過：用 API 回的固定下一步，沒有時用 stage.ts 的常數', () => {
    expect(proxyNextStep(view({ stage: 'check_failed', next_step: '固定說明' })).detail).toBe('固定說明');
    expect(proxyNextStep(view({ stage: 'check_failed', next_step: null })).detail).toBe(PROXY_CHECK_FAILED_NEXT_STEP);
  });

  it('已送出：由業者接手處理這一筆申請', () => {
    expect(proxyNextStep(view({ stage: 'submitted' }))).toEqual({ headline: T.nextSubmittedHeadline, owner: T.ownerPractice, detail: T.nextSubmittedDetail, tone: 'success' });
  });

  it('已失效：說明資料已清除，出口是重新建立', () => {
    const next = proxyNextStep(view({ status: 'expired' }));
    expect(next.headline).toBe(T.nextExpiredHeadline);
    expect(next.detail).toContain('已清除');
  });
});

describe('連結位址', () => {
  it('已送出之後，查看連到一般申請的詳情頁，其餘連到代辦申請的進度頁', () => {
    expect(proxyDetailHref(view({ stage: 'submitted', status: 'accepted' }))).toBe(`/requests/${ID}`);
    expect(proxyDetailHref(view())).toBe(`/requests/proxy/${ID}`);
    expect(proxyDetailHref(view({ status: 'expired' }))).toBe(`/requests/proxy/${ID}`);
    expect(proxyDetailHref(view({ stage: 'check_failed' }))).toBe(`/requests/proxy/${ID}`);
  });

  it('建立頁在申請列表的路徑底下，選單高亮申請', () => {
    expect(PROXY_NEW_HREF).toBe('/requests/proxy/new');
  });
});

describe('請屋主補填三項（MIL-265）', () => {
  it('屋主已確認但缺三項（舊申請）：不論階段，都能請屋主補填', () => {
    expect(proxyActions(view({ stage: 'checking', owner_contact: 'missing' })).contact).toBe(true);
    expect(proxyActions(view({ stage: 'submitted', status: 'accepted', owner_contact: 'missing' })).contact).toBe(true);
  });

  it('已填、不需要、還沒確認、申請已結束：沒有補填的動作', () => {
    for (const owner_contact of ['filled', 'not_needed', 'awaiting', 'closed'] as const) {
      expect(proxyActions(view({ owner_contact })).contact).toBe(false);
    }
    expect(proxyActions(view()).contact).toBe(false);
  });
});

describe('申請列表的「補填」連結（MIL-265、#1579）', () => {
  it('屋主確認過而且真的缺三項：連到進度頁', () => {
    expect(proxyContactListHref(view({ stage: 'submitted', status: 'pending_practice', owner_contact: 'missing' }))).toBe(`/requests/proxy/${ID}`);
    expect(proxyContactListHref(view({ stage: 'checking', owner_contact: 'missing' }))).toBe(`/requests/proxy/${ID}`);
  });

  it('屋主已填完：列表沒有補填連結，就算已送出的委託管理申請', () => {
    expect(proxyContactListHref(view({ stage: 'submitted', status: 'pending_practice', owner_contact: 'filled' }))).toBeNull();
    expect(proxyContactListHref(view({ stage: 'submitted', status: 'accepted', owner_contact: 'filled' }))).toBeNull();
  });

  it('不需要、還沒確認、申請已結束、列表沒帶狀態：沒有連結', () => {
    for (const owner_contact of ['not_needed', 'awaiting', 'closed', undefined] as const) {
      expect(proxyContactListHref(view({ stage: 'submitted', status: 'pending_practice', owner_contact })), String(owner_contact)).toBeNull();
    }
    expect(proxyContactListHref(view({ kind: 'master_lease', stage: 'submitted', status: 'pending_practice' }))).toBeNull();
  });

  it('列表的連結與進度頁的動作用同一個條件：每一種組合都一致', () => {
    const stages = ['awaiting_owner', 'checking', 'check_failed', 'submitted'] as const;
    const statuses = ['pending_owner', 'pending_practice', 'accepted', 'expired'] as const;
    const states = ['not_needed', 'awaiting', 'filled', 'missing', 'closed', undefined] as const;
    for (const stage of stages) {
      for (const status of statuses) {
        for (const owner_contact of states) {
          const v = view({ stage, status, owner_contact });
          expect(proxyContactListHref(v) !== null, `${stage}/${status}/${String(owner_contact)}`).toBe(proxyActions(v).contact);
          expect(proxyNeedsOwnerContact(v)).toBe(proxyActions(v).contact);
        }
      }
    }
  });
});

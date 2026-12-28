'use client';

import type { ReactNode } from 'react';
import { useSearchParams } from 'next/navigation';
import DashboardDetailTemplate, { type DetailState } from '@/components/reui/templates/DashboardDetailTemplate';
import { useOfficialSidebar } from '@/components/shell/use-official-sidebar';
import CaseAbandon from './CaseAbandon';
import CaseBrokering from './CaseBrokering';
import CaseCoOwnerConsent from './CaseCoOwnerConsent';
import CaseConsentDelivery from './CaseConsentDelivery';
import CaseDocumentActions from './CaseDocumentActions';
import CaseLessorNotice from './CaseLessorNotice';
import CaseMainActions, { hasPrimaryAction } from './CaseMainActions';
import CaseMandateEnd from './CaseMandateEnd';
import CaseRelease, { CaseOwnerActions } from './CaseRelease';
import { PendingCancelPeriods } from './settlement/CaseCancelPeriods';
import CaseMembers from './CaseMembers';
import { CASE_DETAIL_TEXT, caseDetailBlocks, type CaseDetailLinks } from '@/lib/case-detail/detail-blocks';
import type { CaseDetailItem, CaseDetailView } from '@/lib/case-detail/view';
import type { CaseTabKey } from '@/lib/case-detail-tabs';
import { CASE_TAB_PARAM } from '@/lib/case-detail/tabs';
import { NAV_LABEL, backTo } from '@/lib/nav/labels';

// 正式的案件詳情（#874、#1394）：使用者 2026-12-24 認可的案件詳情原型（#1128 留言 8024045878，ADR-0119 決議 8）接上真實資料。
// 畫面元件和原型同一組：官方外框（sidebar-07）、詳情頁版型 DashboardDetailTemplate、畫面資料 caseDetailBlocks（lib/case-detail/detail-blocks.ts）。
// 由上而下：頁首（標題、狀態、一行脈絡、右端至多一個主要動作）、下一步、屬性、頁籤。下一步只寫要做什麼，不寫現在輪到誰。
// 和原型的差別只有三件：沒有「原型，假資料」標示、沒有切換狀況的按鈕、內容是真實資料（側欄與麵包屑是真實的選單與登入身分）。
// 動作與頁籤內容沿用原本的元件，功能與權限判斷不變（內部排版在下一張票整理）：
//   頁首：下一步那一項合約的送簽或複製為新草稿（#945）。撤回與送簽前還差的項目放在那一項文件的列底下（找不到那一列時放在概況最後一段的最前面）。
//   文件項目列：重送附件二、送簽不動產說明書、下載、撤回（#1047、#1084），只給主辦組織。
//   概況最後：共有人同意（#1052）、轉租同意確認書的交付（#1051）、通知出租人（#1050）、委託租賃的經紀（#1048）、案件成員（#966）、
//   終止委託（#1044）、放棄案件（#1049，危險動作放最後）。只給主辦組織的區塊在別的組織的成員看不到。
//   其他頁籤：帳務、點交與修繕、結算（case-panes.tsx），沒有內容的頁籤不顯示。
// 步驟、前提、文件項目與進度由案件模型推導後放在 detail 上（lib/case-detail），這裡不自己判斷。
// 這一頁用官方外框的登記在 lib/design-system/official-shell.ts（做法見 docs/agents/ui.md 的「正式頁登記使用官方外框」）。

const CASES = { label: NAV_LABEL.cases, href: '/cases' };
const BACK = { label: backTo(NAV_LABEL.cases), href: '/cases' };

const LINKS: CaseDetailLinks = {
  caseHref: (id) => `/cases/${encodeURIComponent(id)}`,
  documentHref: (id) => `/contracts/${encodeURIComponent(id)}`,
  tabHref: (key) => `?${CASE_TAB_PARAM}=${key}`,
};

export type CaseDetailPanes = Partial<Record<Exclude<CaseTabKey, 'overview'>, ReactNode>>;

export type CaseDetailNextProps =
  | {
      detail: CaseDetailView;
      /**
       * 概況以外的頁籤內容（#1046）：帳務、點交與修繕、結算放 #1040 到 #1044 的畫面。
       * 沒有傳內容的頁籤不顯示，也不掛載。只有概況時不畫頁籤列。
       */
      panes?: CaseDetailPanes;
      status?: undefined;
    }
  | {
      detail?: undefined;
      panes?: undefined;
      /** 載入中（loading.tsx）、載入失敗、找不到案件、沒有權限。 */
      status: 'loading' | 'error' | 'not_found' | 'forbidden';
      /** 載入失敗時「重新載入」回到的案件。 */
      caseId?: string;
    };

function stateOf(status: 'loading' | 'error' | 'not_found' | 'forbidden', caseId?: string): { title: string; state: DetailState } {
  switch (status) {
    case 'loading':
      return { title: CASE_DETAIL_TEXT.title, state: { kind: 'loading' } };
    case 'error':
      return { title: CASE_DETAIL_TEXT.title, state: { kind: 'error', text: CASE_DETAIL_TEXT.error, retry: { label: '重新載入', href: caseId ? LINKS.caseHref(caseId) : CASES.href } } };
    case 'not_found':
      return { title: CASE_DETAIL_TEXT.missingTitle, state: { kind: 'unavailable', title: CASE_DETAIL_TEXT.missingTitle, text: CASE_DETAIL_TEXT.missing, back: BACK } };
    case 'forbidden':
      return { title: CASE_DETAIL_TEXT.title, state: { kind: 'unavailable', title: CASE_DETAIL_TEXT.title, text: CASE_DETAIL_TEXT.forbidden, back: BACK } };
  }
}

/** 概況最後的區塊，順序和原本的正式頁相同。 */
function OverviewExtra({ detail, mainActions }: { detail: CaseDetailView; mainActions?: ReactNode }) {
  const host = (detail.scope ?? 'host') === 'host';
  return (
    <>
      {mainActions}
      {/* 共有人同意（#1052）：屋主主辦的案件在這裡處理，業者主辦的案件只顯示有沒有完成與原因。上傳按鈕在下一步沒有別的主要動作時才是 primary */}
      {detail.coOwnerConsent && <CaseCoOwnerConsent view={detail.coOwnerConsent} primary={!detail.mainAction} />}
      {/* 轉租同意確認書的交付（#1051）：送簽時先交給承租人，簽完生效後才通知出租人 */}
      {host && detail.consentDelivery && <CaseConsentDelivery caseId={detail.id} view={detail.consentDelivery} />}
      {host && detail.lessorNotice && <CaseLessorNotice caseId={detail.id} notice={detail.lessorNotice} />}
      {host && detail.brokering && <CaseBrokering caseId={detail.id} brokering={detail.brokering} />}
      {detail.members && (
        <CaseMembers
          caseId={detail.id}
          members={detail.members}
          canAddCoLessee={detail.canAddCoLessee === true}
          canCorrectEmail={detail.canCorrectMemberEmail === true}
          consent={detail.consentDelivery?.applicable === true ? detail.consentDelivery : null}
        />
      )}
      {/* 結束此案件（#1784）：退租中、委託已失效。還有沒取消的應收期別而且輪到管理員代屋主取消時，上面多一區取消（元件自己讀 API 判定） */}
      {host && detail.release && (
        <>
          <PendingCancelPeriods caseId={detail.id} />
          <CaseRelease caseId={detail.id} view={detail.release} />
        </>
      )}
      {/* 屋主的入口（#1784）：出租人在退租中與結算中。輪到屋主取消時這一頁就能取消（元件自己讀 API 判定），結束與結算到屋主的案件頁 */}
      {!host && detail.ownerActions && (
        <>
          <PendingCancelPeriods caseId={detail.id} />
          <CaseOwnerActions href={detail.ownerActions.href} />
        </>
      )}
      {host && detail.mandateEnd && <CaseMandateEnd caseId={detail.id} view={detail.mandateEnd} />}
      {host && detail.abandon && <CaseAbandon caseId={detail.id} view={detail.abandon} />}
    </>
  );
}

export default function CaseDetailNext(props: CaseDetailNextProps) {
  const { sidebar } = useOfficialSidebar();
  const searchParams = useSearchParams();
  if (!props.detail) {
    const { title, state } = stateOf(props.status, props.caseId);
    return <DashboardDetailTemplate title={title} state={state} sidebar={sidebar} parent={CASES} />;
  }
  const { detail, panes = {} } = props;
  const host = (detail.scope ?? 'host') === 'host';
  const main = host ? detail.mainAction : undefined;
  // 文件項目列上的操作只給主辦組織（#1047）；下一步那一項合約的撤回與還差的項目放在它自己的列底下
  const itemExtra = (item: CaseDetailItem): ReactNode => {
    const documentAction = detail.documentActions?.[item.requirementKey];
    const own = main && item.documentId === main.contractId;
    if (!documentAction && !own) return undefined;
    return (
      <>
        {documentAction && <CaseDocumentActions caseId={detail.id} action={documentAction} />}
        {own && <CaseMainActions action={main} part="secondary" />}
      </>
    );
  };
  // 下一步那一項不在文件項目裡時（資料不一致），撤回與還差的項目放在概況最後一段的最前面，不讓動作消失
  const ownRow = main !== undefined && [...detail.signingItems, ...detail.otherItems].some((item) => item.documentId === main.contractId);
  const blocks = caseDetailBlocks(detail, searchParams?.get(CASE_TAB_PARAM) ?? undefined, LINKS, {
    mainAction: main && hasPrimaryAction(main) ? <CaseMainActions action={main} part="primary" /> : undefined,
    itemExtra,
    overviewExtra: <OverviewExtra detail={detail} mainActions={main && !ownRow ? <CaseMainActions action={main} part="secondary" /> : undefined} />,
    panes: host ? panes : {},
  });
  return <DashboardDetailTemplate title={detail.title} sidebar={sidebar} parent={CASES} {...blocks} />;
}

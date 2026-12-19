import { describe, expect, it } from 'vitest';
import { listFiles, isUiStructureExempt, readRepoFile, stripComments } from './source-scan';

// K1：頁面最外層是共用版型（backoffice-ui 的 references/checklist.md）。
// 守門測試讀原始碼，用明列的清單，不解析匯入：每個後台 page.tsx 對應它的主元件，
// 主元件必須用到下面其中一個共用版型。清單外多出一個後台頁面時，測試失敗，逼人補清單。
// 限制：測試只保證主元件有用到共用版型，不保證它在最外層；「在最外層」仍要人看。
// 公開連結頁、登入頁、承租人端、屋主端、設計頁與 demo 頁不在範圍，清單在 eslint.config.mjs 的 uiStructureExempt。

/**
 * 共用版型：頁首（PageHeader）加列表、詳情、設定、精靈的外框。表單頁以 PageHeader 開頭。
 * 新框架（shadcn/ui 加 ReUI）的頁面用 WorkspaceFrame（工作區加屬性欄）或 ReuiRoot（自己的列表外框，例如物件列表）當最外層（#832）。
 * 列表用共用的列表工作區 ListWorkspace（#849、#871）。
 */
const SHELLS = ['ListPage', 'DetailPage', 'SettingsPage', 'PageHeader', 'WorkspaceFrame', 'ReuiRoot', 'ListWorkspace'] as const;

/** 後台 page.tsx 與它的主元件。沒有權限與找不到的分支用 NoAccess 等元件，不在這裡檢查。 */
const ADMIN_PAGES: ReadonlyArray<readonly [page: string, mains: readonly string[]]> = [
  ['src/app/(workbench)/page.tsx', ['src/components/Workbench.tsx', 'src/components/my-todo/MyTodo.tsx']],
  ['src/app/cases/(list)/page.tsx', ['src/components/CaseList.tsx', 'src/components/case-list/CaseListNext.tsx']],
  ['src/app/cases/[id]/(detail)/page.tsx', ['src/components/CaseDetail.tsx', 'src/components/case-detail/CaseDetailNext.tsx']],
  ['src/app/contracts/(list)/page.tsx', ['src/components/ContractList.tsx']],
  ['src/app/contracts/[id]/(detail)/page.tsx', ['src/components/ContractDetail.tsx', 'src/components/contract-doc/ContractDocNext.tsx']],
  ['src/app/contracts/[id]/attachments/[annex]/page.tsx', ['src/components/contract-annex/ContractAnnexNext.tsx']],
  ['src/app/contracts/[id]/edit/page.tsx', ['src/components/ContractWizard.tsx']],
  ['src/app/contracts/new/page.tsx', ['src/app/contracts/new/NewContractWizard.tsx']],
  ['src/app/desk/(list)/page.tsx', ['src/components/DeskQueue.tsx']],
  ['src/app/desk/co-owner-consents/[id]/page.tsx', ['src/components/CoOwnerConsentReviewPanel.tsx']],
  ['src/app/desk/items/[id]/page.tsx', ['src/components/CredentialReviewPanel.tsx', 'src/components/DeskItemPanel.tsx']],
  ['src/app/desk/ownership/[id]/page.tsx', ['src/components/OwnershipReviewPanel.tsx']],
  ['src/app/inquiries/(list)/page.tsx', ['src/components/InquiryList.tsx']],
  ['src/app/inquiries/[id]/(detail)/page.tsx', ['src/components/InquiryDetail.tsx']],
  ['src/app/notifications/(list)/page.tsx', ['src/components/NotificationList.tsx']],
  ['src/app/payment-accounts/(list)/page.tsx', ['src/components/PaymentAccountList.tsx']],
  ['src/app/practice/(page)/page.tsx', ['src/components/PracticePanel.tsx']],
  ['src/app/practitioner/(page)/page.tsx', ['src/components/PractitionerPanel.tsx']],
  ['src/app/properties/(list)/page.tsx', ['src/components/property-list/PropertyList.tsx', 'src/components/RegistrationsPage.tsx', 'src/components/asset-list/AssetListNext.tsx']],
  ['src/app/properties/[id]/(detail)/page.tsx', ['src/components/PropertyDetail.tsx', 'src/components/asset-detail/AssetDetailNext.tsx']],
  ['src/app/properties/new/page.tsx', ['src/components/PropertyNewPage.tsx']],
  ['src/app/registrations/[id]/page.tsx', ['src/components/RegistrationDetail.tsx']],
  ['src/app/requests/(list)/page.tsx', ['src/components/mandate-requests/RequestList.tsx']],
  [
    'src/app/requests/[id]/(detail)/page.tsx',
    ['src/components/mandate-requests/OwnerRequestDetail.tsx', 'src/components/mandate-requests/PracticeRequestDetail.tsx'],
  ],
  ['src/app/requests/new/page.tsx', ['src/components/mandate-requests/RequestNewPage.tsx']],
  ['src/app/requests/proxy/[id]/page.tsx', ['src/components/proxy-requests/ProxyRequestDetail.tsx']],
  ['src/app/requests/proxy/new/page.tsx', ['src/components/proxy-requests/ProxyRequestNewPage.tsx']],
  ['src/app/settings/members/(list)/page.tsx', ['src/components/MembersPanel.tsx']],
];

const basename = (path: string) => path.split('/').pop()!.replace(/\.tsx$/, '');

describe('K1 頁面最外層是共用版型', () => {
  it('清單涵蓋每一個後台頁面：多出一個 page.tsx 時，把它與主元件補進 ADMIN_PAGES', () => {
    const adminPages = listFiles('src/app', (p) => p.endsWith('/page.tsx')).filter((p) => !isUiStructureExempt(p));
    const listed = ADMIN_PAGES.map(([page]) => page);
    const missing = adminPages.filter((p) => !listed.includes(p));
    expect(missing, `K1：這些後台頁面不在 ADMIN_PAGES：${missing.join('、')}。改法：補進清單並指定主元件，見 backoffice-ui 的「頁面類型」。`).toEqual([]);
    const stale = listed.filter((p) => !adminPages.includes(p));
    expect(stale, `K1：這些清單項目對不到頁面，請從 ADMIN_PAGES 移除：${stale.join('、')}`).toEqual([]);
  });

  it('page.tsx 有匯入它的主元件（清單沒有過期）', () => {
    for (const [page, mains] of ADMIN_PAGES) {
      const source = readRepoFile(page);
      for (const main of mains) {
        expect(source, `K1：${page} 沒有用到主元件 ${basename(main)}`).toContain(basename(main));
      }
    }
  });

  it('每個主元件用到共用版型之一', () => {
    for (const [, mains] of ADMIN_PAGES) {
      for (const main of mains) {
        const source = stripComments(readRepoFile(main));
        const used = SHELLS.filter((shell) => new RegExp(`<${shell}[\\s/<>]`).test(source));
        expect(used.length, `K1 頁面最外層不是共用版型：${main}。改法：用 ${SHELLS.join('、')} 其中之一當最外層，見 backoffice-ui 的「頁面類型」。`).toBeGreaterThan(0);
      }
    }
  });
});

// 屋主端不在 ADMIN_PAGES 的範圍（OwnerShell 有自己的殼層），但屋主端的新版頁面（shadcn/ui 加 ReUI）同樣要用共用版型當最外層（#889）。
// 舊版的 OwnerOverview 仍在 uiStructureExempt；新版頁面逐頁補進這份清單。
const OWNER_NEXT_PAGES: ReadonlyArray<readonly [page: string, mains: readonly string[]]> = [
  ['src/app/owner/(overview)/page.tsx', ['src/components/asset-overview/AssetOverviewNext.tsx']],
];

describe('K1 屋主端的新版頁面', () => {
  it('page.tsx 有匯入主元件，主元件用到共用版型之一，而且不在豁免清單裡', () => {
    for (const [page, mains] of OWNER_NEXT_PAGES) {
      const source = readRepoFile(page);
      for (const main of mains) {
        expect(source, `K1：${page} 沒有用到主元件 ${basename(main)}`).toContain(basename(main));
        expect(isUiStructureExempt(main), `K1：${main} 在 uiStructureExempt 裡，新版頁面不得豁免`).toBe(false);
        const used = SHELLS.filter((shell) => new RegExp(`<${shell}[\\s/<>]`).test(stripComments(readRepoFile(main))));
        expect(used.length, `K1 頁面最外層不是共用版型：${main}`).toBeGreaterThan(0);
      }
    }
  });
});

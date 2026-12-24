// @vitest-environment node
import { createElement } from 'react';
import { renderToStaticMarkup } from 'react-dom/server';
import { describe, expect, it, vi } from 'vitest';
import type { CaseDetailView } from '@/lib/case-detail/view';
import { readRepoFile } from '@/lib/ui-structure/source-scan';
import CaseDetailNext from './CaseDetailNext';
import { CASE_KINDS, caseDetail, signingLease } from './test-fixtures';

// 新版案件詳情的畫面（#874）。資料與推導在 lib/case-detail 的測試，這裡檢查畫面有沒有把它們寫出來。資料用 test-fixtures.ts，不依賴示範資料。

// 官方外框讀目前的網址（側欄反白），頁籤讀網址的 tab 參數（#1394）
vi.mock('next/navigation', () => ({ useRouter: () => ({ push: () => undefined, refresh: () => undefined, replace: () => undefined }), usePathname: () => '/cases/C1', useSearchParams: () => new URLSearchParams() }));

const text = (html: string) => html.replace(/<[^>]+>/g, '|');
/** 一個分區：官方外觀的分區用標題的 id 命名（DashboardDetailTemplate 的 detail-<id>，#1394）。 */
const sectionOf = (html: string, id: string) => {
  const from = html.indexOf(`aria-labelledby="detail-${id}"`);
  // 找不到分區就失敗：回空字串的話，「不是連結」之類的檢查會自動通過
  expect(from, `找不到分區 detail-${id}`).toBeGreaterThanOrEqual(0);
  return html.slice(from, html.indexOf('</section>', from));
};
/** 內容區：官方外框的側欄與頁首不算（#1394）。 */
const content = (html: string) => {
  const from = html.indexOf('data-scroll-region="workspace"');
  // 找不到標記就失敗：否則 slice(-1) 只剩最後一個字元，後面「沒有編輯、撤回」的檢查會自動通過
  expect(from, '找不到內容區的標記 data-scroll-region="workspace"').toBeGreaterThanOrEqual(0);
  return html.slice(from);
};
const render = (detail: CaseDetailView) => renderToStaticMarkup(createElement(CaseDetailNext, { detail }));

describe('新版案件詳情', () => {
  it('麵包屑是「案件 › 這一件」，標題是資產名稱；沒有示範資料標示與示範帳號切換（#981）', () => {
    const detail = signingLease();
    const html = render(detail);
    expect(html).toMatch(/<a[^>]*href="\/cases"[^>]*>案件<\/a>/);
    expect(html).toContain(`>${detail.title}</h1>`);
    expect(text(html)).not.toContain('示範資料');
    expect(html).not.toContain('aria-label="示範帳號"');
    expect(html).not.toContain('account=');
    expect(text(html)).not.toMatch(/\b[LMPSR]-\d{2}[a-z]?\b/);
  });

  it('五種業務的案件都畫得出來：狀態、案件種類、主辦與文件項目', () => {
    for (const kind of CASE_KINDS) {
      const detail = caseDetail(kind, 'signing');
      const t = text(render(detail));
      expect(t, kind).toContain(`|${detail.stateLabel}|`);
      expect(t, kind).toContain(detail.caseName);
      for (const item of detail.signingItems) expect(t, `${kind} ${item.title}`).toContain(item.title);
    }
  });

  it('文件項目像子議題一列一項：寫出狀態與下一步，進度 n/m 寫在標題旁', () => {
    const detail = signingLease();
    const t = text(render(detail));
    expect(t).toContain('到簽約的文件項目');
    expect(t).toContain(`|${detail.progress.done}/${detail.progress.total}|`);
    for (const item of detail.signingItems) {
      expect(t).toContain(`|${item.statusLabel}|`);
      if (item.next) expect(t).toContain(item.next);
    }
  });

  it('有文件頁的項目一列連到文件頁，沒有文件頁的項目不能點（#875）', () => {
    const lease = signingLease();
    const html = render(lease);
    // 改寫（#1394）：官方外觀的分區用標題的 id 命名、一列是 role="listitem"，不是 aria-label 與 <li>
    const items = sectionOf(html, 'signing');
    const links = items.match(/<a\b[^>]*href="[^"]+"/g) ?? [];
    expect(links).toHaveLength(1);
    expect(links[0]).toContain(`href="/contracts/${lease.id}"`);
    // 共有人同意書還沒有文件頁，一列不是連結
    expect(items.match(/role="listitem"/g)!.length).toBeGreaterThan(1);
    // 沒有合約詳情資料的案件，一列都不是連結。這份資料只有「到簽約」一區（otherItems 是空的，沒有「選填與生效後」那一區），所以必須檢查 signing；
    // 有那一區時（other）也必須不是連結。sectionOf 找不到分區會失敗，所以 signing 不見時不會自動通過
    const draftHtml = render(caseDetail('lease', 'draft'));
    expect(sectionOf(draftHtml, 'signing')).not.toMatch(/href="\/contracts\//);
    if (draftHtml.includes('aria-labelledby="detail-other"')) expect(sectionOf(draftHtml, 'other')).not.toMatch(/href="\/contracts\//);
  });

  it('送簽之後的合約不得改寫、退回草稿或刪除：案件頁沒有這些動作，也沒有編輯的連結', () => {
    for (const state of ['signing', 'active', 'move_out', 'settling', 'closed', 'terminated', 'expired'] as const) {
      // 改寫（#1394）：官方外框的側欄與頁首有自己的按鈕（收合側欄、使用者選單），只看內容區
      const html = content(render(caseDetail('lease', state)));
      const controls = (html.match(/<(a|button)\b[^>]*>.*?<\/\1>/g) ?? []).join('');
      expect(text(controls), state).not.toMatch(/編輯|修改|改寫|退回草稿|刪除|撤回|繼續編輯/);
      expect(html, state).not.toMatch(/href="[^"]*\/edit/);
      for (const button of html.match(/<button\b[^>]*>/g) ?? []) expect(button, state).toMatch(/role="combobox"|aria-label="查看屬性"|aria-label="完成/);
    }
  });

  it('包租案件的結束狀態寫已結案', () => {
    expect(text(render(caseDetail('master_lease', 'closed')))).toContain('|已結案|');
  });

  it('前提：同一家業者的前提寫案件名稱、狀態與生效與否並附連結；別家業者只寫生效與否', () => {
    const detail = caseDetail('lease', 'active', {
      prerequisites: [
        { own: true, caseName: '委託管理案件', effective: true, stateLabel: '生效中', caseId: 'C-OWN-PRE' },
        { own: false, caseName: '委託租賃案件', effective: true },
      ],
    });
    const html = render(detail);
    const t = text(html);
    expect(t).toContain('前提案件');
    expect(html).toMatch(/<a[^>]*href="\/cases\/C-OWN-PRE"/);
    expect(t).toContain('|委託租賃案件|');
    expect(t).not.toContain('大城不動產經紀');
    // 別家業者的前提沒有連結
    expect(html.match(/href="\/cases\/[^"]+"/g)).toHaveLength(1);
  });

  it('被前提擋住的案件，標題下與項目都寫出等哪一件', () => {
    const base = caseDetail('lease', 'draft');
    const blocked: CaseDetailView = {
      ...base,
      nextStep: { headline: '等委託管理案件生效', owner: null, tone: 'warning' },
      signingItems: base.signingItems.map((i) => ({ ...i, status: 'blocked', statusLabel: '被擋住', next: '等委託管理案件生效', tone: 'todo' })),
    };
    const t = text(render(blocked));
    expect(t).toContain('等委託管理案件生效');
    expect(t).toContain('|被擋住|');
    expect(t).not.toContain('負責人：');
  });

  it('沒有要處理的文件項目時寫原因（已放棄的案件）', () => {
    const t = text(render(caseDetail('lease', 'aborted')));
    expect(t).toContain('案件已放棄');
    expect(t).toContain('沒有要處理的文件項目');
  });

  // 改寫（#1394）：詳情沒有右欄，屬性在「下一步」之下、頁籤之外（ADR-0119 決議 9），所以從屬性區（detail-facts）找，不從 <aside> 找
  it('屬性有狀態、步驟、案件種類、物件與主辦，在「下一步」之下', () => {
    const html = render(signingLease());
    const aside = html.slice(html.indexOf('data-slot="detail-facts"'));
    expect(html.indexOf('data-slot="detail-lead"')).toBeLessThan(html.indexOf('data-slot="detail-facts"'));
    for (const label of ['狀態', '步驟', '案件種類', '物件', '主辦', '到簽約的進度']) expect(text(aside)).toContain(`|${label}|`);
    expect(text(aside)).toContain('簽署（第 4／6 步）');
  });

  it('步驟、前提與進度不在畫面判斷：元件只讀推導好的值；不用 antd', () => {
    const src = readRepoFile('src/components/case-detail/CaseDetailNext.tsx');
    expect(src).not.toMatch(/deriveSpineStep|deriveDocumentItems|deriveBlockers|deriveSigningProgress|caseModel/);
    expect(src).not.toMatch(/from '(antd|@ant-design)/);
  });

  describe('資料庫的案件（#913）', () => {
    const item = (over: Partial<CaseDetailView['signingItems'][number]>): CaseDetailView['signingItems'][number] => ({
      requirementKey: 'lease.contract',
      title: '住宅租賃契約書',
      required: true,
      status: 'todo',
      statusLabel: '待準備',
      next: '準備這份文件',
      tone: 'current',
      documentId: null,
      ...over,
    });
    const real = (over: Partial<CaseDetailView> = {}): CaseDetailView => ({
      ...signingLease(),
      id: '01HZX0000000000000000000AB',
      prerequisites: [{ own: true, caseName: '委託管理案件', effective: false, stateLabel: '草稿', caseId: '01HZX0000000000000000000CD' }],
      signingItems: [item({ documentId: '01HZX0000000000000000000EF' })],
      otherItems: [],
      scope: 'host',
      ...over,
    });
    const renderReal = (detail: CaseDetailView) => renderToStaticMarkup(createElement(CaseDetailNext, { detail }));

    it('不標示範資料，沒有示範帳號選單', () => {
      const html = renderReal(real());
      expect(text(html)).not.toContain('示範資料');
      expect(html).not.toContain('aria-label="示範帳號"');
    });

    it('契約項目連到真實的合約編號，前提連到真實的案件編號，麵包屑不帶 account', () => {
      const html = renderReal(real());
      expect(html).toContain('href="/contracts/01HZX0000000000000000000EF"');
      expect(html).toContain('href="/cases/01HZX0000000000000000000CD"');
      expect(html).toMatch(/<a[^>]*href="\/cases"[^>]*>案件<\/a>/);
      expect(html).not.toContain('account=');
    });

    describe('案件成員（#966）', () => {
      const members = [
        { id: 'M1', relationLabel: '出租人', name: '王出租', email: 'lessor@example.com', joinedOn: '2026-12-01', active: true },
        { id: 'M2', relationLabel: '承租人', name: '李承租', email: 'lessee@example.com', joinedOn: '2026-12-02', active: true },
        { id: 'M3', relationLabel: '共同承租人', name: '張共同', email: null, joinedOn: '2026-12-03', active: false },
      ];
      const section = (html: string) => {
        const from = html.indexOf('aria-label="案件成員"');
        return from < 0 ? '' : html.slice(from, html.indexOf('</section>', from));
      };

      it('列出成員的關係、姓名與加入日，標題旁寫有效人數；已結束的標已結束', () => {
        const t = text(section(renderReal(real({ members }))));
        expect(t).toContain('案件成員');
        expect(t).toContain('|2|');
        for (const s of ['出租人', '王出租', '承租人', '李承租', 'lessor@example.com', '2026-12-01', '共同承租人', '張共同', '已結束']) expect(t, s).toContain(s);
      });

      it('能加入時有「加入共同承租人」，不能時沒有', () => {
        expect(text(section(renderReal(real({ members, canAddCoLessee: true }))))).toContain('加入共同承租人');
        expect(section(renderReal(real({ members, canAddCoLessee: false })))).not.toContain('加入共同承租人');
      });

      it('沒有成員也不能加入時不畫這一區；示範資料沒有成員資料也不畫', () => {
        expect(section(renderReal(real({ members: [], canAddCoLessee: false })))).toBe('');
        expect(section(renderReal(real()))).toBe('');
      });

      it('別的組織的成員只看到關係與姓名，沒有 email', () => {
        const html = renderReal(real({ scope: 'member', prerequisites: [], signingItems: [], otherItems: [], members: [{ ...members[1], email: null }] }));
        expect(text(section(html))).toContain('李承租');
        expect(section(html)).not.toContain('@');
      });
    });

    describe('簽署中的文件項目（#982）', () => {
      it('任何環境都沒有模擬簽署與模擬拒簽的按鈕', () => {
        const consent = item({ requirementKey: 'master_lease.sublease_consent', title: '附件二 轉租同意確認書', status: 'signing', statusLabel: '簽署中', next: '等簽署人簽署', tone: 'current' });
        const html = renderReal(real({ signingItems: [item({ documentId: '01HZX0000000000000000000EF' }), consent] }));
        expect(text(html)).toContain('附件二 轉租同意確認書');
        expect(html).not.toMatch(/模擬/);
        expect(html).not.toMatch(/<button\b[^>]*>[^<]*簽署/);
      });
    });

    it('別的組織的案件成員只看到概況，畫面寫出原因', () => {
      const t = text(renderReal(real({ scope: 'member', prerequisites: [], signingItems: [], otherItems: [] })));
      expect(t).toContain('文件項目由主辦組織處理');
      expect(t).not.toContain('沒有要處理的文件項目');
    });

    describe('案件成員的合約文件區（#952）', () => {
      it('有非草稿合約時列出連結，指向文件頁；有連結時不再寫「由主辦組織處理」', () => {
        const html = renderReal(real({ scope: 'member', prerequisites: [], signingItems: [], otherItems: [], memberDocuments: [{ contractId: 'C123', title: '住宅包租契約', statusLabel: '簽署中' }] }));
        expect(html).toContain('href="/contracts/C123"');
        expect(text(html)).toContain('住宅包租契約');
        expect(text(html)).not.toContain('文件項目由主辦組織處理');
      });

      it('沒有可開的合約時沒有這一區', () => {
        const html = renderReal(real({ scope: 'member', prerequisites: [], signingItems: [], otherItems: [], memberDocuments: [] }));
        expect(html).not.toContain('/contracts/');
      });
    });
  });

  describe('期限的依據（#900）', () => {
    const basis = {
      label: '簽約前審閱期',
      origin: 'statutory' as const,
      originLabel: '依法規' as const,
      legalBasis: ['消費者保護法第 11-1 條', '民法第 120 條第 2 項'],
      startPoint: '契約全文交付日；可簽日是交付日加 4 日',
      note: '用曆日，始日不算入',
    };
    const deadlines = [{ dueLabel: '可簽日' as const, dueDate: '2026-12-20', dueText: '2 天後可簽', basis }];

    it('有待辦期限時，寫出期限、來源、規則、起算點、條文與說明，字樣和我的待辦摘要相同', () => {
      const t = text(renderToStaticMarkup(createElement(CaseDetailNext, { detail: { ...signingLease(), deadlines } })));
      expect(t).toContain('期限的依據');
      for (const s of ['可簽日', '2026-12-20，2 天後可簽', '來源', '依法規', '規則', '簽約前審閱期', '起算點', basis.startPoint, '條文', '消費者保護法第 11-1 條', '民法第 120 條第 2 項', '說明', '用曆日，始日不算入']) {
        expect(t, s).toContain(s);
      }
    });

    it('組織預設的期限標「理由」，不寫成法定', () => {
      const org = { ...basis, origin: 'org-default' as const, originLabel: '組織預設' as const, legalBasis: [], note: '法律沒有寬限' };
      const t = text(renderToStaticMarkup(createElement(CaseDetailNext, { detail: { ...signingLease(), deadlines: [{ ...deadlines[0], dueLabel: '期限' as const, basis: org }] } })));
      expect(t).toContain('組織預設');
      expect(t).toContain('理由');
      expect(t).not.toContain('條文');
    });

    it('沒有期限的案件不顯示這一段', () => {
      expect(text(renderToStaticMarkup(createElement(CaseDetailNext, { detail: { ...signingLease(), deadlines: [] } })))).not.toContain('期限的依據');
    });
  });
});

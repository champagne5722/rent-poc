// @vitest-environment node
import { createElement } from 'react';
import { renderToStaticMarkup } from 'react-dom/server';
import { describe, expect, it, vi } from 'vitest';
import { CONTRACTS } from '@/lib/demo-seed/mock-data/contracts';
import { contractDocAccountsFor, demoContractDoc } from '@/lib/demo-seed/mock-data/contract-doc';
import { readRepoFile } from '@/lib/ui-structure/source-scan';
import ContractDocNext from './ContractDocNext';

// 新版文件頁的畫面（#875）。資料在 contract-doc.test.ts，這裡檢查畫面有沒有把規格 4.6 的內容寫出來。

vi.mock('next/navigation', () => ({ useRouter: () => ({ push: () => undefined }) }));

const open = (code: string) => demoContractDoc(contractDocAccountsFor(code)[0].email, code, '2026-12-17')!;
const render = (code: string, account = contractDocAccountsFor(code)[0].email) =>
  renderToStaticMarkup(createElement(ContractDocNext, { doc: open(code), account, accounts: [{ email: account, label: '示範' }] }));
const text = (html: string) => html.replace(/<[^>]+>/g, '|');

describe('新版文件頁', () => {
  it('麵包屑是「案件 › 這一件案件 › 法定文件名」，標題是法定文件名；標明示範資料', () => {
    const doc = open('L-05b');
    const html = render('L-05b', 'd.admin@example.com');
    expect(html).toMatch(/<a[^>]*href="\/cases\?ui=next&amp;account=d\.admin%40example\.com"[^>]*>案件<\/a>/);
    expect(html).toMatch(new RegExp(`<a[^>]*href="/cases/L-05b\\?ui=next&amp;account=d\\.admin%40example\\.com"[^>]*>${doc.caseTitle}</a>`));
    expect(html).toContain('>住宅租賃契約書</h1>');
    expect(text(html)).toContain('|示範資料|');
  });

  it('當事人用法定稱謂，簽署序列寫出每個人簽了沒、輪到誰', () => {
    const t = text(render('L-04', 'd.admin@example.com'));
    expect(t).toContain('|出租人|');
    expect(t).toContain('|承租人|');
    expect(t).toContain('等承租人簽署');
    expect(t).toContain('負責人：許志偉');
    expect(t).toContain('|輪到簽署|');
    expect(t).toContain('|已簽署|');
    expect(t).toContain('租金打錯成 15,000');
  });

  it('設備附件寫動產編號與提供者，並說明提供者不會印在文件上', () => {
    const t = text(render('L-05b', 'd.admin@example.com'));
    for (const code of ['MV-20', 'MV-24', 'MV-27', 'MV-40']) expect(t).toContain(code);
    expect(t).toContain('產權擁有方：陳家');
    expect(t).toContain('主辦組織：');
    expect(t).toContain('提供者只在這個畫面顯示，不會印在合約文件上');
    // 沒有附件的合約不寫這句
    expect(text(render('M-05b', 'd.admin@example.com'))).not.toContain('不會印在合約文件上');
  });

  it('七份合約都畫得出來，各自的區塊寫出規格列的內容', () => {
    expect(text(render('M-05b', 'd.admin@example.com'))).toContain('委託標的');
    expect(text(render('M-05b', 'd.admin@example.com'))).toContain('押金管理');
    expect(text(render('R-05b', 'd.admin@example.com'))).toContain('公開中');
    expect(text(render('S-03', 'b.admin@example.com'))).toContain('現況確認書：已填');
    const l06 = text(render('L-06a', 'a.admin@example.com'));
    for (const title of ['點交證明', '押金結算單', '押金退還證明']) expect(l06).toContain(title);
    expect(text(render('P-04', 'b.admin@example.com'))).toContain('代表好居投資股份有限公司簽署');
    expect(text(render('L-05b', 'd.admin@example.com'))).toContain('簽署紀錄檔可下載');
  });

  it('右側屬性欄有狀態、案件種類、主辦與合約條件', () => {
    const html = render('L-05b', 'd.admin@example.com');
    const aside = text(html.slice(html.indexOf('<aside')));
    for (const label of ['狀態', '案件種類', '主辦', '月租金', '押金', '租期', '入住點交']) expect(aside).toContain(`|${label}|`);
  });

  it('當事人由和案件的關係推導：稱謂取自業務定義，不看組織種類', () => {
    expect(open('L-05b').parties.map((p) => [p.relation, p.title])).toEqual([['lessor', '出租人'], ['lessee', '承租人']]);
    expect(open('M-05b').parties.map((p) => [p.relation, p.title])).toEqual([['mandator', '委託人'], ['mandatary', '受託人']]);
    // 同一家業者在包租案件是承租的一方，在轉租案件是出租的一方
    expect(open('P-04').parties.find((p) => p.names[0] === open('P-04').host)!.relation).toBe('lessee');
    expect(open('S-03').parties.find((p) => p.names[0] === open('S-03').host)!.relation).toBe('lessor');
    const src = readRepoFile('src/lib/demo-seed/mock-data/contract-doc.ts');
    expect(src).not.toMatch(/\.kind === 'owner'|orgKind|org\.kind/);
  });

  it('設備附件的每一列指到一件動產，提供者是 host 或 owner', () => {
    for (const rec of CONTRACTS.filter((r) => 'equipment' in r)) {
      for (const e of open(rec.case).equipment!) {
        expect(e.movableId).toMatch(/^MV-\d+$/);
        expect(['host', 'owner']).toContain(e.provider);
      }
    }
  });

  it('合約送簽之後不得改寫、退回草稿或刪除：文件頁與案件頁都沒有這些動作', () => {
    const FORBIDDEN = /編輯|修改|改寫|退回草稿|刪除|撤回|複製為新草稿|繼續編輯/;
    for (const rec of CONTRACTS) {
      const html = render(rec.case);
      // 歷程會寫「複製為新草稿」這類已發生的事，不是動作；動作是連結與按鈕
      const controls = (html.match(/<(a|button)\b[^>]*>.*?<\/\1>/g) ?? []).join('');
      expect(text(controls), rec.case).not.toMatch(FORBIDDEN);
      expect(html, rec.case).not.toMatch(/href="[^"]*\/edit/);
      expect(html, rec.case).not.toMatch(/<form\b|<input\b|<textarea\b/);
      // 唯一的 button 是切換示範帳號與屬性欄的開關
      for (const button of html.match(/<button\b[^>]*>/g) ?? []) expect(button, rec.case).toMatch(/role="combobox"|aria-label="查看屬性"/);
    }
    const lib = readRepoFile('src/lib/contract-doc/view.ts');
    expect(lib).not.toMatch(/\b(actions|canEdit|canDelete|editable)\b/);
  });

  it('不用 antd，也不在畫面判斷規則', () => {
    const src = readRepoFile('src/components/contract-doc/ContractDocNext.tsx');
    expect(src).not.toMatch(/from '(antd|@ant-design)/);
    expect(src).not.toMatch(/caseModel|deriveDocumentItems/);
  });
});

// @vitest-environment node
import { createElement } from 'react';
import { renderToStaticMarkup } from 'react-dom/server';
import { describe, expect, it, vi } from 'vitest';
import { readRepoFile } from '@/lib/ui-structure/source-scan';
import type { ContractDocView } from '@/lib/contract-doc/view';
import ContractDocNext from './ContractDocNext';
import { SignActionButtons, SignFeedbackView } from './SignActions';
import { ANNEX_LINKS, contractDoc, masterLeaseDoc } from './test-fixtures';

// 新版文件頁的畫面（#875）。資料庫的合約怎麼換成畫面的形狀在 lib/contract-doc 的測試，這裡檢查畫面有沒有把內容寫出來；資料用 test-fixtures.ts。

vi.mock('next/navigation', () => ({ useRouter: () => ({ push: () => undefined }) }));

const render = (doc: ContractDocView) => renderToStaticMarkup(createElement(ContractDocNext, { doc }));
const text = (html: string) => html.replace(/<[^>]+>/g, '|');

describe('新版文件頁', () => {
  it('麵包屑是「案件 › 這一件案件 › 法定文件名」，標題是法定文件名；沒有示範資料標示與 ?account=（#981）', () => {
    const doc = contractDoc();
    const html = render(doc);
    expect(html).toMatch(/<a[^>]*href="\/cases"[^>]*>案件<\/a>/);
    expect(html).toMatch(new RegExp(`<a[^>]*href="/cases/${doc.caseId}"[^>]*>${doc.caseTitle}</a>`));
    expect(html).toContain('>住宅租賃契約書</h1>');
    expect(text(html)).not.toContain('示範資料');
    expect(html).not.toContain('aria-label="示範帳號"');
    expect(html).not.toContain('account=');
  });

  it('當事人用法定稱謂，簽署序列寫出每個人簽了沒、輪到誰', () => {
    const t = text(render(contractDoc()));
    expect(t).toContain('|出租人|');
    expect(t).toContain('|承租人|');
    expect(t).toContain('等承租人簽署');
    expect(t).toContain('負責人：許志偉');
    expect(t).toContain('|輪到簽署|');
    expect(t).toContain('|已簽署|');
    expect(t).toContain('租金打錯成 15,000');
  });

  it('設備附件寫動產編號與提供者，並說明提供者不會印在文件上', () => {
    const equipment: ContractDocView['equipment'] = [
      { movableId: 'MV-20', kind: '冷氣', name: '冷氣×2', provider: 'owner', providerLabel: '產權擁有方：陳家' },
      { movableId: 'MV-24', kind: '冰箱', name: '冰箱×1', provider: 'host', providerLabel: '主辦組織：甲管理公司' },
    ];
    const t = text(render(contractDoc({ equipment })));
    for (const code of ['MV-20', 'MV-24']) expect(t).toContain(code);
    expect(t).toContain('產權擁有方：陳家');
    expect(t).toContain('主辦組織：');
    expect(t).toContain('提供者只在這個畫面顯示，不會印在合約文件上');
    // 沒有附件的合約不寫這句
    expect(text(render(contractDoc()))).not.toContain('不會印在合約文件上');
  });

  it('各種合約的區塊寫出資料帶的內容：委託標的、刊登、現況確認書、相關文件、簽署紀錄檔', () => {
    const management = text(render(contractDoc({ caseKind: 'management', documentName: '住宅委託管理契約書', targets: [{ unit: '0002 套房', scope: ['收租', '修繕'] }] })));
    expect(management).toContain('委託標的');
    expect(management).toContain('委託範圍：收租、修繕');
    expect(text(render(contractDoc({ listing: '公開中' })))).toContain('連到的刊登：公開中');
    expect(text(render(contractDoc({ conditionReport: '現況確認書：已填' })))).toContain('現況確認書：已填');
    const closed = text(render(contractDoc({ linkedDocuments: [{ title: '點交證明', statusLabel: '已完成' }, { title: '押金結算單', statusLabel: '已完成' }, { title: '押金退還證明', statusLabel: '已完成' }] })));
    for (const title of ['點交證明', '押金結算單', '押金退還證明']) expect(closed).toContain(title);
    expect(text(render(masterLeaseDoc()))).toContain('由代表人簽署');
    expect(text(render(contractDoc({ signingRecord: { downloadable: true, label: '簽署紀錄檔可下載' } })))).toContain('簽署紀錄檔可下載');
  });

  it('右側屬性欄寫出資料帶的合約條件', () => {
    const html = render(contractDoc());
    const aside = text(html.slice(html.indexOf('<aside')));
    for (const label of ['狀態', '案件種類', '主辦', '月租金', '押金', '租期', '入住點交']) expect(aside).toContain(`|${label}|`);
  });

  it('合約送簽之後不得改寫、退回草稿或刪除：文件頁沒有這些動作', () => {
    const FORBIDDEN = /編輯|修改|改寫|退回草稿|刪除|撤回|複製為新草稿|繼續編輯/;
    for (const doc of [contractDoc(), masterLeaseDoc(), contractDoc({ statusLabel: '已完成', signingRecord: { downloadable: false, label: '簽署紀錄檔可下載' } })]) {
      const html = render(doc);
      // 歷程會寫「複製為新草稿」這類已發生的事，不是動作；動作是連結與按鈕
      const controls = (html.match(/<(a|button)\b[^>]*>.*?<\/\1>/g) ?? []).join('');
      expect(text(controls), doc.documentName).not.toMatch(FORBIDDEN);
      expect(html, doc.documentName).not.toMatch(/href="[^"]*\/edit/);
      expect(html, doc.documentName).not.toMatch(/<form\b|<input\b|<textarea\b/);
      // 唯一的 button 是屬性欄的開關
      for (const button of html.match(/<button\b[^>]*>/g) ?? []) expect(button, doc.documentName).toMatch(/aria-label="查看屬性"/);
    }
    const lib = readRepoFile('src/lib/contract-doc/view.ts');
    // 操作區的 actions（#941）是狀態與權限對照的結果；其他旗標不得出現
    expect(lib).not.toMatch(/\b(canEdit|canDelete|editable)\b/);
  });

  it('不用 antd，也不在畫面判斷規則', () => {
    const src = readRepoFile('src/components/contract-doc/ContractDocNext.tsx');
    expect(src).not.toMatch(/from '(antd|@ant-design)/);
    expect(src).not.toMatch(/caseModel|deriveDocumentItems/);
  });
});

// 資料庫的合約（#914）：網址是合約的 ID，沒有示範帳號，也不標示範資料。
describe('新版文件頁：資料庫的合約', () => {
  const CONTRACT_ID = '01HZ0000000000000000ABCDEF';
  const CASE_ID = '01HZ0000000000000000CASE01';
  const doc: ContractDocView = {
    id: CONTRACT_ID,
    caseId: CASE_ID,
    caseTitle: '台北市大安區某路 1 號',
    caseKind: 'lease',
    caseName: '租賃案件',
    documentName: '住宅租賃契約書',
    statusLabel: '待承租人簽',
    host: '好厝管理股份有限公司',
    nextStep: { headline: '等承租人簽署', owner: '林小華', tone: 'progress' },
    parties: [
      { relation: 'lessor', title: '出租人', names: ['陳大明'], note: null },
      { relation: 'lessee', title: '承租人', names: [], note: null },
    ],
    signing: [
      { order: 1, role: '出租人', name: '陳大明', note: null, status: 'signed', statusLabel: '已簽署', signedOn: '2026-12-15' },
      { order: 2, role: '承租人', name: '林小華', note: null, status: 'current', statusLabel: '輪到簽署', signedOn: null },
      { order: 3, role: '執業人員', name: '王經理', note: null, status: 'declined', statusLabel: '已拒簽', signedOn: null },
    ],
    facts: [{ label: '狀態', value: '待承租人簽' }],
    equipment: null,
    targets: null,
    conditionReport: null,
    listing: '刊登中',
    listingId: '01HZ0000000000000000LST001',
    listingPublished: true,
    derivedFrom: null,
    linkedDocuments: [],
    history: [{ on: '2026-12-01', label: '建立合約' }],
    signingRecord: { downloadable: false, label: '簽署完成後才有簽署紀錄檔' },
    actions: [],
    currentSigner: null,
    contractDate: null,
  };
  const html = renderToStaticMarkup(createElement(ContractDocNext, { doc }));

  it('麵包屑連到案件的新版頁，網址不帶示範帳號；不標示範資料，也沒有切換帳號', () => {
    expect(html).toMatch(/<a[^>]*href="\/cases"[^>]*>案件<\/a>/);
    expect(html).toMatch(new RegExp(`<a[^>]*href="/cases/${CASE_ID}"[^>]*>台北市大安區某路 1 號</a>`));
    expect(text(html)).not.toContain('示範資料');
    expect(html).not.toContain('aria-label="示範帳號"');
  });

  it('還沒確認的當事人寫「尚未確認」；已簽、輪到、已拒簽三種都畫得出來', () => {
    const t = text(html);
    expect(t).toContain('尚未確認');
    for (const label of ['已簽署', '輪到簽署', '已拒簽']) expect(t).toContain(`|${label}`);
    expect(t).toContain('2026-12-15');
  });

  it('資料庫的刊登連到前台的刊登頁', () => {
    expect(html).toMatch(/<a[^>]*href="\/rent\/listings\/01HZ0000000000000000LST001"[^>]*>前台的刊登頁/);
    expect(text(html)).not.toContain('連到的刊登：');
  });

  it('刊登已下架時不連過去（前台只讀刊登中的），只寫文字', () => {
    const unlisted = renderToStaticMarkup(createElement(ContractDocNext, { doc: { ...doc, listing: '已下架', listingPublished: false } }));
    expect(unlisted).not.toContain('/rent/listings/');
    expect(text(unlisted)).toContain('連到的刊登：已下架');
  });

  it('草稿還沒送簽時，簽署進度寫還沒送簽，不列空的簽署人', () => {
    const draft = renderToStaticMarkup(createElement(ContractDocNext, { doc: { ...doc, statusLabel: '草稿', signing: [] } }));
    expect(text(draft)).toContain('還沒送簽');
    expect(draft).not.toContain('aria-current="step"');
  });

  it('送簽之後也沒有改寫、退回草稿或刪除的動作', () => {
    const controls = (html.match(/<(a|button)\b[^>]*>.*?<\/\1>/g) ?? []).join('');
    expect(text(controls)).not.toMatch(/編輯|修改|改寫|退回草稿|刪除|撤回|複製為新草稿|繼續編輯/);
    expect(html).not.toMatch(/<form\b|<input\b|<textarea\b|href="[^"]*\/edit/);
  });
});

describe('新版文件頁：附件區段（#862）', () => {
  const link = (html: string, kind: string) => html.match(new RegExp(`<a[^>]*href="([^"]*/attachments/${kind}[^"]*)"`))?.[1];
  const sectionOf = (html: string) => html.slice(html.indexOf('<section aria-label="附件">'), html.indexOf('</section>', html.indexOf('<section aria-label="附件">')));

  it('資料庫的包租合約：附件區段有兩個連結，用合約的 ID，網址不帶示範帳號', () => {
    const doc: ContractDocView = {
      ...masterLeaseDoc(),
      id: '01HZ0000000000000000ABCDEF',
      attachments: [
        { kind: 'condition', label: '附件一　租賃標的現況確認書' },
        { kind: 'repair', label: '附件三　出租人負擔修繕費用之項目及範圍確認書' },
      ],
    };
    const html = renderToStaticMarkup(createElement(ContractDocNext, { doc }));
    expect(link(sectionOf(html), 'condition')).toBe('/contracts/01HZ0000000000000000ABCDEF/attachments/condition');
    expect(link(sectionOf(html), 'repair')).toBe('/contracts/01HZ0000000000000000ABCDEF/attachments/repair');
    expect(text(sectionOf(html))).toContain('附件一　租賃標的現況確認書');
    expect(text(sectionOf(html))).toContain('附件三　出租人負擔修繕費用之項目及範圍確認書');
  });

  it('沒有附件的合約不顯示附件區段', () => {
    expect(render(contractDoc())).not.toContain('aria-label="附件"');
    const html = renderToStaticMarkup(createElement(ContractDocNext, { doc: { ...masterLeaseDoc(), attachments: null } }));
    expect(html).not.toContain('aria-label="附件"');
  });

  it('附件區段排在設備附件之後、委託標的與相關內容之前，且不放改寫、退回或刪除的動作', () => {
    const doc: ContractDocView = { ...masterLeaseDoc(), equipment: [{ movableId: 'M1', kind: '冷氣', name: '冷氣×1', provider: 'owner', providerLabel: '產權擁有方' }], attachments: ANNEX_LINKS };
    const html = renderToStaticMarkup(createElement(ContractDocNext, { doc }));
    expect(html.indexOf('aria-label="設備附件"')).toBeLessThan(html.indexOf('aria-label="附件"'));
    expect(html.indexOf('aria-label="附件"')).toBeLessThan(html.indexOf('aria-label="相關內容"'));
    expect(text(sectionOf(html))).not.toMatch(/改寫|退回草稿|刪除/);
  });
});

describe('新版文件頁的操作區（#941）', () => {
  const dbDoc = (actions: ContractDocView['actions']): ContractDocView => ({ ...contractDoc(), actions });
  const html = (actions: ContractDocView['actions']) => renderToStaticMarkup(createElement(ContractDocNext, { doc: dbDoc(actions) }));

  it('草稿：預覽 PDF 連到 API；繼續編輯連到草稿續編頁（#949）', () => {
    const out = html(['edit', 'preview_pdf']);
    expect(out).toMatch(/<a[^>]*href="\/contracts\/01JABCDEFGHJKMNPQRSTVWXYZ0\/edit"[^>]*>繼續編輯<\/a>/);
    expect(out).toMatch(/<a[^>]*href="\/api\/contracts\/01JABCDEFGHJKMNPQRSTVWXYZ0\/pdf"[^>]*>預覽 PDF<\/a>/);
  });

  it('已完成：兩個下載連到 API', () => {
    const out = html(['signed_pdf', 'audit_trail', 'preview_pdf']);
    expect(out).toContain('/api/contracts/01JABCDEFGHJKMNPQRSTVWXYZ0/signed-pdf');
    expect(out).toContain('/api/contracts/01JABCDEFGHJKMNPQRSTVWXYZ0/audit-trail');
  });

  it('已完成：下載是連結，點下去由畫面攔截，失敗時顯示說明，不跳到錯誤 JSON（#942）', () => {
    const out = html(['signed_pdf', 'audit_trail', 'preview_pdf']);
    expect(out).toMatch(/<a[^>]*href="\/api\/contracts\/[^"]+\/signed-pdf"[^>]*>下載已簽 PDF<\/a>/);
    expect(out).not.toContain('role="alert"');
  });

  it('補抓是按鈕，不是連結；沒有補抓時不出現（#942）', () => {
    const withFix = html(['signed_pdf', 'audit_trail', 'refetch_files', 'preview_pdf']);
    expect(withFix).toMatch(/<button[^>]*>補抓已簽文件<\/button>/);
    expect(withFix.indexOf('下載簽署紀錄檔')).toBeLessThan(withFix.indexOf('補抓已簽文件'));
    expect(withFix.indexOf('補抓已簽文件')).toBeLessThan(withFix.indexOf('預覽 PDF'));
    expect(html(['signed_pdf', 'audit_trail', 'preview_pdf'])).not.toContain('補抓');
    expect(withFix).not.toContain('下載 簽署紀錄檔');
  });

  it('還沒接上的操作（重寄、簽署連結）不畫按鈕，沒有操作時整個操作區不出現', () => {
    const out = html(['resend', 'sign_link']);
    const controls = text((out.match(/<(a|button)\b[^>]*>.*?<\/\1>/g) ?? []).join(''));
    for (const label of ['重寄簽署通知', '取得簽署連結']) expect(controls).not.toContain(label);
    expect(out).not.toContain('data-slot="button"');
  });

  it('簽署中：撤回是按鈕，不是連結；確認視窗在按下之前不出現（#943）', () => {
    const out = html(['void', 'preview_pdf']);
    expect(out).toMatch(/<button[^>]*>撤回<\/button>/);
    expect(out).not.toMatch(/<a[^>]*>撤回<\/a>/);
    expect(out).not.toContain('撤回後合約作廢');
    expect(out).not.toContain('<form');
  });

  it('已撤回與已拒簽：複製為新草稿排第一，預覽 PDF 在後；沒有撤回', () => {
    const out = html(['copy', 'preview_pdf']);
    expect(out.indexOf('複製為新草稿')).toBeLessThan(out.indexOf('預覽 PDF'));
    expect(out).toMatch(/<button[^>]*>複製為新草稿<\/button>/);
    expect(text(out)).not.toContain('|撤回|');
  });

  it('撤回排在操作區最後，不佔主要動作的位置', () => {
    const out = html(['void', 'preview_pdf']);
    expect(out.indexOf('預覽 PDF')).toBeLessThan(out.indexOf('>撤回<'));
    // 危險動作的觸發按鈕：outline 加危險色的邊線與字色（和案件詳情相同），不用 destructive 變體（淡紅底的字只有 4:1，axe color-contrast）
    expect(out).toMatch(/data-variant="outline"[^>]*class="[^"]*text-destructive[^"]*"[^>]*>撤回</);
    expect(out).not.toMatch(/data-variant="destructive"[^>]*>撤回</);
  });

  it('衍生鏈：草稿連到已撤回的前身；已撤回的來源連到衍生的新草稿；兩者都沒有就不出現（#943）', () => {
    const draft = renderToStaticMarkup(createElement(ContractDocNext, { doc: { ...dbDoc([]), derivedFromId: '01HZ0000000000000000SRC001', derivedFrom: '撤回後複製而來' } }));
    expect(draft).toMatch(/<a[^>]*href="\/contracts\/01HZ0000000000000000SRC001"[^>]*>已撤回的前一份合約 #SRC001/);
    const source = renderToStaticMarkup(createElement(ContractDocNext, { doc: { ...dbDoc(['copy']), derivedContracts: [{ id: '01HZ0000000000000000NEW001', statusLabel: '草稿' }] } }));
    expect(source).toMatch(/<a[^>]*href="\/contracts\/01HZ0000000000000000NEW001"[^>]*>合約 #NEW001/);
    const none = renderToStaticMarkup(createElement(ContractDocNext, { doc: { ...dbDoc([]), derivedFrom: null } }));
    expect(text(none)).not.toContain('衍生自');
    expect(text(none)).not.toContain('衍生的新草稿');
  });

  it('歷程列寫出時間、行為者與原因', () => {
    const doc = { ...dbDoc([]), history: [{ on: '2026-12-16', time: '09:05', label: '撤回', actor: '出租人', note: '撤回原因：金額打錯' }] };
    const t = text(renderToStaticMarkup(createElement(ContractDocNext, { doc })));
    for (const part of ['2026-12-16', '09:05', '撤回', '（出租人）', '撤回原因：金額打錯']) expect(t).toContain(part);
  });

  it('複製後導過來的回饋只在 notice 有值時出現', () => {
    expect(text(renderToStaticMarkup(createElement(ContractDocNext, { doc: dbDoc([]), notice: '已複製為新草稿' })))).toContain('已複製為新草稿');
    expect(text(html([]))).not.toContain('已複製為新草稿');
  });
});


// 重寄簽署通知與取得簽署連結（#944）。互動的行為在 lib/contract-doc/sign-actions.test.ts；這裡驗畫面：出現條件、按鈕文字、回饋與沒有網址。
describe('新版文件頁：重寄簽署通知與取得簽署連結（#944）', () => {
  const signer = { name: '林小華', email: 'lin@example.com' };
  const page = (over: Partial<ContractDocView>) =>
    renderToStaticMarkup(createElement(ContractDocNext, { doc: { ...contractDoc(), ...over } }));
  const buttons = (html: string) => (html.match(/<button\b[^>]*>.*?<\/button>/g) ?? []).map((b) => text(b).replace(/\|+/g, '')).filter(Boolean);

  it('有目前簽署人時，兩個按鈕在預覽 PDF 之前；按鈕寫簽署人姓名，頁面沒有 email 與網址', () => {
    const out = page({ actions: ['resend', 'sign_link', 'preview_pdf'], currentSigner: signer });
    expect(buttons(out)).toEqual(['重寄簽署通知', '取得林小華的簽署連結']);
    expect(out.indexOf('取得林小華的簽署連結')).toBeLessThan(out.indexOf('預覽 PDF'));
    expect(out).not.toContain('lin@example.com');
    expect(out).not.toMatch(/https?:\/\/[^"' ]*sign/);
    // 沒有常駐說明，回饋區是空的即時區
    expect(out).toContain('<div role="status"></div>');
  });

  it('沒有目前簽署人（沒有權限、紙本、簽署已結束）時不畫按鈕', () => {
    expect(buttons(page({ actions: ['preview_pdf'], currentSigner: null }))).toEqual([]);
  });

  it('請求進行中：兩個按鈕都停用', () => {
    const out = renderToStaticMarkup(createElement(SignActionButtons, { signer, busy: 'link', onOpenConfirm: () => undefined, onGetLink: () => undefined }));
    expect((out.match(/aria-disabled="true"/g) ?? []).length).toBe(2);
  });

  it('成功回饋在 role=status；失敗在 role=alert，含原因，不含網址', () => {
    const ok = renderToStaticMarkup(createElement(SignFeedbackView, { feedback: { kind: 'ok', message: '已複製林小華的簽署連結' }, busy: null, onGetLink: () => undefined }));
    expect(ok).toContain('<div role="status" class="break-words">已複製林小華的簽署連結</div>');
    const err = renderToStaticMarkup(createElement(SignFeedbackView, { feedback: { kind: 'error', message: '重寄簽署通知失敗：原因。' }, busy: null, onGetLink: () => undefined }));
    expect(err).toMatch(/role="alert"[^>]*>.*重寄簽署通知失敗：原因。/);
  });

  it('複製被擋下：alert 含「無法複製」、「再試一次」與改按重寄簽署通知的指引，沒有輸入欄位', () => {
    const out = renderToStaticMarkup(
      createElement(SignFeedbackView, { feedback: { kind: 'copy_blocked', title: '無法複製林小華的簽署連結', message: '瀏覽器不允許寫入剪貼簿。' }, busy: null, onGetLink: () => undefined }),
    );
    expect(out).toContain('role="alert"');
    expect(out).toContain('無法複製林小華的簽署連結');
    expect(out).toContain('再試一次');
    expect(out).toContain('改按「重寄簽署通知」');
    expect(out).not.toMatch(/<(input|textarea)\b/);
  });

  it('不用 antd', () => {
    expect(readRepoFile('src/components/contract-doc/SignActions.tsx')).not.toMatch(/from '(antd|@ant-design)/);
  });
});

describe('新版文件頁的送簽（#945）', () => {
  const plan = { blockers: [], signers: [{ order: 1, role: '承租人', name: '林小華' }, { order: 2, role: '出租人', name: '陳大明' }], method: 'online' as const };
  const draft = (actions: ContractDocView['actions'], sendPlan: ContractDocView['sendPlan']): ContractDocView => ({
    ...contractDoc(),
    statusLabel: '草稿',
    signing: [],
    actions,
    sendPlan,
  });
  const html = (doc: ContractDocView) => renderToStaticMarkup(createElement(ContractDocNext, { doc }));

  it('草稿可送簽：送簽是按鈕、排第一、是唯一的主要按鈕；確認視窗在按下之前不出現', () => {
    const out = html(draft(['send', 'preview_pdf'], plan));
    expect(out).toMatch(/<button[^>]*data-variant="default"[^>]*>送簽<\/button>/);
    expect(out.indexOf('>送簽<')).toBeLessThan(out.indexOf('預覽 PDF'));
    expect(out.match(/data-variant="default"/g) ?? []).toHaveLength(1);
    expect(out).not.toContain('送簽後合約內容不能再修改');
    expect(out).not.toContain('role="alertdialog"');
  });

  it('草稿還不能送簽：不畫送簽按鈕，列出還差哪幾項；沒有可按的主要按鈕', () => {
    const out = html(draft(['preview_pdf'], { blockers: ['租金還沒填', '承租人姓名還沒填'], signers: plan.signers, method: 'online' }));
    expect(out).not.toMatch(/<button[^>]*>送簽<\/button>/);
    const t = text(out);
    expect(t).toContain('送簽前還差');
    expect(t).toContain('租金還沒填');
    expect(t).toContain('承租人姓名還沒填');
    expect(out.match(/data-variant="default"/g) ?? []).toHaveLength(0);
  });

  it('還沒選簽署方式（#1137）：沒有送簽按鈕，第一項是選簽署方式，連到草稿續編頁的簽署區', () => {
    const href = '/contracts/01JABCDEFGHJKMNPQRSTVWXYZ0/edit#signature-area';
    const out = html(draft(['edit', 'preview_pdf'], { blockers: ['選簽署方式', '租金還沒填'], links: [href, null], signers: plan.signers, method: null }));
    expect(out).not.toMatch(/<button[^>]*>送簽<\/button>/);
    expect(out).toContain('aria-label="繼續編輯：選簽署方式"');
    expect(out).toContain(`href="${href}"`);
    expect(out.indexOf('選簽署方式')).toBeLessThan(out.indexOf('租金還沒填'));
  });

  it('沒有寫入權限（沒有 sendPlan）：沒有送簽，也不列缺項', () => {
    const out = html(draft(['preview_pdf'], null));
    expect(text(out)).not.toContain('送簽前還差');
    expect(out).not.toMatch(/<button[^>]*>送簽<\/button>/);
  });

  it('送簽之後的文件頁沒有送簽，也沒有缺項區', () => {
    const out = html({ ...draft(['void', 'preview_pdf'], null), statusLabel: '待承租人簽' });
    expect(text(out)).not.toContain('送簽前還差');
    expect(out).not.toMatch(/<button[^>]*>送簽<\/button>/);
  });

  it('草稿的下一步行寫「還沒送簽」，草稿也不會有兩顆主要按鈕（簽署連結與重寄是次要）', () => {
    for (const keys of [['send', 'preview_pdf'], ['copy', 'preview_pdf'], ['void', 'preview_pdf']] as ContractDocView['actions'][]) {
      expect(html(draft(keys, plan)).match(/data-variant="default"/g)?.length ?? 0).toBeLessThanOrEqual(1);
    }
  });

  it('草稿能送簽時，送簽是主要動作，繼續編輯是次要（每個畫面至多一顆主要按鈕）', () => {
    const out = html(draft(['edit', 'send', 'preview_pdf'], plan));
    const edit = out.match(/<a[^>]*>繼續編輯<\/a>/)?.[0] ?? '';
    expect(edit).not.toMatch(/data-variant="default"/);
  });

  it('草稿還差項目時，缺項區每項有「繼續編輯」連結帶到欄位（#949）', () => {
    const doc = { ...draft(['edit'], plan), sendPlan: { blockers: ['租金還沒填'], links: ['/contracts/01JABCDEFGHJKMNPQRSTVWXYZ0/edit#f-rent'], signers: [], method: 'online' as const } };
    const out = renderToStaticMarkup(createElement(ContractDocNext, { doc }));
    expect(out).toContain('href="/contracts/01JABCDEFGHJKMNPQRSTVWXYZ0/edit#f-rent"');
  });

  it('紙本簽署已送出的合約：已簽 PDF 的按鈕寫「下載掃描檔」，線上簽署照舊（#1085）', () => {
    const base: ContractDocView = { ...contractDoc(), actions: ['signed_pdf'], statusLabel: '已完成' };
    const paper = renderToStaticMarkup(createElement(ContractDocNext, { doc: { ...base, paper: true } }));
    expect(text(paper)).toContain('下載掃描檔');
    expect(text(paper)).not.toContain('下載已簽 PDF');
    const online = renderToStaticMarkup(createElement(ContractDocNext, { doc: base }));
    expect(text(online)).toContain('下載已簽 PDF');
    expect(text(online)).not.toContain('下載掃描檔');
  });
});

describe('法務審閱標示（#1195）', () => {
  it('doc 帶 legalNotice 時文件頁顯示；沒有時不顯示', () => {
    const doc = masterLeaseDoc();
    const notice = '住宅包租契約書範本 v4 未經法務審閱，不得用於正式簽約';
    expect(text(renderToStaticMarkup(createElement(ContractDocNext, { doc: { ...doc, legalNotice: notice } })))).toContain(notice);
    expect(text(renderToStaticMarkup(createElement(ContractDocNext, { doc: { ...doc, legalNotice: null } })))).not.toContain('未經法務審閱');
  });
});

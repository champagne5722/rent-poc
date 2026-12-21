// @vitest-environment node
import { createElement } from 'react';
import { renderToStaticMarkup } from 'react-dom/server';
import { describe, expect, it } from 'vitest';
import CreateCaseForm, { type CreateCaseFormProps } from './CreateCaseForm';

// 建立案件的欄位（#946、#947）：選資產、選業務（租賃、包租、轉租），顯示擋下的原因與去處。
const text = (html: string) => html.replace(/<[^>]+>/g, '|');
const render = (props: Partial<CreateCaseFormProps>) =>
  renderToStaticMarkup(createElement(CreateCaseForm, { choices: null, selectedId: '', onSelect: () => undefined, notice: null, ...props }));

const OPTIONS = [
  { kind: 'lease', label: '租賃案件', blocked: null },
  { kind: 'management', label: '委託管理案件', blocked: null },
  { kind: 'letting_mandate', label: '委託租賃案件', blocked: null },
  { kind: 'master_lease', label: '包租案件', blocked: null },
  { kind: 'sublease', label: '轉租案件', blocked: null },
] as const;

describe('CreateCaseForm', () => {
  it('資產已知：只寫資產名稱，業務是租賃案件', () => {
    const t = text(render({ fixedAsset: { id: 'P1', title: '信義路 1 號' } }));
    expect(t).toContain('信義路 1 號');
    expect(t).toContain('租賃案件');
    expect(render({ fixedAsset: { id: 'P1', title: '信義路 1 號' } })).not.toContain('選擇資產');
  });

  it('要選資產：載入中、沒有資產、有選項（未核對的標明）', () => {
    expect(text(render({}))).toContain('載入資產中');
    expect(text(render({ choices: [] }))).toContain('目前沒有可以建立案件的資產');
    const html = render({
      choices: [
        { id: 'A', title: '信義路 1 號', unitIds: ['A'], blocked: null },
        { id: 'B', title: '中山路 2 號', unitIds: ['B'], blocked: { message: '物件尚未通過平台的文件核對', next: { href: '/properties/B', label: '查看物件的核對狀態' } } },
      ],
    });
    expect(html).toContain('選擇資產');
    expect(html).toContain('信義路 1 號');
    expect(html).toContain('中山路 2 號（尚未核對）');
  });

  it('擋下的原因與去處：role=alert，連結指向去處', () => {
    const html = render({ fixedAsset: { id: 'B', title: '中山路 2 號' }, notice: { message: '物件尚未通過平台的文件核對', next: { href: '/properties/B', label: '查看物件的核對狀態' } } });
    expect(html).toMatch(/role="alert"/);
    expect(text(html)).toContain('物件尚未通過平台的文件核對');
    expect(html).toMatch(/<a[^>]*href="\/properties\/B"[^>]*>查看物件的核對狀態<\/a>/);
    expect(render({ fixedAsset: { id: 'B', title: 'x' } })).not.toContain('role="alert"');
  });

  it('業務是可選的：列出傳入的選項，目前選的標示 selected', () => {
    const html = render({ fixedAsset: { id: 'P1', title: 'x' }, options: OPTIONS, kind: 'master_lease', sources: [{ key: 'R1', label: '2026-12-01 接受', unitCount: 3 }] });
    expect(html).toContain('租賃案件');
    expect(html).toContain('轉租案件');
    expect(html).toMatch(/<option value="master_lease" selected[^>]*>包租案件<\/option>/);
    expect(html).not.toMatch(/id="create-case-business"[^>]*disabled/);
  });

  it('只有租賃可選時，業務停用', () => {
    expect(render({ fixedAsset: { id: 'P1', title: 'x' } })).toMatch(/id="create-case-business"[^>]*disabled/);
  });

  it('包租：寫明涵蓋申請在這件資產的幾個租賃單位；只有一份申請時不用選', () => {
    const html = render({ fixedAsset: { id: 'P1', title: 'x' }, options: OPTIONS, kind: 'master_lease', sources: [{ key: 'R1', label: '2026-12-01 接受', unitCount: 5 }] });
    expect(text(html)).toContain('涵蓋申請在這件資產的 5 個租賃單位');
    expect(html).not.toContain('來源申請');
  });

  it('包租：有多份已接受的申請時讓使用者選', () => {
    const html = render({
      fixedAsset: { id: 'P1', title: 'x' },
      options: OPTIONS,
      kind: 'master_lease',
      sources: [
        { key: 'R1', label: '2026-11-01 接受', unitCount: 2 },
        { key: 'R2', label: '2026-12-01 接受', unitCount: 3 },
      ],
      sourceKey: 'R2',
    });
    expect(html).toContain('來源申請');
    expect(html).toMatch(/<option value="R2" selected[^>]*>2026-12-01 接受<\/option>/);
    expect(text(html)).toContain('涵蓋申請在這件資產的 3 個租賃單位');
  });

  it('轉租：說明租期由包租案件帶入', () => {
    const html = render({ fixedAsset: { id: 'P1', title: 'x' }, options: OPTIONS, kind: 'sublease' });
    expect(text(html)).toContain('包租案件的租期會帶入轉租合約');
    expect(text(render({ fixedAsset: { id: 'P1', title: 'x' }, options: OPTIONS, kind: 'lease' }))).not.toContain('租期會帶入');
  });

  it('委託管理：寫明涵蓋的租賃單位數，委託人、受託人與標的由申請帶入且不能改；多份申請時讓使用者選', () => {
    const one = text(render({ fixedAsset: { id: 'P1', title: 'x' }, options: OPTIONS, kind: 'management', sources: [{ key: 'R1', label: '2026-12-01 接受', unitCount: 2 }] }));
    expect(one).toContain('涵蓋申請在這件資產的 2 個租賃單位');
    expect(one).toContain('委託人、受託人與標的由申請帶入，在草稿不能修改');
    expect(one).not.toContain('來源申請');
    const many = render({
      fixedAsset: { id: 'P1', title: 'x' },
      options: OPTIONS,
      kind: 'management',
      sources: [
        { key: 'R1', label: '2026-11-01 接受', unitCount: 1 },
        { key: 'R2', label: '2026-12-01 接受', unitCount: 1 },
      ],
    });
    expect(many).toContain('來源申請');
  });

  it('委託租賃：寫明針對哪個租賃單位，同樣由申請帶入且不能改', () => {
    const t = text(render({ fixedAsset: { id: 'P1', title: 'x' }, options: OPTIONS, kind: 'letting_mandate', sources: [{ key: 'R1/U1', label: '2026-12-01 接受・一樓', unitCount: 1, unitName: '一樓' }] }));
    expect(t).toContain('租賃單位「一樓」');
    expect(t).toContain('委託人、受託人與標的由申請帶入，在草稿不能修改');
  });

  it('租賃、轉租不寫由申請帶入', () => {
    expect(text(render({ fixedAsset: { id: 'P1', title: 'x' }, options: OPTIONS, kind: 'lease' }))).not.toContain('由申請帶入');
    expect(text(render({ fixedAsset: { id: 'P1', title: 'x' }, options: OPTIONS, kind: 'sublease' }))).not.toContain('由申請帶入');
  });

  it('讀取中不是錯誤的外框；讀取失敗有重新讀取的按鈕，錯誤的外框（#1255）', () => {
    const pending = render({ fixedAsset: { id: 'P1', title: '信義路 1 號' }, notice: { message: '正在讀取這件資產的資料。', pending: true } });
    expect(pending).toContain('role="status"');
    expect(pending).not.toContain('border-destructive');
    const failed = render({ fixedAsset: { id: 'P1', title: '信義路 1 號' }, notice: { message: '讀取這件資產的資料失敗。', retry: () => undefined } });
    expect(failed).toContain('role="alert"');
    expect(text(failed)).toContain('重新讀取');
    expect(text(failed)).not.toContain('包租');
  });
});

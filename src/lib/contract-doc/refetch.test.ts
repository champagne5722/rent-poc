import { describe, expect, it } from 'vitest';
import { filesNeedRefetch } from './refetch';

const file = (kind: 'signed_pdf' | 'audit_trail', status: 'saved' | 'failed') => ({ kind, status });

describe('filesNeedRefetch：已完成合約的簽署文件有沒有缺', () => {
  it('兩份都已保存：不缺', () => {
    expect(filesNeedRefetch([file('signed_pdf', 'saved'), file('audit_trail', 'saved')])).toBe(false);
  });
  it('已簽 PDF 沒有紀錄或沒保存成功：缺（完成當下保存失敗或沒執行）', () => {
    expect(filesNeedRefetch([])).toBe(true);
    expect(filesNeedRefetch([file('signed_pdf', 'failed'), file('audit_trail', 'saved')])).toBe(true);
  });
  it('任一份的保存紀錄是失敗：缺', () => {
    expect(filesNeedRefetch([file('signed_pdf', 'saved'), file('audit_trail', 'failed')])).toBe(true);
  });
  it('服務商沒有的種類（模擬或紙本的 Audit Trail File）沒有紀錄，不算缺，不然補抓永遠不會消失', () => {
    expect(filesNeedRefetch([file('signed_pdf', 'saved')])).toBe(false);
  });
});

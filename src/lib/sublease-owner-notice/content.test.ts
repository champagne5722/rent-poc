import { describe, expect, it } from 'vitest';
import { ADDRESS_NOT_STATED, buildSubleaseOwnerNotice, type SubleaseOwnerNoticeInput } from './content';

// 通知屋主的內文（MIL-211 資料段二甲，條例第 29 條第 3 項）。純函式。

const INPUT: SubleaseOwnerNoticeInput = {
  operatorName: '安居包租有限公司',
  propertyAddress: '臺北市大安區和平東路一段 1 號 3 樓',
  scope: 'whole',
  scopeNote: undefined,
  startDate: '2027-02-01',
  endDate: '2028-01-31',
  tenantName: '李小姐',
  tenantAddress: '新北市板橋區文化路一段 100 號',
};

describe('buildSubleaseOwnerNotice', () => {
  it('內文有四項：轉租標的範圍、租賃期間、次承租人姓名與通訊地址，寄件名義是業者', () => {
    const { subject, text } = buildSubleaseOwnerNotice(INPUT);
    expect(subject).toBe('轉租通知：臺北市大安區和平東路一段 1 號 3 樓');
    expect(text).toContain('轉租標的範圍：臺北市大安區和平東路一段 1 號 3 樓（全部）');
    expect(text).toContain('租賃期間：2027-02-01 至 2028-01-31');
    expect(text).toContain('次承租人姓名：李小姐');
    expect(text).toContain('次承租人通訊地址：新北市板橋區文化路一段 100 號');
    expect(text).toContain('安居包租有限公司已與次承租人簽訂住宅轉租契約書。');
    expect(text).toContain('租賃住宅市場發展及管理條例第 29 條第 3 項');
  });

  it('一部轉租：寫出位置說明。位置說明的換行收成一行', () => {
    const { text } = buildSubleaseOwnerNotice({ ...INPUT, scope: 'part', scopeNote: '三樓東側\n第二間房間' });
    expect(text).toContain('（一部：三樓東側 第二間房間）');
  });

  it('契約沒有載明通訊地址：寫「契約尚未載明」，不留空', () => {
    expect(buildSubleaseOwnerNotice({ ...INPUT, tenantAddress: '' }).text).toContain(`次承租人通訊地址：${ADDRESS_NOT_STATED}`);
    expect(buildSubleaseOwnerNotice({ ...INPUT, tenantAddress: '   ' }).text).toContain(`次承租人通訊地址：${ADDRESS_NOT_STATED}`);
  });

  it('輸入物件只有通知用得到的欄位：身分證字號、電話、email 帶不進內文', () => {
    // 呼叫端想多帶欄位，型別擋不住 `as`，內文也不會用到
    const smuggled = { ...INPUT, tenantPhone: '0912345678', tenantEmail: 'li@example.com', tenantIdNo: 'A123456789', rent: 30000 };
    const { subject, text } = buildSubleaseOwnerNotice(smuggled);
    for (const secret of ['0912345678', 'li@example.com', 'A123456789', '30000']) {
      expect(text).not.toContain(secret);
      expect(subject).not.toContain(secret);
    }
    expect(text).toContain('這封通知不含次承租人的身分證字號、電話與電子郵件');
  });

  it('主旨不含換行，欄位過長會截斷', () => {
    const { subject } = buildSubleaseOwnerNotice({ ...INPUT, propertyAddress: `第一行\n第二行${'長'.repeat(500)}` });
    expect(subject).not.toMatch(/[\r\n]/);
    expect(subject.length).toBeLessThanOrEqual(200);
  });

  it('每一句 40 字以內，不用分號', () => {
    const { text } = buildSubleaseOwnerNotice(INPUT);
    expect(text).not.toMatch(/[;；]/);
    // 固定句子（不含合約欄位的值）逐句檢查
    for (const sentence of text.split(/[。\n]/)) {
      if (/^(轉租標的範圍|租賃期間|次承租人姓名|次承租人通訊地址)：/.test(sentence)) continue;
      expect(sentence.length, sentence).toBeLessThanOrEqual(40);
    }
  });
});

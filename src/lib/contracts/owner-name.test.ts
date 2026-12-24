import { describe, expect, it } from 'vitest';
import { ownerRoleOf, resolveOwnerName } from './owner-name';

// #1286：契約上屋主那一方的姓名。純函式的判斷：一個姓名、缺姓名、遮罩姓名、多個單位的姓名不同。
// 送件是否有效由資料庫函式 registry.unit_owner_names 決定，這裡只看它回的姓名。

describe('resolveOwnerName', () => {
  it('每個單位都是同一個完整姓名時用它', () => {
    expect(resolveOwnerName([{ label: '大安一號', names: ['林雅華'] }])).toEqual({ ok: true, name: '林雅華' });
    expect(resolveOwnerName([{ label: 'A', names: ['林雅華'] }, { label: 'B', names: [' 林雅華 '] }])).toEqual({ ok: true, name: '林雅華' });
  });

  it('法人屋主用公司名稱', () => {
    expect(resolveOwnerName([{ label: 'A', names: ['大安資產管理股份有限公司'] }])).toEqual({ ok: true, name: '大安資產管理股份有限公司' });
  });

  it('沒有核對過的姓名時擋下，寫出是哪一個租賃單位、缺什麼、誰能處理', () => {
    const result = resolveOwnerName([{ label: 'A', names: ['林雅華'] }, { label: '大安二號', names: [] }]);
    expect(result).toMatchObject({ ok: false, code: 'owner_name_missing' });
    expect(!result.ok && result.message).toBe('「大安二號」沒有平台核對過的屋主姓名。請屋主送出出租權源文件，等平台核對通過後再送簽；業者經由申請取得這個物件時，請先確認申請仍然有效');
  });

  it.each(['林○華', '林◯華', '林*華', '林＊華', '○○○'])('姓名含遮罩字元（%s）時擋下', (masked) => {
    const result = resolveOwnerName([{ label: '大安一號', names: [masked] }]);
    expect(result).toMatchObject({ ok: false, code: 'owner_name_masked' });
    // 已核對的物件不收新的送件（#1367），所以不寫「請屋主重新送件」，寫目前能處理的人
    expect(!result.ok && result.message).toBe(`「大安一號」核對過的屋主姓名「${masked}」含遮罩字元，不能印在契約上。已核對的物件目前不收新的送件，請洽平台營運人員處理`);
  });

  it('已核對但沒有可用的姓名時擋下，寫明洽平台營運人員', () => {
    const result = resolveOwnerName([{ label: '大安一號', names: ['  '] }]);
    expect(result).toMatchObject({ ok: false, code: 'owner_name_missing' });
    expect(!result.ok && result.message).toBe('「大安一號」核對過的送件沒有可用的屋主姓名。已核對的物件目前不收新的送件，請洽平台營運人員處理');
  });

  it('多個單位的姓名不同時擋下，列出各單位的姓名，請業者分開建立案件', () => {
    const result = resolveOwnerName([
      { label: 'A', names: ['林雅華'] },
      { label: 'B', names: ['王志明'] },
    ]);
    expect(result).toMatchObject({ ok: false, code: 'owner_name_mismatch' });
    expect(!result.ok && result.message).toBe('委託標的的屋主姓名不同：「A」是林雅華，「B」是王志明。一份契約只能有一位委託人，請分開建立案件');
  });

  it('包租與租賃含多個單位而姓名不同時，稱呼用出租人', () => {
    const result = resolveOwnerName([{ label: 'A', names: ['林雅華'] }, { label: 'B', names: ['王志明'] }], '出租人');
    expect(!result.ok && result.message).toBe('租賃標的的屋主姓名不同：「A」是林雅華，「B」是王志明。一份契約只能有一位出租人，請分開建立案件');
  });

  it('一個單位有兩個屋主姓名時同樣擋下', () => {
    expect(resolveOwnerName([{ label: 'A', names: ['林雅華', '王志明'] }])).toMatchObject({ ok: false, code: 'owner_name_mismatch' });
  });

  it('沒有任何單位時當作缺姓名', () => {
    expect(resolveOwnerName([])).toMatchObject({ ok: false, code: 'owner_name_missing' });
  });
});

describe('ownerRoleOf：擋下訊息裡屋主那一方的稱呼', () => {
  it('委託管理與委託租賃是委託人，包租與租賃是出租人', () => {
    expect(ownerRoleOf('management')).toBe('委託人');
    expect(ownerRoleOf('letting_mandate')).toBe('委託人');
    expect(ownerRoleOf('master_lease')).toBe('出租人');
    expect(ownerRoleOf('lease')).toBe('出租人');
  });
});

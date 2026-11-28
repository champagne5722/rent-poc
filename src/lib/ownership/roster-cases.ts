// 所有權部驗證的共用案例（MIL-223）。TypeScript 的 validateRoster（roster.test.ts）與資料庫的
// registry.normalize_ownership_roster（ownership-roster.test.ts）跑同一份，確認兩邊對每一個輸入的判斷與正規化結果相同。
// 只給測試用。

export interface RosterCase {
  name: string;
  roster: unknown;
  ok: boolean;
}

const row = (holder: unknown, extra: Record<string, unknown> = {}) => ({ holder_masked: holder, ...extra });
const mine = (holder: unknown, extra: Record<string, unknown> = {}) => row(holder, { is_applicant: true, ...extra });
const roster = (ownership_type: unknown, rows: unknown, printed_on: unknown = '2026-11-20') => ({ printed_on, ownership_type, rows });
const others = (count: number) => Array.from({ length: count }, (_, i) => row(`王○${i}`));
const half = (num: number, den: number) => ({ share_num: num, share_den: den });

export const ROSTER_CASES: readonly RosterCase[] = [
  // 合法
  { name: '單獨所有，沒填應有部分', ok: true, roster: roster('sole', [mine('王○明')]) },
  { name: '單獨所有，明寫 1/1', ok: true, roster: roster('sole', [mine('王○明', half(1, 1))]) },
  { name: '單獨所有，應有部分是 null', ok: true, roster: roster('sole', [mine('王○明', { share_num: null, share_den: null })]) },
  { name: '分別共有，兩人各 1/2，帶登記次序', ok: true, roster: roster('common', [mine('王○明', { ...half(1, 2), registration_seq: '0001' }), row('王○華', { ...half(1, 2), registration_seq: '0002' })]) },
  { name: '分別共有，申請人是第二列', ok: true, roster: roster('common', [row('王○華', half(1, 2)), mine('王○明', half(1, 2))]) },
  { name: '分別共有，三人各 1/3', ok: true, roster: roster('common', [mine('甲', half(1, 3)), row('乙', half(1, 3)), row('丙', half(1, 3))]) },
  { name: '分別共有，1/2 + 1/3 + 1/6', ok: true, roster: roster('common', [mine('甲', half(1, 2)), row('乙', half(1, 3)), row('丙', half(1, 6))]) },
  { name: '分別共有，2/4 + 2/4（未約分）', ok: true, roster: roster('common', [mine('甲', half(2, 4)), row('乙', half(2, 4))]) },
  { name: '分別共有，1/999999 + 999998/999999', ok: true, roster: roster('common', [mine('甲', half(1, 999999)), row('乙', half(999998, 999999))]) },
  { name: '分別共有，沒填比例，推定均等', ok: true, roster: roster('common', [mine('甲'), row('乙')]) },
  { name: '公同共有，沒填比例，三人推定 1/3', ok: true, roster: roster('joint', [mine('甲'), row('乙'), row('丙')]) },
  { name: '公同共有，填了 1/4 + 3/4', ok: true, roster: roster('joint', [mine('甲', half(1, 4)), row('乙', half(3, 4))]) },
  { name: '登記次序可以重複', ok: true, roster: roster('common', [mine('甲', { registration_seq: '0001' }), row('乙', { registration_seq: '0001' })]) },
  { name: '登記次序是 null', ok: true, roster: roster('common', [mine('甲', { registration_seq: null }), row('乙', { registration_seq: null })]) },
  { name: '遮罩姓名可以重複', ok: true, roster: roster('common', [mine('王○明'), row('王○明')]) },
  { name: '遮罩姓名前後的半形空白會去掉', ok: true, roster: roster('common', [mine('  王○明 '), row('王○華')]) },
  { name: '輸入的 row_no、share_presumed 與多餘欄位被忽略', ok: true, roster: roster('common', [mine('甲', { row_no: 9, share_presumed: true, extra: 1 }), row('乙', { row_no: 1 })]) },
  { name: '申請人標記是 null 的列不算申請人', ok: true, roster: roster('common', [mine('甲'), row('乙', { is_applicant: null })]) },
  { name: '公同共有 50 列，推定 1/50', ok: true, roster: roster('joint', [mine('申請人'), ...others(49)]) },
  { name: '列印日期是下限當天', ok: true, roster: roster('sole', [mine('王○明')], '1900-01-01') },
  { name: '閏日', ok: true, roster: roster('sole', [mine('王○明')], '2024-02-29') },
  { name: '遮罩姓名含五位連續數字可收', ok: true, roster: roster('common', [mine('甲'), row('王○華12345')]) },
  { name: '遮罩姓名恰好 40 字可收', ok: true, roster: roster('common', [mine('甲'), row('王'.repeat(40))]) },

  // 不合法
  { name: '不是物件', ok: false, roster: [] },
  { name: 'null', ok: false, roster: null },
  { name: '分別共有合計小於 1', ok: false, roster: roster('common', [mine('甲', half(1, 2)), row('乙', half(1, 3))]) },
  { name: '分別共有合計大於 1', ok: false, roster: roster('common', [mine('甲', half(2, 3)), row('乙', half(2, 3))]) },
  { name: '公同共有填了但合計不是 1', ok: false, roster: roster('joint', [mine('甲', half(1, 4)), row('乙', half(1, 4))]) },
  { name: '合計差一點點（三個 1/3 再加 1/999999）', ok: false, roster: roster('common', [mine('甲', half(1, 3)), row('乙', half(1, 3)), row('丙', half(1, 3)), row('丁', half(1, 999999))]) },
  { name: '只有部分列填了應有部分', ok: false, roster: roster('common', [mine('甲', half(1, 2)), row('乙')]) },
  { name: '只填分子', ok: false, roster: roster('common', [mine('甲', { share_num: 1 }), row('乙', half(1, 2))]) },
  { name: '只填分母', ok: false, roster: roster('common', [mine('甲', { share_den: 2 }), row('乙', half(1, 2))]) },
  { name: '分子大於分母', ok: false, roster: roster('common', [mine('甲', half(3, 2)), row('乙', half(1, 2))]) },
  { name: '分子是 0', ok: false, roster: roster('common', [mine('甲', half(0, 2)), row('乙', half(1, 2))]) },
  { name: '分子是負數', ok: false, roster: roster('common', [mine('甲', half(-1, 2)), row('乙', half(1, 2))]) },
  { name: '分母 1000000', ok: false, roster: roster('common', [mine('甲', half(1, 1000000)), row('乙', half(1, 2))]) },
  { name: '應有部分不是整數', ok: false, roster: roster('common', [mine('甲', half(1.5, 3)), row('乙', half(1, 2))]) },
  { name: '應有部分是字串', ok: false, roster: roster('common', [mine('甲', { share_num: '1', share_den: '2' }), row('乙', half(1, 2))]) },
  { name: '應有部分是布林值', ok: false, roster: roster('common', [mine('甲', { share_num: true, share_den: 2 }), row('乙', half(1, 2))]) },
  { name: '單獨所有有兩列', ok: false, roster: roster('sole', [mine('甲'), row('乙')]) },
  { name: '單獨所有不是 1/1', ok: false, roster: roster('sole', [mine('甲', half(1, 2))]) },
  { name: '分別共有只有一列', ok: false, roster: roster('common', [mine('甲', half(1, 1))]) },
  { name: '公同共有只有一列', ok: false, roster: roster('joint', [mine('甲')]) },
  { name: '沒有標出申請人', ok: false, roster: roster('common', [row('甲'), row('乙')]) },
  { name: '標了兩個申請人', ok: false, roster: roster('common', [mine('甲'), mine('乙')]) },
  { name: '申請人標記不是布林值', ok: false, roster: roster('common', [mine('甲'), row('乙', { is_applicant: 'yes' })]) },
  { name: '遮罩姓名含身分證字號', ok: false, roster: roster('common', [mine('甲'), row('A123456789')]) },
  { name: '遮罩姓名夾著身分證字號', ok: false, roster: roster('common', [mine('甲'), row('姓名 F234567890')]) },
  { name: '遮罩姓名含六位連續數字', ok: false, roster: roster('common', [mine('甲'), row('王○華123456')]) },
  { name: '遮罩姓名是空字串', ok: false, roster: roster('common', [mine('甲'), row('')]) },
  { name: '遮罩姓名只有半形空白', ok: false, roster: roster('common', [mine('甲'), row('   ')]) },
  { name: '遮罩姓名含換行', ok: false, roster: roster('common', [mine('甲'), row('王\n華')]) },
  { name: '遮罩姓名含 Tab', ok: false, roster: roster('common', [mine('甲'), row('王\t華')]) },
  { name: '遮罩姓名 41 字', ok: false, roster: roster('common', [mine('甲'), row('王'.repeat(41))]) },
  { name: '遮罩姓名不是字串', ok: false, roster: roster('common', [mine('甲'), row(123)]) },
  { name: '沒有遮罩姓名', ok: false, roster: roster('common', [mine('甲'), {}]) },
  { name: '列不是物件', ok: false, roster: roster('common', [mine('甲'), 'x']) },
  { name: '登記次序不是 4 位數字', ok: false, roster: roster('common', [mine('甲', { registration_seq: '12' }), row('乙')]) },
  { name: '登記次序是數字', ok: false, roster: roster('common', [mine('甲', { registration_seq: 1 }), row('乙')]) },
  { name: '登記次序有英文字母', ok: false, roster: roster('common', [mine('甲', { registration_seq: '00A1' }), row('乙')]) },
  { name: '列印日期晚於今天', ok: false, roster: roster('sole', [mine('甲')], '2999-01-01') },
  { name: '列印日期不是有效日期', ok: false, roster: roster('sole', [mine('甲')], '2026-02-30') },
  { name: '列印日期是非閏年的 2 月 29 日', ok: false, roster: roster('sole', [mine('甲')], '2026-02-29') },
  { name: '列印日期格式用斜線', ok: false, roster: roster('sole', [mine('甲')], '2026/11/20') },
  { name: '列印日期早於 1900', ok: false, roster: roster('sole', [mine('甲')], '1899-12-31') },
  { name: '列印日期不是字串', ok: false, roster: roster('sole', [mine('甲')], 20261120) },
  { name: '沒有列印日期', ok: false, roster: { ownership_type: 'sole', rows: [mine('甲')] } },
  { name: '類型不明', ok: false, roster: roster('tenancy', [mine('甲'), row('乙')]) },
  { name: '類型是 null', ok: false, roster: roster(null, [mine('甲')]) },
  { name: '沒有任何列', ok: false, roster: roster('sole', []) },
  { name: '列不是陣列', ok: false, roster: roster('sole', { a: 1 }) },
  { name: '超過 50 列', ok: false, roster: roster('joint', [mine('申請人'), ...others(50)]) },
];

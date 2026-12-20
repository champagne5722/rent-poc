// 「總覽」頁面範本的事實標籤：一列上要使用者注意的那件事。
// 型別只收帶數字的事實（空了幾天、報修幾天、幾天後到期、登錄申請提出幾天），沒有只放形容詞的寫法，
// 所以「需要注意」「有風險」這種看不出發生什麼事的標籤過不了型別檢查（overview-fact.test.ts 有證明）。
// 畫面上的字只由 overviewFactText 產生，頁面不傳字串。要加新的事實：在這裡加一種 kind、它的數字欄位與文字，
// 再把文字的樣式登記到 src/lib/ui-copy/terms.json。

export type OverviewFact =
  | { kind: 'vacant'; days: number; urgent?: boolean }
  | { kind: 'repair-open'; days: number; urgent?: boolean }
  | { kind: 'lease-ending'; daysLeft: number; urgent?: boolean }
  // 登錄申請的兩種步驟：天數是申請提出到今天的天數。只知道步驟、不知道天數時不能當事實
  | { kind: 'registration-awaiting-transcript'; days: number; urgent?: boolean }
  | { kind: 'registration-failed'; days: number; urgent?: boolean };

export function overviewFactText(fact: OverviewFact): string {
  switch (fact.kind) {
    case 'vacant':
      return `空置 ${fact.days} 天`;
    case 'repair-open':
      return `報修 ${fact.days} 天還沒修好`;
    case 'lease-ending':
      return fact.daysLeft === 0 ? '租賃合約今天到期' : `租賃合約 ${fact.daysLeft} 天後到期`;
    case 'registration-awaiting-transcript':
      return `登錄申請已 ${fact.days} 天，待交謄本`;
    case 'registration-failed':
      return `登錄申請已 ${fact.days} 天，未通過`;
  }
}

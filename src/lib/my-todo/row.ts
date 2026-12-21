import type { TodoGroup } from './sort';

// 「我的待辦」頁的一列（#871）。只有型別：畫面吃這個形狀，資料來自資料庫（real-todo.ts）。

export type MyTodoKind = 'case' | 'request' | 'inquiry' | 'repair';

export interface MyTodoFact {
  label: string;
  value: string;
}

/** 期限的依據。statutory 附條文；組織預設只寫理由，不得寫成法定。 */
export interface MyTodoBasis {
  label: string;
  origin: 'statutory' | 'org-default';
  originLabel: string;
  legalBasis: readonly string[];
  startPoint: string;
  note: string | null;
}

export interface MyTodoRow {
  id: string;
  /** 這一列對應的案件；不是案件的待辦（申請、詢問、修繕）是 null。能直接開到案件詳情（#874）。 */
  caseId: string | null;
  /** 案件詳情頁內的錨點（頁面區塊的 id）。有值時待辦連結帶 `#錨點`，直接到那一區（#1086）。 */
  caseAnchor?: string;
  group: TodoGroup;
  kind: MyTodoKind;
  /** 要做什麼。 */
  action: string;
  /** 哪一件案件、申請、詢問或修繕紀錄。 */
  subject: string;
  /** 哪個物件。 */
  place: string;
  /** 等誰；只有「等別人」的列才有。 */
  waitingFor: string | null;
  /** 可簽日是最早可以簽的日子，不是截止日，所以和期限分開稱呼。 */
  dueLabel: '期限' | '可簽日';
  /** 台北日曆日 YYYY-MM-DD。 */
  dueDate: string | null;
  /** 期限的文字，例如「剩 13 天」「3 天後可簽」。 */
  dueText: string | null;
  basis: MyTodoBasis | null;
  facts: readonly MyTodoFact[];
}

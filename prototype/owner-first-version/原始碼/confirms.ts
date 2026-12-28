// 承租人的確認：入住點交、搬走點交、起租前解除、不搬了、紙本租約是不是他簽的。
// 承租人沒有帳號，從信裡的連結確認；沒有 Email 時當面或用紙本，由經手的一方代為記錄（#1588、#1626、#1628、ADR-0032）。

/* eslint-disable @typescript-eslint/no-explicit-any */
type Case = any;
export type AskKind = 'in' | 'out' | 'rescind' | 'stay' | 'sign';
export interface Note {
  on: string;
  who: 'tenant' | 'owner';
  text: string;
}
export interface Confirm {
  id: string;
  kind: AskKind;
  /** 哪天送出這一份。 */
  on: string;
  /** 業者經手時，是哪一家。 */
  by?: string;
  /** 最近一次寄出連結的日子。沒有 Email 就是 null。 */
  sent: string | null;
  times: number;
  email?: string;
  /** 連結或提議到哪天為止。 */
  until: string;
  opened?: string;
  /** 對方看到的內容。 */
  lines: string[];
  /** 點交的日子。 */
  day?: string;
  /** 點交時填的電表度數與照片，更正重寄時帶回來。 */
  meter?: string;
  photo?: string;
  notes: Note[];
  /** 等確認、確認了、不同意而結束、收回或過期。點交沒有「不同意而結束」。 */
  state: 'wait' | 'ok' | 'no' | 'off';
  doneOn?: string;
  how?: 'link' | 'onsite' | 'paper' | 'urge';
  doneBy?: string;
  file?: string;
  urged?: string;
  why?: string;
}
export const KIND: Record<AskKind, string> = { in: '入住點交', out: '搬走點交', rescind: '解除租約', stay: '不搬了', sign: '紙本租約' };
export const asksOf = (c: Case): Confirm[] => c.asks ?? [];
/** 正在等承租人確認的那一件。 */
export const waitOf = (c: Case, ...kinds: AskKind[]): Confirm | undefined => asksOf(c).find((x) => x.state === 'wait' && (!kinds.length || kinds.includes(x.kind)));
export const lastAsk = (c: Case, kind: AskKind): Confirm | undefined => asksOf(c).filter((x) => x.kind === kind).at(-1);
/** 點交要的是「確認」，提議要的是「同意」。 */
export const isHand = (x: Confirm) => x.kind === 'in' || x.kind === 'out';

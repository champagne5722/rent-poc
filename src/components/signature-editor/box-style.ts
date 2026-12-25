import type { SignerRole } from '@/lib/types';

/** 框的邊線與底色，選到時底色加深。類別必須整段寫出來，Tailwind 才產生得到。 */
interface BoxStyle {
  box: string;
  selected: string;
}

// 出租人等甲方用主色，承租人等乙方用警告色，其他簽署人用次要文字色，重疊時用錯誤色。
// 不只靠顏色：框內寫簽署人的稱謂，選到的框是實線，重疊另有文字提示。字用一般的文字色。
const NEUTRAL: BoxStyle = { box: 'border-muted-foreground bg-muted-foreground/12', selected: 'bg-muted-foreground/24' };
export const BOX_STYLE: Record<SignerRole, BoxStyle> = {
  party_a: { box: 'border-primary bg-primary/12', selected: 'bg-primary/24' },
  party_b: { box: 'border-warning bg-warning/12', selected: 'bg-warning/24' },
  practitioner: NEUTRAL,
  co_owner: NEUTRAL,
};
export const OVERLAP_STYLE: BoxStyle = { box: 'border-destructive bg-destructive/12', selected: 'bg-destructive/24' };

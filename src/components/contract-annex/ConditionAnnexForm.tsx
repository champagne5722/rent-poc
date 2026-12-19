'use client';

import { annexValueMax } from '@/lib/master-lease-annex/input';
import type { ReactNode } from 'react';
import { Checkbox } from '@/components/reui/ui/checkbox';
import { Input } from '@/components/reui/ui/input';
import { RadioGroup, RadioGroupItem } from '@/components/reui/ui/radio-group';
import { chooseOption, setFilledOn, setValue } from '@/lib/contract-annex/edit';
import { CONDITION_ANNEX_ITEMS, renderConditionAnnex, type ConditionAnnex } from '@/lib/master-lease-annex';
import { annexTokens, type AnnexToken } from '@/lib/master-lease-annex/form-tokens';

// 附件一「租賃標的現況確認書」的畫面（#862）。照官方的 12 項逐項排：官方文字原樣印出，勾選與填寫處排在官方文字裡。
// 草稿可以填；送簽之後（editable 是 false）不畫任何輸入，只印送簽時的內容，沒有改寫的入口。
// 選項與文字只有 master-lease-annex/definition.ts 一份，這裡不寫死任何官方文字。

const ITEM = 'border-b py-3';
const NUMERIC_KEY = /Area$|Count$|No$|Level$|^(rooms|halls|baths)$|Monthly$|Quarterly$|Yearly$|Amount$|^equipment:(?!other)/;

interface FormProps {
  annex: ConditionAnnex;
  editable: boolean;
  onChange?: (next: ConditionAnnex) => void;
}

export default function ConditionAnnexForm({ annex, editable, onChange }: FormProps) {
  if (!editable || !onChange) return <ConditionAnnexText annex={annex} />;
  return (
    <div>
      <div className={`${ITEM} flex flex-wrap items-center gap-2 text-sm`}>
        <label htmlFor="annex-filled-on">填表日期</label>
        <Input id="annex-filled-on" type="date" className="h-7 w-40" value={annex.filledOn} onChange={(e) => onChange(setFilledOn(annex, e.target.value))} />
      </div>
      {CONDITION_ANNEX_ITEMS.map(({ no, content, remark }) => (
        <section key={no} aria-label={`第 ${no} 項`} className={ITEM}>
          <h3 className="mb-1.5 text-sm font-medium">第 {no} 項</h3>
          <div className="flex flex-wrap items-center gap-x-1.5 gap-y-1 text-sm">{renderTokens(annexTokens(content), annex, no, onChange)}</div>
          {remark && <p className="mt-2 whitespace-pre-line text-xs text-muted-foreground">{remark}</p>}
        </section>
      ))}
    </div>
  );
}

/** 唯讀：送簽時的內容，勾選的印實心，沒填的印底線，和印出來的文件同一段文字。 */
function ConditionAnnexText({ annex }: { annex: ConditionAnnex }) {
  const rows = renderConditionAnnex(annex);
  const filledOn = annex.filledOn ? annex.filledOn.replace(/^(\d{4})-(\d{2})-(\d{2})$/, (_m, y: string, mo: string, d: string) => `民國${Number(y) - 1911}年${Number(mo)}月${Number(d)}日`) : '＿＿＿';
  return (
    <div>
      <p className={`${ITEM} text-sm`}>填表日期：{filledOn}</p>
      {rows.map(({ no, content, remark }) => (
        <section key={no} aria-label={`第 ${no} 項`} className={ITEM}>
          <h3 className="mb-1.5 text-sm font-medium">第 {no} 項</h3>
          <p className="whitespace-pre-line text-sm">{content}</p>
          {remark && <p className="mt-2 whitespace-pre-line text-xs text-muted-foreground">{remark}</p>}
        </section>
      ))}
    </div>
  );
}

/**
 * 把內容標記排成畫面。同一個鍵的單選項目包進一個 RadioGroup：
 * 從第一個到最後一個選項之間的文字與填寫處都在群組裡，群組本身不佔版面（contents）。
 */
function renderTokens(tokens: readonly AnnexToken[], annex: ConditionAnnex, no: number, onChange: (next: ConditionAnnex) => void, group?: string): ReactNode[] {
  const out: ReactNode[] = [];
  for (let i = 0; i < tokens.length; i += 1) {
    const token = tokens[i];
    if (token.type === 'break') {
      out.push(<span key={i} aria-hidden className="basis-full" />);
    } else if (token.type === 'text') {
      out.push(<span key={i}>{token.text}</span>);
    } else if (token.type === 'input') {
      out.push(
        <Input
          key={i}
          aria-label={`第 ${no} 項 ${token.label}`}
          maxLength={annexValueMax(token.key)}
          className={`h-7 ${NUMERIC_KEY.test(token.key) ? 'w-24' : 'w-48'}`}
          value={annex.values[token.key] ?? ''}
          onChange={(e) => onChange(setValue(annex, token.key, e.target.value))}
        />,
      );
    } else if (token.single && token.key === group) {
      out.push(
        <label key={i} className="inline-flex min-h-6 items-center gap-1.5">
          <RadioGroupItem value={token.value} aria-label={token.label === '' ? `第 ${no} 項的選項` : undefined} />
          {token.label}
        </label>,
      );
    } else if (token.single) {
      let last = i;
      tokens.forEach((t, index) => {
        if (index >= i && t.type === 'choice' && t.single && t.key === token.key) last = index;
      });
      const slice = tokens.slice(i, last + 1);
      out.push(
        <RadioGroup
          key={i}
          aria-label={`第 ${no} 項`}
          className="contents"
          value={annex.choices[token.key] ?? ''}
          onValueChange={(value) => onChange(chooseOption(annex, token.key, value))}
        >
          {renderTokens(slice, annex, no, onChange, token.key)}
        </RadioGroup>,
      );
      i = last;
    } else {
      out.push(
        <label key={i} className="inline-flex min-h-6 items-center gap-1.5">
          <Checkbox
            aria-label={token.label === '' ? `第 ${no} 項的選項` : undefined}
            checked={annex.choices[token.key] === token.value}
            onCheckedChange={(checked) => onChange(chooseOption(annex, token.key, checked === true ? token.value : null))}
          />
          {token.label}
        </label>,
      );
    }
  }
  return out;
}

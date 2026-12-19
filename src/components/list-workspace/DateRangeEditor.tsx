'use client';

import { dateRangeOf } from '@/lib/list-workspace/date-range';
import type { FilterEditorProps } from '@/components/reui/filters/filters-types';
import { Button } from '@/components/reui/ui/button';
import { Input } from '@/components/reui/ui/input';
import { cn } from '@/lib/utils';

// 列表篩選的日期區間編輯器（#954）。原生日期輸入：可用鍵盤直接輸入年月日，也能開瀏覽器的日期選擇器。
// 值是 [起日, 迄日]，台北日期字串。只填一個日期或迄日早於起日時，條件不生效（篩選純函式不篩掉資料），這裡寫出原因並保留輸入值。

interface FieldsProps {
  value: unknown;
  onChange: (value: [string, string]) => void;
  /** 在輸入欄位按 Enter。 */
  onSubmit: () => void;
  autoFocusRef?: (el: HTMLElement | null) => void;
}

// min 與 max 讓年份只收四位數：瀏覽器的日期欄位預設年份可輸入六位，連打 20270320 會全進年份
const INPUT_CLASS = 'h-8 min-h-6 px-1.5 text-sm tabular-nums';
const MIN_DATE = '1900-01-01';
const MAX_DATE = '9999-12-31';

export function DateRangeFields({ value, onChange, onSubmit, autoFocusRef }: FieldsProps) {
  const range = dateRangeOf(value);
  const reversed = range.state === 'reversed';
  const hasInput = range.from !== '' || range.to !== '';
  const message = reversed ? '迄日不得早於起日' : range.state === 'incomplete' && hasInput ? '條件未完成' : null;
  const keys = (event: React.KeyboardEvent) => {
    if (event.key === 'Enter' && !event.nativeEvent.isComposing) {
      event.preventDefault();
      onSubmit();
    }
  };
  return (
    <div className="flex flex-col gap-2">
      <div className="grid grid-cols-2 gap-2">
        <label className="flex flex-col gap-1 text-xs text-muted-foreground">
          起日
          <Input
            ref={autoFocusRef}
            type="date"
            min={MIN_DATE}
            max={MAX_DATE}
            aria-label="起日"
            value={range.from}
            onChange={(e) => onChange([e.target.value, range.to])}
            onKeyDown={keys}
            className={INPUT_CLASS}
          />
        </label>
        <label className="flex flex-col gap-1 text-xs text-muted-foreground">
          迄日
          <Input
            type="date"
            min={MIN_DATE}
            max={MAX_DATE}
            aria-label="迄日"
            aria-invalid={reversed || undefined}
            aria-describedby={message ? 'date-range-message' : undefined}
            value={range.to}
            onChange={(e) => onChange([range.from, e.target.value])}
            onKeyDown={keys}
            className={cn(INPUT_CLASS, reversed && 'border-destructive')}
          />
        </label>
      </div>
      <div className="flex min-h-6 items-center justify-between gap-2">
        <p id="date-range-message" role={reversed ? 'alert' : undefined} className={cn('text-xs', reversed ? 'text-destructive' : 'text-muted-foreground')}>
          {message}
        </p>
        {hasInput && (
          <Button type="button" variant="ghost" size="sm" onClick={() => onChange(['', ''])}>
            清除日期
          </Button>
        )}
      </div>
    </div>
  );
}

/** 掛在 ReUI Filters 的欄位上（field.editor）。條件未完成時照樣套用，讓使用者回來修正；篩選本身不會因此篩掉資料。 */
export function DateRangeEditor({ value, onValueChange, commit, cancel, autoFocusProps, labels, host }: FilterEditorProps) {
  return (
    <div data-slot="filter-editor" className="flex w-72 max-w-[calc(100vw-2rem)] flex-col gap-2 p-2">
      <DateRangeFields
        value={value}
        onChange={(v) => onValueChange(v)}
        onSubmit={() => commit()}
        autoFocusRef={autoFocusProps.ref}
      />
      <div className="flex items-center justify-end gap-1.5">
        {host === 'amend' && (
          <Button type="button" variant="ghost" size="sm" onClick={cancel}>
            {labels.discard}
          </Button>
        )}
        <Button type="button" size="sm" onClick={() => commit()}>
          {labels.apply}
        </Button>
      </div>
    </div>
  );
}

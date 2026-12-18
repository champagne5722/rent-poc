'use client';

import type { ReactNode } from 'react';
import { Plus, Trash2 } from 'lucide-react';
import { Button } from '@/components/reui/ui/button';
import { Input } from '@/components/reui/ui/input';
import { NativeSelect } from '@/components/reui/ui/native-select';
import { RadioGroup, RadioGroupItem } from '@/components/reui/ui/radio-group';
import { Table, TableBody, TableCell, TableHead, TableHeader, TableRow } from '@/components/reui/ui/table';
import { addExtra, patchEntry, patchExtra, removeExtra } from '@/lib/contract-annex/edit';
import { REPAIR_ANNEX_ITEMS, type RepairAnnexDocument } from '@/lib/master-lease-annex/repair';
import type { RepairAnnex, RepairEntry } from '@/lib/master-lease-annex/types';

// 附件三「出租人負擔修繕費用之項目及範圍確認書」的畫面（#862）。
// 本文、明細表的欄名與附註取自 renderRepairAnnex，不在這裡寫死官方文字。草稿可以填；送簽之後（editable 是 false）只印送簽時的內容。
// 明細表的設備是官方的例示，由租賃雙方依實際情形約定，所以不要求每一列都填。

const HANDOVER = [{ value: 'as_is', label: '現狀' }, { value: 'after_repair', label: '修繕後點交' }] as const;
const PAYER = [{ value: 'operator', label: '包租業' }, { value: 'lessor', label: '出租人' }, { value: 'other', label: '其他' }] as const;

/** 附註 4 的兩個選項文字，取自附註原文：「□同本契約…」「□其他聯絡方式：（如有，請另行填載）＿＿＿。」。填寫處由輸入欄取代，句號留在選項文字 */
export function contactOptionLabels(note: string): { clause: string; other: string } {
  const [, clause = '', other = ''] = note.split('\n').map((line) => line.replace(/^[□■]/, ''));
  return { clause, other: other.replace(/＿+/, '') };
}

interface FormProps {
  annex: RepairAnnex;
  doc: RepairAnnexDocument;
  editable: boolean;
  onChange?: (next: RepairAnnex) => void;
}

export default function RepairAnnexForm({ annex, doc, editable, onChange }: FormProps) {
  return (
    <div className="flex flex-col gap-6">
      <p className="text-sm">{doc.body}</p>
      <p className="text-sm text-muted-foreground">
        {doc.addressee[0]}
        <br />
        {doc.addressee[1]}
      </p>
      <h3 className="text-sm font-medium">{doc.scheduleTitle}</h3>
      {editable && onChange ? <RepairEditor annex={annex} doc={doc} onChange={onChange} /> : <RepairText doc={doc} />}
    </div>
  );
}

/** 唯讀：送簽時的內容，和印出來的文件同一段文字。 */
function RepairText({ doc }: { doc: RepairAnnexDocument }) {
  return (
    <>
      <Table>
        <TableHeader>
          <TableRow>
            {doc.columns.map((column) => (
              <TableHead key={column}>{column}</TableHead>
            ))}
          </TableRow>
        </TableHeader>
        <TableBody>
          {doc.rows.map((row, index) => (
            <TableRow key={index}>
              {row.map((cell, cellIndex) => (
                <TableCell key={cellIndex} className="whitespace-pre-line align-top">
                  {cell}
                </TableCell>
              ))}
            </TableRow>
          ))}
        </TableBody>
      </Table>
      <NotesText notes={doc.notes} />
    </>
  );
}

function NotesText({ notes }: { notes: readonly string[] }) {
  return (
    <ul className="flex flex-col gap-1 text-xs text-muted-foreground">
      {notes.map((note) => (
        <li key={note} className="whitespace-pre-line">
          {note}
        </li>
      ))}
    </ul>
  );
}

interface Row {
  key: string;
  area: string;
  item: string;
  /** 自己加的列在 extras 的位置。官方列出的設備是 null。 */
  extra: number | null;
  entry: RepairEntry;
}

function RepairEditor({ annex, doc, onChange }: { annex: RepairAnnex; doc: RepairAnnexDocument; onChange: (next: RepairAnnex) => void }) {
  const [, itemTitle, handoverTitle, damageTitle, costTitle, noteTitle] = doc.columns;
  const areas = REPAIR_ANNEX_ITEMS.map(([area, items]) => ({
    area,
    rows: items.map((item): Row => ({ key: `${area}:${item}`, area, item, extra: null, entry: annex.entries[`${area}:${item}`] ?? {} })),
  }));
  const extraRows = annex.extras.map((entry, index): Row => ({ key: `extra:${index}`, area: '其他', item: entry.item, extra: index, entry }));
  const patch = (row: Row, values: Partial<RepairEntry & { item: string }>) => onChange(row.extra === null ? patchEntry(annex, row.key, values) : patchExtra(annex, row.extra, values));
  const name = (row: Row) => (row.item ? `${row.area} ${row.item}` : `其他第 ${(row.extra ?? 0) + 1} 列`);
  const titles = [itemTitle, handoverTitle, damageTitle, costTitle, noteTitle];
  const contact = contactOptionLabels(doc.notes[3] ?? '');

  const payer = (row: Row, title: string, key: 'damage' | 'cost', otherKey: 'damageOther' | 'costOther') => (
    <div className="flex flex-col gap-1">
      <NativeSelect size="sm" aria-label={`${name(row)}的${title}`} value={row.entry[key] ?? ''} onChange={(e) => patch(row, { [key]: e.target.value || null, ...(e.target.value === 'other' ? {} : { [otherKey]: '' }) })}>
        <option value="">請選擇</option>
        {PAYER.map((p) => (
          <option key={p.value} value={p.value}>
            {p.label}
          </option>
        ))}
      </NativeSelect>
      {row.entry[key] === 'other' && <Input className="h-7" aria-label={`${name(row)}其他的${title}`} maxLength={100} value={row.entry[otherKey] ?? ''} onChange={(e) => patch(row, { [otherKey]: e.target.value })} />}
    </div>
  );

  const renderRow = (row: Row) => (
    <TableRow key={row.key}>
      <TableCell className="align-top">
        <div className="flex items-center gap-2">
          {row.extra === null ? (
            <span className="min-w-14">{row.item}</span>
          ) : (
            <Input className="h-7 w-32" aria-label={`其他第 ${row.extra + 1} 列的設備或設施`} maxLength={100} value={row.item} onChange={(e) => patch(row, { item: e.target.value })} />
          )}
          <Input className="h-7 w-16" aria-label={`${name(row)}的數量`} maxLength={20} placeholder="數量" value={row.entry.quantity ?? ''} onChange={(e) => patch(row, { quantity: e.target.value })} />
        </div>
      </TableCell>
      <TableCell className="align-top">
        <NativeSelect size="sm" aria-label={`${name(row)}的${handoverTitle}`} value={row.entry.handover ?? ''} onChange={(e) => patch(row, { handover: (e.target.value || null) as RepairEntry['handover'] })}>
          <option value="">請選擇</option>
          {HANDOVER.map((h) => (
            <option key={h.value} value={h.value}>
              {h.label}
            </option>
          ))}
        </NativeSelect>
      </TableCell>
      <TableCell className="align-top">{payer(row, damageTitle, 'damage', 'damageOther')}</TableCell>
      <TableCell className="align-top">{payer(row, costTitle, 'cost', 'costOther')}</TableCell>
      <TableCell className="align-top">
        <div className="flex items-center gap-1">
          <Input className="h-7" aria-label={`${name(row)}的${noteTitle}`} maxLength={200} value={row.entry.note ?? ''} onChange={(e) => patch(row, { note: e.target.value })} />
          {row.extra !== null && (
            <Button type="button" variant="ghost" size="icon-sm" aria-label={`移除${name(row)}`} onClick={() => onChange(removeExtra(annex, row.extra!))}>
              <Trash2 aria-hidden />
            </Button>
          )}
        </div>
      </TableCell>
    </TableRow>
  );

  return (
    <div className="flex flex-col gap-6">
      {areas.map(({ area, rows }) => (
        <section key={area} aria-label={area}>
          <h4 className="mb-1 text-sm font-medium">{area}</h4>
          <RepairTable titles={titles}>{rows.map(renderRow)}</RepairTable>
        </section>
      ))}
      <section aria-label="自己加的設備或設施">
        <h4 className="mb-1 text-sm font-medium">其他</h4>
        {extraRows.length > 0 && <RepairTable titles={titles}>{extraRows.map(renderRow)}</RepairTable>}
        <Button type="button" variant="outline" size="sm" className="mt-2" onClick={() => onChange(addExtra(annex))}>
          <Plus aria-hidden />
          新增設備或設施
        </Button>
      </section>
      <NotesText notes={doc.notes.slice(0, 3)} />
      <fieldset className="flex flex-col gap-1.5 text-sm">
        <legend className="mb-1 text-xs text-muted-foreground">{doc.notes[3]?.split('\n')[0]}</legend>
        <RadioGroup aria-label="修繕聯絡方式" value={annex.contact ?? ''} onValueChange={(value) => onChange({ ...annex, contact: value as 'clause' | 'other' })}>
          <label className="inline-flex min-h-6 items-center gap-1.5">
            <RadioGroupItem value="clause" />
            {contact.clause}
          </label>
          <label className="inline-flex min-h-6 items-center gap-1.5">
            <RadioGroupItem value="other" />
            {contact.other}
          </label>
        </RadioGroup>
        {annex.contact === 'other' && <Input className="h-7" aria-label="其他修繕聯絡方式" maxLength={200} value={annex.contactNote} onChange={(e) => onChange({ ...annex, contactNote: e.target.value })} />}
      </fieldset>
    </div>
  );
}

function RepairTable({ titles, children }: { titles: readonly string[]; children: ReactNode }) {
  return (
    <Table>
      <TableHeader>
        <TableRow>
          {titles.map((title) => (
            <TableHead key={title}>{title}</TableHead>
          ))}
        </TableRow>
      </TableHeader>
      <TableBody>{children}</TableBody>
    </Table>
  );
}

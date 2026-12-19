'use client';

// 建立與修改刊登的抽屜（#763，ADR-0101，新版 #965）。欄位 9 個，放側邊的抽屜（6 到 12 個欄位用抽屜）。
// 欄位的檢查在伺服端；被擋下的原因（物件未核對、地址讀不到、禁用字串、押金超過兩個月租金）原文顯示 API 回的訊息，畫面不預判。

import { useState, type ReactNode } from 'react';
import { errorProps } from '@/components/field-error';
import { Button } from '@/components/reui/ui/button';
import { Input } from '@/components/reui/ui/input';
import { Label } from '@/components/reui/ui/label';
import { Sheet, SheetContent, SheetDescription, SheetFooter, SheetHeader, SheetTitle } from '@/components/reui/ui/sheet';
import { Textarea } from '@/components/reui/ui/textarea';
import type { ListingPlace } from '@/lib/asset-detail/listing';
import { createListingRequest, LISTING_TEXT, listingFormInitial, updateListingRequest, type ListingFormValues } from '@/lib/listings/display';
import { BANNED_PHRASES, type MarkedLocation } from '@/lib/listings/input';
import type { Listing } from '@/lib/listings/repository';
import { listingErrorFields, type ListingField } from './listing-error';
import LocationPicker from './LocationPicker';

const num = (v: string): number | null => (v.trim() === '' ? null : Number(v));
const str = (n: number | null | undefined) => (n === null || n === undefined ? '' : String(n));

function Field({ id, label, hint, children }: { id: string; label: string; hint?: string; children: ReactNode }) {
  return (
    <div className="flex flex-col gap-1.5">
      <Label htmlFor={id}>{label}</Label>
      {children}
      {hint && <p className="text-xs text-muted-foreground">{hint}</p>}
    </div>
  );
}

const ERROR_ID = 'listing-form-error';

export interface ListingFormProps {
  open: boolean;
  onOpenChange(open: boolean): void;
  propertyId: string;
  listing: Listing | null;
  place: ListingPlace;
  /** 儲存成功後呼叫：由呼叫端寫回饋並重新讀取頁面。 */
  onSaved(message: string): void;
}

export default function ListingForm({ open, onOpenChange, propertyId, listing, place, onSaved }: ListingFormProps) {
  const initial = listingFormInitial(listing);
  // 對話框關閉時內容留著，淡出的過程中字才不會消失；重新打開時由 key 換成最新的刊登內容
  return (
    <Sheet open={open} onOpenChange={onOpenChange}>
      <SheetContent className="w-full gap-0 overflow-hidden sm:max-w-xl">
        {open && <FormBody key={listing?.updated_at ?? 'new'} initial={initial} propertyId={propertyId} listing={listing} place={place} onClose={() => onOpenChange(false)} onSaved={onSaved} />}
      </SheetContent>
    </Sheet>
  );
}

function FormBody({ initial, propertyId, listing, place, onClose, onSaved }: { initial: ListingFormValues; propertyId: string; listing: Listing | null; place: ListingPlace; onClose(): void; onSaved(message: string): void }) {
  const [title, setTitle] = useState(initial.title ?? '');
  const [rent, setRent] = useState(str(initial.rent));
  const [deposit, setDeposit] = useState(str(initial.deposit));
  const [fee, setFee] = useState(str(initial.management_fee ?? 0));
  const [from, setFrom] = useState(initial.available_from ?? '');
  const [age, setAge] = useState(str(initial.building_age));
  const [legalUse, setLegalUse] = useState(initial.legal_use ?? '');
  const [description, setDescription] = useState(initial.description ?? '');
  const [location, setLocation] = useState<MarkedLocation | null>(initial.location ?? null);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);

  const bad = new Set<ListingField>(error ? listingErrorFields(error) : []);
  const ep = (f: ListingField) => errorProps(bad.has(f), ERROR_ID);

  const save = async (event: React.FormEvent) => {
    event.preventDefault();
    const values: ListingFormValues = { title, description, rent: num(rent), deposit: num(deposit), management_fee: num(fee), available_from: from || null, building_age: num(age), legal_use: legalUse || null, location };
    setBusy(true);
    setError(null);
    try {
      const result = listing ? await updateListingRequest(listing.id, values) : await createListingRequest(propertyId, values);
      if (!result.ok) {
        setError(result.message);
        return;
      }
      onSaved(LISTING_TEXT.saved);
      onClose();
    } finally {
      setBusy(false);
    }
  };

  return (
    <form onSubmit={(e) => void save(e)} className="flex min-h-0 flex-1 flex-col">
      <SheetHeader>
        <SheetTitle>{listing ? LISTING_TEXT.drawerTitleEdit : LISTING_TEXT.drawerTitleCreate}</SheetTitle>
        <SheetDescription>前台租屋頁只顯示大概位置，不顯示門牌。</SheetDescription>
      </SheetHeader>
      <div className="flex min-h-0 flex-1 flex-col gap-4 overflow-y-auto px-4 pb-4">
        <Field id="listing-title" label="標題">
          <Input id="listing-title" value={title} maxLength={60} required {...ep('title')} onChange={(e) => setTitle(e.target.value)} />
        </Field>
        <div className="grid grid-cols-1 gap-4 sm:grid-cols-3">
          <Field id="listing-rent" label="租金">
            <Input id="listing-rent" type="number" inputMode="numeric" min={1} max={10_000_000} step={1} value={rent} required {...ep('rent')} onChange={(e) => setRent(e.target.value)} />
          </Field>
          <Field id="listing-deposit" label="押金" hint="押金不得超過兩個月租金。">
            <Input id="listing-deposit" type="number" inputMode="numeric" min={0} step={1} value={deposit} required {...ep('deposit')} onChange={(e) => setDeposit(e.target.value)} />
          </Field>
          <Field id="listing-fee" label="管理費">
            <Input id="listing-fee" type="number" inputMode="numeric" min={0} step={1} value={fee} {...ep('fee')} onChange={(e) => setFee(e.target.value)} />
          </Field>
        </div>
        <div className="grid grid-cols-1 gap-4 sm:grid-cols-3">
          <Field id="listing-from" label="可入住日">
            <Input id="listing-from" type="date" value={from} {...ep('from')} onChange={(e) => setFrom(e.target.value)} />
          </Field>
          <Field id="listing-age" label="屋齡（年）">
            <Input id="listing-age" type="number" inputMode="numeric" min={0} max={200} step={1} value={age} {...ep('age')} onChange={(e) => setAge(e.target.value)} />
          </Field>
          <Field id="listing-use" label="法定用途">
            <Input id="listing-use" value={legalUse} maxLength={40} {...ep('use')} onChange={(e) => setLegalUse(e.target.value)} />
          </Field>
        </div>
        <Field id="listing-location" label={LISTING_TEXT.location.label}>
          <LocationPicker id="listing-location" area={place.area} suggestion={place.suggestion} value={location} onChange={setLocation} />
        </Field>
        <Field id="listing-description" label="說明" hint={`刊登不得含「${BANNED_PHRASES.join('」「')}」（租賃住宅市場發展及管理條例第 13 條）。`}>
          <Textarea id="listing-description" {...ep('description')} rows={6} maxLength={2000} value={description} onChange={(e) => setDescription(e.target.value)} />
        </Field>
      </div>
      <SheetFooter className="border-t">
        {error && (
          <p id={ERROR_ID} role="alert" className="text-sm text-destructive">
            {error}
          </p>
        )}
        <div className="flex gap-2">
          <Button type="submit" disabled={busy} aria-busy={busy}>
            {busy ? '儲存中…' : LISTING_TEXT.save}
          </Button>
          <Button type="button" variant="outline" onClick={onClose}>
            {LISTING_TEXT.cancel}
          </Button>
        </div>
      </SheetFooter>
    </form>
  );
}

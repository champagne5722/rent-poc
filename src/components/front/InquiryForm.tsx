'use client';

import { useState } from 'react';
import { useRouter } from 'next/navigation';
import { trackInquirySent } from '@/lib/front-usage/track';
import { firstErrorField, validateInquiry, type InquiryErrors, type InquiryField, type InquiryValues } from '@/lib/front/inquiry-form';
import { Button } from './ui/button';
import { Input } from './ui/input';
import { Label } from './ui/label';
import { Textarea } from './ui/textarea';

const EMPTY: InquiryValues = { name: '', phone: '', email: '', viewing_note: '', message: '', consent: false };

// 詢問表單（page-blocks.md「詢問」）。個資告知全文顯示在表單內，不用彈出視窗，不摺疊。
// 送出到 POST /api/rent/listings/[id]/inquiries，帶 notice_version 與 consent: true。
export function InquiryForm({ listingId, noticeVersion, noticeText }: { listingId: string; noticeVersion: string; noticeText: string }) {
  const router = useRouter();
  const [values, setValues] = useState<InquiryValues>(EMPTY);
  const [errors, setErrors] = useState<InquiryErrors>({});
  const [serverError, setServerError] = useState<string | null>(null);
  const [sending, setSending] = useState(false);

  const set = <K extends keyof InquiryValues>(key: K, value: InquiryValues[K]) => setValues((v) => ({ ...v, [key]: value }));
  const errorId = (f: InquiryField) => `err-${f}`;
  const field = (f: InquiryField) => ({
    'aria-invalid': errors[f] ? (true as const) : undefined,
    'aria-describedby': errors[f] ? errorId(f) : undefined,
  });
  const fieldError = (f: InquiryField) =>
    errors[f] ? (
      <p id={errorId(f)} className="mt-1 text-sm text-destructive">
        {errors[f]}
      </p>
    ) : null;

  async function onSubmit(e: React.FormEvent) {
    e.preventDefault();
    if (sending) return;
    const found = validateInquiry(values);
    setErrors(found);
    setServerError(null);
    const bad = firstErrorField(found);
    if (bad) {
      document.getElementById(bad)?.focus();
      return;
    }
    setSending(true);
    try {
      const res = await fetch(`/api/rent/listings/${listingId}/inquiries`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ ...values, notice_version: noticeVersion, consent: true }),
      });
      if (res.ok) {
        trackInquirySent(listingId);
        router.push(`/rent/listings/${listingId}/inquiry/done`);
        return;
      }
      const body = (await res.json().catch(() => null)) as { error?: string } | null;
      setServerError(res.status === 404 ? '這間租屋已經下架，無法送出詢問。' : (body?.error ?? '送出失敗，請稍後再試。'));
    } catch {
      setServerError('網路連線有問題，請稍後再試。');
    }
    setSending(false);
  }

  return (
    <form onSubmit={(e) => void onSubmit(e)} noValidate className="space-y-5">
      <div>
        <Label htmlFor="name">姓名（必填）</Label>
        <Input id="name" name="name" autoComplete="name" required aria-required="true" value={values.name} onChange={(e) => set('name', e.target.value)} {...field('name')} />
        {fieldError('name')}
      </div>
      <div>
        <Label htmlFor="phone">手機（必填）</Label>
        <Input id="phone" name="phone" type="tel" inputMode="tel" autoComplete="tel" required aria-required="true" value={values.phone} onChange={(e) => set('phone', e.target.value)} {...field('phone')} />
        {fieldError('phone')}
      </div>
      <div>
        <Label htmlFor="email">Email（必填）</Label>
        <Input id="email" name="email" type="email" inputMode="email" autoComplete="email" required aria-required="true" value={values.email} onChange={(e) => set('email', e.target.value)} {...field('email')} aria-describedby={errors.email ? errorId('email') : 'hint-email'} />
        <p id="hint-email" className="mt-1 text-sm text-muted-foreground">
          用來寄確認信與看屋時間，簽約時寄簽署連結
        </p>
        {fieldError('email')}
      </div>
      <div>
        <Label htmlFor="viewing_note">方便看屋的時間（選填）</Label>
        <Input id="viewing_note" name="viewing_note" value={values.viewing_note} onChange={(e) => set('viewing_note', e.target.value)} {...field('viewing_note')} />
        {fieldError('viewing_note')}
      </div>
      <div>
        <Label htmlFor="message">想問刊登者的事（選填）</Label>
        <Textarea id="message" name="message" rows={4} value={values.message} onChange={(e) => set('message', e.target.value)} {...field('message')} />
        {fieldError('message')}
      </div>

      <section aria-labelledby="notice-h" className="rounded-card border border-border bg-section p-4">
        <h2 id="notice-h" className="font-heading text-lg text-foreground">
          個人資料告知
        </h2>
        <ul className="mt-2 space-y-1 text-sm text-foreground">
          {noticeText.split('\n').map((line) => (
            <li key={line}>{line}</li>
          ))}
        </ul>
      </section>

      <div>
        <label htmlFor="consent" className="flex min-h-11 cursor-pointer items-start gap-3 py-2 text-base text-foreground">
          <input
            id="consent"
            name="consent"
            type="checkbox"
            required
            aria-required="true"
            checked={values.consent}
            onChange={(e) => set('consent', e.target.checked)}
            className="mt-1 size-5 shrink-0 cursor-pointer accent-primary"
            aria-invalid={errors.consent ? true : undefined}
            aria-describedby={errors.consent ? errorId('consent') : undefined}
          />
          <span>我已閱讀上方的個人資料告知，同意平台把我的資料轉交給刊登者。</span>
        </label>
        {fieldError('consent')}
      </div>

      {serverError ? (
        <p role="alert" className="text-sm text-destructive">
          {serverError}
        </p>
      ) : null}
      <Button type="submit" size="lg" disabled={sending} className="w-full sm:w-auto">
        {sending ? '送出中…' : '送出詢問'}
      </Button>
      <p className="text-sm text-muted-foreground">平台不排時段、不帶看、不收定金。看屋時間與地點由你和刊登者約定。</p>
    </form>
  );
}

'use client';

import { useEffect, useRef, useState } from 'react';
import Link from 'next/link';
import { useRouter } from 'next/navigation';
import { Alert, AlertDescription, AlertTitle } from '@/components/reui/official/ui/alert';
import { Badge } from '@/components/reui/official/ui/badge';
import { Button } from '@/components/reui/official/ui/button';
import { Empty, EmptyDescription, EmptyHeader } from '@/components/reui/official/ui/empty';
import { Field, FieldError, FieldGroup, FieldLabel } from '@/components/reui/official/ui/field';
import { Input } from '@/components/reui/official/ui/input';
import { Item, ItemActions, ItemContent, ItemDescription, ItemGroup, ItemTitle } from '@/components/reui/official/ui/item';
import { Select, SelectContent, SelectItem, SelectTrigger, SelectValue } from '@/components/reui/official/ui/select';
import { Skeleton } from '@/components/reui/official/ui/skeleton';
import { Table, TableBody, TableCell, TableHead, TableHeader, TableRow } from '@/components/reui/official/ui/table';
import { REMINDER, type SecondAdminView } from '@/lib/design-system/prototype-second-admin';

// 只有一位管理員的提醒（#1788、ADR-0128）的原型內容：成員頁與我的待辦。假資料，不寫入資料。
// 提醒在兩個畫面的字相同：成員頁用官方的 Alert，我的待辦用官方的 Item 當一列待辦。正式串接在 #1787。

const ROLES = ['管理員', '業務人員', '唯讀'];
const EMAIL = /^[^\s@]+@[^\s@]+\.[^\s@]+$/;

/** 提醒的動作：還沒邀請是按鈕或連結，已送出邀請是一行字。 */
function ReminderAction({ view, onInvite }: { view: SecondAdminView; onInvite?: () => void }) {
  if (view.reminder === 'invited') return <p className="text-sm font-medium">{REMINDER.invited}</p>;
  if (onInvite) {
    return (
      <Button type="button" variant="outline" onClick={onInvite}>
        {REMINDER.action}
      </Button>
    );
  }
  return (
    <Button asChild variant="outline">
      <Link href={view.inviteHref}>{REMINDER.action}</Link>
    </Button>
  );
}

function Members({ view }: { view: SecondAdminView }) {
  const router = useRouter();
  const emailRef = useRef<HTMLInputElement>(null);
  const [email, setEmail] = useState('');
  const [role, setRole] = useState(view.invite ? '管理員' : '業務人員');
  const [error, setError] = useState('');
  const [sent, setSent] = useState('');

  useEffect(() => {
    if (view.invite) emailRef.current?.focus();
  }, [view.invite]);

  const inviteAdmin = () => {
    setRole('管理員');
    emailRef.current?.focus();
  };

  const submit = (event: React.FormEvent) => {
    event.preventDefault();
    if (!EMAIL.test(email.trim())) {
      setError('請輸入正確的 email');
      emailRef.current?.focus();
      return;
    }
    setError('');
    // 只有管理員邀請讓提醒換成「等對方接受」；邀請其他角色，提醒照舊
    if (role === '管理員') router.push(view.invitedHref, { scroll: false });
    else setSent('已送出邀請。對方用這個 email 登入後就會加入。');
  };

  return (
    <div className="flex w-full max-w-3xl flex-col gap-8">
      {view.reminder && (
        <Alert role="note" data-slot="second-admin-reminder">
          <AlertTitle>{REMINDER.title}</AlertTitle>
          <AlertDescription>{REMINDER.text}</AlertDescription>
          <div className="pt-2">
            <ReminderAction view={view} onInvite={inviteAdmin} />
          </div>
        </Alert>
      )}

      <section aria-labelledby="invite-heading" className="flex flex-col gap-4">
        <h2 id="invite-heading" className="text-base font-medium">
          邀請成員
        </h2>
        <form noValidate aria-labelledby="invite-heading" onSubmit={submit} className="flex flex-col gap-4">
          <FieldGroup>
            <Field data-invalid={error ? true : undefined}>
              <FieldLabel htmlFor="invite-email">email</FieldLabel>
              <Input ref={emailRef} id="invite-email" type="email" autoComplete="off" value={email} aria-invalid={error ? true : undefined} onChange={(e) => setEmail(e.target.value)} />
              {error && <FieldError>{error}</FieldError>}
            </Field>
            <Field>
              <FieldLabel htmlFor="invite-role">組織角色</FieldLabel>
              <Select value={role} onValueChange={setRole}>
                <SelectTrigger id="invite-role">
                  <SelectValue />
                </SelectTrigger>
                <SelectContent>
                  {ROLES.map((value) => (
                    <SelectItem key={value} value={value}>
                      {value}
                    </SelectItem>
                  ))}
                </SelectContent>
              </Select>
            </Field>
          </FieldGroup>
          <div>
            <Button type="submit">送出邀請</Button>
          </div>
          <p role="status" className="text-sm text-muted-foreground empty:hidden">
            {sent}
          </p>
        </form>
      </section>

      <section aria-labelledby="members-heading" className="flex flex-col gap-4">
        <h2 id="members-heading" className="text-base font-medium">
          成員
        </h2>
        <Table>
          <TableHeader>
            <TableRow>
              <TableHead>成員</TableHead>
              <TableHead>組織角色</TableHead>
              <TableHead>加入日</TableHead>
            </TableRow>
          </TableHeader>
          <TableBody>
            {view.members.map((member) => (
              <TableRow key={member.email}>
                <TableCell className="whitespace-normal">
                  <div>{member.name}</div>
                  <div className="break-all text-muted-foreground">{member.email}</div>
                </TableCell>
                <TableCell>
                  <Badge variant="secondary">{member.role}</Badge>
                </TableCell>
                <TableCell className="tabular-nums">{member.joinedOn}</TableCell>
              </TableRow>
            ))}
          </TableBody>
        </Table>
      </section>

      {view.invitations.length > 0 && (
        <section aria-labelledby="pending-heading" className="flex flex-col gap-4">
          <h2 id="pending-heading" className="text-base font-medium">
            待處理的邀請
          </h2>
          <Table>
            <TableHeader>
              <TableRow>
                <TableHead>email</TableHead>
                <TableHead>組織角色</TableHead>
                <TableHead>邀請日</TableHead>
              </TableRow>
            </TableHeader>
            <TableBody>
              {view.invitations.map((invitation) => (
                <TableRow key={invitation.email}>
                  <TableCell className="break-all whitespace-normal">{invitation.email}</TableCell>
                  <TableCell>
                    <Badge variant="secondary">{invitation.role}</Badge>
                  </TableCell>
                  <TableCell className="tabular-nums">{invitation.invitedOn}</TableCell>
                </TableRow>
              ))}
            </TableBody>
          </Table>
        </section>
      )}
    </div>
  );
}

function Todo({ view }: { view: SecondAdminView }) {
  // 已送出邀請時，這一列是在等別人；分組的名稱與順序和正式的我的待辦相同
  const groups = [
    { id: 'myTurn', label: '輪到我', todos: view.todos, reminder: view.reminder === 'invite' },
    { id: 'waiting', label: '等別人', todos: [], reminder: view.reminder === 'invited' },
  ].filter((group) => group.todos.length > 0 || group.reminder);

  if (groups.length === 0) {
    return (
      <Empty>
        <EmptyHeader>
          <EmptyDescription>目前沒有待辦。要開始時，到「不動產」登錄你的物件。</EmptyDescription>
        </EmptyHeader>
      </Empty>
    );
  }

  return (
    <div className="flex w-full flex-col gap-8">
      {groups.map((group) => (
        <section key={group.id} aria-labelledby={`todo-${group.id}`} className="flex flex-col gap-3">
          <h2 id={`todo-${group.id}`} className="text-base font-medium">
            {group.label}
          </h2>
          <ItemGroup>
            {group.todos.map((todo) => (
              <Item key={todo.id} variant="outline" role="listitem">
                <ItemContent>
                  <ItemTitle>{todo.title}</ItemTitle>
                  <ItemDescription>{todo.place}</ItemDescription>
                </ItemContent>
              </Item>
            ))}
            {group.reminder && (
              <Item variant="outline" role="listitem" data-slot="second-admin-reminder">
                <ItemContent>
                  <ItemTitle>{REMINDER.title}</ItemTitle>
                  {/* 提醒要整句看得到，不照官方的兩行截短 */}
                  <ItemDescription className="line-clamp-none">{REMINDER.text}</ItemDescription>
                </ItemContent>
                <ItemActions>
                  <ReminderAction view={view} />
                </ItemActions>
              </Item>
            )}
          </ItemGroup>
        </section>
      ))}
    </div>
  );
}

export default function SecondAdminDemo({ view }: { view: SecondAdminView }) {
  const router = useRouter();
  if (view.status === 'loading') {
    return (
      <div role="status" aria-label="載入中" className="flex w-full max-w-3xl flex-col gap-4">
        <Skeleton className="h-8 w-48" />
        <Skeleton className="h-24 w-full" />
        <Skeleton className="h-24 w-full" />
      </div>
    );
  }
  if (view.status === 'error') {
    return (
      <Alert variant="destructive" className="max-w-3xl">
        <AlertDescription>讀取失敗。請重新載入。</AlertDescription>
        <div className="pt-2">
          <Button type="button" variant="outline" onClick={() => router.push(view.retryHref, { scroll: false })}>
            重新載入
          </Button>
        </div>
      </Alert>
    );
  }
  return view.screen === 'members' ? <Members view={view} /> : <Todo view={view} />;
}

import type { MyTodoRow } from '@/lib/my-todo/row';
import { TODO_GROUP_LABEL } from '@/lib/my-todo/sort';

// 我的待辦的右側摘要（#871）：這件事的內容，以及期限的依據。
// 依法規的期限附條文；組織預設的期限寫「組織預設」與理由，不得寫成法定。沒有對應規則的待辦不顯示依據。

const LIST = 'grid grid-cols-[96px_1fr] gap-x-4 gap-y-2.5 text-sm';

function Item({ label, children }: { label: string; children: React.ReactNode }) {
  return (
    <>
      <dt className="text-muted-foreground">{label}</dt>
      <dd className="min-w-0 break-words">{children}</dd>
    </>
  );
}

export default function MyTodoPeek({ row }: { row: MyTodoRow }) {
  const { basis } = row;
  const due = [row.dueDate, row.dueText].filter(Boolean).join('，');
  return (
    <div className="space-y-8">
      <dl className={LIST}>
        <Item label="狀態">{TODO_GROUP_LABEL[row.group]}</Item>
        {row.waitingFor && <Item label="等誰">{row.waitingFor}</Item>}
        {due && <Item label={row.dueLabel}>{due}</Item>}
        <Item label="項目">{row.subject}</Item>
        <Item label="物件">{row.place}</Item>
        {row.facts.map((fact) => (
          <Item key={fact.label} label={fact.label}>
            {fact.value}
          </Item>
        ))}
      </dl>

      {basis && (
        <section>
          <h2 className="mb-3 text-sm font-medium">期限的依據</h2>
          <dl className={LIST}>
            <Item label="來源">{basis.originLabel}</Item>
            <Item label="規則">{basis.label}</Item>
            <Item label="起算點">{basis.startPoint}</Item>
            {basis.legalBasis.length > 0 && (
              <Item label="條文">
                <ul className="space-y-1">
                  {basis.legalBasis.map((article) => (
                    <li key={article}>{article}</li>
                  ))}
                </ul>
              </Item>
            )}
            {basis.note && <Item label={basis.origin === 'statutory' ? '說明' : '理由'}>{basis.note}</Item>}
          </dl>
        </section>
      )}
    </div>
  );
}

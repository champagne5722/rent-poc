import type { MyTodoRow } from '@/lib/my-todo/row';
import { TODO_GROUP_LABEL } from '@/lib/my-todo/sort';
import DeadlineBasis, { BASIS_LIST as LIST, BasisItem as Item } from './DeadlineBasis';

// 我的待辦的右側摘要（#871）：這件事的內容，以及期限的依據。
// 依法規的期限附條文；組織預設的期限寫「組織預設」與理由，不得寫成法定。沒有對應規則的待辦不顯示依據。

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
          <DeadlineBasis basis={basis} />
        </section>
      )}
    </div>
  );
}

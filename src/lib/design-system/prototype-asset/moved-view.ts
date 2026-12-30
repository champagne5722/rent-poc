import { badDay, untransferBlock } from './store';
import { PATH, type Act, type Ui } from './ui';
import type { Block } from './view';

/** 過戶之後：地政機關登記了什麼。fix：在賣掉那一頁，能修正。 */
export function movedBlocks({ s, act }: Ui, fix: boolean): Block[] {
  if (!s.transfer) return [];
  const { date, handover, proof } = s.transfer;
  const block = untransferBlock(s);
  const menu: Act[] = [
    {
      label: handover ? '修改交屋日' : '補上交屋日',
      ask: () => ({ title: '哪一天交屋？', text: '交屋日只影響你和買方之間，租金和費用怎麼分。', fields: [{ id: 'date', label: '交屋日', kind: 'date', optional: true, hint: '空著就照過戶那天算。' }], init: { date: handover ?? '' }, check: (v) => ({ date: badDay.handover(s, v.date) }), ok: '存好', go: (v) => act([{ type: 'handover', date: v.date }], v.date ? `交屋日記成 ${v.date}。` : '交屋日改成沒填。') }),
    },
    { label: proof ? '換一份證明' : '補上證明', ask: () => ({ title: '補上過戶的證明', text: '例如新的謄本或過戶完成的通知。平台不會核對。', fields: [{ id: 'file', label: '證明', kind: 'file' }], ok: '放好', go: (v) => act([{ type: 'proof', file: v.file }], '過戶的證明放好了。') }) },
    ...(fix ? [{ label: '修正：還沒過戶', off: block || undefined, ask: () => ({ title: '改回還沒過戶？', text: '房子會變回你的，可以繼續收租和安排。交屋日、證明、過戶登記紀錄、過戶時改的賣價和「買方不承接」的紀錄會一起拿掉。', ok: '改回還沒過戶', go: () => act([{ type: 'untransfer' }], '過戶紀錄拿掉了。') }) }] : []),
  ];
  return [
    { kind: 'head', title: '所有權移轉登記', note: '你自己記的，平台沒有核對。不影響地政登記和承租人的權利', acts: fix ? [{ label: '看以前的登記', href: PATH.title }] : [], menu },
    { kind: 'facts', items: [['登記完成日', date], ['登記原因', '買賣'], ['現在的所有權人', '買方'], ['交屋日', handover || '沒填，照過戶那天算'], ['證明', proof || '沒附'], ['以前的登記', `${s.title.printedOn} 的謄本`]] },
    {
      kind: 'text',
      lines: [
        '買方在平台登錄這間房子、通過核對以後，合約才會出現在買方那邊。',
        // 做不到的先說明，不讓人打開選單才知道
        ...(fix && block ? [`現在不能拿掉過戶紀錄。${block}`] : []),
        ...(handover > date ? [`${date} 到 ${handover} 還沒交屋，這段期間的租金和費用照買賣合約算。沒有約定時，交屋以前的算你的。`] : []),
      ],
    },
    { kind: 'law', of: ['transfer'] },
  ];
}

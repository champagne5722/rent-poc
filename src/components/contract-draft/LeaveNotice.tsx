// 離開頁面前的提醒（#1282）：指派還沒進資料庫時，在使用者按下的位置旁出現，並移入焦點與可見範圍。
// 同一時間只有一則，呼叫端決定畫在哪裡（「送簽前還差」的連結旁，或底部「回到文件頁」旁），不新增版面區塊。

export default function LeaveNotice({ text, noticeRef }: { text: string; noticeRef: React.Ref<HTMLParagraphElement> }) {
  return (
    <p ref={noticeRef} tabIndex={-1} role="alert" className="text-sm text-destructive outline-none">
      {text}
    </p>
  );
}

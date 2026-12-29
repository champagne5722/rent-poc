// 狀態的圖示，只有這一份：總覽、功能、詳情、快速搜尋與產品的圖都從這裡拿。每一種各有自己的形狀，不只靠顏色分。
// 16×16，顏色用 currentColor，挖空的地方用頁面底色。
const cut = 'stroke="var(--background,#ffffff)" fill="none" stroke-linecap="round" stroke-linejoin="round"';
const ring = (dash = '') => `<circle cx="8" cy="8" r="6" fill="none" stroke="currentColor" stroke-width="1.75"${dash}/>`;
const disc = '<circle cx="8" cy="8" r="7" fill="currentColor"/>';

export const MARKS = {
  broken: `${disc}<path d="m5.7 5.7 4.6 4.6m0-4.6-4.6 4.6" ${cut} stroke-width="1.75"/>`,
  can: `${disc}<path d="m5 8.2 2.1 2.1L11 6.2" ${cut} stroke-width="1.75"/>`,
  walk: `${ring()}<circle cx="8" cy="8" r="2.6" fill="currentColor"/>`,
  half: `${ring()}<path d="M8 4.4a3.6 3.6 0 0 1 0 7.2z" fill="currentColor"/>`,
  todo: ring(' stroke-dasharray="1.9 1.87"'),
  flawed: `${disc}<path d="M8 4.6v4M8 11.2v.1" ${cut} stroke-width="1.9"/>`,
};

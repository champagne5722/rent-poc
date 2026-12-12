// Tailwind 只服務租屋前台（#763）。外掛只處理有 tailwind 匯入的檔案，後台的 CSS 不受影響。
const config = { plugins: { '@tailwindcss/postcss': {} } };

export default config;

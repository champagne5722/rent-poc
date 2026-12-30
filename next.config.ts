import type { NextConfig } from "next";

const nextConfig: NextConfig = {
  // Docker 映像只帶 .next/standalone（ADR-0011）
  output: "standalone",
  // Cloud Storage SDK 留在 node_modules 載入，不打進 bundle（MIL-87）。standalone 的檔案追蹤會帶進映像
  serverExternalPackages: ["@google-cloud/storage"],
  // 設計系統設定頁與品牌色的 route 在執行時讀主題檔（src/lib/design-system/theme-source.ts，#1132）。明列出來，standalone 的映像才一定帶著它
  outputFileTracingIncludes: {
    // 舊後台頁的主題值在執行時才讀檔（src/lib/design-theme-loader.ts），每一頁的外框都用到
    "/*": ["./src/lib/legacy-antd-theme.yaml"],
    "/settings/design-system": ["./src/components/reui/theme-linear.css"],
    "/settings/design-system/tokens": ["./src/components/reui/theme-linear.css"],
    "/api/settings/design-system": ["./src/components/reui/theme-linear.css"],
  },
  // 允許同資料夾跑第二個 dev server（各自的 dist dir，避免 .next/dev lock 衝突）
  distDir: process.env.NEXT_DIST_DIR || undefined,
  // 頁面丟出 401 的訊號時顯示 src/app/unauthorized.tsx（議題 #1789）。訊號在 Unauthenticated（src/lib/request-context.ts）；route 不必開這個就會回 401
  experimental: { authInterrupts: true },
  turbopack: {
    root: __dirname,
  },
};

export default nextConfig;

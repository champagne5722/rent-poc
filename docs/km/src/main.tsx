import { StrictMode } from "react"
import { createRoot } from "react-dom/client"
import "./index.css"
import App from "./App.tsx"

{
  let t = "light"
  try { t = localStorage.getItem("km-theme") || "light" } catch { /* 無法存取時用淺色 */ }
  document.documentElement.classList.toggle("dark", t === "dark")
}

createRoot(document.getElementById("root")!).render(
  <StrictMode>
    <App />
  </StrictMode>,
)

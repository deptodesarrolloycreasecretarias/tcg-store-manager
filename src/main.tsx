import React from "react";
import ReactDOM from "react-dom/client";
import "@fontsource/inter/400.css";
import "@fontsource/inter/500.css";
import "@fontsource/inter/600.css";
import "@fontsource/inter/700.css";
import "@fontsource/oxanium/500.css";
import "@fontsource/oxanium/600.css";
import "@fontsource/oxanium/700.css";
import "./styles/global.css";
import App from "./App";

async function bootstrap() {
  // Mock en memoria solo para desarrollo: `VITE_MOCK_API=1 pnpm dev`.
  // La condición se resuelve en tiempo de compilación, así que el mock no entra al build normal.
  if (import.meta.env.DEV && import.meta.env.VITE_MOCK_API === "1") {
    const [{ setTransport }, { mockTransport }] = await Promise.all([import("./api/client"), import("./api/mock")]);
    setTransport(mockTransport);
    console.info("[TCG Store Manager] Usando API simulada (VITE_MOCK_API=1)");
  }

  ReactDOM.createRoot(document.getElementById("root") as HTMLElement).render(
    <React.StrictMode>
      <App />
    </React.StrictMode>,
  );
}

void bootstrap();

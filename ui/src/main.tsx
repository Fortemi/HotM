import React from "react";
import ReactDOM from "react-dom/client";
import App from "./App";
import "./index.css";
import { isStaticUiMode } from "@/lib/runtime-config";

async function bootstrap() {
  const staticUi = isStaticUiMode();
  if (!staticUi) {
    const { isTauri, loadAppConfig, initTauriFetch } = await import('@/lib/tauri');
    const apiModule = await import('@/api');
    if (isTauri()) {
      await loadAppConfig();
      await initTauriFetch();
      apiModule.reinitializeApi();
      const { reinitializeCompatApi } = await import('@/api/compat');
      reinitializeCompatApi();
    }
    // Full mode retains its compatibility admission and local startup behavior.
    void apiModule.api.compatibilityGate.preflight().catch(() => undefined);
  }

  ReactDOM.createRoot(document.getElementById("root") as HTMLElement).render(
    <React.StrictMode>
      <App />
    </React.StrictMode>,
  );
}

bootstrap();

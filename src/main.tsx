import { initializeBrowserEntry, installBrowserProofFetch, listenForBrowserEntry, showEntryRefusal } from './lib/zeroos/browserProof';
import React from "react";
import { createRoot } from "react-dom/client";
import { FrontendReleaseNotice } from "./components/zeroos/FrontendReleaseNotice";
import { AppShell } from "./components/zeroos/AppShell";
import "./styles.css";

async function render() {
  listenForBrowserEntry(()=>window.location.reload(),()=>window.location.reload());
  try { await initializeBrowserEntry(); } catch (error) { showEntryRefusal(false, error); return; }
  installBrowserProofFetch(window);
  createRoot(document.getElementById("app")!).render(
  <React.StrictMode>
    <AppShell />
    <FrontendReleaseNotice surface="zeroOS" />
  </React.StrictMode>,
);

}
void render();

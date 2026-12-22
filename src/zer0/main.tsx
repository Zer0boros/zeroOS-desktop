import { installBrowserProofFetch, initializeContentEntry, listenForContentEntry, PairingRefusal, showEntryRefusal } from '../lib/zeroos/browserProof';
import React from 'react';
import { createRoot } from 'react-dom/client';
import { FrontendReleaseNotice } from '../components/zeroos/FrontendReleaseNotice';
import { ConversationViews } from './ConversationViews';
import './styles.css';
import './review/review.css';
import './codex.css';
import './filePanel/filePanel.css';
import {initializeZER0Theme} from './theme';

function mount() {
  installBrowserProofFetch(window);
  initializeZER0Theme();
  createRoot(document.getElementById('zer0-root')!).render(
    <React.StrictMode>
      <ConversationViews />
      <FrontendReleaseNotice surface="zer0" />
    </React.StrictMode>,
  );
}

async function render() {
  listenForContentEntry();
  try {
    await initializeContentEntry();
  } catch (error) {
    if (error instanceof PairingRefusal) {
      showEntryRefusal(true, error);
      // Native Reconnect can verify this document even though it has no shell yet.
      window.addEventListener('zer0:content-entry-ready', mount, { once: true });
      return;
    }
    // Transport interruption uses the existing read-only reconnect presentation.
  }
  mount();
}

void render();

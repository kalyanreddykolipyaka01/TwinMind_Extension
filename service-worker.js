// service-worker.js (MV3 background worker)

// Runs when extension is installed/updated
chrome.runtime.onInstalled.addListener(async () => {
  console.log('[ServiceWorker] Installed');

  // Create a context menu item to start transcription (create/update-safe)
  try {
    chrome.contextMenus.create({
      id: 'tm-start',
      title: 'Start Transcription',
      contexts: ['action', 'page'],
    });
  } catch (e) {
    // If it already exists on update, ignore the error
    console.warn('[ServiceWorker] contextMenus.create warning:', e?.message || e);
  }

  // 🔑 Preload defaults once on install/update (demo-only; don’t ship secrets)
  try {
    const stored = await chrome.storage.local.get(['DG_KEY', 'BACKEND_URL']);
    if (!stored.DG_KEY) {
      await chrome.storage.local.set({
        DG_KEY: '171cb3731b36148edb1b78737289a69a51c55186',
      });
    }
    if (!stored.BACKEND_URL) {
      await chrome.storage.local.set({
        BACKEND_URL: 'http://localhost:3000/api/transcribe',
      });
    }
  } catch (e) {
    console.warn('[ServiceWorker] Failed to set defaults:', e?.message || e);
  }
});

// Receive logs from sidepanel (prevents "Receiving end does not exist")
chrome.runtime.onMessage.addListener((msg) => {
  if (msg?.type === 'log') {
    console.log('[TwinMind Log]', msg.payload);
    return; // no async response
  }
});

// Handle context menu clicks
chrome.contextMenus.onClicked.addListener((info, tab) => {
  if (info.menuItemId === 'tm-start' && tab?.id) {
    console.log('[ServiceWorker] Context menu clicked, tab:', tab.id);
    // Tell the sidepanel to auto-start capture
    chrome.runtime.sendMessage(
      { cmd: 'tm-start-from-context-menu', tabId: tab.id },
      () => void chrome.runtime.lastError // swallow "Receiving end does not exist"
    );
  }
});

// When the extension action is clicked, open the side panel
chrome.action.onClicked.addListener(async (tab) => {
  if (!tab?.id) return;
  console.log('[ServiceWorker] Action clicked, binding to tab:', tab.id);

  // Tell the sidepanel which tab is active
  chrome.runtime.sendMessage(
    { cmd: 'set-current-tab', tabId: tab.id },
    () => void chrome.runtime.lastError // swallow if sidepanel not open yet
  );

  // Open the side panel (MV3 API)
  try {
    await chrome.sidePanel.open({ windowId: tab.windowId });
  } catch (e) {
    console.warn('[ServiceWorker] Could not open side panel:', e);
  }
});

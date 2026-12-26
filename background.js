// Inbox Detox — Manifest V3 Service Worker
// Opens the Apple-inspired Side Panel directly when the toolbar icon is clicked.

chrome.runtime.onInstalled.addListener(async () => {
  if (chrome.sidePanel?.setPanelBehavior) {
    try {
      await chrome.sidePanel.setPanelBehavior({ openPanelOnActionClick: true });
    } catch (err) {
      console.warn('[Inbox Detox] setPanelBehavior failed:', err);
    }
  }
});

// Ensure panel behavior stays enabled across browser restarts
if (chrome.sidePanel?.setPanelBehavior) {
  chrome.sidePanel.setPanelBehavior({ openPanelOnActionClick: true }).catch(() => {});
}

const GMAIL_TAB_KEY = 'inboxDetoxGmailTabId';
const SAFETY_TAB_KEY = 'inboxDetoxSafetyTabId';

async function openInSingleTab(storageKey, url) {
  let savedTabId = null;
  try {
    const stored = await chrome.storage.session.get(storageKey);
    savedTabId = stored?.[storageKey] ?? null;
  } catch {
    savedTabId = null;
  }

  if (savedTabId !== null) {
    try {
      const existing = await chrome.tabs.get(savedTabId);
      if (existing && existing.id !== undefined) {
        await chrome.tabs.update(existing.id, { url, active: true });
        if (existing.windowId !== undefined) {
          await chrome.windows.update(existing.windowId, { focused: true }).catch(() => {});
        }
        return;
      }
    } catch {
      // Tab was closed by user — fall through to create one
    }
  }

  const created = await chrome.tabs.create({ url, active: true });
  if (created?.id !== undefined) {
    try {
      await chrome.storage.session.set({ [storageKey]: created.id });
    } catch {
      // Best-effort session tracking
    }
  }
}

chrome.runtime.onMessage.addListener((message, _sender, sendResponse) => {
  if (!message || typeof message !== 'object') return false;

  if (message.type === 'OPEN_GMAIL_URL' && typeof message.url === 'string') {
    const allowedPrefixes = [
      'https://mail.google.com/',
      'https://myaccount.google.com/',
      'https://haveibeenpwned.com/',
      'https://passwords.google.com/'
    ];
    if (!allowedPrefixes.some((p) => message.url.startsWith(p))) {
      sendResponse({ ok: false, error: 'Blocked non-allowlisted URL.' });
      return false;
    }

    const key = message.url.startsWith('https://mail.google.com/') ? GMAIL_TAB_KEY : SAFETY_TAB_KEY;
    openInSingleTab(key, message.url)
      .then(() => sendResponse({ ok: true }))
      .catch((err) => sendResponse({ ok: false, error: err?.message || 'Failed to open tab.' }));
    return true;
  }

  if (message.type === 'OPEN_VERIFIED_UNSUB_URL' && typeof message.url === 'string') {
    if (!message.url.startsWith('https://')) {
      sendResponse({ ok: false, error: 'Only HTTPS unsubscribe URLs are allowed.' });
      return false;
    }
    chrome.tabs.create({ url: message.url }, () => sendResponse({ ok: true }));
    return true;
  }

  if (message.type === 'RFC8058_UNSUBSCRIBE' && typeof message.url === 'string') {
    if (!message.url.startsWith('https://')) {
      sendResponse({ ok: false, error: 'Blocked non-HTTPS unsubscribe endpoint.' });
      return false;
    }
    // RFC 8058 One-Click POST using CORS-safelisted content-type
    fetch(message.url, {
      method: 'POST',
      mode: 'no-cors',
      headers: { 'Content-Type': 'application/x-www-form-urlencoded' },
      body: 'List-Unsubscribe=One-Click'
    })
      .then(() => sendResponse({ ok: true }))
      .catch((err) => sendResponse({ ok: false, error: err?.message || 'Unsubscribe POST failed.' }));
    return true;
  }

  return false;
});

import {
  DEFAULT_VIP_PREFS,
  UNIFIED_GROUPS,
  isUnnecessaryPromo,
  markEmailUnsubscribed,
  isOAuthConfigured,
  getAuthToken,
  signOut,
  getUserEmail,
  scanInbox,
  scanSubscriptionsLive,
  fetchLiveStateDiff,
  previewCleanupLive,
  applyCleanupLive,
  markSendersReadLive,
  applyGroupActionLive,
  unsubscribeSenderDirect,
  rollbackCleanupLive
} from '../lib/gmail-api.js';
import { DEMO_EMAIL, DEMO_STALE_BACKLOG, createDemoSenders } from '../lib/demo-data.js';

const ACTIONS = [
  { id: 'KEEP', label: 'Keep', short: 'Keep', dot: '#34c759' },
  { id: 'UNSUBSCRIBE_TRASH', label: 'Unsub & Trash', short: 'Unsub & Trash', dot: '#ff3b30' },
  { id: 'ARCHIVE_FILTER', label: 'Archive', short: 'Archive', dot: '#5856d6' },
  { id: 'REPORT_SPAM', label: 'Report Spam', short: 'Report Spam', dot: '#ff9500' },
  { id: 'REVIEW_LATER', label: 'Review Later', short: 'Action', dot: '#8e8e93' }
];

const AVATAR_GRADIENTS = [
  'linear-gradient(135deg, #0071e3, #5ac8fa)',
  'linear-gradient(135deg, #5856d6, #af52de)',
  'linear-gradient(135deg, #ff2d55, #ff9500)',
  'linear-gradient(135deg, #34c759, #30b0c7)',
  'linear-gradient(135deg, #ff9500, #ffcc00)',
  'linear-gradient(135deg, #ec4899, #8b5cf6)'
];

const state = {
  mode: 'demo', // 'demo' | 'live'
  token: null,
  email: DEMO_EMAIL,
  days: 90,
  theme: 'auto', // 'auto' | 'light' | 'dark'
  vipPrefs: { ...DEFAULT_VIP_PREFS },
  senders: [],
  staleBacklog: [],
  activeTab: 'focus',
  focusIndex: 0,
  listFilter: 'all',
  searchQuery: '',
  pendingPreview: [],
  lastRollback: null,
  lastCleanedSnapshot: null,
  openDropdownEmail: null,
  scanAbortController: null,
  previewAbortController: null,
  isScanning: false,
  expandedUnreadEmails: new Set(),
  expandedGroups: new Set(),
  groupJobs: {}, // { [groupId]: { status: 'queued'|'running'|'done'|'error', label, pct, affected, error } }
  groupQueue: [],
  groupQueueRunning: false,
  safetyView: 'home', // 'home' | 'subs'
  subscriptions: null, // synced 12-month subscriptions list matching Gmail #sub
  isSyncingSubs: false,
  isRefreshingLiveMetrics: false,
  lastMetricsRefreshAt: 0
};

const $ = (id) => document.getElementById(id);

function hashString(str) {
  let h = 0;
  for (let i = 0; i < str.length; i += 1) h = (h * 31 + str.charCodeAt(i)) | 0;
  return Math.abs(h);
}

function avatarStyle(sender) {
  const grad = AVATAR_GRADIENTS[hashString(sender.domain || sender.email) % AVATAR_GRADIENTS.length];
  const initial = (sender.displayName || sender.email || '?').trim().charAt(0).toUpperCase();
  return { grad, initial };
}

function escapeHtml(str = '') {
  return String(str)
    .replace(/&/g, '&amp;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;')
    .replace(/"/g, '&quot;');
}

function getActionMeta(actionId) {
  return ACTIONS.find((a) => a.id === actionId) || ACTIONS[ACTIONS.length - 1];
}

function getFocusQueue() {
  return state.senders.filter((s) => !s.vipLocked);
}

function getSelectedCleanupSenders() {
  return state.senders.filter(
    (s) => !s.vipLocked && ['UNSUBSCRIBE_TRASH', 'ARCHIVE_FILTER', 'REPORT_SPAM'].includes(s.decision)
  );
}

async function savePrefs() {
  await chrome.storage.local.set({
    theme: state.theme,
    days: state.days,
    vipPrefs: state.vipPrefs,
    preferredMode: state.mode
  });
}

async function loadPrefs() {
  const data = await chrome.storage.local.get(['theme', 'days', 'vipPrefs', 'preferredMode', 'cachedScan', 'cachedSubscriptions']);
  if (data.theme) state.theme = data.theme;
  if (typeof data.days === 'number') state.days = data.days;
  if (data.vipPrefs) state.vipPrefs = { ...DEFAULT_VIP_PREFS, ...data.vipPrefs };
  applyTheme();
  return data;
}

function windowLabel(days) {
  if (Number(days) === 0) return 'all time';
  if (Number(days) === 365) return '1y';
  return `${days}d`;
}

function withAuthUser(rawUrl) {
  if (state.mode !== 'live' || !state.email || !state.email.includes('@')) {
    return rawUrl;
  }
  try {
    const parsed = new URL(rawUrl);
    const isGoogleAccountHost =
      parsed.hostname === 'mail.google.com' || parsed.hostname === 'myaccount.google.com';
    if (!isGoogleAccountHost) return rawUrl;

    // Strip hardcoded /u/0/ so Google routes directly to the signed-in authuser email
    if (parsed.hostname === 'mail.google.com') {
      parsed.pathname = parsed.pathname.replace(/^\/mail\/u\/\d+\/?/, '/mail/');
      if (!parsed.pathname.startsWith('/mail/')) parsed.pathname = '/mail/';
    }
    parsed.searchParams.set('authuser', state.email);
    return parsed.toString();
  } catch {
    return rawUrl;
  }
}

function applyTheme() {
  document.documentElement.setAttribute('data-theme', state.theme);
  const icons = { auto: '◐', light: '☀', dark: '☾' };
  $('themeIcon').textContent = icons[state.theme] || '◐';
}

function openExternal(url) {
  chrome.runtime.sendMessage({ type: 'OPEN_GMAIL_URL', url: withAuthUser(url) });
}

function showModalProgress(visible, label = '', pct = 0) {
  $('modalProgress').classList.toggle('hidden', !visible);
  if (visible) {
    if (label) $('modalProgressLabel').textContent = label;
    if (typeof pct === 'number') {
      $('modalProgressPct').textContent = `${pct}%`;
      $('modalProgressBar').style.width = `${pct}%`;
    }
  }
}

function showScanProgress(visible, label = '', pct = 0, { cancellable = false } = {}) {
  $('scanProgress').classList.toggle('hidden', !visible);
  $('cancelScanBtn').classList.toggle('hidden', !visible || !cancellable);
  if (visible) {
    if (label) $('scanLabel').textContent = label;
    if (typeof pct === 'number') {
      $('scanPct').textContent = `${pct}%`;
      $('scanBar').style.width = `${pct}%`;
    }
  }
}

function loadDemoMode() {
  state.mode = 'demo';
  state.token = null;
  state.email = DEMO_EMAIL;
  state.senders = createDemoSenders();
  state.staleBacklog = [...DEMO_STALE_BACKLOG];
  state.focusIndex = 0;
  savePrefs();
  renderAll();
}

async function connectAndScanLive({
  interactive = true,
  useCachedIfAvailable = false,
  cachedScan = null,
  cachedSubscriptions = null
} = {}) {
  if (!isOAuthConfigured()) {
    openSettingsModal(
      'One quick step: paste your free Google Cloud OAuth Client ID into manifest.json (see SETUP_GUIDE.md — takes ~5 mins). Until then, Demo Mode lets you test every feature!'
    );
    return;
  }

  try {
    if (!useCachedIfAvailable) {
      showScanProgress(true, 'Signing in with Google…', 5);
    }
    const token = await getAuthToken(interactive);
    state.token = token;
    state.mode = 'live';
    state.email = await getUserEmail(token);

    if (
      cachedSubscriptions?.email &&
      cachedSubscriptions.email === state.email.toLowerCase() &&
      Array.isArray(cachedSubscriptions.subs)
    ) {
      state.subscriptions = cachedSubscriptions.subs;
    }
    if (
      useCachedIfAvailable &&
      cachedScan &&
      cachedScan.schemaVersion === 3 &&
      typeof cachedScan.days === 'number' &&
      Array.isArray(cachedScan.senders) &&
      (!cachedScan.email || cachedScan.email.toLowerCase() === state.email.toLowerCase())
    ) {
      state.senders = cachedScan.senders;
      state.staleBacklog = cachedScan.staleBacklog || [];
      if (typeof cachedScan.days === 'number') state.days = cachedScan.days;
      state.focusIndex = 0;
      showScanProgress(false);
      renderAll();
      return;
    }

    await runLiveScan();
  } catch (err) {
    showScanProgress(false);
    if (interactive) {
      openSettingsModal(`Could not sign in: ${err.message}`);
    } else if (cachedScan && Array.isArray(cachedScan.senders)) {
      state.mode = 'live';
      state.email = cachedScan.email || state.email;
      state.senders = cachedScan.senders;
      state.staleBacklog = cachedScan.staleBacklog || [];
      renderAll();
    } else {
      loadDemoMode();
    }
  }
}

async function runLiveScan() {
  if (!state.token) {
    loadDemoMode();
    return;
  }
  if (state.isScanning) return;
  state.isScanning = true;
  state.scanAbortController = new AbortController();

  try {
    showScanProgress(true, 'Starting read-only header scan…', 4, { cancellable: true });
    const result = await scanInbox(state.token, {
      days: state.days,
      email: state.email,
      vipPrefs: state.vipPrefs,
      signal: state.scanAbortController.signal,
      onProgress: (label, pct) => showScanProgress(true, label, pct, { cancellable: true }),
      onPartialSenders: (partialSenders) => {
        state.senders = partialSenders;
        renderBento();
        if (state.activeTab === 'list') renderList();
        else if (state.activeTab === 'groups') renderGroups();
        else if (state.activeTab === 'focus' && state.focusIndex === 0) renderFocus();
      }
    });
    state.senders = result.senders;
    state.staleBacklog = result.staleBacklog;
    state.focusIndex = 0;
    await chrome.storage.local.set({ cachedScan: result });
    await savePrefs();
    showScanProgress(false);
    renderAll();
    if (result.partial) {
      showToast(`Stopped early — showing ${result.scannedCount} scanned emails`, { showUndo: false });
    } else if (result.scanHitCap) {
      showToast(`Scanned first ${result.scannedCount} emails (safety cap)`, { showUndo: false });
    }
  } catch (err) {
    showScanProgress(false);
    if (err?.name === 'AbortError') {
      showToast('Scan stopped', { showUndo: false });
      return;
    }
    if (err.message === 'TOKEN_EXPIRED') {
      state.isScanning = false;
      state.scanAbortController = null;
      await signOut(state.token);
      state.token = null;
      await connectAndScanLive({ interactive: true });
      return;
    }
    openSettingsModal(`Scan failed: ${err.message}`);
  } finally {
    state.isScanning = false;
    state.scanAbortController = null;
  }
}

// ---------- Rendering ----------

function renderAll() {
  renderHeader();
  renderBento();
  renderFocus();
  renderList();
  renderGroups();
  renderSafety();
  renderDock();
}

function renderHeader() {
  const pill = $('modePill');
  if (state.mode === 'live') {
    pill.textContent = 'Live';
    pill.className = 'mode-pill mode-live';
    $('accountSubtitle').textContent = state.email;
    $('connectBanner').classList.add('hidden');
  } else {
    pill.textContent = 'Demo';
    pill.className = 'mode-pill mode-demo';
    $('accountSubtitle').textContent = 'Sample inbox — zero login needed';
    $('connectBanner').classList.remove('hidden');
  }
}

async function persistCurrentScan() {
  if (state.mode !== 'live') return;
  try {
    const { cachedScan } = await chrome.storage.local.get('cachedScan');
    if (cachedScan) {
      cachedScan.senders = state.senders;
      cachedScan.staleBacklog = state.staleBacklog;
      await chrome.storage.local.set({ cachedScan });
    }
  } catch {
    // Best-effort persistence
  }
}

async function refreshLiveMetrics({ force = false } = {}) {
  if (state.mode !== 'live' || !state.token || state.isScanning || state.isRefreshingLiveMetrics) return;
  const now = Date.now();
  if (!force && now - state.lastMetricsRefreshAt < 8000) return;

  state.isRefreshingLiveMetrics = true;
  state.lastMetricsRefreshAt = now;
  try {
    const { staleBacklog, unreadIdSet, removedIdSet } = await fetchLiveStateDiff(state.token, {
      days: state.days
    });
    state.staleBacklog = staleBacklog;

    // Reconcile live unread & trashed/deleted status against current senders
    let sendersChanged = false;
    const updatedSenders = [];
    for (const s of state.senders) {
      const remainingIds = (s.messageIds || []).filter((id) => !removedIdSet.has(id));
      if (remainingIds.length !== (s.messageIds || []).length) {
        sendersChanged = true;
      }
      if (remainingIds.length === 0) {
        sendersChanged = true;
        continue;
      }
      const unreadIds = remainingIds.filter((id) => unreadIdSet.has(id));
      const newUnreadCount = unreadIds.length;
      const newUnreadRatio = Math.round((newUnreadCount / Math.max(remainingIds.length, 1)) * 100);
      if (newUnreadCount !== s.unreadCount || remainingIds.length !== s.count) {
        sendersChanged = true;
        s.messageIds = remainingIds;
        s.count = remainingIds.length;
        s.unreadMessageIds = unreadIds;
        s.unreadCount = newUnreadCount;
        s.unreadRatio = newUnreadRatio;
        s.unreadSamples = (s.unreadSamples || []).filter((u) => unreadIdSet.has(u.id));
      }
      updatedSenders.push(s);
    }

    if (sendersChanged) {
      state.senders = updatedSenders;
      renderAll();
    } else {
      renderBento();
    }
    await persistCurrentScan();
  } catch (err) {
    if (err?.message === 'TOKEN_EXPIRED') {
      state.token = null;
    }
  } finally {
    state.isRefreshingLiveMetrics = false;
  }
}

function setMetricText(el, nextText) {
  if (!el) return;
  if (el.textContent !== nextText) {
    el.textContent = nextText;
    el.classList.remove('metric-bump');
    void el.offsetWidth;
    el.classList.add('metric-bump');
  }
}

function formatBacklogCount(b) {
  if (b.count === null || typeof b.count !== 'number') return '—';
  return b.hasMore || b.count >= 500 ? `${b.count}+` : String(b.count);
}

function renderBento() {
  const nonVip = state.senders.filter((s) => !s.vipLocked).length;
  const knownBuckets = state.staleBacklog.filter((b) => typeof b.count === 'number');
  const totalStale = knownBuckets.reduce((sum, b) => sum + b.count, 0);
  const anyMore = knownBuckets.some((b) => b.hasMore || b.count >= 500);
  const susCount = state.senders.filter((s) => s.bucket === 'SUSPICIOUS').length;

  setMetricText($('statSenders'), String(state.senders.length));
  $('statSendersSub').textContent = `${nonVip} reviewable (${windowLabel(state.days)})`;
  setMetricText(
    $('statStale'),
    state.staleBacklog.length && !knownBuckets.length
      ? '—'
      : anyMore
        ? `${totalStale}+`
        : String(totalStale)
  );

  const susEl = $('statSus');
  susEl.className = `metric-value tabular ${susCount > 0 ? 'warn' : 'ok'}`;
  setMetricText(susEl, String(susCount));
  $('statSusSub').textContent = susCount > 0 ? 'do not unsub' : 'all clean';

  const subCount = Array.isArray(state.subscriptions)
    ? state.subscriptions.length
    : state.senders.filter((s) => (s.hasListUnsubscribe || s.hasListId || s.isBulkPrecedence) && s.bucket !== 'SUSPICIOUS').length;
  if ($('tileSubCount')) {
    $('tileSubCount').textContent = `${subCount} active`;
  }

  $('staleList').innerHTML = state.staleBacklog
    .map(
      (b) => `
      <div class="stale-row">
        <span>${escapeHtml(b.label)} · <strong class="tabular">${formatBacklogCount(b)}</strong></span>
        <button data-open-gmail-query="${escapeHtml(b.query)}">Inspect in Gmail ↗</button>
      </div>`
    )
    .join('');
}

function renderFocus() {
  const queue = getFocusQueue();
  const host = $('focusCardHost');
  const controls = $('focusControls');

  if (!queue.length) {
    $('focusCounter').textContent = '0 senders to review';
    $('focusProgressBar').style.width = '100%';
    controls.classList.add('hidden');
    host.innerHTML = `
      <div class="focus-done glass">
        <h3>Inbox is spotless</h3>
        <p>No unreviewed non-VIP senders found (${windowLabel(state.days)}).</p>
      </div>`;
    return;
  }

  if (state.focusIndex >= queue.length) {
    const selected = getSelectedCleanupSenders();
    $('focusCounter').textContent = `All ${queue.length} reviewed`;
    $('focusProgressBar').style.width = '100%';
    controls.classList.add('hidden');
    host.innerHTML = `
      <div class="focus-done glass">
        <h3>Review complete</h3>
        <p>${selected.length ? `${selected.length} senders queued for cleanup. Hit Preview below when ready.` : 'Everything reviewed — switch to List to adjust any choice.'}</p>
        <button id="restartFocusBtn" class="btn-secondary btn-sm" style="margin-top:6px;">Review Again</button>
      </div>`;
    $('restartFocusBtn')?.addEventListener('click', () => {
      state.focusIndex = 0;
      renderFocus();
    });
    return;
  }

  controls.classList.remove('hidden');
  const sender = queue[state.focusIndex];
  const pct = Math.round(((state.focusIndex + 1) / queue.length) * 100);
  $('focusCounter').textContent = `${state.focusIndex + 1} of ${queue.length}`;
  $('focusProgressBar').style.width = `${pct}%`;

  const { grad, initial } = avatarStyle(sender);
  const isSus = sender.bucket === 'SUSPICIOUS';
  const authPill = isSus
    ? `<span class="stat-pill pill-sus">Flagged — Don't Unsub</span>`
    : sender.rfc8058Verified
      ? `<span class="stat-pill pill-verified">Verified Safe Unsub</span>`
      : sender.authStatus === 'pass_all'
        ? `<span class="stat-pill pill-verified">Verified Sender</span>`
        : `<span class="stat-pill">Unverified Auth</span>`;

  const suggested = getActionMeta(sender.suggestedAction);

  host.innerHTML = `
    <article class="focus-card glass">
      <div class="sender-head clickable-sender" data-open-gmail-query="${escapeHtml(`from:${sender.email}`)}" title="Open messages from this sender in Gmail">
        <div class="avatar" style="background:${grad}">${escapeHtml(initial)}</div>
        <div class="sender-id">
          <div class="sender-name">${escapeHtml(sender.displayName)}</div>
          <div class="sender-email">${escapeHtml(sender.email)}</div>
        </div>
      </div>

      <div class="pill-row">
        <span class="stat-pill tabular">${sender.count} emails · ${sender.unreadRatio}% unread</span>
        ${authPill}
        ${sender.suggestedAction !== 'REVIEW_LATER' ? `<span class="stat-pill">Suggested: ${suggested.short}</span>` : ''}
      </div>

      ${isSus ? `<div class="sus-warning">Red flags: ${escapeHtml(sender.phishingFlags.join(' · ') || 'Failed email authentication')}. Mark <strong>Report Spam</strong> — never click unsubscribe links.</div>` : ''}

      <div class="subjects-box">
        <span class="subjects-label">Recent subjects</span>
        ${sender.sampleSubjects.map((subj) => `<div class="subject-line clickable-sender" data-open-gmail-query="${escapeHtml(`from:${sender.email}`)}" title="Open in Gmail">“${escapeHtml(subj)}”</div>`).join('')}
      </div>
    </article>`;

  document.querySelectorAll('[data-focus-action]').forEach((btn) => {
    btn.classList.toggle('active-choice', btn.dataset.focusAction === sender.decision);
  });
}

function getFilteredListSenders() {
  const q = state.searchQuery.trim().toLowerCase();
  return state.senders.filter((s) => {
    if (state.listFilter === 'unnecessary' && !isUnnecessaryPromo(s)) return false;
    if (state.listFilter === 'subscribed' && (!(s.hasListUnsubscribe || s.hasListId || s.isBulkPrecedence) || s.bucket === 'SUSPICIOUS')) return false;
    if (state.listFilter === 'unread' && !(s.unreadCount > 0)) return false;
    if (state.listFilter === 'review' && (s.vipLocked || s.decision !== 'REVIEW_LATER')) return false;
    if (state.listFilter === 'unread100' && (s.vipLocked || s.unreadRatio < 100)) return false;
    if (state.listFilter === 'selected' && !['UNSUBSCRIBE_TRASH', 'ARCHIVE_FILTER', 'REPORT_SPAM'].includes(s.decision)) return false;
    if (state.listFilter === 'sus' && s.bucket !== 'SUSPICIOUS') return false;
    if (state.listFilter === 'vip' && !s.vipLocked) return false;
    if (q) {
      const hay = `${s.displayName} ${s.email} ${s.domain} ${s.sampleSubjects.join(' ')}`.toLowerCase();
      if (!hay.includes(q)) return false;
    }
    return true;
  });
}

function renderList() {
  const filtered = getFilteredListSenders();
  const unreadSenders = filtered.filter((s) => s.unreadCount > 0);
  const totalUnreadShown = unreadSenders.reduce((sum, s) => sum + s.unreadCount, 0);
  const totalEmailsShown = filtered.reduce((sum, s) => sum + s.count, 0);

  const bulkBar = $('listBulkBar');
  const markBtn = $('markAllShownReadBtn');
  const trashBtn = $('trashUnnecessaryBtn');

  if (state.listFilter === 'unread' && unreadSenders.length > 0) {
    bulkBar.classList.remove('hidden');
    $('listBulkText').textContent = `${totalUnreadShown} unread across ${unreadSenders.length} senders`;
    markBtn.classList.remove('hidden');
    trashBtn.classList.add('hidden');
  } else if (state.listFilter === 'unnecessary' && filtered.length > 0) {
    bulkBar.classList.remove('hidden');
    $('listBulkText').textContent = `${filtered.length} senders · ~${totalEmailsShown} unnecessary promo emails`;
    markBtn.classList.add('hidden');
    trashBtn.classList.remove('hidden');
  } else {
    bulkBar.classList.add('hidden');
  }

  const container = $('senderList');
  if (!filtered.length) {
    container.innerHTML = `<div class="empty-state">No senders match this filter.</div>`;
    return;
  }

  container.innerHTML = filtered
    .map((s) => {
      const { grad, initial } = avatarStyle(s);
      const dec = getActionMeta(s.decision);
      const badge = s.vipLocked
        ? `<span class="mode-pill mode-live">${escapeHtml(s.vipReason || 'VIP')}</span>`
        : s.bucket === 'SUSPICIOUS'
          ? `<span class="mode-pill" style="background:var(--spam-bg);color:var(--spam)">Flagged</span>`
          : '';

      const isExpanded = state.expandedUnreadEmails.has(s.email);
      const unreadItems = s.unreadSamples || [];

      let unsubBtnHtml = '';
      if (s.hasListUnsubscribe && s.bucket !== 'SUSPICIOUS' && s.authStatus !== 'auth_fail') {
        if (s.unsubscribed) {
          unsubBtnHtml = `<button class="mini-act-btn mini-act-done" disabled>Unsubscribed</button><button class="mini-act-btn mini-act-unsub" data-trash-sender="${escapeHtml(s.email)}" title="Move past emails from this unsubscribed sender to 30-day Trash">Trash ${s.count}</button>`;
        } else if (s.rfc8058Verified && s.listUnsubscribeUrl) {
          unsubBtnHtml = `<button class="mini-act-btn mini-act-unsub" data-direct-unsub="${escapeHtml(s.email)}" title="Send verified 1-click RFC 8058 unsubscribe">Unsubscribe</button>`;
        } else if (s.listUnsubscribeUrl && s.authStatus === 'pass_all') {
          unsubBtnHtml = `<button class="mini-act-btn mini-act-unsub" data-direct-unsub="${escapeHtml(s.email)}" title="Open verified unsubscribe page">Unsubscribe ↗</button>`;
        } else {
          unsubBtnHtml = `<button class="mini-act-btn" data-direct-unsub="${escapeHtml(s.email)}" title="Manage in Subscriptions">Unsubscribe</button>`;
        }
      }

      const markReadBtnHtml =
        s.unreadCount > 0
          ? `<button class="mini-act-btn mini-act-read" data-mark-read-email="${escapeHtml(s.email)}" title="Mark all unread emails from this sender as read">Mark Read (${s.unreadCount})</button>`
          : '';

      const unreadExpandBtnHtml =
        s.unreadCount > 0
          ? `<button class="mini-act-btn" data-toggle-unread="${escapeHtml(s.email)}">${isExpanded ? 'Hide' : 'Show'} ${s.unreadCount} unread ${isExpanded ? '▴' : '▾'}</button>`
          : '';

      const unreadDrawerHtml =
        isExpanded && s.unreadCount > 0
          ? `<div class="unread-drawer">
              ${
                unreadItems.length
                  ? unreadItems
                      .map(
                        (u) =>
                          `<div class="unread-item" data-open-gmail-msg="${escapeHtml(u.id)}" title="Open this message in Gmail"><span>${escapeHtml(u.subject)}</span><time class="tabular">${escapeHtml(u.date || '')}</time></div>`
                      )
                      .join('')
                  : `<div class="unread-item" data-open-gmail-query="${escapeHtml(`from:${s.email} is:unread`)}"><span>${s.unreadCount} unread emails from ${escapeHtml(s.email)}</span></div>`
              }
              <button class="text-btn" style="align-self:flex-start;font-size:10.5px;" data-open-gmail-query="${escapeHtml(`from:${s.email} is:unread`)}">Open all unread in Gmail ↗</button>
            </div>`
          : '';

      const latestMsgId = s.messageIds?.[0] || '';
      const senderClickAttr = latestMsgId && state.mode === 'live'
        ? `data-open-gmail-query="${escapeHtml(`from:${s.email}`)}"`
        : `data-open-gmail-query="${escapeHtml(`from:${s.email}`)}"`;

      return `
      <div class="sender-row">
        <div class="sender-row-top">
          <div class="sender-click-area clickable-sender" ${senderClickAttr} title="Open messages from ${escapeHtml(s.displayName)} in Gmail">
            <div class="avatar avatar-sm" style="background:${grad}">${escapeHtml(initial)}</div>
            <div class="sender-row-info">
              <div class="sender-row-name">
                <span class="sender-row-name-text">${escapeHtml(s.displayName)}</span>
                ${badge}
              </div>
              <div class="sender-row-meta tabular">${escapeHtml(s.email)} · ${s.count} (${s.unreadRatio}% unread)</div>
            </div>
          </div>
          <button class="pill-select dec-${s.decision}" data-dropdown-email="${escapeHtml(s.email)}" aria-haspopup="menu">
            <span>${dec.short}</span>
            <span class="caret">▾</span>
          </button>
        </div>
        <div class="sender-row-subject" ${senderClickAttr} title="Open in Gmail">“${escapeHtml(s.sampleSubjects[0] || '')}”</div>
        ${
          unsubBtnHtml || markReadBtnHtml || unreadExpandBtnHtml
            ? `<div class="sender-quick-bar">${unsubBtnHtml}${markReadBtnHtml}${unreadExpandBtnHtml}</div>`
            : ''
        }
        ${unreadDrawerHtml}
      </div>`;
    })
    .join('');
}

function renderGroups() {
  const host = $('groupList');
  if (!host) return;

  const grouped = UNIFIED_GROUPS.map((g) => {
    const members = state.senders.filter((s) => (s.group || s.suggestedGroup || 'updates') === g.id);
    const totalEmails = members.reduce((sum, s) => sum + s.count, 0);
    const totalUnread = members.reduce((sum, s) => sum + s.unreadCount, 0);
    return { ...g, members, totalEmails, totalUnread };
  }).filter((g) => g.members.length > 0);

  if (!grouped.length) {
    host.innerHTML = `<div class="empty-state">Scan your inbox to see unified label groups.</div>`;
    return;
  }

  host.innerHTML = grouped
    .map((g) => {
      const isExpanded = state.expandedGroups.has(g.id);
      const sendersHtml = isExpanded
        ? `<div class="group-senders">
            ${g.members
              .map(
                (s) => `
              <div class="group-sender-item">
                <div class="group-sender-info" data-open-gmail-query="${escapeHtml(`from:${s.email}`)}" title="Open in Gmail">
                  <strong>${escapeHtml(s.displayName)}</strong>
                  <span class="tabular">${escapeHtml(s.email)} · ${s.count} (${s.unreadCount} unread)</span>
                </div>
                <select class="group-select" data-reassign-email="${escapeHtml(s.email)}" aria-label="Move sender to group">
                  ${UNIFIED_GROUPS.map(
                    (opt) => `<option value="${opt.id}" ${(s.group || s.suggestedGroup) === opt.id ? 'selected' : ''}>${escapeHtml(opt.name)}</option>`
                  ).join('')}
                </select>
              </div>`
              )
              .join('')}
          </div>`
        : '';

      const job = state.groupJobs[g.id];
      const isBusy = job && (job.status === 'queued' || job.status === 'running');
      const unnecessaryInGroup = g.members.filter((m) => isUnnecessaryPromo(m));
      const canTrashPromo = (g.id === 'promotions' || g.id === 'newsletters') && unnecessaryInGroup.length > 0;

      let jobStatusHtml = '';
      if (job?.status === 'queued') {
        jobStatusHtml = `<span class="group-status-queued">Queued…</span><button class="inline-cancel-btn" data-cancel-group="${g.id}" title="Cancel queued task" aria-label="Cancel">✕</button>`;
      } else if (job?.status === 'done') {
        jobStatusHtml = `<span class="group-status-done">Done · ${job.affected} emails</span>`;
      } else if (job?.status === 'cancelled') {
        jobStatusHtml = `<span class="group-status-queued">Cancelled</span>`;
      } else if (job?.status === 'error') {
        jobStatusHtml = `<span class="group-status-queued" style="color:var(--trash)">${escapeHtml(job.error || 'Failed')}</span>`;
      }

      const inlineProgressHtml =
        job?.status === 'running'
          ? `<div class="group-inline-progress" data-group-progress-wrap="${g.id}">
              <div class="group-inline-progress-top">
                <span data-group-label="${g.id}">${escapeHtml(job.label || `Applying ${g.name}…`)}</span>
                <div class="group-inline-progress-right">
                  <span class="tabular" data-group-pct="${g.id}">${job.pct}%</span>
                  <button class="inline-cancel-btn" data-cancel-group="${g.id}" title="Cancel" aria-label="Cancel">✕</button>
                </div>
              </div>
              <div class="progress-track">
                <div class="progress-fill" data-group-bar="${g.id}" style="width: ${job.pct}%"></div>
              </div>
            </div>`
          : '';

      return `
      <article class="group-row">
        <div class="group-card-head">
          <div>
            <div class="group-title-row">
              <span>${escapeHtml(g.name)}</span>
              <span class="mode-pill mode-demo tabular">${g.members.length}</span>
              ${jobStatusHtml}
            </div>
            <div class="group-meta tabular">
              ${escapeHtml(g.labelName)} · ${g.totalEmails} emails · ${g.totalUnread} unread
            </div>
          </div>
          <button class="mini-act-btn" data-toggle-group="${g.id}">${isExpanded ? 'Hide' : 'Regroup'} ${isExpanded ? '▴' : '▾'}</button>
        </div>

        <div class="group-actions">
          <button class="mini-act-btn mini-act-read" data-group-apply="${g.id}" data-group-mark-read="false" ${isBusy ? 'disabled' : ''}>${job?.status === 'running' ? 'Applying…' : job?.status === 'queued' ? 'Queued…' : 'Apply Label'}</button>
          ${
            g.totalUnread > 0
              ? `<button class="mini-act-btn mini-act-read" data-group-mark-only="${g.id}" ${isBusy ? 'disabled' : ''}>Mark Read (${g.totalUnread})</button>`
              : `<button class="mini-act-btn mini-act-done" disabled>All Read</button>`
          }
          <button class="mini-act-btn" data-group-apply="${g.id}" data-group-mark-read="true" ${isBusy ? 'disabled' : ''}>Apply &amp; Read</button>
          ${
            canTrashPromo
              ? `<button class="mini-act-btn mini-act-unsub" data-trash-group-unnecessary="${g.id}" ${isBusy ? 'disabled' : ''}>Trash Unnecessary (${unnecessaryInGroup.length})</button>`
              : ''
          }
        </div>
        ${inlineProgressHtml}
        ${sendersHtml}
      </article>`;
    })
    .join('');
}

function showSubProgress(visible, label = '', pct = 0) {
  $('subProgress')?.classList.toggle('hidden', !visible);
  if (visible) {
    if (label && $('subProgressLabel')) $('subProgressLabel').textContent = label;
    if (typeof pct === 'number') {
      if ($('subProgressPct')) $('subProgressPct').textContent = `${pct}%`;
      if ($('subProgressBar')) $('subProgressBar').style.width = `${pct}%`;
    }
  }
}

function getActiveSubscriptionsList() {
  if (Array.isArray(state.subscriptions)) return state.subscriptions;
  return state.senders
    .filter((s) => (s.hasListUnsubscribe || s.hasListId || s.isBulkPrecedence) && s.bucket !== 'SUSPICIOUS')
    .sort((a, b) => (b.count - a.count) || (a.displayName || a.email).localeCompare(b.displayName || b.email));
}

async function syncSubscriptions({ force = false } = {}) {
  if (state.mode === 'demo') {
    state.subscriptions = state.senders
      .filter((s) => s.hasListUnsubscribe && s.bucket !== 'SUSPICIOUS')
      .sort((a, b) => b.count - a.count);
    renderSafety();
    renderBento();
    return;
  }
  if (!state.token || state.isSyncingSubs) return;
  if (!force && Array.isArray(state.subscriptions)) {
    renderSafety();
    return;
  }

  state.isSyncingSubs = true;
  showSubProgress(true, 'Syncing 12-month subscriptions…', 8);
  try {
    const subs = await scanSubscriptionsLive(state.token, {
      email: state.email,
      onProgress: (label, pct) => showSubProgress(true, label, pct)
    });
    state.subscriptions = subs;
    await chrome.storage.local.set({ cachedSubscriptions: { email: state.email.toLowerCase(), subs } }).catch(() => {});
  } catch (err) {
    showToast(`Subscription sync failed: ${err.message}`, { showUndo: false, duration: 5000 });
  } finally {
    state.isSyncingSubs = false;
    showSubProgress(false);
    renderSafety();
    renderBento();
  }
}

function renderSafety() {
  $('safetyHome')?.classList.toggle('hidden', state.safetyView !== 'home');
  $('safetySubView')?.classList.toggle('hidden', state.safetyView !== 'subs');

  if (state.safetyView === 'subs') {
    const subs = getActiveSubscriptionsList();
    const unsubbed = subs.filter((s) => s.unsubscribed);
    $('subViewMeta').textContent = `${subs.length} active (last 12 months)`;
    const trashAllBtn = $('trashUnsubbedBtn');
    if (trashAllBtn) {
      trashAllBtn.classList.toggle('hidden', unsubbed.length === 0);
      trashAllBtn.textContent = `Trash Unsubscribed (${unsubbed.length})`;
    }
    const list = $('subManagerList');
    if (!subs.length) {
      list.innerHTML = `<div class="empty-state">${state.isSyncingSubs ? 'Syncing your active subscriptions…' : 'No active subscriptions found.'}</div>`;
    } else {
      list.innerHTML = subs
        .map((s) => {
          const { grad, initial } = avatarStyle(s);
          const freqLabel = s.count >= 20 ? `${s.count}+ emails` : `${s.count} email${s.count === 1 ? '' : 's'}`;
          let btnHtml;
          if (s.unsubscribed) {
            btnHtml = `<div class="subview-row-actions"><button class="mini-act-btn mini-act-done" disabled>Unsubbed</button><button class="mini-act-btn mini-act-unsub" data-trash-sender="${escapeHtml(s.email)}">Trash ${s.count}</button></div>`;
          } else if (s.rfc8058Verified && s.listUnsubscribeUrl) {
            btnHtml = `<button class="mini-act-btn mini-act-unsub" data-direct-unsub="${escapeHtml(s.email)}">Unsubscribe</button>`;
          } else if (s.listUnsubscribeUrl && s.authStatus === 'pass_all') {
            btnHtml = `<button class="mini-act-btn mini-act-unsub" data-direct-unsub="${escapeHtml(s.email)}">Unsubscribe ↗</button>`;
          } else {
            btnHtml = `<button class="mini-act-btn" data-open-url="https://mail.google.com/mail/#sub" title="Unsubscribe via Gmail native Subscriptions">Gmail Unsub ↗</button>`;
          }

          return `
            <div class="subview-row">
              <div class="sender-click-area clickable-sender" data-open-gmail-query="${escapeHtml(`from:${s.email}`)}" title="Open in Gmail">
                <div class="avatar avatar-sm" style="background:${grad}">${escapeHtml(initial)}</div>
                <div class="sender-row-info">
                  <div class="sender-row-name"><span class="sender-row-name-text">${escapeHtml(s.displayName)}</span></div>
                  <div class="sender-row-meta tabular">${escapeHtml(s.email)} · ${freqLabel}</div>
                </div>
              </div>
              ${btnHtml}
            </div>`;
        })
        .join('');
    }
  }
}

function renderDock() {
  const selected = getSelectedCleanupSenders();
  const dock = $('actionDock');
  if (!selected.length) {
    dock.classList.add('hidden');
    return;
  }
  const emailTotal = selected.reduce((sum, s) => sum + s.count, 0);
  $('dockTitle').textContent = `${selected.length} sender${selected.length === 1 ? '' : 's'} queued`;
  $('dockSub').textContent = `~${emailTotal} emails · 30-day Trash safety`;
  dock.classList.remove('hidden');
}

// ---------- Dropdown Popover ----------

function closeDropdown() {
  state.openDropdownEmail = null;
  $('dropdownMenu').classList.add('hidden');
}

function openDropdown(email, triggerEl) {
  const sender = state.senders.find((s) => s.email === email);
  if (!sender) return;

  if (state.openDropdownEmail === email) {
    closeDropdown();
    return;
  }
  state.openDropdownEmail = email;
  const menu = $('dropdownMenu');

  let html = ACTIONS.map((a) => {
    const disabledSusUnsub = sender.bucket === 'SUSPICIOUS' && a.id === 'UNSUBSCRIBE_TRASH';
    if (disabledSusUnsub) return '';
    return `
      <button class="dropdown-item ${sender.decision === a.id ? 'selected' : ''}" data-pick-action="${a.id}" data-pick-email="${escapeHtml(email)}">
        <span class="dropdown-dot" style="background:${a.dot}"></span>
        <span>${a.label}</span>
        ${sender.decision === a.id ? '<span class="dropdown-check">✓</span>' : ''}
      </button>`;
  }).join('');

  if (sender.vipLocked) {
    html = `
      <div style="padding:7px 10px;font-size:11px;color:var(--text-secondary);">
        Protected VIP (${escapeHtml(sender.vipReason)})
      </div>
      <div class="dropdown-divider"></div>
      <button class="dropdown-item" data-unlock-vip="${escapeHtml(email)}">
        <span>Unlock this sender</span>
      </button>`;
  }

  menu.innerHTML = html;
  menu.classList.remove('hidden');

  const rect = triggerEl.getBoundingClientRect();
  const menuW = 192;
  const left = Math.max(10, Math.min(window.innerWidth - menuW - 10, rect.right - menuW));
  const spaceBelow = window.innerHeight - rect.bottom;
  const top = spaceBelow > 210 ? rect.bottom + 6 : Math.max(10, rect.top - menu.offsetHeight - 6);

  menu.style.left = `${left}px`;
  menu.style.top = `${top}px`;
}

// ---------- Dry-Run Preview, Apply & Undo ----------

async function openPreviewSheet(overrideSenders = null) {
  const selected = Array.isArray(overrideSenders) ? overrideSenders : getSelectedCleanupSenders();
  if (!selected.length) return;

  if (state.previewAbortController) state.previewAbortController.abort();
  state.previewAbortController = new AbortController();

  $('previewModal').classList.remove('hidden');
  $('previewSummary').innerHTML = '';
  $('previewList').innerHTML = '';
  $('applyCleanupBtn').disabled = true;
  $('applyCleanupBtn').textContent = 'Preparing…';
  showModalProgress(true, `Counting emails for ${selected.length} senders…`, 4);

  let previewItems;
  if (state.mode === 'live' && state.token) {
    try {
      previewItems = await previewCleanupLive(state.token, selected, {
        signal: state.previewAbortController.signal,
        onProgress: (label, pct) => showModalProgress(true, label, pct)
      });
    } catch (err) {
      showModalProgress(false);
      $('applyCleanupBtn').textContent = 'Clean My Inbox';
      if (err?.name === 'AbortError') return;
      $('previewSummary').innerHTML = `<div class="sus-warning" style="grid-column:1/-1;">Dry-run failed: ${escapeHtml(err.message)}</div>`;
      return;
    }
  } else {
    previewItems = selected.map((s) => ({ ...s, liveMessageIds: s.messageIds, liveCount: s.count }));
  }

  state.pendingPreview = previewItems;
  showModalProgress(false);
  $('applyCleanupBtn').disabled = false;
  $('applyCleanupBtn').textContent = 'Clean My Inbox';

  const trashCount = previewItems
    .filter((s) => s.decision === 'UNSUBSCRIBE_TRASH')
    .reduce((acc, s) => acc + s.liveCount, 0);
  const archiveCount = previewItems
    .filter((s) => s.decision === 'ARCHIVE_FILTER')
    .reduce((acc, s) => acc + s.liveCount, 0);
  const spamCount = previewItems
    .filter((s) => s.decision === 'REPORT_SPAM')
    .reduce((acc, s) => acc + s.liveCount, 0);

  $('previewSummary').innerHTML = `
    <div class="preview-stat"><strong class="tabular" style="color:var(--trash)">${trashCount}</strong><span>To Trash (30d)</span></div>
    <div class="preview-stat"><strong class="tabular" style="color:var(--archive)">${archiveCount}</strong><span>Quiet Archive</span></div>
    <div class="preview-stat"><strong class="tabular" style="color:var(--spam)">${spamCount}</strong><span>Sus Labeled</span></div>`;

  $('previewList').innerHTML = previewItems
    .map((s) => {
      const dec = getActionMeta(s.decision);
      return `
      <div class="preview-row">
        <div class="preview-row-left">
          <strong>${escapeHtml(s.displayName)}</strong>
          <span>${escapeHtml(s.email)} · ${s.liveCount} email${s.liveCount === 1 ? '' : 's'}</span>
        </div>
        <span class="pill-select dec-${s.decision}" style="pointer-events:none">${dec.short}</span>
      </div>`;
    })
    .join('');
}

async function runCleanup() {
  const items = state.pendingPreview;
  if (!items.length) return;

  const createFilters = $('createFiltersToggle').checked;
  const btn = $('applyCleanupBtn');
  btn.disabled = true;
  btn.textContent = 'Working…';
  showModalProgress(true, `Applying cleanup (0/${items.length})…`, 2);

  state.lastCleanedSnapshot = JSON.parse(JSON.stringify(state.senders));

  let rollbackRecord = null;
  if (state.mode === 'live' && state.token) {
    try {
      rollbackRecord = await applyCleanupLive(state.token, items, {
        createFilters,
        onProgress: (msg, pct) => {
          showModalProgress(true, msg, pct);
        },
        onItemDone: (doneItem) => {
          // Live-update Active / Flagged counters as each sender is cleaned!
          state.senders = state.senders.filter((s) => s.email !== doneItem.email);
          renderBento();
        }
      });
    } catch (err) {
      showModalProgress(false);
      btn.disabled = false;
      btn.textContent = 'Clean My Inbox';
      alert(`Cleanup error: ${err.message}`);
      return;
    }
  } else {
    rollbackRecord = {
      runId: `demo-${Date.now()}`,
      demo: true,
      trashedIds: items.filter((i) => i.decision === 'UNSUBSCRIBE_TRASH').flatMap((i) => i.liveMessageIds),
      archivedIds: items.filter((i) => i.decision === 'ARCHIVE_FILTER').flatMap((i) => i.liveMessageIds),
      spamLabeledIds: items.filter((i) => i.decision === 'REPORT_SPAM').flatMap((i) => i.liveMessageIds),
      createdFilterIds: createFilters
        ? items.filter((i) => i.decision !== 'REPORT_SPAM').map((i) => `demo-flt-${i.email}`)
        : []
    };
  }

  state.lastRollback = rollbackRecord;
  const cleanedEmails = new Set(items.map((i) => i.email));
  state.senders = state.senders.filter((s) => !cleanedEmails.has(s.email));
  state.focusIndex = 0;

  showModalProgress(false);
  btn.disabled = false;
  btn.textContent = 'Clean My Inbox';
  $('previewModal').classList.add('hidden');
  renderAll();
  showResultSheet(items, rollbackRecord);
  showUndoToast(
    `Cleaned ${rollbackRecord.trashedIds.length + rollbackRecord.archivedIds.length + rollbackRecord.spamLabeledIds.length} emails`
  );
  refreshLiveMetrics({ force: true });
}

async function handleDirectUnsubscribe(email, btnEl) {
  const sender =
    state.senders.find((s) => s.email === email) ||
    (state.subscriptions || []).find((s) => s.email === email);
  if (!sender) return;

  const markBothUnsubbed = async () => {
    for (const list of [state.senders, state.subscriptions || []]) {
      const match = list.find((s) => s.email === email);
      if (match) match.unsubscribed = true;
    }
    await markEmailUnsubscribed(email);
    chrome.storage.local.get('cachedScan').then(({ cachedScan }) => {
      if (cachedScan?.senders) {
        cachedScan.senders = state.senders;
        chrome.storage.local.set({ cachedScan });
      }
    }).catch(() => {});
  };

  if (state.mode === 'demo') {
    await markBothUnsubbed();
    renderList();
    renderSafety();
    showToast(`Demo: Unsubscribed from ${sender.displayName}`, { showUndo: false });
    return;
  }

  const origText = btnEl.textContent;
  btnEl.disabled = true;
  btnEl.textContent = 'Unsubscribing…';
  try {
    const res = await unsubscribeSenderDirect(sender);
    if (res.method === 'rfc8058_post') {
      await markBothUnsubbed();
      renderList();
      renderSafety();
      showToast(`Sent 1-click unsubscribe to ${sender.displayName}`, { showUndo: false });
    } else if (res.method === 'opened_https') {
      await markBothUnsubbed();
      renderList();
      renderSafety();
      showToast(`Opened official unsubscribe page for ${sender.displayName}`, { showUndo: false });
    } else {
      openExternal('https://mail.google.com/mail/#sub');
      btnEl.disabled = false;
      btnEl.textContent = origText;
    }
  } catch (err) {
    btnEl.disabled = false;
    btnEl.textContent = origText;
    showToast(err.message, { showUndo: false, duration: 6000 });
  }
}

async function handleMarkSendersRead(sendersToMark) {
  const targets = sendersToMark.filter((s) => s.unreadCount > 0);
  if (!targets.length) return;

  state.lastCleanedSnapshot = JSON.parse(JSON.stringify(state.senders));

  let record;
  if (state.mode === 'live' && state.token) {
    try {
      showScanProgress(true, `Marking ${targets.length} sender(s) as read…`, 15);
      record = await markSendersReadLive(state.token, targets, {
        onProgress: (label, pct) => showScanProgress(true, label, pct)
      });
      showScanProgress(false);
    } catch (err) {
      showScanProgress(false);
      showToast(`Mark read failed: ${err.message}`, { showUndo: false, duration: 6000 });
      return;
    }
  } else {
    record = {
      runId: `demo-read-${Date.now()}`,
      demo: true,
      markedReadIds: targets.flatMap((s) => s.unreadMessageIds || []),
      trashedIds: [],
      archivedIds: [],
      spamLabeledIds: [],
      createdFilterIds: []
    };
  }

  for (const s of targets) {
    s.unreadCount = 0;
    s.unreadRatio = 0;
    s.unreadMessageIds = [];
    s.unreadSamples = [];
  }
  state.lastRollback = record;
  renderAll();
  showUndoToast(`Marked ${record.markedReadIds.length} emails as read`);
  refreshLiveMetrics({ force: true });
}

async function queueAndPreviewTrash(targetSenders) {
  const safeTargets = targetSenders.filter((s) => !s.vipLocked && s.bucket !== 'SUSPICIOUS');
  if (!safeTargets.length) {
    showToast('No safe non-VIP emails to trash', { showUndo: false });
    return;
  }
  const previewTargets = safeTargets.map((s) => {
    s.decision = 'UNSUBSCRIBE_TRASH';
    return s;
  });
  renderAll();
  await openPreviewSheet(previewTargets);
}

function enqueueGroupJob(groupId, { markRead = false, markOnly = false } = {}) {
  const existing = state.groupJobs[groupId];
  if (existing && (existing.status === 'queued' || existing.status === 'running')) return;

  const group = UNIFIED_GROUPS.find((g) => g.id === groupId);
  const members = state.senders.filter((s) => (s.group || s.suggestedGroup || 'updates') === groupId);
  if (!group || !members.length) return;

  state.groupJobs[groupId] = {
    status: 'queued',
    label: `Queued ${group.name}…`,
    pct: 0,
    affected: 0,
    error: ''
  };
  state.groupQueue.push({ groupId, markRead, markOnly });
  renderGroups();
  drainGroupQueue();
}

async function drainGroupQueue() {
  if (state.groupQueueRunning) return;
  state.groupQueueRunning = true;

  while (state.groupQueue.length > 0) {
    const job = state.groupQueue.shift();
    await runSingleGroupJob(job);
  }

  state.groupQueueRunning = false;
}

function cancelGroupJob(groupId) {
  const job = state.groupJobs[groupId];
  if (!job) return;
  if (job.status === 'queued') {
    state.groupQueue = state.groupQueue.filter((q) => q.groupId !== groupId);
    delete state.groupJobs[groupId];
    renderGroups();
    showToast('Cancelled queued group task', { showUndo: false });
    return;
  }
  if (job.status === 'running' && job.abortController) {
    const labelEl = document.querySelector(`[data-group-label="${groupId}"]`);
    if (labelEl) labelEl.textContent = 'Cancelling…';
    job.abortController.abort();
  }
}

async function runSingleGroupJob({ groupId, markRead = false, markOnly = false }) {
  const group = UNIFIED_GROUPS.find((g) => g.id === groupId);
  const members = state.senders.filter((s) => (s.group || s.suggestedGroup || 'updates') === groupId);
  if (!group || !members.length) {
    delete state.groupJobs[groupId];
    renderGroups();
    return;
  }

  const abortController = new AbortController();

  // Patch live progress bars in-place so CSS width transition glides smoothly (no innerHTML flicker!)
  const patchProgressInPlace = (label, pct) => {
    const prev = state.groupJobs[groupId] || {};
    state.groupJobs[groupId] = { ...prev, status: 'running', label, pct };
    const labelEl = document.querySelector(`[data-group-label="${groupId}"]`);
    const pctEl = document.querySelector(`[data-group-pct="${groupId}"]`);
    const barEl = document.querySelector(`[data-group-bar="${groupId}"]`);
    if (labelEl && pctEl && barEl) {
      if (label) labelEl.textContent = label;
      if (typeof pct === 'number') {
        pctEl.textContent = `${pct}%`;
        barEl.style.width = `${pct}%`;
      }
    } else {
      renderGroups();
    }
  };

  const setJobState = (patch) => {
    state.groupJobs[groupId] = { ...(state.groupJobs[groupId] || {}), ...patch };
    renderGroups();
  };

  setJobState({
    status: 'running',
    abortController,
    label: markOnly ? `Marking ${group.name} read…` : `Applying ${group.name}…`,
    pct: 3
  });

  const createFilters = $('groupCreateFiltersToggle')?.checked ?? true;
  const archive = $('groupArchiveToggle')?.checked ?? false;
  state.lastCleanedSnapshot = JSON.parse(JSON.stringify(state.senders));

  let record;
  try {
    if (markOnly) {
      const unreadMembers = members.filter((s) => s.unreadCount > 0);
      if (state.mode === 'live' && state.token) {
        record = await markSendersReadLive(state.token, unreadMembers, {
          signal: abortController.signal,
          onProgress: (label, pct) => patchProgressInPlace(label, pct)
        });
      } else {
        record = {
          runId: `demo-read-${Date.now()}`,
          demo: true,
          cancelled: false,
          markedReadIds: unreadMembers.flatMap((s) => s.unreadMessageIds || []),
          trashedIds: [],
          archivedIds: [],
          spamLabeledIds: [],
          createdFilterIds: []
        };
      }
      if (!record.cancelled) {
        for (const s of unreadMembers) {
          s.unreadCount = 0;
          s.unreadRatio = 0;
          s.unreadMessageIds = [];
          s.unreadSamples = [];
        }
      }
      if (record.markedReadIds.length) state.lastRollback = record;
      if (record.cancelled) {
        setJobState({ status: 'cancelled', abortController: null });
        showToast(`Cancelled ${group.name}`, { showUndo: record.markedReadIds.length > 0 });
      } else {
        setJobState({ status: 'done', abortController: null, pct: 100, affected: record.markedReadIds.length });
        renderAll();
        showUndoToast(`Marked ${record.markedReadIds.length} emails in ${group.name} as read`);
      }
      refreshLiveMetrics({ force: true });
      return;
    }

    if (state.mode === 'live' && state.token) {
      record = await applyGroupActionLive(state.token, members, groupId, {
        markRead,
        archive,
        createFilters,
        signal: abortController.signal,
        onProgress: (label, pct) => patchProgressInPlace(label, pct)
      });
    } else {
      record = {
        runId: `demo-grp-${Date.now()}`,
        demo: true,
        cancelled: false,
        groupedIds: members.flatMap((m) => m.messageIds),
        markedReadIds: markRead ? members.flatMap((m) => m.unreadMessageIds || []) : [],
        archivedIds: archive ? members.flatMap((m) => m.messageIds) : [],
        trashedIds: [],
        spamLabeledIds: [],
        createdFilterIds: createFilters ? members.map((m) => `demo-grp-flt-${m.email}`) : []
      };
    }

    if (record.groupedIds.length) state.lastRollback = record;
    if (record.cancelled) {
      setJobState({ status: 'cancelled', abortController: null });
      showToast(
        record.groupedIds.length
          ? `Stopped ${group.name} (${record.groupedIds.length} already updated)`
          : `Cancelled ${group.name}`,
        { showUndo: record.groupedIds.length > 0 }
      );
      return;
    }

    if (markRead) {
      for (const s of members) {
        s.unreadCount = 0;
        s.unreadRatio = 0;
        s.unreadMessageIds = [];
        s.unreadSamples = [];
      }
    }
    setJobState({ status: 'done', abortController: null, pct: 100, affected: record.groupedIds.length });
    renderAll();
    showUndoToast(
      `Applied ${group.name} (${record.groupedIds.length} emails)${markRead ? ' & marked read' : ''}`
    );
    if (markRead) refreshLiveMetrics({ force: true });
  } catch (err) {
    if (err?.name === 'AbortError') {
      setJobState({ status: 'cancelled', abortController: null });
      showToast(`Cancelled ${group.name}`, { showUndo: false });
      return;
    }
    setJobState({ status: 'error', abortController: null, error: err.message || 'Failed' });
    showToast(`${group.name} failed: ${err.message}`, { showUndo: false, duration: 6000 });
  }
}

function showResultSheet(items, record) {
  const unsubSenders = items.filter((i) => i.decision === 'UNSUBSCRIBE_TRASH');
  const spamSenders = items.filter((i) => i.decision === 'REPORT_SPAM');
  const totalAffected = record.trashedIds.length + record.archivedIds.length + record.spamLabeledIds.length;

  $('resultSub').textContent = `${totalAffected} emails organized · ${record.createdFilterIds.length} Gmail filter${record.createdFilterIds.length === 1 ? '' : 's'} created${record.demo ? ' (Demo)' : ''}.`;

  let html = '';

  if (unsubSenders.length) {
    html += `
      <div class="checklist-box">
        <h4>Safe Unsubscribe Checklist (${unsubSenders.length})</h4>
        <p>Emails were moved to Trash and future mail auto-filtered. You can also 1-click unsubscribe inside <strong>Safety → Manage Subscriptions</strong>:</p>
        <div class="checklist-items">
          ${unsubSenders.map((s) => `<span class="stat-pill">${escapeHtml(s.displayName)}</span>`).join('')}
        </div>
      </div>`;
  }

  if (spamSenders.length) {
    html += `
      <div class="checklist-box" style="background:var(--spam-bg)">
        <h4 style="color:var(--spam)">Suspected Spam / Phishing (${spamSenders.length})</h4>
        <p>Labeled <strong>Inbox Detox/Suspected-Spam-Phishing</strong> without clicking any links. Open that label in Gmail and hit <strong>Report spam / phishing</strong>:</p>
        <div class="checklist-items">
          ${spamSenders.map((s) => `<span class="stat-pill pill-sus">${escapeHtml(s.email)}</span>`).join('')}
        </div>
        <button class="btn-secondary btn-sm" style="align-self:flex-start;margin-top:4px;" data-open-url="https://mail.google.com/mail/#search/label%3AInbox-Detox%2FSuspected-Spam-Phishing">Open Suspected Spam in Gmail ↗</button>
      </div>`;
  }

  if (!html) {
    html = `<div class="checklist-box"><h4>Archived</h4><p>Selected senders were moved out of your Inbox and auto-filtered for the future.</p></div>`;
  }

  $('resultBody').innerHTML = html;
  $('resultModal').classList.remove('hidden');
}

let undoTimer = null;
function showToast(text, { showUndo = false, duration = 4500 } = {}) {
  $('undoText').textContent = text;
  $('undoBtn').classList.toggle('hidden', !showUndo);
  $('undoToast').classList.remove('hidden');
  clearTimeout(undoTimer);
  undoTimer = setTimeout(() => $('undoToast').classList.add('hidden'), duration);
}

function showUndoToast(text) {
  showToast(text, { showUndo: true, duration: 12000 });
}

async function performUndo() {
  if (!state.lastRollback) return;
  $('undoToast').classList.add('hidden');
  $('resultModal').classList.add('hidden');

  if (state.mode === 'live' && state.token && !state.lastRollback.demo) {
    try {
      showScanProgress(true, 'Rolling back Trash & filters…', 55);
      await rollbackCleanupLive(state.token, state.lastRollback);
      showScanProgress(false);
    } catch (err) {
      showScanProgress(false);
      alert(`Rollback error: ${err.message}`);
      return;
    }
  }

  if (state.lastCleanedSnapshot) {
    state.senders = state.lastCleanedSnapshot;
    state.lastCleanedSnapshot = null;
  }
  state.lastRollback = null;
  renderAll();
  refreshLiveMetrics({ force: true });
}

// ---------- Settings ----------

function openSettingsModal(customNote = '') {
  const configured = isOAuthConfigured();
  const statusEl = $('oauthStatusText');
  if (customNote) {
    statusEl.innerHTML = `<strong style="color:var(--spam)">Note:</strong> ${escapeHtml(customNote)}`;
  } else if (state.mode === 'live') {
    statusEl.innerHTML = `Connected to <strong>${escapeHtml(state.email)}</strong> (Trash-only + Filters).`;
  } else if (!configured) {
    statusEl.innerHTML = `Running in <strong>Demo Mode</strong>. Add your free Google OAuth Client ID in <code>manifest.json</code> (5-min setup in <code>SETUP_GUIDE.md</code>) to connect real Gmail.`;
  } else {
    statusEl.innerHTML = `OAuth Client ID detected! Click <strong>Sign in with Google</strong> to scan your real inbox.`;
  }

  $('signOutBtn').classList.toggle('hidden', state.mode !== 'live');
  $('vipReplied').checked = state.vipPrefs.protectRepliedStarred;
  $('vipFinance').checked = state.vipPrefs.protectFinance;
  $('vipSecurity').checked = state.vipPrefs.protectSecurity;
  $('vipSchool').checked = state.vipPrefs.protectSchoolWorkJobs;

  document.querySelectorAll('#daysGroup [data-days]').forEach((b) => {
    b.classList.toggle('active', Number(b.dataset.days) === state.days);
  });

  $('settingsModal').classList.remove('hidden');
}

// ---------- Event Wiring ----------

function bindEvents() {
  // Theme cycle: auto -> light -> dark
  $('themeBtn').addEventListener('click', () => {
    const order = ['auto', 'light', 'dark'];
    state.theme = order[(order.indexOf(state.theme) + 1) % order.length];
    applyTheme();
    savePrefs();
  });

  $('scanBtn').addEventListener('click', () => {
    if (state.mode === 'live') runLiveScan();
    else loadDemoMode();
  });

  $('cancelScanBtn').addEventListener('click', () => {
    if (state.scanAbortController) {
      $('scanLabel').textContent = 'Stopping scan & building results…';
      state.scanAbortController.abort();
    }
  });

  $('settingsBtn').addEventListener('click', () => openSettingsModal());
  $('connectGmailBtn').addEventListener('click', () => connectAndScanLive({ interactive: true }));
  $('settingsConnectBtn').addEventListener('click', () => {
    $('settingsModal').classList.add('hidden');
    connectAndScanLive({ interactive: true });
  });
  $('switchDemoBtn').addEventListener('click', () => {
    $('settingsModal').classList.add('hidden');
    loadDemoMode();
  });
  $('signOutBtn').addEventListener('click', async () => {
    await signOut(state.token);
    state.subscriptions = null;
    await chrome.storage.local.remove(['cachedScan', 'cachedSubscriptions']);
    $('settingsModal').classList.add('hidden');
    loadDemoMode();
  });

  // Stale drawer toggle
  $('staleCardBtn').addEventListener('click', () => $('staleDrawer').classList.toggle('hidden'));
  $('closeStaleBtn').addEventListener('click', () => $('staleDrawer').classList.add('hidden'));

  // Bento quick filter shortcuts
  document.querySelectorAll('[data-quick-filter]').forEach((btn) => {
    btn.addEventListener('click', () => {
      switchTab('list');
      setListFilter(btn.dataset.quickFilter);
    });
  });

  // Segmented tabs
  document.querySelectorAll('.seg-btn').forEach((btn) => {
    btn.addEventListener('click', () => switchTab(btn.dataset.tab));
  });

  // Focus Mode actions
  document.querySelectorAll('[data-focus-action]').forEach((btn) => {
    btn.addEventListener('click', () => handleFocusPick(btn.dataset.focusAction));
  });

  $('focusPrevBtn').addEventListener('click', () => {
    if (state.focusIndex > 0) {
      state.focusIndex -= 1;
      renderFocus();
    }
  });

  $('autoPickBtn').addEventListener('click', () => {
    let count = 0;
    for (const s of state.senders) {
      if (!s.vipLocked && s.bucket === 'LEGIT_NEWSLETTER' && s.unreadRatio === 100) {
        s.decision = 'UNSUBSCRIBE_TRASH';
        count += 1;
      }
    }
    renderAll();
    if (count) showToast(`Auto-selected ${count} 100% unread newsletters`, { showUndo: false });
  });

  // Keyboard shortcuts in Focus Mode
  document.addEventListener('keydown', (e) => {
    if (e.key === 'Escape') {
      closeDropdown();
      document.querySelectorAll('.sheet-backdrop').forEach((m) => m.classList.add('hidden'));
      return;
    }
    if (state.activeTab !== 'focus') return;
    if (document.activeElement?.tagName === 'INPUT') return;
    if (!document.querySelector('.sheet-backdrop:not(.hidden)')) {
      const key = e.key.toLowerCase();
      if (key === 'k') handleFocusPick('KEEP');
      else if (key === 't') handleFocusPick('UNSUBSCRIBE_TRASH');
      else if (key === 'a') handleFocusPick('ARCHIVE_FILTER');
      else if (key === 's') handleFocusPick('REPORT_SPAM');
      else if (e.key === 'ArrowLeft' && state.focusIndex > 0) {
        state.focusIndex -= 1;
        renderFocus();
      }
    }
  });

  // Search & list filters
  $('searchInput').addEventListener('input', (e) => {
    state.searchQuery = e.target.value;
    renderList();
  });

  $('filterChips').addEventListener('click', (e) => {
    const btn = e.target.closest('[data-filter]');
    if (!btn) return;
    setListFilter(btn.dataset.filter);
  });

  $('markAllShownReadBtn').addEventListener('click', () => {
    handleMarkSendersRead(getFilteredListSenders());
  });

  $('trashUnnecessaryBtn').addEventListener('click', () => {
    queueAndPreviewTrash(getFilteredListSenders());
  });

  $('trashUnsubbedBtn').addEventListener('click', () => {
    const unsubbed = getActiveSubscriptionsList().filter((s) => s.unsubscribed && !s.vipLocked);
    queueAndPreviewTrash(unsubbed);
  });

  $('openSubManagerBtn').addEventListener('click', () => {
    state.safetyView = 'subs';
    renderSafety();
    syncSubscriptions({ force: false });
  });

  $('refreshSubsBtn').addEventListener('click', () => {
    syncSubscriptions({ force: true });
  });

  document.addEventListener('change', (e) => {
    const sel = e.target.closest('[data-reassign-email]');
    if (!sel) return;
    const sender = state.senders.find((s) => s.email === sel.dataset.reassignEmail);
    if (sender) {
      sender.group = sel.value;
      renderGroups();
      showToast(`Moved ${sender.displayName} to ${UNIFIED_GROUPS.find((g) => g.id === sel.value)?.name || sel.value}`, {
        showUndo: false
      });
    }
  });

  // Delegated clicks for dropdowns, external links, and Gmail search jumps
  document.addEventListener('click', (e) => {
    const trigger = e.target.closest('[data-dropdown-email]');
    if (trigger) {
      e.stopPropagation();
      openDropdown(trigger.dataset.dropdownEmail, trigger);
      return;
    }

    const pick = e.target.closest('[data-pick-action]');
    if (pick) {
      const sender = state.senders.find((s) => s.email === pick.dataset.pickEmail);
      if (sender && !sender.vipLocked) {
        sender.decision = pick.dataset.pickAction;
        renderList();
        renderFocus();
        renderDock();
      }
      closeDropdown();
      return;
    }

    const unlock = e.target.closest('[data-unlock-vip]');
    if (unlock) {
      const sender = state.senders.find((s) => s.email === unlock.dataset.unlockVip);
      if (sender) {
        sender.vipLocked = false;
        sender.decision = 'REVIEW_LATER';
        renderAll();
      }
      closeDropdown();
      return;
    }

    const unsubBtn = e.target.closest('[data-direct-unsub]');
    if (unsubBtn) {
      handleDirectUnsubscribe(unsubBtn.dataset.directUnsub, unsubBtn);
      return;
    }

    const markReadBtn = e.target.closest('[data-mark-read-email]');
    if (markReadBtn) {
      const sender = state.senders.find((s) => s.email === markReadBtn.dataset.markReadEmail);
      if (sender) handleMarkSendersRead([sender]);
      return;
    }

    const toggleUnreadBtn = e.target.closest('[data-toggle-unread]');
    if (toggleUnreadBtn) {
      const em = toggleUnreadBtn.dataset.toggleUnread;
      if (state.expandedUnreadEmails.has(em)) state.expandedUnreadEmails.delete(em);
      else state.expandedUnreadEmails.add(em);
      renderList();
      return;
    }

    const toggleGroupBtn = e.target.closest('[data-toggle-group]');
    if (toggleGroupBtn) {
      const gid = toggleGroupBtn.dataset.toggleGroup;
      if (state.expandedGroups.has(gid)) state.expandedGroups.delete(gid);
      else state.expandedGroups.add(gid);
      renderGroups();
      return;
    }

    const cancelGroupBtn = e.target.closest('[data-cancel-group]');
    if (cancelGroupBtn) {
      cancelGroupJob(cancelGroupBtn.dataset.cancelGroup);
      return;
    }

    const groupMarkOnlyBtn = e.target.closest('[data-group-mark-only]');
    if (groupMarkOnlyBtn) {
      enqueueGroupJob(groupMarkOnlyBtn.dataset.groupMarkOnly, { markOnly: true });
      return;
    }

    const groupApplyBtn = e.target.closest('[data-group-apply]');
    if (groupApplyBtn) {
      enqueueGroupJob(groupApplyBtn.dataset.groupApply, {
        markRead: groupApplyBtn.dataset.groupMarkRead === 'true'
      });
      return;
    }

    const trashSenderBtn = e.target.closest('[data-trash-sender]');
    if (trashSenderBtn) {
      const em = trashSenderBtn.dataset.trashSender;
      const sender =
        state.senders.find((s) => s.email === em) ||
        (state.subscriptions || []).find((s) => s.email === em);
      if (sender) queueAndPreviewTrash([sender]);
      return;
    }

    const trashGroupBtn = e.target.closest('[data-trash-group-unnecessary]');
    if (trashGroupBtn) {
      const gid = trashGroupBtn.dataset.trashGroupUnnecessary;
      const targets = state.senders.filter(
        (s) => (s.group || s.suggestedGroup || 'updates') === gid && isUnnecessaryPromo(s)
      );
      queueAndPreviewTrash(targets);
      return;
    }

    const closeBtn = e.target.closest('[data-close-modal]');
    if (closeBtn) {
      if (closeBtn.dataset.closeModal === 'previewModal' && state.previewAbortController) {
        state.previewAbortController.abort();
      }
      $(closeBtn.dataset.closeModal)?.classList.add('hidden');
      return;
    }

    const openBtn = e.target.closest('[data-open-url]');
    if (openBtn) {
      openExternal(openBtn.dataset.openUrl);
      return;
    }

    const safetyBackBtn = e.target.closest('[data-safety-back]');
    if (safetyBackBtn) {
      state.safetyView = 'home';
      renderSafety();
      return;
    }

    const msgBtn = e.target.closest('[data-open-gmail-msg]');
    if (msgBtn) {
      const msgId = msgBtn.dataset.openGmailMsg;
      if (msgId && !msgId.startsWith('demo-')) {
        openExternal(`https://mail.google.com/mail/#all/${encodeURIComponent(msgId)}`);
      } else {
        openExternal('https://mail.google.com/mail/#inbox');
      }
      return;
    }

    const queryBtn = e.target.closest('[data-open-gmail-query]');
    if (queryBtn) {
      const q = encodeURIComponent(queryBtn.dataset.openGmailQuery);
      openExternal(`https://mail.google.com/mail/#search/${q}`);
      return;
    }

    if (!e.target.closest('#dropdownMenu')) {
      closeDropdown();
    }
  });

  // Preview, Apply, Undo
  $('previewBtn').addEventListener('click', openPreviewSheet);
  $('applyCleanupBtn').addEventListener('click', runCleanup);
  $('undoBtn').addEventListener('click', performUndo);
  $('resultUndoBtn').addEventListener('click', performUndo);

  // Settings days & save
  $('daysGroup').addEventListener('click', (e) => {
    const btn = e.target.closest('[data-days]');
    if (!btn) return;
    state.days = Number(btn.dataset.days);
    document.querySelectorAll('#daysGroup [data-days]').forEach((b) => b.classList.toggle('active', b === btn));
  });

  $('saveSettingsBtn').addEventListener('click', async () => {
    state.vipPrefs = {
      protectRepliedStarred: $('vipReplied').checked,
      protectFinance: $('vipFinance').checked,
      protectSecurity: $('vipSecurity').checked,
      protectSchoolWorkJobs: $('vipSchool').checked
    };
    await savePrefs();
    $('settingsModal').classList.add('hidden');
    if (state.mode === 'live') await runLiveScan();
    else renderAll();
  });

  // Real-time lightweight sync when returning to Side Panel or reading/deleting directly in Gmail
  window.addEventListener('focus', () => {
    refreshLiveMetrics({ force: false });
  });
  document.addEventListener('visibilitychange', () => {
    if (document.visibilityState === 'visible') {
      refreshLiveMetrics({ force: false });
    }
  });
  setInterval(() => {
    if (document.visibilityState === 'visible' && !state.groupQueueRunning) {
      refreshLiveMetrics({ force: false });
    }
  }, 20000);
}

function switchTab(tab) {
  state.activeTab = tab;
  if (tab === 'safety') state.safetyView = 'home';
  closeDropdown();
  document.querySelectorAll('.seg-btn').forEach((b) => {
    const active = b.dataset.tab === tab;
    b.classList.toggle('active', active);
    b.setAttribute('aria-selected', String(active));
  });
  $('tabFocus').classList.toggle('hidden', tab !== 'focus');
  $('tabList').classList.toggle('hidden', tab !== 'list');
  $('tabGroups').classList.toggle('hidden', tab !== 'groups');
  $('tabSafety').classList.toggle('hidden', tab !== 'safety');
  if (tab === 'safety') renderSafety();
}

function setListFilter(filter) {
  state.listFilter = filter;
  document.querySelectorAll('#filterChips [data-filter]').forEach((b) => {
    b.classList.toggle('active', b.dataset.filter === filter);
  });
  renderList();
}

function handleFocusPick(actionId) {
  const queue = getFocusQueue();
  const sender = queue[state.focusIndex];
  if (!sender) return;
  if (sender.bucket === 'SUSPICIOUS' && actionId === 'UNSUBSCRIBE_TRASH') {
    sender.decision = 'REPORT_SPAM';
  } else {
    sender.decision = actionId;
  }
  state.focusIndex += 1;
  renderFocus();
  renderList();
  renderDock();
}

// ---------- Boot ----------

async function boot() {
  const saved = await loadPrefs();
  bindEvents();

  if (saved.preferredMode === 'live' && isOAuthConfigured()) {
    await connectAndScanLive({
      interactive: false,
      useCachedIfAvailable: true,
      cachedScan: saved.cachedScan || null,
      cachedSubscriptions: saved.cachedSubscriptions || null
    });
  } else {
    loadDemoMode();
  }
}

boot();

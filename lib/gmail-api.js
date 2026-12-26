// Inbox Detox — Zero-Dependency Gmail REST API v1 Client
// Security invariants:
// 1. ONLY calls https://gmail.googleapis.com and https://www.googleapis.com.
// 2. ZERO outbound HTTP requests to sender unsubscribe links or remote images.
// 3. NEVER calls permanent delete (messages.delete / threads.delete) — Trash-only + Undo.

const GMAIL_API_BASE = 'https://gmail.googleapis.com/gmail/v1/users/me';
const USERINFO_URL = 'https://www.googleapis.com/oauth2/v2/userinfo';

export const ARCHIVE_LABEL_NAME = 'Inbox Detox/Auto-Archived';
export const SPAM_LABEL_NAME = 'Inbox Detox/Suspected-Spam-Phishing';

export const UNIFIED_GROUPS = [
  {
    id: 'purchases',
    name: 'Purchases',
    labelName: 'Inbox Detox/Purchases',
    gmailCategory: 'CATEGORY_UPDATES',
    description: 'Orders, receipts, invoices, shipping, and e-wallet confirmations'
  },
  {
    id: 'promotions',
    name: 'Promotions',
    labelName: 'Inbox Detox/Promotions',
    gmailCategory: 'CATEGORY_PROMOTIONS',
    description: 'Sales, coupons, cashback, and marketing blasts'
  },
  {
    id: 'socials',
    name: 'Socials',
    labelName: 'Inbox Detox/Socials',
    gmailCategory: 'CATEGORY_SOCIAL',
    description: 'Social networks, comments, friend updates, and activity alerts'
  },
  {
    id: 'forums',
    name: 'Forums',
    labelName: 'Inbox Detox/Forums',
    gmailCategory: 'CATEGORY_FORUMS',
    description: 'Discussion lists, dev communities, academic & course digests'
  },
  {
    id: 'updates',
    name: 'Updates',
    labelName: 'Inbox Detox/Updates',
    gmailCategory: 'CATEGORY_UPDATES',
    description: 'App notifications, service updates, and automated notices'
  },
  {
    id: 'newsletters',
    name: 'Newsletters',
    labelName: 'Inbox Detox/Newsletters',
    gmailCategory: null,
    description: 'Subscribed newsletters and editorial digests'
  },
  {
    id: 'important',
    name: 'Important',
    labelName: 'Inbox Detox/Important',
    gmailCategory: 'CATEGORY_PERSONAL',
    description: 'Banks, government (.gov), 2FA, security alerts, school & work'
  }
];

const ALL_GMAIL_CATEGORIES = [
  'CATEGORY_PERSONAL',
  'CATEGORY_SOCIAL',
  'CATEGORY_PROMOTIONS',
  'CATEGORY_UPDATES',
  'CATEGORY_FORUMS'
];

export const DEFAULT_VIP_PREFS = {
  protectRepliedStarred: true,
  protectFinance: true,
  protectSecurity: true,
  protectSchoolWorkJobs: true
};

const FINANCE_DOMAINS = [
  'maya.ph', 'gcash.com', 'fuselending.com', 'landbank.com', 'bpi.com.ph',
  'bdo.com.ph', 'unionbankph.com', 'paypal.com', 'stripe.com', 'wise.com',
  'grab.com', 'shopee.com', 'googleplay-noreply@google.com'
];

const SECURITY_DOMAINS = [
  'accounts.google.com', 'email.apple.com', 'id.apple.com', 'accountprotection.microsoft.com',
  'vercel.com', 'github.com', 'ankiweb.net'
];

const WORK_JOB_DOMAINS = [
  'linkedin.com', 'indeed.com', 'jobstreet.com', 'kalibrr.com', 'greenhouse.io', 'lever.co', 'workday.com'
];

const PROMO_SUBDOMAIN_EXCLUSIONS = [
  'deals.maya.ph', 'insideapple.apple.com', 'info.foodpanda.ph', 'newsletter.', 'marketing.', 'promo.', 'smailer'
];

const SOCIAL_DOMAINS = [
  'facebookmail.com', 'instagram.com', 'twitter.com', 'x.com', 'tiktok.com',
  'strava.com', 'letterboxd.com', 'redditmail.com', 'discord.com', 'pinterest.com', 'youtube.com'
];

const FORUM_DOMAINS = [
  'github.com', 'arduino.cc', 'cisco.com', 'academia-mail.com', 'substack.com',
  'medium.com', 'stackoverflow.email', 'quora.com', 'meetup.com', 'googlegroups.com'
];

const PURCHASE_SUBJECT_RE = /\b(order|receipt|invoice|e-receipt|booking|check[- ]?in|delivered|shipped|tracking|payment|refund|ticket|statement)\b/i;
const TRANSACTIONAL_GUARD_RE =
  /\b(receipt|invoice|e-receipt|order confirmation|booking|check[- ]?in|refund|statement|bank transfer|otp|one-time|verification code|password reset|security alert|interview|offer letter|ticket)\b/i;

export function isUnnecessaryPromo(sender) {
  if (!sender || sender.vipLocked || sender.starred || sender.replied) return false;
  if (sender.bucket === 'SUSPICIOUS') return false;
  if (sender.unsubscribed) return true;

  const subjects = (sender.sampleSubjects || []).join(' ');
  if (TRANSACTIONAL_GUARD_RE.test(subjects)) return false;

  const domain = (sender.domain || '').toLowerCase();
  const isPromoGroup = (sender.group || sender.suggestedGroup) === 'promotions';
  const isPromoCat = (sender.categories || []).includes('CATEGORY_PROMOTIONS');
  const isPromoSub = PROMO_SUBDOMAIN_EXCLUSIONS.some((p) => domain.includes(p));

  if (isPromoGroup || isPromoCat || isPromoSub) {
    return sender.unreadRatio >= 60 || sender.count >= 3;
  }
  if (sender.hasListUnsubscribe && sender.unreadRatio >= 80 && sender.count >= 2) {
    return true;
  }
  return false;
}
const FINANCE_SUBJECT_RE = /\b(receipt|invoice|statement|e-receipt|payment|bank transfer|due date|billing|order confirmation|refund)\b/i;
const SECURITY_SUBJECT_RE = /\b(security alert|verification code|one-time|2fa|otp|password reset|sign-in|passkey|account recovery|trusted device)\b/i;
const JOB_SCHOOL_SUBJECT_RE = /\b(interview|application received|offer letter|registrar|enrollment|tuition|transcript|thesis|recruiter)\b/i;
const PHISHING_LURE_RE = /\b(account.{0,15}suspend|verify immediately|unusual activity.{0,15}click|wire transfer|urgent action required|customs fee|claim your prize)\b/i;

export function isOAuthConfigured() {
  const manifest = chrome.runtime.getManifest();
  const clientId = manifest?.oauth2?.client_id || '';
  return Boolean(clientId && !clientId.startsWith('REPLACE_WITH_') && clientId.endsWith('.apps.googleusercontent.com'));
}

export async function getAuthToken(interactive = true) {
  if (!isOAuthConfigured()) {
    throw new Error('OAUTH_NOT_CONFIGURED');
  }
  return new Promise((resolve, reject) => {
    chrome.identity.getAuthToken({ interactive }, (token) => {
      if (chrome.runtime.lastError || !token) {
        reject(new Error(chrome.runtime.lastError?.message || 'Sign-in cancelled or failed.'));
        return;
      }
      resolve(token);
    });
  });
}

export async function signOut(token) {
  if (token) {
    try {
      await fetch(`https://accounts.google.com/o/oauth2/revoke?token=${encodeURIComponent(token)}`);
    } catch {
      // Best-effort revoke
    }
    await new Promise((resolve) => {
      chrome.identity.removeCachedAuthToken({ token }, () => resolve());
    });
  }
  if (chrome.identity.clearAllCachedAuthTokens) {
    await new Promise((resolve) => {
      chrome.identity.clearAllCachedAuthTokens(() => resolve());
    });
  }
}

const HEADER_CACHE_KEY = 'msgHeaderCacheV3';
const HEADER_CACHE_MAX = 6000;
const UNSUBBED_STORE_KEY = 'unsubscribedEmailsV1';
const REPLIED_CACHE_KEY = 'repliedCacheV1';
const REPLIED_TTL_MS = 6 * 60 * 60 * 1000; // 6 hours

async function loadRepliedCache(accountKey) {
  try {
    const res = await chrome.storage.local.get(REPLIED_CACHE_KEY);
    const entry = res?.[REPLIED_CACHE_KEY]?.[accountKey];
    if (entry && Date.now() - entry.savedAt < REPLIED_TTL_MS && Array.isArray(entry.emails)) {
      return new Set(entry.emails);
    }
  } catch {
    // ignore
  }
  return null;
}

async function saveRepliedCache(accountKey, emailSet) {
  try {
    const res = await chrome.storage.local.get(REPLIED_CACHE_KEY);
    const all = res?.[REPLIED_CACHE_KEY] || {};
    all[accountKey] = { savedAt: Date.now(), emails: Array.from(emailSet) };
    await chrome.storage.local.set({ [REPLIED_CACHE_KEY]: all });
  } catch {
    // ignore
  }
}

export async function loadUnsubscribedSet() {
  try {
    const res = await chrome.storage.local.get(UNSUBBED_STORE_KEY);
    return new Set(Array.isArray(res?.[UNSUBBED_STORE_KEY]) ? res[UNSUBBED_STORE_KEY] : []);
  } catch {
    return new Set();
  }
}

export async function markEmailUnsubscribed(email) {
  const set = await loadUnsubscribedSet();
  set.add(email.toLowerCase());
  try {
    await chrome.storage.local.set({ [UNSUBBED_STORE_KEY]: Array.from(set) });
  } catch {
    // Best-effort persistence
  }
}

function sleep(ms, signal) {
  return new Promise((resolve, reject) => {
    if (signal?.aborted) {
      reject(new DOMException('Aborted', 'AbortError'));
      return;
    }
    const timer = setTimeout(() => {
      signal?.removeEventListener('abort', onAbort);
      resolve();
    }, ms);
    const onAbort = () => {
      clearTimeout(timer);
      reject(new DOMException('Aborted', 'AbortError'));
    };
    signal?.addEventListener('abort', onAbort, { once: true });
  });
}

function isRateLimitError(status, bodyText = '') {
  if (status === 429) return true;
  if (status === 403) {
    return /quota exceeded|ratelimitexceeded|userratelimitexceeded|units per minute|too many concurrent/i.test(bodyText);
  }
  return false;
}

async function apiFetch(url, token, options = {}) {
  if (!url.startsWith(GMAIL_API_BASE) && url !== USERINFO_URL) {
    throw new Error('Blocked outbound request to non-Google API host.');
  }
  const { signal, onRateLimitWait, ...fetchOpts } = options;
  const maxRetries = 5;

  for (let attempt = 0; attempt <= maxRetries; attempt += 1) {
    if (signal?.aborted) throw new DOMException('Aborted', 'AbortError');

    const resp = await fetch(url, {
      ...fetchOpts,
      signal,
      headers: {
        Authorization: `Bearer ${token}`,
        'Content-Type': 'application/json',
        ...(fetchOpts.headers || {})
      }
    });

    if (resp.status === 401) {
      throw new Error('TOKEN_EXPIRED');
    }

    if (!resp.ok) {
      const text = await resp.text().catch(() => '');
      if (isRateLimitError(resp.status, text) && attempt < maxRetries) {
        const delayMs = Math.min(16000, 1200 * (2 ** attempt)) + Math.floor(Math.random() * 400);
        onRateLimitWait?.(Math.ceil(delayMs / 1000));
        await sleep(delayMs, signal);
        continue;
      }
      throw new Error(`Gmail API ${resp.status}: ${text.slice(0, 180)}`);
    }

    if (resp.status === 204) return null;
    return resp.json();
  }

  throw new Error('Gmail API rate limit persisted after retries. Please wait a minute and try again.');
}

async function loadHeaderCache() {
  try {
    const res = await chrome.storage.local.get(HEADER_CACHE_KEY);
    return res?.[HEADER_CACHE_KEY] || {};
  } catch {
    return {};
  }
}

async function saveHeaderCache(cache) {
  try {
    const keys = Object.keys(cache);
    if (keys.length > HEADER_CACHE_MAX) {
      const trimmed = {};
      for (const k of keys.slice(keys.length - HEADER_CACHE_MAX)) {
        trimmed[k] = cache[k];
      }
      await chrome.storage.local.set({ [HEADER_CACHE_KEY]: trimmed });
    } else {
      await chrome.storage.local.set({ [HEADER_CACHE_KEY]: cache });
    }
  } catch {
    // Best-effort local cache
  }
}

export async function getUserEmail(token) {
  const data = await apiFetch(USERINFO_URL, token);
  return data?.email || 'Connected Gmail';
}

function parseAddress(rawHeader = '') {
  const angle = rawHeader.match(/<([^>]+)>/);
  const email = (angle ? angle[1] : rawHeader.match(/[\w.+-]+@[\w.-]+\.[A-Za-z]{2,}/)?.[0] || '')
    .trim()
    .toLowerCase();
  let displayName = angle ? rawHeader.slice(0, angle.index).trim() : '';
  displayName = displayName.replace(/^["']|["']$/g, '').trim();
  const domain = email.includes('@') ? email.split('@')[1] : '';
  return { email, displayName: displayName || email.split('@')[0] || 'Unknown', domain };
}

function getRootDomain(domain = '') {
  const parts = domain.toLowerCase().split('.').filter(Boolean);
  if (parts.length <= 2) return domain.toLowerCase();
  const lastTwo = parts.slice(-2).join('.');
  if (['com.ph', 'edu.ph', 'gov.ph', 'co.uk', 'com.au', 'co.jp', 'ac.uk'].includes(lastTwo) && parts.length >= 3) {
    return parts.slice(-3).join('.');
  }
  return lastTwo;
}

function getHeader(headers = [], name) {
  const target = name.toLowerCase();
  const found = headers.find((h) => (h.name || '').toLowerCase() === target);
  return found?.value || '';
}

function evaluateAuth(headers = []) {
  const authResults = headers
    .filter((h) => (h.name || '').toLowerCase() === 'authentication-results')
    .map((h) => h.value || '')
    .join(' ; ')
    .toLowerCase();

  const spfPass = /\bspf=pass\b/.test(authResults);
  const dkimPass = /\bdkim=pass\b/.test(authResults);
  const dmarcPass = /\bdmarc=pass\b/.test(authResults);
  const anyFail = /\b(spf|dkim|dmarc)=(fail|softfail|permerror)\b/.test(authResults);

  let authStatus = 'unknown';
  if (spfPass && dkimPass && dmarcPass) authStatus = 'pass_all';
  else if (anyFail) authStatus = 'auth_fail';
  else if (spfPass || dkimPass || dmarcPass) authStatus = 'partial_pass';

  // RFC 8058 §3.2: valid DKIM signature h= list should cover both List-Unsubscribe and List-Unsubscribe-Post
  const listUnsub = getHeader(headers, 'List-Unsubscribe');
  const listUnsubPost = getHeader(headers, 'List-Unsubscribe-Post');
  const listId = getHeader(headers, 'List-Id');
  const precedence = getHeader(headers, 'Precedence');
  const dkimSigs = headers
    .filter((h) => (h.name || '').toLowerCase() === 'dkim-signature')
    .map((h) => (h.value || '').toLowerCase());

  const dkimCoversUnsub = dkimSigs.some((sig) => {
    const hMatch = sig.match(/\bh=([^;]+)/);
    if (!hMatch) return false;
    const signedHeaders = hMatch[1].split(':').map((s) => s.trim());
    return signedHeaders.includes('list-unsubscribe') && signedHeaders.includes('list-unsubscribe-post');
  });

  const httpsMatch = listUnsub.match(/<(https:\/\/[^>]+)>/i);
  const mailtoMatch = listUnsub.match(/<(mailto:[^>]+)>/i);
  const listUnsubscribeUrl = httpsMatch ? httpsMatch[1].trim() : '';
  const listUnsubscribeMailto = mailtoMatch ? mailtoMatch[1].trim() : '';
  const hasHttpsUnsub = Boolean(listUnsubscribeUrl);
  const hasOneClickPost = /list-unsubscribe=one-click/i.test(listUnsubPost);
  const rfc8058Verified = Boolean(dmarcPass && dkimPass && hasHttpsUnsub && hasOneClickPost && dkimCoversUnsub);

  return {
    authStatus,
    hasListUnsubscribe: Boolean(listUnsub),
    hasListId: Boolean(listId),
    isBulkPrecedence: /\b(bulk|list)\b/i.test(precedence),
    listUnsubscribeUrl,
    listUnsubscribeMailto,
    rfc8058Verified
  };
}

function classifyGroup(sender) {
  const domain = (sender.domain || '').toLowerCase();
  const root = getRootDomain(domain);
  const subjects = (sender.sampleSubjects || []).join(' ');
  const cats = sender.categories || [];

  if (sender.vipLocked) {
    if (PURCHASE_SUBJECT_RE.test(subjects)) return 'purchases';
    return 'important';
  }
  if (PURCHASE_SUBJECT_RE.test(subjects) && !cats.includes('CATEGORY_PROMOTIONS')) {
    return 'purchases';
  }
  if (cats.includes('CATEGORY_SOCIAL') || SOCIAL_DOMAINS.some((d) => domain === d || root === d || domain.endsWith(`.${d}`))) {
    return 'socials';
  }
  if (cats.includes('CATEGORY_FORUMS') || FORUM_DOMAINS.some((d) => domain === d || root === d || domain.endsWith(`.${d}`))) {
    return 'forums';
  }
  if (cats.includes('CATEGORY_PROMOTIONS') || PROMO_SUBDOMAIN_EXCLUSIONS.some((p) => domain.includes(p))) {
    return 'promotions';
  }
  if (sender.hasListUnsubscribe && /newsletter|digest|weekly|daily|brief/i.test(`${domain} ${subjects}`)) {
    return 'newsletters';
  }
  if (cats.includes('CATEGORY_UPDATES')) {
    return 'updates';
  }
  return sender.hasListUnsubscribe ? 'newsletters' : 'updates';
}

function detectVip(sender, vipPrefs) {
  const domain = sender.domain.toLowerCase();
  const root = getRootDomain(domain);
  const isPromoSubdomain = PROMO_SUBDOMAIN_EXCLUSIONS.some((p) => domain.includes(p));
  const subjectsJoined = sender.sampleSubjects.join(' ');

  if (vipPrefs.protectRepliedStarred) {
    if (sender.replied && sender.starred) return { locked: true, reason: 'Replied + Starred' };
    if (sender.replied) return { locked: true, reason: 'People You Replied To' };
    if (sender.starred) return { locked: true, reason: 'Starred Thread' };
  }

  if (vipPrefs.protectSecurity && !isPromoSubdomain) {
    if (domain.endsWith('.gov') || domain.includes('.gov.')) {
      return { locked: true, reason: 'Government (.gov)' };
    }
    if (SECURITY_DOMAINS.some((d) => domain === d || domain.endsWith(`.${d}`))) {
      return { locked: true, reason: 'Security & 2FA' };
    }
    if (SECURITY_SUBJECT_RE.test(subjectsJoined)) {
      return { locked: true, reason: 'Security / 2FA Alert' };
    }
  }

  if (vipPrefs.protectFinance && !isPromoSubdomain) {
    if (FINANCE_DOMAINS.some((d) => sender.email === d || domain === d || root === d)) {
      return { locked: true, reason: 'Banking & Receipts' };
    }
    if (FINANCE_SUBJECT_RE.test(subjectsJoined) && !sender.hasListUnsubscribe) {
      return { locked: true, reason: 'Receipt / Billing' };
    }
  }

  if (vipPrefs.protectSchoolWorkJobs && !isPromoSubdomain) {
    if (domain.endsWith('.edu') || domain.includes('.edu.')) {
      return { locked: true, reason: 'School (.edu)' };
    }
    if (WORK_JOB_DOMAINS.some((d) => domain === d || root === d) || JOB_SCHOOL_SUBJECT_RE.test(subjectsJoined)) {
      return { locked: true, reason: 'Work / Jobs' };
    }
  }

  return { locked: false, reason: '' };
}

async function listMessageRefs(token, query, maxMessages, { signal, onPage, onRateLimitWait } = {}) {
  const refs = [];
  let pageToken = '';
  let hasMore = false;
  while (refs.length < maxMessages) {
    if (signal?.aborted) break;
    const batchMax = Math.min(500, maxMessages - refs.length);
    const params = new URLSearchParams({
      q: query,
      maxResults: String(batchMax),
      fields: 'messages(id,threadId),nextPageToken'
    });
    if (pageToken) params.set('pageToken', pageToken);
    const data = await apiFetch(`${GMAIL_API_BASE}/messages?${params.toString()}`, token, { signal, onRateLimitWait });
    if (Array.isArray(data?.messages)) {
      for (const m of data.messages) refs.push({ id: m.id, threadId: m.threadId || m.id });
    }
    onPage?.(refs.length);
    if (!data?.nextPageToken || !data?.messages?.length) {
      hasMore = false;
      break;
    }
    hasMore = true;
    pageToken = data.nextPageToken;
    await sleep(90, signal);
  }
  return { refs, ids: refs.map((r) => r.id), hasMore };
}

async function listMessageIds(token, query, maxMessages, opts = {}) {
  const { ids, hasMore } = await listMessageRefs(token, query, maxMessages, opts);
  return { ids, hasMore };
}

function summarizeMessageMetadata(msg) {
  const headers = msg.payload?.headers || [];
  const fromParsed = parseAddress(getHeader(headers, 'From'));
  const replyToParsed = parseAddress(getHeader(headers, 'Reply-To'));
  const subject = (getHeader(headers, 'Subject') || '(No Subject)').trim();
  const internalMs = Number(msg.internalDate || 0);
  const isoDate = internalMs ? new Date(internalMs).toISOString().slice(0, 10) : '';
  const auth = evaluateAuth(headers);
  const categories = (msg.labelIds || []).filter((l) => l.startsWith('CATEGORY_'));
  return {
    id: msg.id,
    fromEmail: fromParsed.email,
    displayName: fromParsed.displayName,
    domain: fromParsed.domain,
    replyToDomain: replyToParsed.domain,
    subject,
    isoDate,
    categories,
    authStatus: auth.authStatus,
    hasListUnsubscribe: auth.hasListUnsubscribe,
    hasListId: auth.hasListId,
    isBulkPrecedence: auth.isBulkPrecedence,
    listUnsubscribeUrl: auth.listUnsubscribeUrl,
    listUnsubscribeMailto: auth.listUnsubscribeMailto,
    rfc8058Verified: auth.rfc8058Verified
  };
}

async function fetchMetadataBatch(
  token,
  ids,
  { cache = {}, accountKey = '', signal, onProgress, onBatchReady, onRateLimitWait } = {}
) {
  const metadataHeaders = [
    'From', 'Reply-To', 'Return-Path', 'Subject', 'Date',
    'List-Id', 'List-Unsubscribe', 'List-Unsubscribe-Post', 'Precedence',
    'Authentication-Results', 'DKIM-Signature'
  ];
  const headerParams = metadataHeaders.map((h) => `metadataHeaders=${encodeURIComponent(h)}`).join('&');
  const fieldsParam = encodeURIComponent('id,threadId,internalDate,labelIds,payload/headers');
  const results = [];
  const toFetch = [];

  for (const id of ids) {
    const cached = cache[`${accountKey}:${id}`];
    if (cached) {
      results.push(cached);
    } else {
      toFetch.push(id);
    }
  }

  if (results.length) {
    onProgress?.(results.length, ids.length, 0, toFetch.length);
    onBatchReady?.(results);
  }

  // Smooth token-bucket style pacing: 8 metadata gets (40 units) every ~280ms ≈ 140 units/sec max
  // (comfortably under Gmail's 250 units/sec burst limit & 15,000 units/min moving window).
  const CHUNK = 8;
  let fetched = 0;
  let batchesSinceStream = 0;

  for (let i = 0; i < toFetch.length; i += CHUNK) {
    if (signal?.aborted) break;
    const t0 = Date.now();
    const slice = toFetch.slice(i, i + CHUNK);
    const settled = await Promise.allSettled(
      slice.map((id) =>
        apiFetch(`${GMAIL_API_BASE}/messages/${id}?format=metadata&${headerParams}&fields=${fieldsParam}`, token, {
          signal,
          onRateLimitWait
        })
      )
    );
    for (const item of settled) {
      if (item.status === 'fulfilled' && item.value) {
        const summary = summarizeMessageMetadata(item.value);
        results.push(summary);
        if (accountKey) cache[`${accountKey}:${summary.id}`] = summary;
      } else if (item.status === 'rejected' && item.reason?.message === 'TOKEN_EXPIRED') {
        throw item.reason;
      }
    }
    fetched = Math.min(i + CHUNK, toFetch.length);
    batchesSinceStream += 1;
    onProgress?.(results.length, ids.length, fetched, toFetch.length);
    if (batchesSinceStream >= 4) {
      batchesSinceStream = 0;
      onBatchReady?.(results);
    }
    if (i + CHUNK < toFetch.length) {
      const elapsed = Date.now() - t0;
      const waitMs = Math.max(80, 290 - elapsed);
      await sleep(waitMs, signal).catch(() => {});
    }
  }
  return results;
}

function aggregateSendersFromMessages(messages, { threadToAllIds, unreadSet, starredSet, repliedEmails, unsubbedSet, vipPrefs }) {
  const senderMap = new Map();
  for (const msg of messages) {
    if (!msg.fromEmail) continue;
    const allIds = threadToAllIds?.get(msg.id) || [msg.id];
    const unreadInThread = allIds.filter((id) => unreadSet.has(id));
    const isStarred = allIds.some((id) => starredSet.has(id));

    if (!senderMap.has(msg.fromEmail)) {
      senderMap.set(msg.fromEmail, {
        email: msg.fromEmail,
        displayName: msg.displayName,
        domain: msg.domain,
        count: 0,
        unreadCount: 0,
        lastDate: msg.isoDate,
        replied: repliedEmails.has(msg.fromEmail),
        starred: false,
        authStatus: msg.authStatus,
        hasListUnsubscribe: false,
        hasListId: false,
        isBulkPrecedence: false,
        listUnsubscribeUrl: '',
        listUnsubscribeMailto: '',
        rfc8058Verified: false,
        unsubscribed: unsubbedSet.has(msg.fromEmail),
        categories: new Set(),
        phishingFlags: new Set(),
        sampleSubjects: [],
        unreadSamples: [],
        messageIds: [],
        unreadMessageIds: []
      });
    }

    const entry = senderMap.get(msg.fromEmail);
    entry.count += allIds.length;
    if (unreadInThread.length) {
      entry.unreadCount += unreadInThread.length;
      entry.unreadMessageIds.push(...unreadInThread);
      if (entry.unreadSamples.length < 6) {
        entry.unreadSamples.push({ id: unreadInThread[0], subject: msg.subject, date: msg.isoDate });
      }
    }
    if (isStarred) entry.starred = true;
    if (msg.isoDate > entry.lastDate) entry.lastDate = msg.isoDate;
    if (msg.hasListUnsubscribe) entry.hasListUnsubscribe = true;
    if (msg.hasListId) entry.hasListId = true;
    if (msg.isBulkPrecedence) entry.isBulkPrecedence = true;
    if (msg.listUnsubscribeUrl && !entry.listUnsubscribeUrl) entry.listUnsubscribeUrl = msg.listUnsubscribeUrl;
    if (msg.listUnsubscribeMailto && !entry.listUnsubscribeMailto) entry.listUnsubscribeMailto = msg.listUnsubscribeMailto;
    if (msg.rfc8058Verified) entry.rfc8058Verified = true;
    for (const c of msg.categories || []) entry.categories.add(c);
    if (msg.authStatus === 'auth_fail') {
      entry.authStatus = 'auth_fail';
      entry.phishingFlags.add('SPF/DKIM/DMARC failed');
    } else if (entry.authStatus === 'unknown' && msg.authStatus !== 'unknown') {
      entry.authStatus = msg.authStatus;
    }

    if (
      msg.replyToDomain &&
      msg.domain &&
      getRootDomain(msg.replyToDomain) !== getRootDomain(msg.domain) &&
      !entry.hasListUnsubscribe
    ) {
      entry.phishingFlags.add('Reply-To domain mismatch');
    }
    if (PHISHING_LURE_RE.test(msg.subject)) {
      entry.phishingFlags.add('Urgent credential/payment lure');
    }
    if (entry.sampleSubjects.length < 3 && !entry.sampleSubjects.includes(msg.subject)) {
      entry.sampleSubjects.push(msg.subject);
    }
    entry.messageIds.push(...allIds);
  }

  const senders = [];
  for (const raw of senderMap.values()) {
    const unreadRatio = Math.round((raw.unreadCount / Math.max(raw.count, 1)) * 100);
    const phishingFlags = Array.from(raw.phishingFlags);
    const categories = Array.from(raw.categories);
    const vip = detectVip(raw, vipPrefs);

    let bucket = 'OTHER_RECURRING';
    let suggestedAction = 'REVIEW_LATER';

    if (vip.locked) {
      bucket = 'VIP_PROTECTED';
      suggestedAction = 'KEEP';
    } else if (raw.authStatus === 'auth_fail' || phishingFlags.length >= 2) {
      bucket = 'SUSPICIOUS';
      suggestedAction = 'REPORT_SPAM';
    } else if (raw.hasListUnsubscribe) {
      bucket = 'LEGIT_NEWSLETTER';
      if (unreadRatio >= 75 && raw.count >= 2) suggestedAction = 'UNSUBSCRIBE_TRASH';
      else if (unreadRatio >= 40) suggestedAction = 'ARCHIVE_FILTER';
      else suggestedAction = 'KEEP';
    } else if (unreadRatio === 0) {
      suggestedAction = 'KEEP';
    }

    const senderObj = {
      ...raw,
      categories,
      unreadRatio,
      phishingFlags,
      vipLocked: vip.locked,
      vipReason: vip.reason,
      bucket,
      suggestedAction,
      decision: vip.locked ? 'KEEP' : 'REVIEW_LATER'
    };
    const suggestedGroup = classifyGroup(senderObj);
    senderObj.suggestedGroup = suggestedGroup;
    senderObj.group = suggestedGroup;
    senders.push(senderObj);
  }

  senders.sort((a, b) => {
    if (a.vipLocked !== b.vipLocked) return a.vipLocked ? 1 : -1;
    if ((a.bucket === 'SUSPICIOUS') !== (b.bucket === 'SUSPICIOUS')) {
      return a.bucket === 'SUSPICIOUS' ? -1 : 1;
    }
    const scoreA = a.unreadCount * 3 + a.count;
    const scoreB = b.unreadCount * 3 + b.count;
    return scoreB - scoreA;
  });

  return senders;
}

export async function scanInbox(
  token,
  { days = 90, maxMessages, email = '', vipPrefs = DEFAULT_VIP_PREFS, signal, onProgress, onPartialSenders } = {}
) {
  const isFullScan = Number(days) === 0;
  const effectiveMax = maxMessages || (isFullScan ? 8000 : 3000);
  const accountKey = (email || 'me').toLowerCase();
  const headerCache = await loadHeaderCache();
  const unsubbedSet = await loadUnsubscribedSet();
  let paused = false;

  const onRateLimitWait = (secs) => {
    onProgress?.(`Gmail rate limit — pacing ${secs}s…`, undefined);
  };

  let repliedEmails = await loadRepliedCache(accountKey);
  if (!repliedEmails) {
    repliedEmails = new Set();
    onProgress?.('Checking who you reply to…', 5);
    const { ids: sentIds } = await listMessageIds(token, 'in:sent newer_than:365d', 30, { signal, onRateLimitWait });
    if (sentIds.length && !signal?.aborted) {
      const CHUNK = 6;
      const toField = encodeURIComponent('payload/headers');
      for (let i = 0; i < sentIds.length; i += CHUNK) {
        if (signal?.aborted) break;
        const slice = sentIds.slice(i, i + CHUNK);
        const settled = await Promise.allSettled(
          slice.map((id) =>
            apiFetch(`${GMAIL_API_BASE}/messages/${id}?format=metadata&metadataHeaders=To&fields=${toField}`, token, {
              signal,
              onRateLimitWait
            })
          )
        );
        for (const item of settled) {
          if (item.status === 'fulfilled' && item.value) {
            const toHeader = getHeader(item.value.payload?.headers, 'To');
            const matches = toHeader.match(/[\w.+-]+@[\w.-]+\.[A-Za-z]{2,}/g) || [];
            for (const addr of matches) repliedEmails.add(addr.toLowerCase());
          }
        }
        if (i + CHUNK < sentIds.length) await sleep(220, signal).catch(() => {});
      }
      if (!signal?.aborted) await saveRepliedCache(accountKey, repliedEmails);
    }
  }

  const windowQuery = isFullScan
    ? '-in:sent -in:drafts -in:trash -in:spam'
    : `newer_than:${days}d -in:sent -in:drafts -in:trash -in:spam`;

  onProgress?.(isFullScan ? 'Listing all emails in your mailbox…' : `Listing emails from the last ${days} days…`, 12);
  const { refs: msgRefs, hasMore: scanHitCap } = await listMessageRefs(token, windowQuery, effectiveMax, {
    signal,
    onRateLimitWait,
    onPage: (count) => onProgress?.(`Found ${count} emails so far…`, 18)
  });

  // Deduplicate by threadId: only fetch 1 representative header per thread (2x-4x fewer API calls!)
  // while preserving every single messageId in the thread for accurate counts & cleanup.
  const threadBuckets = new Map();
  for (const ref of msgRefs) {
    if (!threadBuckets.has(ref.threadId)) {
      threadBuckets.set(ref.threadId, { repId: ref.id, allIds: [ref.id] });
    } else {
      threadBuckets.get(ref.threadId).allIds.push(ref.id);
    }
  }
  const repIds = [];
  const threadToAllIds = new Map();
  for (const bucket of threadBuckets.values()) {
    repIds.push(bucket.repId);
    threadToAllIds.set(bucket.repId, bucket.allIds);
  }

  onProgress?.('Checking unread & starred status…', 24);
  const unreadQuery = isFullScan
    ? 'is:unread -in:sent -in:drafts -in:trash -in:spam'
    : `is:unread newer_than:${days}d -in:sent -in:drafts -in:trash -in:spam`;
  const starredQuery = isFullScan
    ? 'is:starred -in:trash -in:spam'
    : `is:starred newer_than:${days}d -in:trash -in:spam`;

  const { ids: unreadIds } = await listMessageIds(token, unreadQuery, effectiveMax, { signal, onRateLimitWait });
  const { ids: starredIds } = await listMessageIds(token, starredQuery, 1500, { signal, onRateLimitWait });
  const unreadSet = new Set(unreadIds);
  const starredSet = new Set(starredIds);

  const savedCalls = msgRefs.length - repIds.length;
  onProgress?.(
    `Inspecting ${repIds.length} threads (${msgRefs.length} emails${savedCalls > 0 ? `, skipped ${savedCalls} dupes` : ''})…`,
    30
  );

  let messages = [];
  try {
    messages = await fetchMetadataBatch(token, repIds, {
      cache: headerCache,
      accountKey,
      signal,
      onRateLimitWait,
      onProgress: (done, total, _fetched, toFetch) => {
        const pct = 30 + Math.round((done / Math.max(total, 1)) * 58);
        const cacheNote = toFetch < total ? ` · ${total - toFetch} cached` : '';
        onProgress?.(`Inspecting threads (${done}/${total}${cacheNote})…`, pct);
      },
      onBatchReady: (partialMsgs) => {
        if (!onPartialSenders) return;
        const partial = aggregateSendersFromMessages(partialMsgs, {
          threadToAllIds,
          unreadSet,
          starredSet,
          repliedEmails,
          unsubbedSet,
          vipPrefs
        });
        onPartialSenders(partial);
      }
    });
  } catch (err) {
    if (err?.name !== 'AbortError') throw err;
  }

  if (signal?.aborted) paused = true;
  await saveHeaderCache(headerCache);

  const senders = aggregateSendersFromMessages(messages, {
    threadToAllIds,
    unreadSet,
    starredSet,
    repliedEmails,
    unsubbedSet,
    vipPrefs
  });

  // Exact Dusty 90d+ counts via single maxResults=500 list calls (5 units each)
  onProgress?.('Counting 90d+ dusty backlog…', 92);
  const staleBacklog = await fetchStaleBacklogLive(token, { onRateLimitWait });

  onProgress?.('Done!', 100);
  return {
    schemaVersion: 3,
    email: accountKey,
    days: Number(days),
    scannedCount: msgRefs.length,
    totalMatched: msgRefs.length,
    scanHitCap,
    partial: paused,
    senders,
    staleBacklog,
    scannedAt: new Date().toISOString()
  };
}

export async function fetchStaleBacklogLive(token, { onRateLimitWait } = {}) {
  const staleQueries = [
    { id: 'promotions', label: 'Promotions (90d+ unread)', query: 'category:promotions older_than:90d is:unread -is:starred -in:trash -in:spam' },
    { id: 'updates', label: 'Updates (90d+ unread)', query: 'category:updates older_than:90d is:unread -is:starred -in:trash -in:spam' },
    { id: 'social', label: 'Social (90d+ unread)', query: 'category:social older_than:90d is:unread -is:starred -in:trash -in:spam' }
  ];
  const staleBacklog = [];
  for (const q of staleQueries) {
    try {
      const res = await apiFetch(
        `${GMAIL_API_BASE}/messages?q=${encodeURIComponent(q.query)}&maxResults=500`,
        token,
        { onRateLimitWait }
      );
      const exactCount = Array.isArray(res?.messages) ? res.messages.length : 0;
      const hasMore = Boolean(res?.nextPageToken);
      staleBacklog.push({ ...q, count: exactCount, hasMore });
    } catch (err) {
      if (err?.message === 'TOKEN_EXPIRED') throw err;
      staleBacklog.push({ ...q, count: null, hasMore: false });
    }
    await sleep(100).catch(() => {});
  }
  return staleBacklog;
}

export async function fetchLiveStateDiff(token, { days = 90 } = {}) {
  const isFullScan = Number(days) === 0;
  const unreadQuery = isFullScan
    ? 'is:unread -in:sent -in:drafts -in:trash -in:spam'
    : `is:unread newer_than:${days}d -in:sent -in:drafts -in:trash -in:spam`;
  const trashSpamQuery = 'in:trash OR in:spam';

  const [staleBacklog, unreadRes, trashRes] = await Promise.all([
    fetchStaleBacklogLive(token),
    listMessageIds(token, unreadQuery, 2000),
    listMessageIds(token, trashSpamQuery, 1500)
  ]);

  return {
    staleBacklog,
    unreadIdSet: new Set(unreadRes.ids),
    removedIdSet: new Set(trashRes.ids)
  };
}
async function ensureLabel(token, labelName) {
  const list = await apiFetch(`${GMAIL_API_BASE}/labels`, token);
  const existing = (list?.labels || []).find((l) => l.name === labelName);
  if (existing) return existing.id;

  const created = await apiFetch(`${GMAIL_API_BASE}/labels`, token, {
    method: 'POST',
    body: JSON.stringify({
      name: labelName,
      labelListVisibility: 'labelShow',
      messageListVisibility: 'show'
    })
  });
  return created.id;
}

export async function previewCleanupLive(token, selectedSenders, { signal, onProgress } = {}) {
  const items = [];
  const total = selectedSenders.length;
  for (let i = 0; i < total; i += 1) {
    if (signal?.aborted) throw new DOMException('Aborted', 'AbortError');
    const s = selectedSenders[i];
    const pct = Math.round(((i + 1) / Math.max(total, 1)) * 100);
    onProgress?.(`Counting ${s.displayName} (${i + 1}/${total})…`, pct);
    const query = `from:${s.email} -is:starred -in:trash -in:spam`;
    const { ids } = await listMessageIds(token, query, 500, { signal });
    items.push({
      ...s,
      liveMessageIds: ids,
      liveCount: ids.length
    });
    if (i + 1 < total) await sleep(90, signal).catch(() => {});
  }
  return items;
}

export async function markSendersReadLive(token, senders, { signal, onProgress } = {}) {
  const markedIds = [];
  const total = senders.length;
  for (let i = 0; i < total; i += 1) {
    if (signal?.aborted) break;
    const s = senders[i];
    onProgress?.(`Marking ${s.displayName} as read (${i + 1}/${total})…`, Math.round(((i + 1) / Math.max(total, 1)) * 100));
    const query = `from:${s.email} is:unread -in:trash -in:spam`;
    const { ids } = await listMessageIds(token, query, 500, { signal });
    const CHUNK = 500;
    for (let j = 0; j < ids.length; j += CHUNK) {
      if (signal?.aborted) break;
      const slice = ids.slice(j, j + CHUNK);
      await apiFetch(`${GMAIL_API_BASE}/messages/batchModify`, token, {
        method: 'POST',
        signal,
        body: JSON.stringify({ ids: slice, removeLabelIds: ['UNREAD'] })
      });
      markedIds.push(...slice);
    }
    if (i + 1 < total) await sleep(100, signal).catch(() => {});
  }
  return {
    runId: `read-${Date.now()}`,
    timestamp: new Date().toISOString(),
    cancelled: Boolean(signal?.aborted),
    markedReadIds: markedIds,
    trashedIds: [],
    archivedIds: [],
    spamLabeledIds: [],
    createdFilterIds: []
  };
}

export async function applyGroupActionLive(
  token,
  senders,
  groupId,
  { markRead = false, archive = false, createFilters = true, signal, onProgress } = {}
) {
  const group = UNIFIED_GROUPS.find((g) => g.id === groupId);
  if (!group) throw new Error(`Unknown group: ${groupId}`);

  const unifiedLabelId = await ensureLabel(token, group.labelName);
  const addLabels = [unifiedLabelId];
  const removeLabels = [];

  if (group.gmailCategory) {
    addLabels.push(group.gmailCategory);
    for (const cat of ALL_GMAIL_CATEGORIES) {
      if (cat !== group.gmailCategory) removeLabels.push(cat);
    }
  }
  if (markRead) removeLabels.push('UNREAD');
  if (archive) removeLabels.push('INBOX');

  const record = {
    runId: `group-${Date.now()}`,
    timestamp: new Date().toISOString(),
    groupId,
    unifiedLabelId,
    cancelled: false,
    groupedIds: [],
    markedReadIds: [],
    archivedIds: [],
    trashedIds: [],
    spamLabeledIds: [],
    createdFilterIds: []
  };

  for (let i = 0; i < senders.length; i += 1) {
    if (signal?.aborted) {
      record.cancelled = true;
      break;
    }
    const s = senders[i];
    onProgress?.(
      `Organizing ${s.displayName} into ${group.name} (${i + 1}/${senders.length})…`,
      Math.round(((i + 1) / Math.max(senders.length, 1)) * 100)
    );
    const { ids } = await listMessageIds(token, `from:${s.email} -in:trash -in:spam`, 500, { signal });
    const CHUNK = 500;
    for (let j = 0; j < ids.length; j += CHUNK) {
      if (signal?.aborted) {
        record.cancelled = true;
        break;
      }
      const slice = ids.slice(j, j + CHUNK);
      await apiFetch(`${GMAIL_API_BASE}/messages/batchModify`, token, {
        method: 'POST',
        signal,
        body: JSON.stringify({
          ids: slice,
          addLabelIds: addLabels,
          removeLabelIds: removeLabels
        })
      });
      record.groupedIds.push(...slice);
      if (markRead) record.markedReadIds.push(...slice);
      if (archive) record.archivedIds.push(...slice);
    }

    if (createFilters && !signal?.aborted) {
      try {
        const filterAction = { addLabelIds: [unifiedLabelId] };
        if (archive) filterAction.removeLabelIds = ['INBOX'];
        const flt = await apiFetch(`${GMAIL_API_BASE}/settings/filters`, token, {
          method: 'POST',
          signal,
          body: JSON.stringify({
            criteria: { from: s.email },
            action: filterAction
          })
        });
        if (flt?.id) record.createdFilterIds.push(flt.id);
      } catch (err) {
        if (err?.name === 'AbortError') {
          record.cancelled = true;
          break;
        }
        console.warn('[Inbox Detox] Group filter skipped for', s.email, err);
      }
    }
    if (i + 1 < senders.length && !signal?.aborted) {
      await sleep(100, signal).catch(() => {});
    }
  }

  if (signal?.aborted) record.cancelled = true;
  return record;
}

export async function scanConnectedAppsLive(token) {
  const query =
    'from:(noreply-accounts@google.com OR no-reply@accounts.google.com) ("shared some Google Account data" OR "granted access" OR "connected to your Google Account" OR "third-party") -in:trash';
  const { ids } = await listMessageIds(token, query, 50);
  if (!ids.length) return [];

  const appsMap = new Map();
  const CHUNK = 6;
  for (let i = 0; i < ids.length; i += CHUNK) {
    const slice = ids.slice(i, i + CHUNK);
    const settled = await Promise.allSettled(
      slice.map((id) =>
        apiFetch(
          `${GMAIL_API_BASE}/messages/${id}?format=metadata&metadataHeaders=Subject&metadataHeaders=Date`,
          token
        )
      )
    );
    for (const item of settled) {
      if (item.status !== 'fulfilled' || !item.value) continue;
      const msg = item.value;
      const subject = getHeader(msg.payload?.headers, 'Subject') || '';
      const snippet = msg.snippet || '';
      const isoDate = msg.internalDate ? new Date(Number(msg.internalDate)).toISOString().slice(0, 10) : '';

      let appName = '';
      const m1 = subject.match(/data with\s+(.+)$/i);
      const m2 = subject.match(/access to your Google Account.*?:\s*(.+)$/i);
      const m3 = snippet.match(/([\w.-]+(?:\s+[\w.-]+)?)\s+was granted access/i);
      if (m1) appName = m1[1].trim();
      else if (m2) appName = m2[1].trim();
      else if (m3) appName = m3[1].trim();
      else appName = subject.slice(0, 48) || 'Connected App';

      const key = appName.toLowerCase();
      if (!appsMap.has(key)) {
        appsMap.set(key, {
          appName,
          lastDate: isoDate,
          subject,
          messageId: msg.id,
          count: 1
        });
      } else {
        const existing = appsMap.get(key);
        existing.count += 1;
        if (isoDate > existing.lastDate) {
          existing.lastDate = isoDate;
          existing.messageId = msg.id;
        }
      }
    }
    if (i + CHUNK < ids.length) await sleep(180).catch(() => {});
  }

  return Array.from(appsMap.values()).sort((a, b) => (b.lastDate || '').localeCompare(a.lastDate || ''));
}

export async function scanSubscriptionsLive(token, { email = '', onProgress } = {}) {
  const accountKey = (email || 'me').toLowerCase();
  const headerCache = await loadHeaderCache();
  const unsubbedSet = await loadUnsubscribedSet();

  const onRateLimitWait = (secs) => {
    onProgress?.(`Gmail rate limit — pacing ${secs}s…`, undefined);
  };

  // Match Gmail's native #sub hub: scan last 365 days of subscription/unsubscribe emails
  // (including archived mail — excluding only sent/drafts/spam) so we catch senders that use
  // List-Unsubscribe, List-Id, Precedence: bulk, OR body unsubscribe links.
  onProgress?.('Scanning all subscriptions (last 12 months)…', 10);
  const subQuery = 'newer_than:365d ("unsubscribe" OR "manage preferences" OR "email preferences") -in:sent -in:drafts -in:spam';
  const { ids } = await listMessageIds(token, subQuery, 1500, {
    onRateLimitWait,
    onPage: (n) => onProgress?.(`Found ${n} subscription emails…`, 18)
  });

  onProgress?.(`Inspecting ${ids.length} subscription headers…`, 25);
  const messages = await fetchMetadataBatch(token, ids, {
    cache: headerCache,
    accountKey,
    onRateLimitWait,
    onProgress: (done, total, _fetched, toFetch) => {
      const pct = 25 + Math.round((done / Math.max(total, 1)) * 70);
      const cacheNote = toFetch < total ? ` (${total - toFetch} cached)` : '';
      onProgress?.(`Inspecting subscriptions (${done}/${total})${cacheNote}…`, pct);
    }
  });
  await saveHeaderCache(headerCache);

  const map = new Map();
  for (const msg of messages) {
    if (!msg.fromEmail) continue;
    if (!map.has(msg.fromEmail)) {
      map.set(msg.fromEmail, {
        email: msg.fromEmail,
        displayName: msg.displayName,
        domain: msg.domain,
        count: 0,
        lastDate: msg.isoDate,
        authStatus: msg.authStatus,
        hasListUnsubscribe: false,
        hasListId: false,
        isBulkPrecedence: false,
        listUnsubscribeUrl: '',
        listUnsubscribeMailto: '',
        rfc8058Verified: false,
        unsubscribed: unsubbedSet.has(msg.fromEmail),
        bucket: 'LEGIT_NEWSLETTER',
        sampleSubjects: [],
        messageIds: []
      });
    }
    const entry = map.get(msg.fromEmail);
    entry.count += 1;
    if (msg.isoDate > entry.lastDate) entry.lastDate = msg.isoDate;
    if (msg.hasListUnsubscribe) entry.hasListUnsubscribe = true;
    if (msg.hasListId) entry.hasListId = true;
    if (msg.isBulkPrecedence) entry.isBulkPrecedence = true;
    if (msg.listUnsubscribeUrl && !entry.listUnsubscribeUrl) entry.listUnsubscribeUrl = msg.listUnsubscribeUrl;
    if (msg.listUnsubscribeMailto && !entry.listUnsubscribeMailto) entry.listUnsubscribeMailto = msg.listUnsubscribeMailto;
    if (msg.rfc8058Verified) entry.rfc8058Verified = true;
    if (msg.authStatus === 'auth_fail') {
      entry.authStatus = 'auth_fail';
      entry.bucket = 'SUSPICIOUS';
    }
    if (entry.sampleSubjects.length < 2 && !entry.sampleSubjects.includes(msg.subject)) {
      entry.sampleSubjects.push(msg.subject);
    }
    entry.messageIds.push(msg.id);
  }

  // Filter out auth_fail suspicious senders, sort like Gmail's #sub:
  // highest frequency first, alphabetical tie-breaker.
  const subs = Array.from(map.values())
    .filter((s) => s.bucket !== 'SUSPICIOUS')
    .sort((a, b) => {
      if (b.count !== a.count) return b.count - a.count;
      return (a.displayName || a.email).localeCompare(b.displayName || b.email);
    });

  onProgress?.('Done!', 100);
  return subs;
}

export async function unsubscribeSenderDirect(sender) {
  if (sender.bucket === 'SUSPICIOUS' || sender.authStatus === 'auth_fail') {
    throw new Error('Blocked: never unsubscribe from suspicious or unauthenticated senders. Use Report Spam instead.');
  }
  if (sender.rfc8058Verified && sender.listUnsubscribeUrl) {
    const resp = await new Promise((resolve) => {
      chrome.runtime.sendMessage({ type: 'RFC8058_UNSUBSCRIBE', url: sender.listUnsubscribeUrl }, resolve);
    });
    if (!resp?.ok) throw new Error(resp?.error || 'One-click unsubscribe failed.');
    return { method: 'rfc8058_post' };
  }
  if (sender.listUnsubscribeUrl && sender.authStatus === 'pass_all') {
    await new Promise((resolve) => {
      chrome.runtime.sendMessage({ type: 'OPEN_VERIFIED_UNSUB_URL', url: sender.listUnsubscribeUrl }, resolve);
    });
    return { method: 'opened_https' };
  }
  return { method: 'gmail_hub' };
}

export async function applyCleanupLive(token, previewItems, { createFilters = true, onProgress, onItemDone } = {}) {
  const needsArchiveLabel = previewItems.some((s) => s.decision === 'ARCHIVE_FILTER');
  const needsSpamLabel = previewItems.some((s) => s.decision === 'REPORT_SPAM');

  const archiveLabelId = needsArchiveLabel ? await ensureLabel(token, ARCHIVE_LABEL_NAME) : null;
  const spamLabelId = needsSpamLabel ? await ensureLabel(token, SPAM_LABEL_NAME) : null;

  const rollbackRecord = {
    runId: `run-${Date.now()}`,
    timestamp: new Date().toISOString(),
    trashedIds: [],
    archivedIds: [],
    spamLabeledIds: [],
    archiveLabelId,
    spamLabelId,
    createdFilterIds: []
  };

  let done = 0;
  for (const item of previewItems) {
    done += 1;
    onProgress?.(`Applying ${item.displayName} (${done}/${previewItems.length})…`, Math.round((done / previewItems.length) * 100));

    const ids = item.liveMessageIds || [];
    const CHUNK = 500;

    if (item.decision === 'UNSUBSCRIBE_TRASH') {
      for (let i = 0; i < ids.length; i += CHUNK) {
        const slice = ids.slice(i, i + CHUNK);
        await apiFetch(`${GMAIL_API_BASE}/messages/batchModify`, token, {
          method: 'POST',
          body: JSON.stringify({ ids: slice, addLabelIds: ['TRASH'], removeLabelIds: ['INBOX'] })
        });
        rollbackRecord.trashedIds.push(...slice);
      }
      if (createFilters) {
        try {
          const flt = await apiFetch(`${GMAIL_API_BASE}/settings/filters`, token, {
            method: 'POST',
            body: JSON.stringify({
              criteria: { from: item.email },
              action: { addLabelIds: ['TRASH'], removeLabelIds: ['INBOX'] }
            })
          });
          if (flt?.id) rollbackRecord.createdFilterIds.push(flt.id);
        } catch (err) {
          console.warn('[Inbox Detox] Filter creation skipped for', item.email, err);
        }
      }
    } else if (item.decision === 'ARCHIVE_FILTER') {
      for (let i = 0; i < ids.length; i += CHUNK) {
        const slice = ids.slice(i, i + CHUNK);
        await apiFetch(`${GMAIL_API_BASE}/messages/batchModify`, token, {
          method: 'POST',
          body: JSON.stringify({ ids: slice, addLabelIds: [archiveLabelId], removeLabelIds: ['INBOX'] })
        });
        rollbackRecord.archivedIds.push(...slice);
      }
      if (createFilters && archiveLabelId) {
        try {
          const flt = await apiFetch(`${GMAIL_API_BASE}/settings/filters`, token, {
            method: 'POST',
            body: JSON.stringify({
              criteria: { from: item.email },
              action: { addLabelIds: [archiveLabelId], removeLabelIds: ['INBOX'] }
            })
          });
          if (flt?.id) rollbackRecord.createdFilterIds.push(flt.id);
        } catch (err) {
          console.warn('[Inbox Detox] Archive filter skipped for', item.email, err);
        }
      }
    } else if (item.decision === 'REPORT_SPAM') {
      for (let i = 0; i < ids.length; i += CHUNK) {
        const slice = ids.slice(i, i + CHUNK);
        await apiFetch(`${GMAIL_API_BASE}/messages/batchModify`, token, {
          method: 'POST',
          body: JSON.stringify({ ids: slice, addLabelIds: [spamLabelId] })
        });
        rollbackRecord.spamLabeledIds.push(...slice);
      }
    }
    onItemDone?.(item, ids.length);
    if (done < previewItems.length) await sleep(100).catch(() => {});
  }

  return rollbackRecord;
}

export async function rollbackCleanupLive(token, record) {
  const CHUNK = 500;
  if (record.trashedIds?.length) {
    for (let i = 0; i < record.trashedIds.length; i += CHUNK) {
      await apiFetch(`${GMAIL_API_BASE}/messages/batchModify`, token, {
        method: 'POST',
        body: JSON.stringify({
          ids: record.trashedIds.slice(i, i + CHUNK),
          addLabelIds: ['INBOX'],
          removeLabelIds: ['TRASH']
        })
      });
    }
  }
  if (record.archivedIds?.length) {
    for (let i = 0; i < record.archivedIds.length; i += CHUNK) {
      await apiFetch(`${GMAIL_API_BASE}/messages/batchModify`, token, {
        method: 'POST',
        body: JSON.stringify({
          ids: record.archivedIds.slice(i, i + CHUNK),
          addLabelIds: ['INBOX'],
          removeLabelIds: record.archiveLabelId ? [record.archiveLabelId] : []
        })
      });
    }
  }
  if (record.spamLabeledIds?.length && record.spamLabelId) {
    for (let i = 0; i < record.spamLabeledIds.length; i += CHUNK) {
      await apiFetch(`${GMAIL_API_BASE}/messages/batchModify`, token, {
        method: 'POST',
        body: JSON.stringify({
          ids: record.spamLabeledIds.slice(i, i + CHUNK),
          removeLabelIds: [record.spamLabelId]
        })
      });
    }
  }
  if (record.markedReadIds?.length) {
    for (let i = 0; i < record.markedReadIds.length; i += CHUNK) {
      await apiFetch(`${GMAIL_API_BASE}/messages/batchModify`, token, {
        method: 'POST',
        body: JSON.stringify({
          ids: record.markedReadIds.slice(i, i + CHUNK),
          addLabelIds: ['UNREAD']
        })
      });
    }
  }
  if (record.groupedIds?.length && record.unifiedLabelId) {
    for (let i = 0; i < record.groupedIds.length; i += CHUNK) {
      await apiFetch(`${GMAIL_API_BASE}/messages/batchModify`, token, {
        method: 'POST',
        body: JSON.stringify({
          ids: record.groupedIds.slice(i, i + CHUNK),
          removeLabelIds: [record.unifiedLabelId]
        })
      });
    }
  }
  for (const filterId of record.createdFilterIds || []) {
    try {
      await apiFetch(`${GMAIL_API_BASE}/settings/filters/${filterId}`, token, { method: 'DELETE' });
    } catch {
      // Ignore if already deleted
    }
  }
}

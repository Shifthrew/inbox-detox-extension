# Inbox Detox — Gmail Cleaner (Chrome Side Panel Extension)

A clean, Apple-inspired Chrome Side Panel extension (Manifest V3) for auditing active Gmail subscriptions, clearing clutter in seconds, grouping & labeling senders, and avoiding phishing traps — **100% private in your browser (zero backend servers)**.

## Highlights
- **Focus & List Triage**: Review active senders with keyboard shortcuts (`K`/`T`/`A`/`S`) or clean pill dropdowns; click any sender to jump straight to their emails in one reused Gmail tab.
- **Direct 1-Click Unsubscribe & Trash**: Syncs 12 months of active subscriptions, supports verified RFC 8058 1-click unsubscribe, and lets you trash unsubscribed or unnecessary promo emails through a **Dry-Run Preview**.
- **Smart Label Groups**: Unify senders into `Purchases`, `Promotions`, `Socials`, `Forums`, `Updates`, `Newsletters`, or `Important` with per-group progress bars, cancel controls, and auto-filters.
- **Safety First**: Trash-only (`gmail.modify` — permanent deletion is impossible), 1-Click Undo, VIP protection (banking, security/2FA, `.gov`, `.edu`, replied/starred), and phishing red-flag detection.

---

## Install (Friends Invited to Test List — 1 Minute)
1. Download **`inbox-detox-extension-v1.0.0.zip`** from the latest [GitHub Release](../../releases/latest).
2. Unzip it into a permanent folder (for example `Documents\inbox-detox-extension`).
3. Open Chrome and go to `chrome://extensions`.
4. Turn **Developer mode** ON (top-right).
5. Click **Load unpacked** and select the unzipped folder.
6. Pin **Inbox Detox** in Chrome's toolbar, click it, and choose **Connect Gmail**.
   - On Google's Testing warning screen, click **Advanced → Go to Inbox Detox (unsafe)** once.

## Using Your Own Google Cloud Project (Self-Hosted / Beyond 100 Users)
Google limits free OAuth Testing apps to 100 test users. If you're not on the test list (or want to run your own copy), follow [SETUP_GUIDE.md](./SETUP_GUIDE.md) to plug in your own free Google Cloud OAuth Client ID (~5 minutes).

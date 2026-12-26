# Inbox Detox — Beginner Setup & Friend-Sharing Guide

A clean, Apple-inspired Chrome Side Panel extension for auditing active Gmail newsletters, cleaning clutter with Focus Mode & pill dropdowns, auto-creating Gmail filters, and avoiding phishing traps — **100% private in your browser (zero backend servers)**.

---

## Step 1: Load & Try Instantly in Chrome (30 Seconds — Demo Mode)

You can test the full UI right now **without** connecting Google Cloud yet:

1. Open Google Chrome and go to `chrome://extensions`
2. Turn ON **Developer mode** (top-right toggle).
3. Click **Load unpacked** (top-left) and select this folder:
   `inbox-detox-extension`
4. Pin **Inbox Detox** in Chrome's toolbar (puzzle icon → pin) and click it!
5. The **Apple Liquid Glass Side Panel** opens right beside Gmail in **Demo Mode** — try **⚡ Focus Mode**, **📋 List Mode** pill dropdowns, **Preview**, **Clean ✨**, and **1-Click Undo**.

> **Copy your Extension ID now** — on `chrome://extensions`, look at the **ID** shown under *Inbox Detox* (a 32-letter string like `abcdefghijklmnopabcdefghijklmnop`). You'll paste it in Step 2.

---

## Step 2: Connect Your Real Gmail (~5 Minutes, Free Forever)

To scan your real inbox and auto-create Gmail filters:

1. Go to [Google Cloud Console](https://console.cloud.google.com/) and sign in with Google.
2. Click the project picker (top-left) → **New Project** → name it `Inbox Detox` → **Create** (select it once created).
3. **Enable the Gmail API**:
   - In the left menu: **APIs & Services → Library**
   - Search **Gmail API** → click it → click **Enable**.
4. **Set up the OAuth Consent Screen**:
   - Left menu: **Google Auth Platform → Branding / Overview** (or **APIs & Services → OAuth consent screen**)
   - Choose **External** → App name: `Inbox Detox` → enter your Gmail as support & developer email → **Save**.
   - Go to **Audience / Test users** → click **Add users** → add **your Gmail address** (and any friends' Gmail addresses you want to share with — up to **100 friends free**!).
   - Go to **Data Access / Scopes** → add:
     - `https://www.googleapis.com/auth/gmail.modify`
     - `https://www.googleapis.com/auth/gmail.settings.basic`
     - `https://www.googleapis.com/auth/userinfo.email`
5. **Create Your Chrome Extension Client ID**:
   - Left menu: **Clients / Credentials → Create Credentials → OAuth client ID**
   - Application type: **Chrome Extension**
   - Item ID: paste the **32-letter Extension ID** from Step 1
   - Click **Create** and copy your new **Client ID** (`...apps.googleusercontent.com`).
6. **Paste it into `manifest.json`**:
   - Open `manifest.json` in this folder and replace:
     `"REPLACE_WITH_YOUR_GOOGLE_OAUTH_CLIENT_ID.apps.googleusercontent.com"`
     with your real Client ID, then save.
7. Back on `chrome://extensions`, click the **Reload (↻)** button on *Inbox Detox*, open the Side Panel, and click **Connect Gmail**!

> **Note during sign-in**: Because your personal app is in Google's free *Testing* mode, Google shows one extra *"Google hasn't verified this app"* screen. Click **Advanced → Go to Inbox Detox (unsafe)** — it's your own local extension talking directly to Google!

---

## Step 3: Sharing With Friends (Up to 100 People, Free)

1. In Google Cloud Console → **Audience / Test users**, add each friend's Gmail address.
2. **Easy local share (Free)**: Zip this `inbox-detox-extension` folder (with your Client ID already inside `manifest.json`) and send it to them — they just unzip and click **Load unpacked** in Chrome!
   - *(Tip: To keep the exact same Extension ID on your friends' Chrome browsers when sharing as a `.zip`, add your extension's `"key"` field in `manifest.json`, OR publish it as **Unlisted** on the Chrome Web Store for a one-time \$5 developer fee so friends install in 1 click!)*
3. Every friend signs into their own Gmail directly — **their emails never leave their browser**.

---

## Safety Guarantees Built Into Inbox Detox

- **Trash-Only (30-Day Recovery)**: Never requests permanent delete (`mail.google.com`) and never calls permanent delete APIs.
- **1-Click Undo**: Reverses Trash/Archive moves and deletes filters created in your last cleanup run.
- **Zero Outbound Unsubscribe Clicks**: Never fetches links or tracking pixels inside emails — guides you to Gmail's official **Manage subscriptions** page for verified brands, and labels suspicious senders for safe manual **Report spam / phishing**.
- **VIP Shield**: Automatically locks people you reply to, starred threads, banking/receipts, security/2FA alerts, and school (`.edu`)/work/job senders to **Keep** (with 1-click unlock if you ever want to clean a promo subdomain).

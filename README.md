# Net Worth app

A personal finance dashboard for a Google Sheet, as a web page and an Android app.

- **`docs/`** – the dashboard, served by GitHub Pages. It contains no data.
- **`apps-script/Code.gs`** – a small script that runs inside your Google Sheet and hands
  your numbers to the app, only when the request carries your secret key.
- **`android/`** – a thin Android app that opens the GitHub Pages dashboard. Because the
  design lives on GitHub Pages, every update to `docs/` reaches the phone automatically
  (within about 10 minutes), without installing a new APK.
- **`.github/workflows/android.yml`** – builds the APK and publishes it as a release.

Nothing in this repository is secret: the script URL, the key and your data are stored only
in the script's properties and on your devices.

## Setup

### 1. The script in your sheet
1. Open your Net Worth sheet → **Extensions → Apps Script**.
2. Replace the editor's contents with `apps-script/Code.gs` and save.
3. Select the function **createKey** and press **Run**. Approve the permissions.
   Open the **Execution log** and copy the key.
4. **Deploy → New deployment →** type **Web app**. Execute as **Me**, Who has access **Anyone**.
   Copy the web app URL (it ends in `/exec`).

To revoke access, run `createKey` again and reconnect your devices with the new key.

### 2. GitHub Pages
**Settings → Pages →** Source: *Deploy from a branch*, Branch: `main`, folder `/docs`.
The dashboard is then at `https://<username>.github.io/networth-app/`.

### 3. The Android app
Every push to `android/` builds a new APK. Download the newest one from
`https://github.com/<username>/networth-app/releases/latest/download/NetWorth.apk`,
open it on the phone and allow installing from this source when asked.

On first launch, enter the script URL and key from step 1.

#### Optional: a fixed signing key
Without signing secrets each build is signed with a temporary key, so installing a *new
APK* means uninstalling the old one first (you then re-enter the URL and key). Dashboard
updates never need a new APK, so this rarely matters. To make APK updates install over the
old app, add these repository secrets: `SIGNING_KEYSTORE_BASE64`, `SIGNING_STORE_PASSWORD`,
`SIGNING_KEY_ALIAS`, `SIGNING_KEY_PASSWORD`.

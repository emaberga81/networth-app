# Handover – read this first

Notes for anyone (a person or Claude in a new chat) continuing work on this app.
Keep this file up to date whenever something below changes.

The owner is Emanuele. His wife is Jannicke. The app is personal: one user, one Google Sheet.

## What it is

| Part | Where | Notes |
|---|---|---|
| Web app (the dashboard) | `src/index.src.html` → built to `docs/index.html` | One self-contained HTML file. Served by GitHub Pages from `docs/`. Contains **no data**. |
| Build | `python3 src/build.py` | Writes `docs/index.html`. Refuses to build if a private value is in the page. |
| Backend | `apps-script/Code.gs` | Apps Script web app bound to the Google Sheet **"App Net Worth"**. `doGet` = data feed, `doPost` = actions. Protected by an API key in Script Properties. |
| Android app | `android/` | Thin WebView around the GitHub Pages URL, with PIN + fingerprint (`BioBridge.java`) and a file picker (for the Nordnet import). |
| APK | GitHub Actions `.github/workflows/android.yml` | Builds and publishes a release when `android/**` changes. Latest APK: `releases/latest/download/NetWorth.apk`. |

Updates to `docs/` reach the phone by themselves (reopen the app). Changes to `Code.gs` do **not**: the
owner must paste the new `Code.gs` into Apps Script and **Deploy → Manage deployments → ✏️ → New version → Deploy**.
Always tell him when a change needs that.

## Rules that must not be broken

- **Never commit private data.** No Nordnet CSV/TSV files, no `src/snapshot.json`, no account numbers,
  no sheet ID in `docs/`. Account numbers live in the sheet's **App_Config** tab and reach the app through the feed.
- Nordnet CSV files are read **on the phone** only; just the ticked rows are sent to the sheet.
- Ask before changing the sheet's structure (new tabs, moving rows, rewriting formulas).
- Show a mockup first when the owner asks for a visual change ("make a mockup first").
- Plain, short UI text. Amounts formatted Norwegian style (`1 234 kr`, `9,1 %`).

## Pages (navigation)

- Top tabs: **Overview, Investments, Holdings, Allocation**. Bottom bar: **Budget, Calculator, History, Nordnet, FIRE**.
  The ☰ side menu lists all pages plus Data source. Header: ☰, page name, status dot, 👁 hide amounts, ↻ refresh.
- Look: light grey page background, content in white rounded cards (`.hcard` / `.card`), page title on the grey.
  Dark mode works the same way (darker background, cards a bit lighter).
- **Holdings**: legend (Funds & ETFs / Pension / Bonds) filters the table; floating search bar at the bottom;
  green spreadsheet icon = Import from Nordnet. Tapping a fund opens a popup on its **history** (tiles, price-paid
  chart, transactions) with **Buy** (green `#0b7a45`) / **Sell** (red `#c62842`) buttons fixed at the bottom.
  The form has Back + a coloured Buy/Sell switch, fields in white cards, no autofocus (no keyboard on open).
- **Nordnet** page (dropdown): Returns (XIRR total + per fund), Money in (per year, You vs Jannicke),
  Fees & interest, Dividends & gains, Transactions. Data from the `Nordnet_Transactions` tab.
- **Overview** shows a Nordnet warning card only when something looks wrong (missing monthly buy/deposit,
  negative account, data older than 35 days).
- **Budget**: everything is saved to `Recurring Expenses` (no what-ifs any more): amounts in column B (recurring,
  bills), salary rows in column H (Fastlønn, Ringeliste, STI, Extra, F.penger …), **hours** in column G (rows with
  an hourly rate), Cash/Jannicke in column L. Add/delete entries by swipe.

## The sheet (what the app reads and writes)

Read by `doGet` (see `RANGES` in `Code.gs`): Homeassistant* tabs, Asset_Allocation, Current_Year, Overview,
Historical_Innskuddspensjon, Historical_Private_Stocks, Regions, Industries, Recurring Expenses (the Budget page shows the sheet's own Taxes H22 / Net Salary H25 – the app has no tax logic;
H22 picks TaxTableYYYY, next year's from 16 December, and halves tax 15 Oct–13 Nov),
App_Config, plus Nordnet_Transactions (selected columns, `NN_FEED`) and the last imported cash.

Written by `doPost` actions:

| Action | What it changes |
|---|---|
| `buy` / `sell` / `batch` | Current_Year shares rows for the current month **and later months** (`IFERROR((n), X79)` pattern, via `setShareExpr_`), GAV in Homeassistant column F, optional "Innskudd Nordnet" deposit in Historical_Private_Stocks (quarter row), pension special cases (Telia, Jannicke). Logged in `App_Log`; `undo` reverts the last one. |
| `nordnet` | Same trade logic for ticked imported trades, deposits → Innskudd Nordnet, cash → Current_Year **Cash** row (month cell + later), new rows → `Nordnet_Transactions` (deduped by Id). Undo also removes those rows. |
| `budget` / `budgetRow` | Recurring Expenses cells (see Budget above). |

Historical_Private_Stocks "Innskudd Nordnet" (column D) future quarters hold a carry formula
`=IF(NOW()>=DATE(…),D25,"")` (shows the previous quarter's total); the first deposit of a quarter replaces it with
a plain number (depositStep_). Pension tabs: one row per year (31/12), prepared up to 2031.

Formula conventions: month cells use
`IFERROR(IF(X$173<MONTH(TODAY()),X81,IF(X$173=MONTH(TODAY()),IFERROR((n),X81),"")),X81)` – only the number
inside `IFERROR((n), …)` is replaced. History tabs use year-safe `IF(YEAR(TODAY())<YYYY,"",…)` formulas.

Year change (time triggers, set up with `setupYearEnd`): **31 Dec 20:00** `yearEndRollover` (freezes this year's
history rows, copies Previous_Year to a "YYYY" tab and Current_Year to Previous_Year, emails a summary) and
**1 Jan 00:01** `newYearStart` (P→C opening values, year labels, December share counts into every month).
Test only on a copy (`testYearEndOnCopy`, `testNewYearOnCopy`).

## Money rules agreed with the owner

- **GAV** = Nordnet style: units × price × exchange rate, fees not included. **Reinvested dividends count as buys**
  (Heimdal 119,8577 and Landkreditt 107,4268 were corrected for this in Dec 2026). From 2027 Norwegian bond funds
  stop paying out, so few new reinvestments are expected; the import still books them as buys.
- **Money paid in (Innskudd Nordnet, column D)**: counted when the bank deposit **arrives at Nordnet** (from the
  import), not on the buy date. Buys of Nordnet funds don't add deposits by default. Internal transfers between
  own accounts and withdraw-and-redeposit round trips (≤ 7 days) are ignored. Jannicke's ~2 000 kr/month deposit
  counts too (her bank account is in App_Config).
- Monthly plan: ETFs bought on the **5th** (account in App_Config `nordnet_etf_account`), funds on the **28th**.
  Import around the 7th and at month end.
- **Cash** = sum of the last "Saldo" on every Nordnet account (unused deposits included).
- **XIRR** total = bank deposits/withdrawals + value today (Nordnet funds + cash). Per fund = buys, sales, dividends.
- Pension funds (Nordea Index 100/90, Storebrand Ekstra Offensiv) are **not** in Nordnet's file – entered by hand
  in the app.

## Beta (test version)

`docs/beta/` = the same app with the "Fjord ledger" look (birch ground, spruce hero panels, cloudberry for
"you are here", Schibsted Grotesk). It is built by `src/beta.py` from `src/index.src.html` + `src/theme-fjord.css`,
so code changes reach both. Opened in a browser at `/networth-app/beta/`; same sheet, real data.
When approved: fold the theme and markup patches into `index.src.html` and drop the beta build.

## Working on the code

1. Edit `src/index.src.html` (JS + CSS + HTML in one file) or `apps-script/Code.gs`.
2. `python3 src/build.py`, check JS syntax (`node --check` on the extracted `<script>`), test.
3. Test in headless Chrome with Playwright, routing `https://script.google.com/**` to a fake feed
   (`{ok:true, data:{...}}`). Unlock screen: click `#lockAlt`. Check phone width 360–390 px and dark mode.
4. Commit and push to `main` (GitHub Pages updates in ~1 minute). End commit messages with the attribution
   lines the session asks for.
5. If `Code.gs` changed, tell the owner to paste + deploy a new version.
6. If `android/` changed, the workflow builds a new APK; tell the owner to install it.

Ideas not built yet: app notifications (import reminder on the 7th and month end), shift/overtime log feeding
the Budget hours, shared expenses with Jannicke, subscriptions/renewals, receipts & warranties, tax-return helper.

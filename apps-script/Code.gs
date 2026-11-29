/**
 * Net Worth app – data feed
 *
 * Paste this into your Net Worth sheet: Extensions → Apps Script.
 * It returns the tabs the dashboard needs as JSON, but only to callers
 * that send the secret key. Your numbers never leave Google except to
 * the app that holds the key.
 *
 * Setup (once):
 *   1. Run the function `createKey` (Run ▶). Approve the permissions.
 *      Open "Execution log" and copy the key it prints.
 *   2. Deploy → New deployment → type "Web app"
 *        Execute as: Me
 *        Who has access: Anyone
 *      Copy the Web app URL (ends with /exec).
 *   3. Open the app, enter the URL and the key.
 *
 * To revoke access later, run `createKey` again: the old key stops working.
 * After editing this file, use Deploy → Manage deployments → Edit → New version.
 */

// Same ranges the dashboard reads through the Google Sheets connector.
const RANGES = {
  hold: 'Homeassistant!A1:L30',
  assets: 'Homeassistant_Assets!A1:C12',
  nw: 'Homeassistant_NW!A1:E6',
  priv: 'Homeassistant_Private!A1:F6',
  countries: 'Homeassistant_Countries!A1:C60',
  regions: 'Homeassistant_Regions!A1:B8',
  group: 'Homeassistant_Assetgroup!A1:B8',
  profit: 'Homeassistant_Profit!A1:D60',
  alloc: 'Asset_Allocation!A1:K45',
  year: 'Current_Year!A1:R200',
  overview: 'Overview!A90:Q170',
  pension: 'Historical_Innskuddspensjon!A1:P40',
  hps: 'Historical_Private_Stocks!A1:J200'
};
const YEAR_TAB = /^\s*\d{4}\s*$/;   // "2025", "2026", "2027", ...
const CACHE_SECONDS = 60;

function doGet(e) {
  const want = PropertiesService.getScriptProperties().getProperty('API_KEY');
  const got = e && e.parameter ? e.parameter.key : '';
  if (!want || !got || got !== want) return json_({ ok: false, error: 'unauthorized' });

  const cache = CacheService.getScriptCache();
  const hit = cache.get('payload');
  if (hit && !(e.parameter.fresh === '1')) return ContentService.createTextOutput(hit).setMimeType(ContentService.MimeType.JSON);

  const ss = SpreadsheetApp.getActiveSpreadsheet();
  const data = {};
  Object.keys(RANGES).forEach(function (k) {
    try { data[k] = trim_(ss.getRange(RANGES[k]).getDisplayValues()); } catch (err) { data[k] = []; }
  });
  ss.getSheets().forEach(function (sh) {
    const name = sh.getName();
    if (YEAR_TAB.test(name)) data['Y:' + name.trim()] = trim_(sh.getRange('A1:R200').getDisplayValues());
    if (name === 'Previous_Year') data['P:Previous_Year'] = trim_(sh.getRange('A1:R200').getDisplayValues());
  });

  const body = JSON.stringify({ ok: true, updated: new Date().toISOString(), data: data });
  try { if (body.length < 95000) cache.put('payload', body, CACHE_SECONDS); } catch (err) {}
  return ContentService.createTextOutput(body).setMimeType(ContentService.MimeType.JSON);
}

/** Run once to create (or replace) the secret key. */
function createKey() {
  const key = Utilities.getUuid().replace(/-/g, '');
  PropertiesService.getScriptProperties().setProperty('API_KEY', key);
  CacheService.getScriptCache().remove('payload');
  Logger.log('Your app key: ' + key);
}

// Drop trailing empty cells and rows, like the Sheets API does.
function trim_(rows) {
  const out = rows.map(function (r) {
    let n = r.length;
    while (n > 0 && r[n - 1] === '') n--;
    return r.slice(0, n);
  });
  let m = out.length;
  while (m > 0 && out[m - 1].length === 0) m--;
  return out.slice(0, m);
}

function json_(o) {
  return ContentService.createTextOutput(JSON.stringify(o)).setMimeType(ContentService.MimeType.JSON);
}

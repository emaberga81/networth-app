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
  hold: 'Homeassistant!A1:L80',
  assets: 'Homeassistant_Assets!A1:C30',
  nw: 'Homeassistant_NW!A1:E10',
  priv: 'Homeassistant_Private!A1:F15',
  countries: 'Homeassistant_Countries!A1:C150',
  regions: 'Homeassistant_Regions!A1:B20',
  group: 'Homeassistant_Assetgroup!A1:B20',
  profit: 'Homeassistant_Profit!A1:D200',
  alloc: 'Asset_Allocation!A1:K120',
  year: 'Current_Year!A1:R400',
  overview: 'Overview!A60:Q300',
  pension: 'Historical_Innskuddspensjon!A1:P200',
  hps: 'Historical_Private_Stocks!A1:J300',
  xc: 'Regions!A1:Z400',
  xi: 'Industries!A1:Z200',
  re: "'Recurring Expenses'!A1:L40",
  cfg: 'App_Config!A1:B30'
};
// columns of Nordnet_Transactions the app reads (Nordnet page, fund history, checks)
const NN_FEED = ['Id', 'Bokføringsdag', 'Portefølje', 'Transaksjonstype', 'Verdipapir', 'ISIN', 'Antall', 'Kurs', 'Beløp',
  'Resultat', 'Totalt antall', 'Saldo', 'Vekslingskurs', 'Transaksjonstekst', 'Totale Avgifter'];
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
    if (YEAR_TAB.test(name)) data['Y:' + name.trim()] = trim_(sh.getRange('A1:R400').getDisplayValues());
    if (name === 'Previous_Year') data['P:Previous_Year'] = trim_(sh.getRange('A1:R400').getDisplayValues());
    if (/^Historical_/.test(name)) data['H:' + name] = trim_(sh.getRange('A1:Z200').getDisplayValues());
  });

  try {
    const tx = ss.getSheetByName('Nordnet_Transactions');
    if (tx && tx.getLastRow() > 1) {
      const all = tx.getRange(1, 1, tx.getLastRow(), tx.getLastColumn()).getDisplayValues(), head = all[0].map(function (h) { return String(h).trim(); });
      const idx = NN_FEED.map(function (c) { return head.indexOf(c); });
      data.nnt = [NN_FEED].concat(all.slice(1).map(function (r) {
        return idx.map(function (i, k) { const v = i < 0 ? '' : String(r[i]); return NN_FEED[k] === 'Transaksjonstekst' ? v.slice(0, 40) : v; });
      }));
    } else data.nnt = [];
  } catch (err) { data.nnt = []; }
  try { data.nncash = [[PropertiesService.getScriptProperties().getProperty('NN_CASH') || '', PropertiesService.getScriptProperties().getProperty('NN_CASH_DATE') || '']]; } catch (err) {}

  const body = JSON.stringify({ ok: true, updated: new Date().toISOString(), data: data });
  try { if (body.length < 95000) cache.put('payload', body, CACHE_SECONDS); } catch (err) {}
  return ContentService.createTextOutput(body).setMimeType(ContentService.MimeType.JSON);
}

function doPost(e) {
  let req;
  try { req = JSON.parse(e.postData.contents); } catch (err) { return json_({ ok: false, error: 'bad request' }); }
  const want = PropertiesService.getScriptProperties().getProperty('API_KEY');
  if (!want || !req || req.key !== want) return json_({ ok: false, error: 'unauthorized' });

  const lock = LockService.getScriptLock();
  if (!lock.tryLock(15000)) return json_({ ok: false, error: 'the sheet is busy, try again' });
  try {
    if (req.action === 'buy' || req.action === 'sell') return json_(trade_(req));
    if (req.action === 'batch') return json_(batch_(req));
    if (req.action === 'undo') return json_(undo_());
    if (req.action === 'nordnet') return json_(nordnet_(req));
    if (req.action === 'budget') return json_(budget_(req));
    if (req.action === 'budgetRow') return json_(budgetRow_(req));
    return json_({ ok: false, error: 'unknown action' });
  } catch (err) {
    return json_({ ok: false, error: String(err && err.message || err) });
  } finally {
    lock.releaseLock();
  }
}

/* Budget page: write changed amounts into Recurring Expenses.
   items: [{ g: 'f' (recurring) | 'b' (bills & cards) | 'i' (money in: Cash, Jannicke) | 's' (salary: Fastlønn, Ringeliste, Extra, F.penger trekk/grunnlag), name, value }] */
function budget_(req) {
  const ss = SpreadsheetApp.getActiveSpreadsheet(), sh = ss.getSheetByName('Recurring Expenses');
  if (!sh) throw new Error('the Recurring Expenses tab is missing');
  const items = (req.items || []).slice(0, 50); if (!items.length) throw new Error('nothing to save');
  const n = Math.max(sh.getLastRow(), 2), colA = sh.getRange(1, 1, n, 1).getDisplayValues(), colK = sh.getRange(1, 11, n, 1).getDisplayValues();
  // where each group is: recurring = before "Total Recurring", bills = between it and "Total"
  let totRec = -1, tot = -1;
  for (let r = 1; r < n; r++) { const t = String(colA[r][0]).trim(); if (totRec < 0 && /^total recurring/i.test(t)) totRec = r; else if (totRec >= 0 && /^total$/i.test(t)) { tot = r; break; } }
  if (totRec < 0 || tot < 0) throw new Error('can\u2019t find "Total Recurring" and "Total" in column A');
  const changes = [], done = [];
  items.forEach(function (it) {
    const name = String(it.name || '').trim(), v = Number(it.value);
    if (!name || !isFinite(v) || v < 0) throw new Error('bad amount for ' + name);
    let row = -1, col;
    if (it.g === 'f' || it.g === 'b') {
      const from = it.g === 'f' ? 1 : totRec + 1, to = it.g === 'f' ? totRec : tot;
      for (let r = from; r < to; r++) if (String(colA[r][0]).trim() === name) { row = r; break; }
      col = 2;
    } else if (it.g === 's' && (/^(fastl[øo]nn|ringeliste|f\.?\s*penger\s+(trekk|grunnlag))/i.test(name) || /^(extra|sti)$/i.test(name))) {
      const colE = sh.getRange(1, 5, n, 1).getDisplayValues();
      for (let r = 1; r < n; r++) if (String(colE[r][0]).trim() === name) { row = r; break; }
      col = 8;
    } else if (it.g === 'h') {   // hours on a salary row with an hourly rate (column G)
      const ef = sh.getRange(1, 5, n, 2).getDisplayValues();
      for (let r = 1; r < n; r++) if (String(ef[r][0]).trim() === name && String(ef[r][1]).trim() !== '') { row = r; break; }
      col = 7;
    } else if (it.g === 'i' && /^(cash|jannicke)$/i.test(name)) {
      for (let r = 1; r < n; r++) { const t = String(colK[r][0]).trim(); if (/^total$/i.test(t)) break; if (t === name) { row = r; break; } }
      col = 12;
    } else throw new Error(name + ' can\u2019t be changed from the app');
    if (row < 0) throw new Error('can\u2019t find "' + name + '" in Recurring Expenses');
    const cell = sh.getRange(row + 1, col), f = cell.getFormula(), before = f || Number(cell.getValue()) || 0;
    cell.setValue(Math.round(v * 100) / 100);
    changes.push({ sheet: sh.getName(), a1: cell.getA1Notation(), before: before, after: Math.round(v * 100) / 100, note: name });
    done.push({ g: it.g, name: name, value: Math.round(v * 100) / 100, cell: cell.getA1Notation() });
  });
  SpreadsheetApp.flush();
  let log = ss.getSheetByName('App_Log');
  if (log) log.appendRow([new Date(), 'budget', 'Recurring Expenses', '', '', '', '', JSON.stringify(changes), '', '']);
  CacheService.getScriptCache().remove('payload');
  return { ok: true, saved: done };
}

/* Budget page: add or delete an entry in Recurring (g 'f') or Bills & credit cards (g 'b').
   Only columns A:B move (cells shift down/up), so the salary and money-in tables next to them stay put.
   Afterwards "Total Recurring" = SUM(B2:B<row above>) and "Total" = SUM(B<Total Recurring>:B<row above>). */
function budgetRow_(req) {
  const ss = SpreadsheetApp.getActiveSpreadsheet(), sh = ss.getSheetByName('Recurring Expenses');
  if (!sh) throw new Error('the Recurring Expenses tab is missing');
  const g = req.g, op = req.op, name = String(req.name || '').trim();
  if (g !== 'f' && g !== 'b') throw new Error('only Recurring and Bills & credit cards can be changed');
  if (!name || name.length > 60) throw new Error('give the entry a name (max 60 characters)');
  const find = function () {
    const n = Math.max(sh.getLastRow(), 2), a = sh.getRange(1, 1, n, 1).getDisplayValues();
    let tr = -1, t = -1;
    for (let r = 1; r < n; r++) { const s = String(a[r][0]).trim(); if (tr < 0 && /^total recurring/i.test(s)) tr = r + 1; else if (tr > 0 && /^total$/i.test(s)) { t = r + 1; break; } }
    if (tr < 0 || t < 0) throw new Error('can\u2019t find "Total Recurring" and "Total" in column A');
    const from = g === 'f' ? 2 : tr + 1, to = g === 'f' ? tr - 1 : t - 1, rows = [];
    for (let r = from; r <= to; r++) rows.push({ r: r, name: String(a[r - 1][0]).trim() });
    return { tr: tr, t: t, from: from, rows: rows };
  };
  let pos = find(), detail;
  const lock = LockService.getScriptLock(); lock.waitLock(20000);
  try {
    if (op === 'add') {
      const v = Number(req.value); if (!isFinite(v) || v < 0) throw new Error('bad amount');
      if (pos.rows.some(function (x) { return x.name.toLowerCase() === name.toLowerCase(); })) throw new Error('"' + name + '" is already in the list');
      const filled = pos.rows.filter(function (x) { return x.name; }), at = filled.length ? filled[filled.length - 1].r + 1 : pos.from;
      sh.getRange(at, 1, 1, 2).insertCells(SpreadsheetApp.Dimension.ROWS);
      sh.getRange(at, 1, 1, 2).setValues([[name, Math.round(v * 100) / 100]]);
      detail = { op: 'add', name: name, value: Math.round(v * 100) / 100, cell: 'A' + at + ':B' + at };
    } else if (op === 'del') {
      const hit = pos.rows.filter(function (x) { return x.name === name; })[0];
      if (!hit) throw new Error('can\u2019t find "' + name + '" in that list');
      const cell = sh.getRange(hit.r, 2), before = cell.getFormula() || cell.getValue();
      sh.getRange(hit.r, 1, 1, 2).deleteCells(SpreadsheetApp.Dimension.ROWS);
      detail = { op: 'del', name: name, value: before, cell: 'A' + hit.r + ':B' + hit.r };
    } else throw new Error('unknown change');
    pos = find();
    const trC = sh.getRange(pos.tr, 2), tC = sh.getRange(pos.t, 2);
    if (/^=\s*sum\(/i.test(trC.getFormula())) trC.setFormula('=SUM(B2:B' + (pos.tr - 1) + ')');
    if (/^=\s*sum\(/i.test(tC.getFormula())) tC.setFormula('=SUM(B' + pos.tr + ':B' + (pos.t - 1) + ')');
    SpreadsheetApp.flush();
  } finally { lock.releaseLock(); }
  const log = ss.getSheetByName('App_Log');
  if (log) log.appendRow([new Date(), 'budget-' + detail.op, 'Recurring Expenses', '', '', '', '', JSON.stringify(detail), '', '']);
  CacheService.getScriptCache().remove('payload');
  return { ok: true, change: detail };
}

/* Several trades in one go: each step reads the sheet with the earlier steps' changes on top,
   so two trades in the same fund build on each other. Nothing is written until all steps worked. */
function Pending_(ss) { this.ss = ss; this.map = {}; this.changes = []; }
Pending_.prototype.key = function (cell) { return cell.getSheet().getName() + '!' + cell.getA1Notation(); };
Pending_.prototype.formula = function (cell) { const k = this.key(cell); return k in this.map ? this.map[k].f : cell.getFormula(); };
Pending_.prototype.value = function (cell) { const k = this.key(cell); return k in this.map && this.map[k].v !== undefined ? this.map[k].v : cell.getValue(); };
Pending_.prototype.set = function (cell, before, after, note, value) {
  this.map[this.key(cell)] = { f: typeof after === 'string' ? after : '', v: value !== undefined ? value : (typeof after === 'number' ? after : undefined) };
  this.changes.push({ sheet: cell.getSheet().getName(), a1: cell.getA1Notation(), before: before, after: after, note: note });
};

/** One buy or sell: same request and answer as before. */
function trade_(req) {
  const sell = req.action === 'sell';
  const dep = req.deposit && Number(req.deposit.amount) > 0 ? [{ column: req.deposit.column, amount: (sell ? -1 : 1) * Number(req.deposit.amount) }] : [];
  const r = batch_({ dryRun: req.dryRun, deposits: dep, trades: [{ action: req.action, ticker: req.ticker, units: req.units,
    amountNOK: req.amountNOK != null ? req.amountNOK : req.costNOK, pension: req.pension }] });
  const s = r.summary.trades[0];
  s.deposit = r.summary.deposits[0] || null;
  return { ok: true, dryRun: !!r.dryRun, summary: s, changes: r.changes };
}

/** A list of trades plus money paid in/out per account, applied together. */
function batch_(req) {
  const trades = Array.isArray(req.trades) ? req.trades : [];
  if (!trades.length) throw new Error('no trades');
  if (trades.length > 30) throw new Error('too many trades at once');
  const ss = SpreadsheetApp.getActiveSpreadsheet(), pd = new Pending_(ss);
  const results = trades.map(function (t, i) {
    try { return tradeStep_(pd, t); } catch (err) { throw new Error((t.ticker || 'trade ' + (i + 1)) + ': ' + (err && err.message || err)); }
  });
  const sums = {};
  (req.deposits || []).forEach(function (d) { const a = Number(d.amount); if (a) sums[d.column] = (sums[d.column] || 0) + a; });
  const deposits = Object.keys(sums).map(function (c) { return depositStep_(pd, c, sums[c]); });
  const summary = { trades: results, deposits: deposits };
  if (req.dryRun) return { ok: true, dryRun: true, summary: summary, changes: pd.changes };

  pd.changes.forEach(function (ch) {
    const cell = ss.getSheetByName(ch.sheet).getRange(ch.a1);
    if (typeof ch.after === 'number') cell.setValue(ch.after); else cell.setFormula(ch.after);
  });
  SpreadsheetApp.flush();
  log_(ss, results.length === 1 ? results[0].side : 'batch', summary, pd.changes);
  CacheService.getScriptCache().remove('payload');
  return { ok: true, summary: summary, changes: pd.changes };
}

/* Import from Nordnet (the app reads the transactions CSV on the phone and sends only this):
 *   trades:   [{ action, ticker, units, amountNOK, gavNOK }]  – booked like a buy/sell list (no money paid in per buy)
 *   deposits: [{ amount }]  – money from the bank (+) or back to the bank (−), added to Innskudd Nordnet, this quarter
 *   cash:     { amount, date } – cash on all Nordnet accounts -> Current_Year "Cash" row, this month (and the later months)
 *   rows:     the CSV rows (header names -> values); new Ids are appended to the Nordnet_Transactions tab */
const NN_TAB = 'Nordnet_Transactions';
const NN_COLS = ['Id', 'Bokføringsdag', 'Handelsdag', 'Oppgjørsdag', 'Portefølje', 'Transaksjonstype', 'Verdipapir', 'ISIN',
  'Antall', 'Kurs', 'Rente', 'Totale Avgifter', 'Valuta', 'Beløp', 'Kjøpsverdi', 'Resultat', 'Totalt antall', 'Saldo',
  'Vekslingskurs', 'Transaksjonstekst', 'Makuleringsdato', 'Sluttseddelnummer', 'Verifikationsnummer', 'Kurtasje', 'Valutakurs', 'Imported'];
function nordnet_(req) {
  const trades = Array.isArray(req.trades) ? req.trades : [], rows = Array.isArray(req.rows) ? req.rows : [];
  if (trades.length > 60) throw new Error('too many trades at once');
  if (rows.length > 5000) throw new Error('file too big');
  const ss = SpreadsheetApp.getActiveSpreadsheet(), pd = new Pending_(ss);
  const results = trades.map(function (t, i) {
    try { return tradeStep_(pd, t); } catch (err) { throw new Error((t.ticker || 'trade ' + (i + 1)) + ': ' + (err && err.message || err)); }
  });
  const dep = (req.deposits || []).reduce(function (a, d) { return a + (Number(d.amount) || 0); }, 0);
  const deposits = Math.abs(dep) > 0.004 ? [depositStep_(pd, 'Innskudd Nordnet', Math.round(dep * 100) / 100)] : [];
  let cash = null;
  if (req.cash && isFinite(Number(req.cash.amount))) cash = cashStep_(pd, Math.round(Number(req.cash.amount) * 100) / 100);

  // which rows are new
  let tx = ss.getSheetByName(NN_TAB);
  const have = {};
  if (tx && tx.getLastRow() > 1) tx.getRange(2, 1, tx.getLastRow() - 1, 1).getDisplayValues().forEach(function (r) { have[String(r[0]).trim()] = 1; });
  const stamp = Utilities.formatDate(new Date(), Session.getScriptTimeZone(), 'yyyy-MM-dd HH:mm');
  const add = [];
  rows.forEach(function (r) {
    const id = String(r && r.Id || '').trim();
    if (!/^\d+$/.test(id) || have[id]) return;
    have[id] = 1;
    add.push(NN_COLS.map(function (c) { return c === 'Imported' ? stamp : String(r[c] == null ? '' : r[c]).slice(0, 300); }));
  });
  const summary = { trades: results, deposits: deposits, cash: cash, newRows: add.length };
  if (req.dryRun) return { ok: true, dryRun: true, summary: summary, changes: pd.changes };

  pd.changes.forEach(function (ch) {
    const cell = ss.getSheetByName(ch.sheet).getRange(ch.a1);
    if (typeof ch.after === 'number') cell.setValue(ch.after); else cell.setFormula(ch.after);
  });
  if (add.length) {
    if (!tx) { tx = ss.insertSheet(NN_TAB); tx.getRange(1, 1, 1, NN_COLS.length).setValues([NN_COLS]).setFontWeight('bold'); tx.setFrozenRows(1); }
    add.sort(function (a, b) { return a[1] < b[1] ? -1 : a[1] > b[1] ? 1 : Number(a[0]) - Number(b[0]); });
    const r0 = tx.getLastRow() + 1, rg = tx.getRange(r0, 1, add.length, NN_COLS.length);
    rg.setNumberFormat('@'); rg.setValues(add);
  }
  if (cash) {
    const pr = PropertiesService.getScriptProperties();
    pr.setProperty('NN_CASH', String(cash.amount)); pr.setProperty('NN_CASH_DATE', String(req.cash.date || ''));
  }
  SpreadsheetApp.flush();
  if (results.length || deposits.length || cash)
    log_(ss, 'nordnet', summary, pd.changes, add.map(function (r) { return r[0]; }).join(','));
  CacheService.getScriptCache().remove('payload');
  return { ok: true, summary: summary, changes: pd.changes };
}

// Current_Year "Cash" row: this month's IFERROR((927), O41) -> IFERROR((368.05), O41), and the same for the later months
function cashStep_(pd, amount) {
  const cy = pd.ss.getSheetByName('Current_Year');
  const names = cy.getRange(1, 1, Math.min(cy.getLastRow(), 400), 1).getValues();
  let row = -1;
  for (let i = 0; i < names.length; i++) if (String(names[i][0]).trim().toLowerCase() === 'cash') { row = i + 1; break; }
  if (row < 0) throw new Error('no "Cash" row in Current_Year');
  const month = new Date().getMonth() + 1, col = 3 + month, expr = num_(amount);
  let before = null, changed = 0;
  for (let c = col; c <= 15; c++) {
    const cell = cy.getRange(row, c), a1 = cell.getA1Notation(), f = pd.formula(cell), old = shareExpr_(f, a1);
    if (old === null) { if (c === col) throw new Error('the cash cell ' + a1 + ' is not in the usual IFERROR((…), ' + a1 + ') form'); continue; }
    if (c === col) before = Number(old);
    const after = setShareExpr_(f, a1, expr);
    if (after !== f) { pd.set(cell, f, after, 'Cash at Nordnet' + (c === col ? ' · this month' : ' · later month')); changed++; }
  }
  return { amount: amount, before: before, cell: cy.getRange(row, col).getA1Notation() };
}

/* What a buy or sale changes, exactly like doing it by hand:
 *   - Current_Year, share row of the fund, this month's cell: IFERROR((145), N81) -> IFERROR((148), N81)
 *   - the later months of that row get the same new count
 *   - Homeassistant, GAV column: (old units × old GAV + units × price in NOK) ÷ new units – fees left out, like Nordnet (sales keep the GAV)
 *   - optional pension booking (Telia or Jannicke) for that fund */
function tradeStep_(pd, t) {
  const sell = t.action === 'sell';
  const units = Number(t.units), amount = Number(t.amountNOK);
  if (t.action !== 'buy' && t.action !== 'sell') throw new Error('unknown trade type');
  if (!(units > 0) || !(amount >= 0) || (!sell && !(amount > 0))) throw new Error('units and amount must be above zero');
  const p = locate_(pd.ss, String(t.ticker || '').trim());

  const curCell = p.cy.getRange(p.row, p.col), a1 = curCell.getA1Notation(), curF = pd.formula(curCell);
  if (shareExpr_(curF, a1) === null) throw new Error('the share cell ' + a1 + ' is not in the usual IFERROR((…), ' + a1 + ') form – update it in the sheet');
  const oldShares = Number(pd.value(curCell));
  if (!isFinite(oldShares)) throw new Error('can’t read the current units in ' + a1);
  if (sell && units > oldShares + 1e-9) throw new Error('you only have ' + oldShares + ' units to sell');
  const newShares = Math.max(0, Math.round((oldShares + (sell ? -units : units)) * 1e6) / 1e6);
  const newExpr = num_(newShares);               // the new total, not old+units
  pd.set(curCell, curF, setShareExpr_(curF, a1, newExpr), p.name + ' · this month', newShares);
  for (let c = p.col + 1; c <= p.lastMonthCol; c++) {
    const cell = p.cy.getRange(p.row, c), f = pd.formula(cell);
    if (shareExpr_(f, cell.getA1Notation()) === null) continue;
    const after = setShareExpr_(f, cell.getA1Notation(), newExpr);
    if (after !== f) pd.set(cell, f, after, p.name + ' · later month');
  }

  if (pd.formula(p.gavCell)) throw new Error('the GAV cell ' + p.gavCell.getA1Notation() + ' is not a plain number');
  const gav = Number(pd.value(p.gavCell));
  if (!isFinite(gav)) throw new Error('the GAV cell ' + p.gavCell.getA1Notation() + ' is not a number');
  let newGav = gav, realised = null;
  if (sell) realised = Math.round((amount - units * gav) * 100) / 100;
  else {
    const gavCost = Number(t.gavNOK) > 0 ? Number(t.gavNOK) : amount; // units × price without fees (older app versions send only the amount)
    newGav = Math.round(((oldShares * gav) + gavCost) / newShares * 1000) / 1000;
    pd.set(p.gavCell, gav, newGav, p.name + ' · average cost (GAV)');
  }

  let pension = null;
  if (t.pension) {
    // only Nordea Index 100 books to Telia, only Storebrand Ekstra Offensiv to Jannicke's pension
    const ok = t.pension.plan === 'jannicke' ? (/storebrand ekstra offensiv/i.test(p.name) || p.ticker === 'STROFF')
      : (/nordea index 100/i.test(p.name) || p.ticker === 'NRD100');
    if (!ok) throw new Error(p.name + ' is not part of ' + (t.pension.plan === 'jannicke' ? 'Jannicke\u2019s' : 'the Telia') + ' pension');
    const pa = sell ? 0 : Number(t.pension.amount) || 0;
    pension = t.pension.plan === 'jannicke' ? jannickeStep_(pd, pa) : teliaStep_(pd, (sell ? -1 : 1) * units, pa);
  }
  return { side: sell ? 'sell' : 'buy', fund: p.name, ticker: p.ticker, currency: p.cur, units: units,
    amountNOK: amount, costNOK: amount, realised: realised, pension: pension,
    oldShares: oldShares, newShares: newShares, oldGav: gav, newGav: newGav, month: p.month };
}

/** Undo the last logged trade or list: every cell goes back to how it was before it. */
function undo_() {
  const ss = SpreadsheetApp.getActiveSpreadsheet(), log = ss.getSheetByName('App_Log');
  if (!log || log.getLastRow() < 2) throw new Error('nothing to undo');
  const rows = log.getRange(2, 1, log.getLastRow() - 1, 9).getValues();
  let i = rows.length - 1;
  while (i >= 0 && (['buy', 'sell', 'batch', 'nordnet'].indexOf(rows[i][1]) < 0 || rows[i][8])) i--;
  if (i < 0) throw new Error('nothing to undo');
  const changes = JSON.parse(rows[i][7]), first = {}, last = {}, order = [];
  changes.forEach(function (ch) { const k = ch.sheet + '!' + ch.a1; if (!(k in first)) { first[k] = ch; order.push(k); } last[k] = ch; });
  // only undo if nobody changed those cells since
  order.forEach(function (k) {
    const ch = last[k], cell = ss.getSheetByName(ch.sheet).getRange(ch.a1);
    const now = typeof ch.after === 'number' ? Number(cell.getValue()) : cell.getFormula();
    if (typeof ch.after === 'number' ? Math.abs(now - ch.after) > 1e-9 : now !== ch.after)
      throw new Error(ch.sheet + '!' + ch.a1 + ' was changed after that trade – undo it in the sheet');
  });
  order.forEach(function (k) {
    const ch = first[k], cell = ss.getSheetByName(ch.sheet).getRange(ch.a1);
    if (typeof ch.before === 'number') cell.setValue(ch.before); else cell.setFormula(ch.before);
  });
  if (rows[i][1] === 'nordnet') {   // take the imported rows out again, so a new import offers them again
    const ids = {}; String(log.getRange(i + 2, 11).getValue() || '').split(',').forEach(function (x) { if (x) ids[x] = 1; });
    const tx = ss.getSheetByName(NN_TAB);
    if (tx && tx.getLastRow() > 1) {
      const col = tx.getRange(2, 1, tx.getLastRow() - 1, 1).getDisplayValues();
      for (let r = col.length - 1; r >= 0; r--) if (ids[String(col[r][0]).trim()]) tx.deleteRow(r + 2);
    }
  }
  SpreadsheetApp.flush();
  log.getRange(i + 2, 9).setValue('undone ' + new Date().toISOString());
  CacheService.getScriptCache().remove('payload');
  return { ok: true, undone: { action: rows[i][1], fund: rows[i][2], units: rows[i][3] } };
}

// Finds the fund's rows: Homeassistant row by ticker, its share row in Current_Year
// (from the Shares formula, e.g. =Current_Year!P81) and this month's column.
function locate_(ss, ticker) {
  if (!ticker) throw new Error('no fund given');
  const ha = ss.getSheetByName('Homeassistant'), cy = ss.getSheetByName('Current_Year');
  const n = ha.getLastRow(), ticks = ha.getRange(1, 1, n, 1).getValues();
  let r = -1;
  for (let i = 1; i < n; i++) if (String(ticks[i][0]).trim() === ticker) { r = i + 1; break; }
  if (r < 0) throw new Error(ticker + ' is not in the Homeassistant tab');
  const m = ha.getRange(r, 3).getFormula().match(/Current_Year!\$?P\$?(\d+)/i);
  if (!m) throw new Error('can’t find the share row for ' + ticker);
  const row = Number(m[1]);
  const grid = cy.getRange(1, 4, Math.min(cy.getLastRow(), 400), 12).getValues();
  let mr = -1;
  for (let i = 0; i < grid.length; i++) if (grid[i][0] === 1 && grid[i][11] === 12) { mr = i + 1; break; }
  if (mr < 0) throw new Error('can’t find the month numbers row in Current_Year');
  const month = new Date().getMonth() + 1;
  return { ss: ss, ha: ha, cy: cy, ticker: ticker, row: row, col: 3 + month, lastMonthCol: 15, month: month,
    gavCell: ha.getRange(r, 6), name: cy.getRange(row, 1).getValue(), cur: cy.getRange(row, 2).getValue() };
}

// Money paid in is a running total per quarter row ("31/12/2026" = this quarter).
// The cell is either a typed number or IF(NOW()>=…, 372000, "") – then only the number changes.
// An empty cell (new quarter not filled in yet) starts from the row above.
function depositStep_(pd, column, amount) {
  if (!/^Innskudd (Nordnet|Nordea)$/.test(column)) throw new Error('unknown paid-in column ' + column);
  const sh = pd.ss.getSheetByName('Historical_Private_Stocks');
  if (!sh) throw new Error('no Historical_Private_Stocks tab');
  const col = headCol_(sh, column), row = yearRow_(sh), cell = sh.getRange(row, col), a1 = cell.getA1Notation(), f = pd.formula(cell);
  const note = column + ' (money paid in)';
  // a prepared future row that just carries the row above (=IF(NOW()>=DATE(…),D25,"")) becomes a plain number
  if (f && /^=IF\(\s*NOW\(\).*,\s*\$?[A-Z]{1,3}\$?\d+\s*,\s*""\s*\)\s*$/i.test(f)) {
    const base = Number(sh.getRange(row - 1, col).getValue()) || 0, after = Math.round((base + amount) * 100) / 100;
    pd.set(cell, f, after, note);
    return { column: column, amount: amount, before: base, after: after };
  }
  if (f) {
    const re = /,\s*(-?\d+(?:\.\d+)?)\s*,\s*""\s*\)\s*$/, m = f.match(re);
    if (!m) throw new Error(column + ' (' + a1 + ') is a formula I can’t safely change – update it in the sheet');
    const before = Number(m[1]), after = Math.round((before + amount) * 100) / 100;
    pd.set(cell, f, f.replace(re, ',' + num_(after) + ',"")'), note);
    return { column: column, amount: amount, before: before, after: after };
  }
  const raw = pd.value(cell);
  let base = raw;
  if (base === '' || base === null) base = Number(sh.getRange(row - 1, col).getValue()) || 0;
  if (typeof base !== 'number' || !isFinite(base)) throw new Error(column + ' (' + a1 + ') is not a number');
  const after = Math.round((base + amount) * 100) / 100;
  pd.set(cell, raw === '' ? '' : base, after, note);
  return { column: column, amount: amount, before: base, after: after };
}

// Telia pension, this year's row (31/12/YY) in Historical_Innskuddspensjon:
//   Telia Value      =Current_Year!P61*2220.0652  -> the factor gets the new Telia units (new total)
//   Telia Y Invested =71032                       -> plus the amount paid in this year (new total)
// The older investment (Old Value) is left alone.
function teliaStep_(pd, units, amount) {
  const sh = pd.ss.getSheetByName('Historical_Innskuddspensjon');
  if (!sh) throw new Error('no Historical_Innskuddspensjon tab');
  const cV = headCol_(sh, 'Telia Value'), cY = headCol_(sh, 'Telia Y Invested'), row = yearRow_(sh), info = {};
  const vCell = sh.getRange(row, cV), vf = pd.formula(vCell);
  // the units are the number at the very end (=…*2220.0652 or =IF(…,…*2220.0652)) or at the start (=2220.0652*…)
  const reEnd = /\*\s*(\d+(?:\.\d+)?)(\s*\))?\s*$/, reStart = /^=\s*(\d+(?:\.\d+)?)\s*\*/, mE = vf && vf.match(reEnd), mS = vf && vf.match(reStart);
  if (!vf || (!mE && !mS)) throw new Error('Telia Value (' + vCell.getA1Notation() + ') isn’t a formula like =Current_Year!P61*2220.0652 – fill in this year’s row first');
  const fBefore = Number((mE || mS)[1]), fAfter = Math.round((fBefore + units) * 1e6) / 1e6;
  if (fAfter < 0) throw new Error('that would leave fewer than 0 Telia units');
  pd.set(vCell, vf, mE ? vf.replace(reEnd, '*' + num_(fAfter) + (mE[2] || '')) : vf.replace(reStart, '=' + num_(fAfter) + '*'), 'Telia units in Telia Value');
  info.factorBefore = fBefore; info.factorAfter = fAfter;
  if (amount) { const y = addYear_(pd, sh.getRange(row, cY), amount, true, 'Telia Y Invested (paid in this year)'); info.yBefore = y.before; info.yAfter = y.after; }
  return info;
}

// Jannicke's pension, this year's row in Historical_Innskuddspensjon_Jannicke:
//   Value      =Current_Year!P63*Current_Year!P87 -> follows the share count by itself, not changed
//   Y Invested 10490.9 (typed) or =10490.9        -> plus the amount paid in this year, same style kept
function jannickeStep_(pd, amount) {
  const sh = pd.ss.getSheetByName('Historical_Innskuddspensjon_Jannicke');
  if (!sh) throw new Error('no Historical_Innskuddspensjon_Jannicke tab');
  const info = {};
  if (amount) { const y = addYear_(pd, sh.getRange(yearRow_(sh), headCol_(sh, 'Y Invested')), amount, false, 'Y Invested (paid in this year)'); info.yBefore = y.before; info.yAfter = y.after; }
  return info;
}

// adds to a yearly "invested" cell: =71032 stays a formula, a typed number stays a number, empty = 0
function addYear_(pd, cell, amount, asFormula, note) {
  const f = pd.formula(cell);
  let before;
  // =71032, or a future-year row like =IF(YEAR(TODAY())<2027,"",0) – only the number changes
  const reG = /^(=\s*IF\(\s*YEAR\(TODAY\(\)\)\s*<\s*\d{4}\s*,\s*""\s*,\s*)(-?\d+(?:\.\d+)?)(\s*\)\s*)$/i;
  let g = null;
  if (f) { const m = f.match(/^=\s*(-?\d+(?:\.\d+)?)\s*$/); g = m ? null : f.match(reG); if (!m && !g) throw new Error(note + ' (' + cell.getA1Notation() + ') is a formula I can’t safely change'); before = Number(m ? m[1] : g[2]); }
  else { const v = pd.value(cell); before = v === '' ? 0 : Number(v); if (!isFinite(before)) throw new Error(note + ' is not a number'); }
  const t = Math.round((before + amount) * 100) / 100;
  pd.set(cell, f || pd.value(cell), g ? g[1] + num_(t) + g[3] : (f || asFormula) ? '=' + num_(t) : t, note);
  return { before: before, after: t };
}

function headCol_(sh, name) {
  const head = sh.getRange(1, 1, 1, sh.getLastColumn()).getValues()[0].map(function (h) { return String(h).trim(); });
  const c = head.indexOf(name) + 1;
  if (c < 1) throw new Error('no "' + name + '" column in ' + sh.getName());
  return c;
}

// first row dated on or after today (rows are 31/12/YY or quarter ends)
function yearRow_(sh) {
  const n = sh.getLastRow(), dates = sh.getRange(1, 1, n, 1).getDisplayValues();
  const now = new Date(), today = new Date(now.getFullYear(), now.getMonth(), now.getDate());
  for (let i = 1; i < n; i++) { const d = parseDate_(dates[i][0]); if (d && d >= today) return i + 1; }
  throw new Error('no row for this period in ' + sh.getName());
}

function parseDate_(s) {
  const p = String(s).trim().split(/[\/.\-]/).map(Number);
  if (p.length < 3 || p.some(isNaN)) return null;
  let a = p[0], b = p[1], y = p[2]; if (y < 100) y += 2000;
  const day = a > 12 ? a : b > 12 ? b : a, mo = a > 12 ? b : b > 12 ? a : b;
  return new Date(y, mo - 1, day);
}

// The share count inside IFERROR((<expr>), <own cell>) – null if the formula doesn't look like that.
function shareRe_(a1) {
  const p = a1.match(/^([A-Z]+)(\d+)$/);
  return new RegExp('IFERROR\\(\\(((?:[^()]|\\([^()]*\\))*)\\)\\s*,\\s*\\$?' + p[1] + '\\$?' + p[2] + '\\s*\\)');
}
function shareExpr_(f, a1) { const m = f ? f.match(shareRe_(a1)) : null; return m ? m[1].trim() : null; }
function setShareExpr_(f, a1, expr) { return f.replace(shareRe_(a1), function (all, inner) { return all.replace('((' + inner + ')', '((' + expr + ')'); }); }
function num_(x) { return String(Math.round(x * 1e6) / 1e6); }

function log_(ss, action, s, changes, ids) {
  let log = ss.getSheetByName('App_Log');
  if (!log) {
    log = ss.insertSheet('App_Log');
    log.appendRow(['When', 'Action', 'Fund', 'Units', 'Amount NOK', 'Units after', 'GAV after', 'Cells (for undo)', 'Undone', 'Realised gain NOK']);
    log.setFrozenRows(1);
  }
  const t = s.trades, one = t.length === 1 ? t[0] : null;
  const real = t.reduce(function (a, x) { return a + (x.realised || 0); }, 0);
  log.appendRow([new Date(), action,
    one ? one.fund + ' (' + one.ticker + ')' : t.length + ' trades: ' + t.map(function (x) { return (x.side === 'sell' ? '−' : '+') + x.ticker; }).join(', '),
    one ? one.units : '', t.reduce(function (a, x) { return a + x.amountNOK; }, 0) || '',
    one ? one.newShares : '', one ? one.newGav : '', JSON.stringify(changes), '', real ? Math.round(real * 100) / 100 : '', ids || '']);
}

/* ------------------------------------------------------------------ *
 *  Year-end: 31 December at 15:00 (before Current_Year resets on 1 Jan) *
 *  and the new-year step on 1 January at 00:01 (further down)         *
 * ------------------------------------------------------------------ *
 *   0. this year's rows in the history tabs (they read Current_Year) are saved as plain values
 *   1. Previous_Year (last year's data) -> new tab named after that year, values only
 *   2. Previous_Year is emptied
 *   3. Current_Year -> Previous_Year, values (and number formats) only
 *   4. next year's run is scheduled
 * Set up once: run setupYearEnd (Run ▶) and approve. Check the time zone in
 * Project Settings is Europe/Oslo. checkYearEnd shows the plan without changing anything.
 */
const YE_HOUR = 15;

/** Run once: schedules the year-end copy (31 December 15:00) and the new-year step (1 January 00:01). */
function setupYearEnd() {
  ScriptApp.getProjectTriggers().forEach(function (t) { if (['yearEndRollover', 'newYearStart'].indexOf(t.getHandlerFunction()) >= 0) ScriptApp.deleteTrigger(t); });
  const now = new Date(), tz = Session.getScriptTimeZone();
  let when = new Date(now.getFullYear(), 11, 31, YE_HOUR, 5, 0);
  if (when <= now) when = new Date(now.getFullYear() + 1, 11, 31, YE_HOUR, 5, 0);
  // the new-year step is always the coming 1 January 00:01 – also when this runs right after the
  // 31 December copy (then the year-end copy moves to next year, but tonight's new-year step must stay)
  const ny = new Date(now.getFullYear() + 1, 0, 1, 0, 1, 0);
  ScriptApp.newTrigger('yearEndRollover').timeBased().at(when).create();
  ScriptApp.newTrigger('newYearStart').timeBased().at(ny).create();
  Logger.log('Year-end copy scheduled for ' + Utilities.formatDate(when, tz, 'dd.MM.yyyy HH:mm') + ', new-year step for ' + Utilities.formatDate(ny, tz, 'dd.MM.yyyy HH:mm') + ' (' + tz + ')');
}

/** Shows what the year-end copy would do, without changing anything. */
function checkYearEnd() {
  const ss = SpreadsheetApp.getActiveSpreadsheet(), y = Number(Utilities.formatDate(new Date(), ss.getSpreadsheetTimeZone(), 'yyyy'));
  const prev = ss.getSheetByName('Previous_Year'), cur = ss.getSheetByName('Current_Year');
  const trig = ScriptApp.getProjectTriggers().filter(function (t) { return t.getHandlerFunction() === 'yearEndRollover'; });
  const trig2 = ScriptApp.getProjectTriggers().filter(function (t) { return t.getHandlerFunction() === 'newYearStart'; });
  const blk = cur ? nyShareBlock_(ss, cur) : null;
  Logger.log([
    'Time zone (script / sheet): ' + Session.getScriptTimeZone() + ' / ' + ss.getSpreadsheetTimeZone(),
    'Scheduled 31 Dec 15:00: ' + (trig.length ? 'yes' : 'NO – run setupYearEnd'),
    'Scheduled 1 Jan 00:01: ' + (trig2.length ? 'yes' : 'NO – run setupYearEnd'),
    'Shares section in Current_Year: ' + (blk ? 'rows ' + blk.from + '–' + blk.to : 'NOT FOUND'),
    'Previous_Year: ' + (prev ? prev.getLastRow() + ' rows × ' + prev.getLastColumn() + ' columns' : 'MISSING'),
    'Current_Year: ' + (cur ? cur.getLastRow() + ' rows × ' + cur.getLastColumn() + ' columns' : 'MISSING'),
    'On 31.12.' + y + ' Previous_Year goes to tab "' + yeTabName_(ss, y - 1, y) + '" and Current_Year to Previous_Year.',
    PropertiesService.getScriptProperties().getProperty('YE_DONE_' + y) ? 'Already done for ' + y + '.' : 'Not done yet for ' + y + '.'
  ].join('\n'));
}

/** Called by the schedule. Refuses to run outside 31 December 15:00–23:00. */
function yearEndRollover() { yeRun_(false); }

/** For trying it on a COPY of the spreadsheet only (File → Make a copy): runs now, whatever the date. */
function testYearEndOnCopy() {
  const name = SpreadsheetApp.getActiveSpreadsheet().getName();
  if (!/^(copy of|kopi av)/i.test(name)) throw new Error('Only for a copy (its name must start with "Copy of"). This is "' + name + '".');
  // the real sheet has the year-end schedule (setupYearEnd); a fresh copy never does – triggers aren't copied
  if (ScriptApp.getProjectTriggers().some(function (t) { return ['yearEndRollover', 'newYearStart'].indexOf(t.getHandlerFunction()) >= 0; }))
    throw new Error('This spreadsheet has the year-end schedule, so it looks like the real one, not a test copy. Nothing was changed.');
  yeRun_(true);
}

function yeRun_(test) {
  const ss = SpreadsheetApp.getActiveSpreadsheet(), tz = ss.getSpreadsheetTimeZone(), now = new Date();
  const y = Number(Utilities.formatDate(now, tz, 'yyyy')), md = Utilities.formatDate(now, tz, 'MM-dd'), h = Number(Utilities.formatDate(now, tz, 'H'));
  const props = PropertiesService.getScriptProperties(), doneKey = 'YE_DONE_' + y;
  const lock = LockService.getScriptLock(); lock.waitLock(30000);
  try {
    if (!test) {
      if (md !== '12-31' || h < YE_HOUR || h >= 23) throw new Error('it ran at ' + Utilities.formatDate(now, tz, 'dd.MM.yyyy HH:mm') + ', outside 31 December 15:00–23:00, so nothing was changed. Do the year-end copy by hand if Current_Year still has all of ' + y + '.');
      if (props.getProperty(doneKey)) return;   // already done this year
    }
    const prev = ss.getSheetByName('Previous_Year'), cur = ss.getSheetByName('Current_Year');
    if (!prev || !cur) throw new Error('Previous_Year or Current_Year tab is missing');

    // 0. this year's rows in the history tabs point at Current_Year: save them as plain values first
    let frozen = [], freezeWarn = '';
    let carry = '';
    try { carry = yeCarryTelia_(ss, y, tz); } catch (e) { freezeWarn += 'Could not carry the Telia units to ' + (y + 1) + ': ' + (e && e.message || e) + '\n'; }
    try { frozen = yeFreeze_(ss, y, tz); } catch (e) { freezeWarn += 'Could not save the history rows as values: ' + (e && e.message || e) + '\n'; }

    // 1. Previous_Year -> "<last year>" tab: same formatting, values only
    const tabName = yeTabName_(ss, y - 1, y);
    const copy = prev.copyTo(ss).setName(tabName);
    const pr = prev.getDataRange();
    pr.copyTo(copy.getRange(1, 1, pr.getNumRows(), pr.getNumColumns()), SpreadsheetApp.CopyPasteType.PASTE_VALUES, false);
    ss.setActiveSheet(copy); ss.moveActiveSheet(prev.getIndex() + 1);
    SpreadsheetApp.flush();
    // check the copy before touching Previous_Year
    const a = prev.getDataRange().getDisplayValues(), b = copy.getRange(1, 1, pr.getNumRows(), pr.getNumColumns()).getDisplayValues();
    if (JSON.stringify(a) !== JSON.stringify(b)) throw new Error('the copy of Previous_Year in "' + tabName + '" doesn’t match, so Previous_Year was left as it was');

    // 2.–3. empty Previous_Year, then Current_Year's values and number formats into it
    const cr = cur.getDataRange(), rows = cr.getNumRows(), cols = cr.getNumColumns();
    if (prev.getMaxRows() < rows) prev.insertRowsAfter(prev.getMaxRows(), rows - prev.getMaxRows());
    if (prev.getMaxColumns() < cols) prev.insertColumnsAfter(prev.getMaxColumns(), cols - prev.getMaxColumns());
    prev.getRange(1, 1, prev.getMaxRows(), prev.getMaxColumns()).clearContent();
    const dest = prev.getRange(1, 1, rows, cols);
    cr.copyTo(dest, SpreadsheetApp.CopyPasteType.PASTE_FORMAT, false);
    cr.copyTo(dest, SpreadsheetApp.CopyPasteType.PASTE_VALUES, false);
    SpreadsheetApp.flush();
    CacheService.getScriptCache().remove('payload');

    if (!test) { props.setProperty(doneKey, new Date().toISOString()); setupYearEnd(); }
    yeMail_('Year-end copy done', 'Previous_Year (' + (y - 1) + ') was saved as the tab "' + tabName + '", and Current_Year (' + y + ') was copied into Previous_Year, values only.\n'
      + (frozen.length ? 'Saved as plain values (' + y + ' rows of the history tabs): ' + frozen.join(', ') + '\n' : '') + (carry ? carry + '\n' : '') + freezeWarn + '\n'
      + (test ? 'This was a test run on a copy.' : 'Next run is scheduled for 31.12.' + (y + 1) + ' at 15:00.'));
  } catch (err) {
    yeMail_('Year-end copy FAILED', 'Nothing more was changed after the problem: ' + (err && err.message || err) + '\n\nOpen the sheet and check Previous_Year and the year tabs.');
    throw err;
  } finally {
    lock.releaseLock();
  }
}

// Telia Value holds the Telia units as the number at the end of its formula, and they change when you buy.
// Before this year's row is saved as values, next year's row gets the same units.
function yeCarryTelia_(ss, y, tz) {
  const sh = ss.getSheetByName('Historical_Innskuddspensjon'); if (!sh) return '';
  const col = headCol_(sh, 'Telia Value'), n = sh.getLastRow(), dates = sh.getRange(2, 1, n - 1, 1).getValues();
  const yearOf = function (d) { if (d instanceof Date) return Number(Utilities.formatDate(d, tz, 'yyyy')); const m = String(d).match(/(\d{4})\s*$/); return m ? Number(m[1]) : 0; };
  let rNow = -1, rNext = -1;
  dates.forEach(function (r, i) { const yr = yearOf(r[0]); if (yr === y) rNow = i + 2; if (yr === y + 1) rNext = i + 2; });
  if (rNow < 0 || rNext < 0) return '';
  const re = /\*\s*(\d+(?:\.\d+)?)(\s*\))?\s*$/, fNow = sh.getRange(rNow, col).getFormula(), cNext = sh.getRange(rNext, col), fNext = cNext.getFormula();
  const a = fNow && fNow.match(re), b = fNext && fNext.match(re);
  if (!a || !b) return '';
  if (a[1] === b[1]) return 'Telia units for ' + (y + 1) + ' already ' + a[1] + '.';
  cNext.setFormula(fNext.replace(re, '*' + a[1] + (b[2] || '')));
  return 'Telia units carried to ' + (y + 1) + ': ' + b[1] + ' -> ' + a[1] + ' (' + sh.getName() + '!' + cNext.getA1Notation() + ').';
}

// The year's rows in the history tabs read Current_Year, which starts over on 1 January.
// Right before the copy, their formula cells are replaced by their values (what used to be done by hand):
//   Historical_Private_Stocks: Nordea and Nordnet in every row dated this year
//   Historical_Innskuddspensjon: Telia Value and Old Value in this year's row
//   Historical_Innskuddspensjon_Jannicke: Value in this year's row
function yeFreeze_(ss, y, tz) {
  const done = [], plan = [
    { tab: 'Historical_Private_Stocks', cols: ['Nordea', 'Nordnet'] },
    { tab: 'Historical_Innskuddspensjon', cols: ['Telia Value', 'Old Value'] },
    { tab: 'Historical_Innskuddspensjon_Jannicke', cols: ['Value'] }
  ];
  plan.forEach(function (p) {
    const sh = ss.getSheetByName(p.tab); if (!sh) return;
    const n = sh.getLastRow(); if (n < 2) return;
    const head = sh.getRange(1, 1, 1, sh.getLastColumn()).getDisplayValues()[0].map(function (h) { return String(h).trim().toLowerCase(); });
    const cols = p.cols.map(function (h) { return head.indexOf(h.toLowerCase()) + 1; }).filter(function (c) { return c > 0; });
    const dates = sh.getRange(2, 1, n - 1, 1).getValues();
    for (let i = 0; i < dates.length; i++) {
      const d = dates[i][0];
      const yr = d instanceof Date ? Number(Utilities.formatDate(d, tz, 'yyyy')) : (function () { const m = String(d).match(/(\d{4})\s*$/); return m ? Number(m[1]) : 0; })();
      if (yr !== y) continue;
      cols.forEach(function (col) {
        const cell = sh.getRange(i + 2, col);
        if (!cell.getFormula()) return;
        const v = cell.getValue();
        if (v === '' || (typeof v === 'string' && /^#/.test(v))) return;   // empty (quarter not started) or an error: leave it
        cell.setValue(v); done.push(p.tab + '!' + cell.getA1Notation());
      });
    }
  });
  SpreadsheetApp.flush();
  return done;
}

// "2025", or "2025 (Previous_Year 31.12.2026)" if a "2025" tab already exists – never overwrites
function yeTabName_(ss, year, nowYear) {
  let name = String(year);
  if (ss.getSheetByName(name)) name = year + ' (Previous_Year 31.12.' + nowYear + ')';
  let n = 2, base = name;
  while (ss.getSheetByName(name)) name = base + ' ' + (n++);
  return name;
}

function yeMail_(subject, body) {
  try { MailApp.sendEmail(Session.getEffectiveUser().getEmail(), 'Net Worth: ' + subject, body); } catch (e) { Logger.log(subject + ': ' + body); }
}

/* ------------------------------------------------------------------ *
 *  New year: 1 January at 00:01 (after the 31 December copy)          *
 * ------------------------------------------------------------------ *
 *   1. Previous_Year column P -> Current_Year column C (start-of-year values), values only.
 *      Only rows where Current_Year C holds a typed number (or the year in row 1), plus every
 *      row of the shares section (December's share count, even if C is empty there):
 *      formulas (NW, FU Number, …), text ("-", "NA") and empty cells are left alone.
 *      Stops if the two tabs' column A don't match row by row.
 *   1b. Row 1 year labels: C1 = last year, P1 = this year.
 *   2. Shares section: December's share count is copied into every month,
 *      e.g. IFERROR((5.47), D79) … IFERROR((6), O79) -> IFERROR((6), D79) … IFERROR((6), O79).
 *      The section is found from the Homeassistant tab's links (Current_Year!P78 …) and runs
 *      to the empty rows above and below, so funds added inside it are included.
 *   Before changing anything, a hidden backup of Current_Year (with formulas) is saved.
 */
function newYearStart() { nyRun_(false); }

/** For a COPY only, after testYearEndOnCopy: runs the new-year step now, whatever the date. */
function testNewYearOnCopy() {
  const name = SpreadsheetApp.getActiveSpreadsheet().getName();
  if (!/^(copy of|kopi av)/i.test(name)) throw new Error('Only for a copy (its name must start with "Copy of"). This is "' + name + '".');
  if (ScriptApp.getProjectTriggers().some(function (t) { return ['yearEndRollover', 'newYearStart'].indexOf(t.getHandlerFunction()) >= 0; }))
    throw new Error('This spreadsheet has the year-end schedule, so it looks like the real one, not a test copy. Nothing was changed.');
  nyRun_(true);
}

function nyRun_(test) {
  const ss = SpreadsheetApp.getActiveSpreadsheet(), tz = ss.getSpreadsheetTimeZone(), now = new Date();
  const y = Number(Utilities.formatDate(now, tz, 'yyyy')), md = Utilities.formatDate(now, tz, 'MM-dd');
  const props = PropertiesService.getScriptProperties(), doneKey = 'NY_DONE_' + y;
  const lock = LockService.getScriptLock(); lock.waitLock(30000);
  try {
    if (!test) {
      if (md !== '01-01') throw new Error('it ran on ' + Utilities.formatDate(now, tz, 'dd.MM.yyyy HH:mm') + ', not on 1 January, so nothing was changed.');
      if (props.getProperty(doneKey)) return;
      if (!props.getProperty('YE_DONE_' + (y - 1))) throw new Error('the 31 December copy didn\u2019t run, so Previous_Year may still hold ' + (y - 2) + '. Nothing was changed – do the year-end steps by hand.');
    }
    const prev = ss.getSheetByName('Previous_Year'), cur = ss.getSheetByName('Current_Year');
    if (!prev || !cur) throw new Error('Previous_Year or Current_Year tab is missing');
    const n = Math.max(cur.getLastRow(), prev.getLastRow());
    const aCur = cur.getRange(1, 1, n, 1).getDisplayValues(), aPrev = prev.getRange(1, 1, n, 1).getDisplayValues();
    for (let i = 0; i < n; i++) if (aCur[i][0].trim() !== aPrev[i][0].trim())
      throw new Error('row ' + (i + 1) + ' is "' + aPrev[i][0] + '" in Previous_Year but "' + aCur[i][0] + '" in Current_Year, so the rows don\u2019t line up. Nothing was changed.');
    const blk = nyShareBlock_(ss, cur);
    if (!blk) throw new Error('can\u2019t find the shares section in Current_Year (no Current_Year!P… links in the Homeassistant tab)');

    // backup first (hidden tab, formulas kept)
    const bak = cur.copyTo(ss).setName(yeFreeName_(ss, 'Current_Year backup 01.01.' + y));
    bak.hideSheet();

    // 1. P (Previous_Year) -> C (Current_Year), only where C is a typed number
    const pVals = prev.getRange(1, 16, n, 1).getValues();
    const cRange = cur.getRange(1, 3, n, 1), cF = cRange.getFormulas(), cV = cRange.getValues();
    const out = cV.map(function (r) { return [r[0]]; }), copied = [];
    for (let i = 0; i < n; i++) {
      const isNum = typeof cV[i][0] === 'number' && !cF[i][0], isYear = i === 0 && /^\d{4}$/.test(String(cV[i][0]));
      const inShares = i + 1 >= blk.from && i + 1 <= blk.to && !cF[i][0];   // shares rows: C gets December's count even if empty
      const p = pVals[i][0];
      if ((isNum || isYear || inShares) && p !== '' && p !== null && !isNaN(Number(p))) { out[i][0] = Number(p); copied.push(i + 1); }
    }
    // write back only the copied cells (keeps formulas elsewhere in C untouched)
    copied.forEach(function (r) { cur.getRange(r, 3).setValue(out[r - 1][0]); });
    // year labels in row 1: C1 = last year (start column), P1 = this year – the app uses them to date the months
    const yl = [];
    if (/^\d{4}$/.test(String(cur.getRange('C1').getDisplayValue()).trim())) { cur.getRange('C1').setValue(String(y - 1)); yl.push('C1'); }
    if (/^\d{4}$/.test(String(cur.getRange('P1').getDisplayValue()).trim())) { cur.getRange('P1').setValue(String(y)); yl.push('P1'); }

    // 2. December's share count into every month of the shares section
    const nRows = blk.to - blk.from + 1, mRange = cur.getRange(blk.from, 4, nRows, 12), f = mRange.getFormulas();
    let rowsDone = 0; const skipped = [];
    for (let i = 0; i < nRows; i++) {
      const r = blk.from + i, decA1 = 'O' + r, dec = shareExpr_(f[i][11], decA1);
      if (dec === null) { if (f[i].some(function (x) { return x; })) skipped.push(r); continue; }
      let changed = false;
      for (let c = 0; c < 11; c++) {
        const a1 = String.fromCharCode(68 + c) + r;
        if (shareExpr_(f[i][c], a1) === null) { skipped.push(a1); continue; }
        const nf = setShareExpr_(f[i][c], a1, dec);
        if (nf !== f[i][c]) { cur.getRange(a1).setFormula(nf); changed = true; }
      }
      if (changed) rowsDone++;
    }
    SpreadsheetApp.flush();
    CacheService.getScriptCache().remove('payload');
    if (!test) props.setProperty(doneKey, new Date().toISOString());
    yeMail_('New-year step done', 'Previous_Year column P was copied into Current_Year column C for ' + copied.length + ' rows.\n'
      + (yl.length ? 'Year labels set: C1 = ' + (y - 1) + ', P1 = ' + y + '.\n' : 'Year labels C1/P1 not found – check row 1 of Current_Year.\n')
      + 'December\u2019s share counts were copied into every month for ' + rowsDone + ' funds (shares section rows ' + blk.from + '\u2013' + blk.to + ').\n'
      + (skipped.length ? 'Left alone (not the usual share formula): ' + skipped.join(', ') + '\n' : '')
      + 'A hidden backup of Current_Year as it was is in the tab "' + bak.getName() + '" – delete it when you\u2019re happy.'
      + (test ? '\n\nThis was a test run on a copy.' : ''));
  } catch (err) {
    yeMail_('New-year step FAILED', 'Problem: ' + (err && err.message || err) + '\n\nOpen the sheet and check Current_Year (columns C and the shares section).');
    throw err;
  } finally {
    lock.releaseLock();
  }
}

// Shares section: rows linked from Homeassistant column C (Current_Year!P<row>), widened to the empty rows around them
function nyShareBlock_(ss, cur) {
  const ha = ss.getSheetByName('Homeassistant'); if (!ha) return null;
  const fs = ha.getRange(1, 3, ha.getLastRow(), 1).getFormulas(), rows = [];
  fs.forEach(function (r) { const m = String(r[0]).match(/Current_Year!\$?P\$?(\d+)/i); if (m) rows.push(Number(m[1])); });
  if (!rows.length) return null;
  const a = cur.getRange(1, 1, Math.max(cur.getLastRow(), 1), 1).getDisplayValues();
  let from = Math.min.apply(null, rows), to = Math.max.apply(null, rows);
  while (from > 1 && String(a[from - 2][0]).trim()) from--;
  while (to < a.length && String(a[to][0]).trim()) to++;
  return { from: from, to: to };
}

function yeFreeName_(ss, base) { let name = base, n = 2; while (ss.getSheetByName(name)) name = base + ' ' + (n++); return name; }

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

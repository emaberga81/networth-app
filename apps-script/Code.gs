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
  hps: 'Historical_Private_Stocks!A1:J300'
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
    if (YEAR_TAB.test(name)) data['Y:' + name.trim()] = trim_(sh.getRange('A1:R400').getDisplayValues());
    if (name === 'Previous_Year') data['P:Previous_Year'] = trim_(sh.getRange('A1:R400').getDisplayValues());
    if (/^Historical_/.test(name)) data['H:' + name] = trim_(sh.getRange('A1:Z200').getDisplayValues());
  });

  const body = JSON.stringify({ ok: true, updated: new Date().toISOString(), data: data });
  try { if (body.length < 95000) cache.put('payload', body, CACHE_SECONDS); } catch (err) {}
  return ContentService.createTextOutput(body).setMimeType(ContentService.MimeType.JSON);
}

/* ------------------------------------------------------------------ *
 *  Buying or selling a fund you already hold (called by the app)     *
 * ------------------------------------------------------------------ *
 * What a buy changes, exactly like doing it by hand:
 *   - Current_Year, share row of the fund, this month's cell:
 *       IFERROR((145), N81)  ->  IFERROR((148), N81)   (the new total)
 *   - the later months of that row get the same new count, so it
 *     doesn't drop back when the next month starts
 *   - Homeassistant, GAV column: new average cost
 *       (old units × old GAV + cost in NOK) ÷ new units
 * A sale writes the lower total and leaves GAV unchanged (average cost
 * method); the app shows the realised gain.
 * Every trade is logged in the App_Log tab and the last one can be undone.
 */
function doPost(e) {
  let req;
  try { req = JSON.parse(e.postData.contents); } catch (err) { return json_({ ok: false, error: 'bad request' }); }
  const want = PropertiesService.getScriptProperties().getProperty('API_KEY');
  if (!want || !req || req.key !== want) return json_({ ok: false, error: 'unauthorized' });

  const lock = LockService.getScriptLock();
  if (!lock.tryLock(15000)) return json_({ ok: false, error: 'the sheet is busy, try again' });
  try {
    if (req.action === 'buy' || req.action === 'sell') return json_(trade_(req));
    if (req.action === 'undo') return json_(undo_());
    return json_({ ok: false, error: 'unknown action' });
  } catch (err) {
    return json_({ ok: false, error: String(err && err.message || err) });
  } finally {
    lock.releaseLock();
  }
}

function trade_(req) {
  const sell = req.action === 'sell';
  const units = Number(req.units), amount = Number(req.amountNOK != null ? req.amountNOK : req.costNOK);
  if (!(units > 0) || !(amount >= 0) || (!sell && !(amount > 0))) throw new Error('units and amount must be above zero');
  const p = locate_(String(req.ticker || '').trim());

  const changes = [];
  // this month's share cell
  const curCell = p.cy.getRange(p.row, p.col);
  const curF = curCell.getFormula();
  const expr = shareExpr_(curF, curCell.getA1Notation());
  if (expr === null) throw new Error('the share cell ' + curCell.getA1Notation() + ' is not in the usual IFERROR((…), ' + curCell.getA1Notation() + ') form – update it in the sheet');
  const oldShares = Number(curCell.getValue());
  if (!isFinite(oldShares)) throw new Error('can\u2019t read the current units in ' + curCell.getA1Notation());
  if (sell && units > oldShares + 1e-9) throw new Error('you only have ' + oldShares + ' units to sell');
  const newShares = Math.max(0, Math.round((oldShares + (sell ? -units : units)) * 1e6) / 1e6);
  const newExpr = num_(newShares);           // write the new total, not old+units
  changes.push({ sheet: 'Current_Year', a1: curCell.getA1Notation(), before: curF, after: setShareExpr_(curF, curCell.getA1Notation(), newExpr), note: 'this month' });
  // later months in the same row
  for (let c = p.col + 1; c <= p.lastMonthCol; c++) {
    const cell = p.cy.getRange(p.row, c), f = cell.getFormula();
    if (shareExpr_(f, cell.getA1Notation()) === null) continue;
    const after = setShareExpr_(f, cell.getA1Notation(), newExpr);
    if (after !== f) changes.push({ sheet: 'Current_Year', a1: cell.getA1Notation(), before: f, after: after, note: 'later month' });
  }
  // average cost: changes on a buy, stays the same on a sale
  let newGav = p.gav, realised = null;
  if (sell) realised = Math.round((amount - units * p.gav) * 100) / 100;
  else {
    newGav = Math.round(((oldShares * p.gav) + amount) / newShares * 1000) / 1000;
    changes.push({ sheet: 'Homeassistant', a1: p.gavCell.getA1Notation(), before: p.gav, after: newGav, note: 'average cost (GAV)' });
  }

  // optional: money moved in (buy) or out (sell) of the account, in Historical_Private_Stocks
  let deposit = null;
  if (req.deposit && Number(req.deposit.amount) > 0) {
    deposit = depositChange_(p.ss, String(req.deposit.column || ''), (sell ? -1 : 1) * Number(req.deposit.amount));
    changes.push(deposit.change);
  }

  // optional: Telia pension contribution (Nordea Index 100) in Historical_Innskuddspensjon
  let pension = null;
  if (req.pension) {
    pension = req.pension.plan === 'jannicke'
      ? jannickeChange_(p.ss, sell ? 0 : Number(req.pension.amount) || 0)
      : pensionChange_(p.ss, (sell ? -1 : 1) * units, sell ? 0 : Number(req.pension.amount) || 0);
    pension.changes.forEach(function (ch) { changes.push(ch); });
  }

  const summary = { side: sell ? 'sell' : 'buy', pension: pension ? pension.info : null, deposit: deposit ? { column: deposit.column, amount: deposit.amount, before: deposit.before, after: deposit.after } : null, fund: p.name, ticker: p.ticker, currency: p.cur, units: units,
    amountNOK: amount, costNOK: amount, realised: realised,
    oldShares: oldShares, newShares: newShares, oldGav: p.gav, newGav: newGav, month: p.month };
  if (req.dryRun) return { ok: true, dryRun: true, summary: summary, changes: changes };

  changes.forEach(function (ch) {
    const sh = p.ss.getSheetByName(ch.sheet), cell = sh.getRange(ch.a1);
    if (typeof ch.after === 'number') cell.setValue(ch.after); else cell.setFormula(ch.after);
  });
  SpreadsheetApp.flush();
  summary.check = Number(curCell.getValue());
  log_(p.ss, summary.side, summary, changes);
  CacheService.getScriptCache().remove('payload');
  return { ok: true, summary: summary, changes: changes };
}

function undo_() {
  const ss = SpreadsheetApp.getActiveSpreadsheet(), log = ss.getSheetByName('App_Log');
  if (!log || log.getLastRow() < 2) throw new Error('nothing to undo');
  const rows = log.getRange(2, 1, log.getLastRow() - 1, 9).getValues();
  let i = rows.length - 1;
  while (i >= 0 && ((rows[i][1] !== 'buy' && rows[i][1] !== 'sell') || rows[i][8])) i--;
  if (i < 0) throw new Error('nothing to undo');
  const changes = JSON.parse(rows[i][7]);
  // only undo if nobody changed those cells since
  changes.forEach(function (ch) {
    const cell = ss.getSheetByName(ch.sheet).getRange(ch.a1);
    const now = typeof ch.after === 'number' ? Number(cell.getValue()) : cell.getFormula();
    if (typeof ch.after === 'number' ? Math.abs(now - ch.after) > 1e-9 : now !== ch.after)
      throw new Error(ch.sheet + '!' + ch.a1 + ' was changed after that trade – undo it in the sheet');
  });
  changes.forEach(function (ch) {
    const cell = ss.getSheetByName(ch.sheet).getRange(ch.a1);
    if (typeof ch.before === 'number') cell.setValue(ch.before); else cell.setFormula(ch.before);
  });
  SpreadsheetApp.flush();
  log.getRange(i + 2, 9).setValue('undone ' + new Date().toISOString());
  CacheService.getScriptCache().remove('payload');
  return { ok: true, undone: { action: rows[i][1], fund: rows[i][2], units: rows[i][3] } };
}

// Finds the fund's rows: Homeassistant row by ticker, its share row in Current_Year
// (from the Shares formula, e.g. =Current_Year!P81) and this month's column.
function locate_(ticker) {
  if (!ticker) throw new Error('no fund given');
  const ss = SpreadsheetApp.getActiveSpreadsheet();
  const ha = ss.getSheetByName('Homeassistant'), cy = ss.getSheetByName('Current_Year');
  const n = ha.getLastRow(), ticks = ha.getRange(1, 1, n, 1).getValues();
  let r = -1;
  for (let i = 1; i < n; i++) if (String(ticks[i][0]).trim() === ticker) { r = i + 1; break; }
  if (r < 0) throw new Error(ticker + ' is not in the Homeassistant tab');
  const m = ha.getRange(r, 3).getFormula().match(/Current_Year!\$?P\$?(\d+)/i);
  if (!m) throw new Error('can’t find the share row for ' + ticker);
  const row = Number(m[1]);

  // the row that numbers the months 1..12 in columns D..O
  const grid = cy.getRange(1, 4, Math.min(cy.getLastRow(), 400), 12).getValues();
  let mr = -1;
  for (let i = 0; i < grid.length; i++) if (grid[i][0] === 1 && grid[i][11] === 12) { mr = i + 1; break; }
  if (mr < 0) throw new Error('can’t find the month numbers row in Current_Year');
  const month = new Date().getMonth() + 1;
  const gavCell = ha.getRange(r, 6), gav = gavCell.getValue();
  if (typeof gav !== 'number') throw new Error('the GAV cell ' + gavCell.getA1Notation() + ' is not a plain number');
  return { ss: ss, ha: ha, cy: cy, ticker: ticker, row: row, col: 3 + month, lastMonthCol: 15, month: month,
    gavCell: gavCell, gav: gav, name: cy.getRange(row, 1).getValue(), cur: cy.getRange(row, 2).getValue() };
}

// Money paid in is a running total per quarter row ("31/12/2026" = this quarter).
// The cell is either a typed number or IF(NOW()>=…, 372000, "") – then only the number changes.
// An empty cell (new quarter not filled in yet) starts from the row above.
function depositChange_(ss, column, amount) {
  if (!/^Innskudd (Nordnet|Nordea)$/.test(column)) throw new Error('unknown paid-in column ' + column);
  const sh = ss.getSheetByName('Historical_Private_Stocks');
  if (!sh) throw new Error('no Historical_Private_Stocks tab');
  const head = sh.getRange(1, 1, 1, sh.getLastColumn()).getValues()[0].map(function (h) { return String(h).trim(); });
  const col = head.indexOf(column) + 1;
  if (col < 1) throw new Error('no "' + column + '" column in Historical_Private_Stocks');
  const n = sh.getLastRow(), dates = sh.getRange(1, 1, n, 1).getDisplayValues();
  const now = new Date(), today = new Date(now.getFullYear(), now.getMonth(), now.getDate());
  let row = -1;
  for (let i = 1; i < n; i++) {
    const d = parseDate_(dates[i][0]);
    if (d && d >= today) { row = i + 1; break; }   // first quarter end on or after today
  }
  if (row < 0) throw new Error('no row for this quarter in Historical_Private_Stocks – add the next quarter row first');
  const cell = sh.getRange(row, col), f = cell.getFormula(), a1 = cell.getA1Notation();
  if (f) {
    const m = f.match(/,\s*(-?\d+(?:\.\d+)?)\s*,\s*""\s*\)\s*$/);
    if (!m) throw new Error(column + ' (' + a1 + ') is a formula I can’t safely change – update it in the sheet');
    const before = Number(m[1]), after = Math.round((before + amount) * 100) / 100;
    const nf = f.replace(/,\s*(-?\d+(?:\.\d+)?)\s*,\s*""\s*\)\s*$/, ',' + num_(after) + ',"")');
    return { column: column, amount: amount, before: before, after: after,
      change: { sheet: 'Historical_Private_Stocks', a1: a1, before: f, after: nf, note: column + ' (money paid in)' } };
  }
  let base = cell.getValue();
  if (base === '' || base === null) base = Number(sh.getRange(row - 1, col).getValue()) || 0;
  if (typeof base !== 'number' || !isFinite(base)) throw new Error(column + ' (' + a1 + ') is not a number');
  const after = Math.round((base + amount) * 100) / 100;
  return { column: column, amount: amount, before: base, after: after,
    change: { sheet: 'Historical_Private_Stocks', a1: a1, before: cell.getValue() === '' ? '' : base, after: after, note: column + ' (money paid in)' } };
}
// Telia pension, this year's row (31/12/YY) in Historical_Innskuddspensjon:
//   Telia Value      =Current_Year!P61*2220.0652  -> the factor gets the new Telia units (written as the new total)
//   Telia Y Invested =71032                       -> plus the amount paid in this year (new total)
// The older investment (Old Value) is left alone.
function pensionChange_(ss, units, amount) {
  const sh = ss.getSheetByName('Historical_Innskuddspensjon');
  if (!sh) throw new Error('no Historical_Innskuddspensjon tab');
  const head = sh.getRange(1, 1, 1, sh.getLastColumn()).getValues()[0].map(function (h) { return String(h).trim(); });
  const cV = head.indexOf('Telia Value') + 1, cY = head.indexOf('Telia Y Invested') + 1;
  if (cV < 1 || cY < 1) throw new Error('can’t find the Telia Value / Telia Y Invested columns');
  const n = sh.getLastRow(), dates = sh.getRange(1, 1, n, 1).getDisplayValues();
  const now = new Date(), today = new Date(now.getFullYear(), now.getMonth(), now.getDate());
  let row = -1;
  for (let i = 1; i < n; i++) { const d = parseDate_(dates[i][0]); if (d && d >= today) { row = i + 1; break; } }
  if (row < 0) throw new Error('no row for this year in Historical_Innskuddspensjon');
  const changes = [], info = {};

  // Telia Value: the number in the multiplication
  const vCell = sh.getRange(row, cV), vf = vCell.getFormula();
  const reEnd = /\*\s*(\d+(?:\.\d+)?)\s*$/, reStart = /^=\s*(\d+(?:\.\d+)?)\s*\*/;
  const mE = vf.match(reEnd), mS = vf.match(reStart);
  if (!vf || (!mE && !mS)) throw new Error('Telia Value (' + vCell.getA1Notation() + ') isn’t a formula like =Current_Year!P61*2220.0652 – fill in this year’s row first');
  const fBefore = Number((mE || mS)[1]), fAfter = Math.round((fBefore + units) * 1e6) / 1e6;
  if (fAfter < 0) throw new Error('that would leave fewer than 0 Telia units');
  const vNew = mE ? vf.replace(reEnd, '*' + num_(fAfter)) : vf.replace(reStart, '=' + num_(fAfter) + '*');
  changes.push({ sheet: 'Historical_Innskuddspensjon', a1: vCell.getA1Notation(), before: vf, after: vNew, note: 'Telia units in Telia Value' });
  info.factorBefore = fBefore; info.factorAfter = fAfter;

  // Telia Y Invested: =71032 or a plain number, empty means 0 so far this year
  if (amount) {
    const yCell = sh.getRange(row, cY), yf = yCell.getFormula();
    let yBefore;
    if (yf) { const m = yf.match(/^=\s*(-?\d+(?:\.\d+)?)\s*$/); if (!m) throw new Error('Telia Y Invested (' + yCell.getA1Notation() + ') is a formula I can’t safely change'); yBefore = Number(m[1]); }
    else { const v = yCell.getValue(); yBefore = v === '' ? 0 : Number(v); if (!isFinite(yBefore)) throw new Error('Telia Y Invested is not a number'); }
    const yAfter = Math.round((yBefore + amount) * 100) / 100;
    changes.push({ sheet: 'Historical_Innskuddspensjon', a1: yCell.getA1Notation(), before: yf || yCell.getValue(), after: '=' + num_(yAfter), note: 'Telia Y Invested (paid in this year)' });
    info.yBefore = yBefore; info.yAfter = yAfter;
  }
  return { changes: changes, info: info };
}

// Jannicke's pension (Storebrand Ekstra Offensiv), this year's row in Historical_Innskuddspensjon_Jannicke:
//   Value      =Current_Year!P63*Current_Year!P87 -> follows the share count by itself, not changed
//   Y Invested 10490.9 (typed) or =10490.9        -> plus the amount paid in this year, same style kept
function jannickeChange_(ss, amount) {
  const sh = ss.getSheetByName('Historical_Innskuddspensjon_Jannicke');
  if (!sh) throw new Error('no Historical_Innskuddspensjon_Jannicke tab');
  const head = sh.getRange(1, 1, 1, sh.getLastColumn()).getValues()[0].map(function (h) { return String(h).trim(); });
  const cY = head.indexOf('Y Invested') + 1;
  if (cY < 1) throw new Error('can\u2019t find the Y Invested column in Historical_Innskuddspensjon_Jannicke');
  const row = yearRow_(sh);
  const info = {}, changes = [];
  if (amount) {
    const cell = sh.getRange(row, cY), f = cell.getFormula();
    let before, after;
    if (f) {
      const m = f.match(/^=\s*(-?\d+(?:\.\d+)?)\s*$/);
      if (!m) throw new Error('Y Invested (' + cell.getA1Notation() + ') is a formula I can\u2019t safely change');
      before = Number(m[1]); const t = Math.round((before + amount) * 100) / 100; after = '=' + num_(t); info.yAfter = t;
    } else {
      const v = cell.getValue(); before = v === '' ? 0 : Number(v);
      if (!isFinite(before)) throw new Error('Y Invested is not a number');
      after = Math.round((before + amount) * 100) / 100; info.yAfter = after;
    }
    info.yBefore = before;
    changes.push({ sheet: 'Historical_Innskuddspensjon_Jannicke', a1: cell.getA1Notation(), before: f || cell.getValue(), after: after, note: 'Y Invested (paid in this year)' });
  }
  return { changes: changes, info: info };
}
// first row dated on or after today (rows are 31/12/YY or quarter ends)
function yearRow_(sh) {
  const n = sh.getLastRow(), dates = sh.getRange(1, 1, n, 1).getDisplayValues();
  const now = new Date(), today = new Date(now.getFullYear(), now.getMonth(), now.getDate());
  for (let i = 1; i < n; i++) { const d = parseDate_(dates[i][0]); if (d && d >= today) return i + 1; }
  throw new Error('no row for this year in ' + sh.getName());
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

function log_(ss, action, s, changes) {
  let log = ss.getSheetByName('App_Log');
  if (!log) {
    log = ss.insertSheet('App_Log');
    log.appendRow(['When', 'Action', 'Fund', 'Units', 'Amount NOK', 'Units after', 'GAV after', 'Cells (for undo)', 'Undone', 'Realised gain NOK']);
    log.setFrozenRows(1);
  }
  log.appendRow([new Date(), action, s.fund + ' (' + s.ticker + ')', s.units, s.amountNOK, s.newShares, s.newGav, JSON.stringify(changes), '', s.realised == null ? '' : s.realised]);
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

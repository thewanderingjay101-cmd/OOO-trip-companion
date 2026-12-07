/**
 * Expense categories (JY 7 Dec 2026): the organiser adds a category of their own from Expenses.
 *
 * Every expense sheet (classic and open) keeps its categories on the Setup tab, column B, under a "Categories" label
 * and ending with "Settlement payment", with "Trip start" and "Trip end" right below. The Expenses tab's Category
 * dropdown reads that list as a range, and the Summary tab's By category section has one formula row per category
 * (=Setup!B<row>), ending with the Settlement payment row.
 *
 * addCategory inserts one row into each list just above "Settlement payment", in one atomic batch:
 *   1. Setup: a new row above Settlement payment, with the new name in B. The dropdown's range and every formula that
 *      points below it (Summary's Settlement payment row, anything on Trip start and Trip end) move down by themselves.
 *   2. Summary: a new row above its Settlement payment row, a copy of the row above it, so its formulas
 *      (=Setup!B<row>, SUMIFS on the Category column, share of spend, per-traveller columns) point at the new category.
 * Nothing else on the sheet changes, and no expense row is touched. Because rows move, the trip dates are found by
 * their "Trip start" label (setupDatesRange_), never at fixed cells.
 */
var CATEGORY_MAX_LEN = 30;
var CATEGORY_MAX = 30;      // categories on one sheet, Settlement payment included
var SETTLE_CATEGORY = 'Settlement payment';

/** The category name as it will be saved, or throws 'badcategory'. */
function cleanCategory_(name) {
  var n = String(name == null ? '' : name).replace(/[\u0000-\u001f\u007f]/g, ' ').replace(/\s+/g, ' ').trim();
  // letters (any script), digits, spaces and a few joiners; nothing that a sheet could read as a formula
  if (n.length < 2 || n.length > CATEGORY_MAX_LEN || /^[=+\-@]/.test(n) || !/^[\p{L}\p{N}][\p{L}\p{N} &'’,.\/()\-]*$/u.test(n)) throw new Error('badcategory');
  return n.charAt(0).toUpperCase() + n.slice(1);
}

/**
 * Where the category list is on a Setup tab, from its column B values (rows from 1): the 1-based rows of the
 * "Categories" label and of "Settlement payment", and the names in between. Null when the layout isn't there.
 */
function categoryRows_(colB) {
  var at = function (i) { return String(((colB || [])[i] || [])[0] || '').trim(); };
  var head = -1, settle = -1, names = [];
  for (var i = 0; i < (colB || []).length; i++) {
    if (head < 0) { if (at(i) === 'Categories') head = i; continue; }
    if (at(i) === SETTLE_CATEGORY) { settle = i; break; }
    if (!at(i)) return null;  // a gap: not the list we expect
    names.push(at(i));
  }
  if (head < 0 || settle < 0) return null;
  return { head: head + 1, settle: settle + 1, names: names };
}

/** The 1-based row of Summary's By category Settlement payment row, from Summary column B values. */
function summarySettleRow_(colB) {
  var at = function (i) { return String(((colB || [])[i] || [])[0] || '').trim(); };
  var inCat = false;
  for (var i = 0; i < (colB || []).length; i++) {
    if (at(i) === 'By category') inCat = true;
    else if (inCat && at(i) === SETTLE_CATEGORY) return i + 1;
  }
  return -1;
}

/**
 * The trip's start and end cells on the Setup tab ('Setup!C35:C36' on every sheet until a category is added),
 * found by the "Trip start" label so they still match after addCategory moves them down.
 */
function setupDatesRange_(sheetId) {
  try {
    var b = Sheets.Spreadsheets.Values.get(sheetId, 'Setup!B1:B120').values || [];
    for (var i = 0; i < b.length; i++) {
      if (String((b[i] || [])[0] || '').trim() === 'Trip start' && String((b[i + 1] || [])[0] || '').trim() === 'Trip end') return 'Setup!C' + (i + 1) + ':C' + (i + 2);
    }
  } catch (err) { logError_(err, { fn: 'setupDatesRange' }); }
  return 'Setup!C35:C36';
}

/** API: the trip's categories (any member; the organiser's Add a category sheet lists them). */
function getCategories(key, cred) {
  var trip = checkAccess_(key, cred);
  if (!trip.sheet) throw new Error('nosheet');
  var cat = categoryRows_(Sheets.Spreadsheets.Values.get(trip.sheet, 'Setup!B1:B120').values || []);
  if (!cat) throw new Error('nolayout');
  return JSON.stringify({ categories: cat.names });
}

/** The inbox request that sorts past expenses into a new category (JY 7 Dec 2026). It starts with "Category:" so
 * Apply now routes it to the expense task (isExpense_), and that task's prompt knows to re-tag rows, not log one. */
function categorySortText_(name) {
  return 'Category: "' + name + '" was just added to the expense sheet. Move any past expenses that clearly fit it into "' +
    name + '", and leave every other expense as it is.';
}

/**
 * API: the organiser adds a category to the trip's expense sheet. Returns the list after it.
 * sort (JY 7 Dec 2026): also re-sort past spend into it. That costs RUN_COST credit, like Apply now: the balance is
 * checked before the sheet changes ('nocredits'), then a "Category:" request is added to the inbox as from and a run
 * starts for that row only. A run already going on the trip leaves it waiting for the next Apply now (no credit taken here).
 * Without sort, or with credits off or no email sign-in, only the category is added (free) and past expenses are
 * re-tagged by hand. result.sort: Started, Queued, Failed, waiting, or '' when nothing was asked.
 */
function addCategory(key, cred, name, from, sort) {
  var trip = organiserAccess_(key, cred);
  if (!trip.sheet) throw new Error('nosheet');
  name = cleanCategory_(name);
  if (/^(settlement payment|no category)$/i.test(name)) throw new Error('takencategory');
  sort = !!sort && creditsOn_() && !!ACCESS && ACCESS.kind === 'session';
  if (sort) {
    from = String(writeAs_(from) || '').replace(/\s+/g, ' ').trim().slice(0, 40);
    if (!from) throw new Error('empty');
  }
  var lock = scriptLock_(20000);
  try {
    if (sort && !runGoing_(trip.key) && creditState_(ACCESS.email, isoDay_(new Date())).balance < RUN_COST) throw new Error('nocredits');
    var res = Sheets.Spreadsheets.Values.batchGet(trip.sheet, { ranges: ['Setup!B1:B120', 'Summary!B1:B400'] });
    var cat = categoryRows_(res.valueRanges[0].values || []);
    var sumRow = summarySettleRow_(res.valueRanges[1].values || []);
    if (!cat || sumRow < 2) throw new Error('nolayout');
    var low = name.toLowerCase();
    if (cat.names.some(function (n) { return n.toLowerCase() === low; })) throw new Error('takencategory');
    if (cat.names.length + 1 >= CATEGORY_MAX) throw new Error('toomanycategories');
    var ids = {};
    (Sheets.Spreadsheets.get(trip.sheet, { fields: 'sheets.properties' }).sheets || []).forEach(function (s) { ids[s.properties.title] = s.properties.sheetId; });
    if (ids.Setup === undefined || ids.Summary === undefined) throw new Error('nolayout');
    var at = cat.settle - 1, sAt = sumRow - 1;  // 0-based: the new rows take Settlement payment's place
    Sheets.Spreadsheets.batchUpdate({ requests: [
      { insertDimension: { range: { sheetId: ids.Setup, dimension: 'ROWS', startIndex: at, endIndex: at + 1 }, inheritFromBefore: true } },
      { updateCells: { start: { sheetId: ids.Setup, rowIndex: at, columnIndex: 1 }, rows: [{ values: [{ userEnteredValue: { stringValue: name } }] }], fields: 'userEnteredValue' } },
      { insertDimension: { range: { sheetId: ids.Summary, dimension: 'ROWS', startIndex: sAt, endIndex: sAt + 1 }, inheritFromBefore: true } },
      { copyPaste: { source: { sheetId: ids.Summary, startRowIndex: sAt - 1, endRowIndex: sAt, startColumnIndex: 0, endColumnIndex: 40 },
        destination: { sheetId: ids.Summary, startRowIndex: sAt, endRowIndex: sAt + 1, startColumnIndex: 0, endColumnIndex: 40 }, pasteType: 'PASTE_NORMAL' } }
    ] }, trip.sheet);
    tripDataStale_(trip);
    var out = { categories: cat.names.concat([name]), added: name, sort: '' };
    if (sort) out.sort = categorySort_(trip, name, from);
    return JSON.stringify(out);
  } finally {
    lock.releaseLock();
  }
}

/** Adds the "Category:" request and starts its run. Call it holding the script lock. Never throws: the category is
 * already in, so a failure here only means the request waits (or isn't there) and is re-sorted by hand. */
function categorySort_(trip, name, from) {
  try {
    var id = inboxId_(trip, true), text = categorySortText_(name);
    var now = Utilities.formatDate(new Date(), trip.tz, 'yyyy-MM-dd HH:mm');
    Sheets.Spreadsheets.Values.append({ values: [[now, from, text, 'Waiting', '', '', '']] }, id, 'Inbox!A:G',
      { valueInputOption: 'RAW', insertDataOption: 'INSERT_ROWS' });
    var mine = inboxRows_(id).filter(function (m) { return m.text === text && String(m.status).toLowerCase() === 'waiting'; });
    if (!mine.length) return 'Failed';
    var row = mine[mine.length - 1].row, texts = {};
    texts[row] = text;
    if (runGoing_(trip.key)) return 'waiting';
    return startRun_(trip, ACCESS.email, [row], true, false, texts);
  } catch (err) {
    logError_(err, { fn: 'categorySort', trip: trip.key, detail: String(err && err.message || err).slice(0, 300) });
    return 'Failed';
  }
}

/** FORMA — client intake backend.
 *
 *  REPLACE the contents of the ONE file already in your Apps Script project
 *  (normally Code.gs). Do not add this as a second file: Apps Script merges
 *  every .gs file into one scope, so a second copy declares SHEET_ID twice and
 *  nothing runs at all — every request answers with a syntax error instead.
 */

const SHEET_ID = 'PASTE_YOUR_SHEET_ID_HERE';
const ACCESS_CODE = 'FORMA-2026';   // invent your own, keep it private
const MAX_ROWS = 500;               // how many recent clients the console loads
const PHOTO_DIR = 'FORMA client photos';   // created in your Drive on the first upload
const PHOTO_MAX = 4000000;          // base64 characters, about 3MB of image
const INBOX_DIR = 'FORMA inbox';    // only used for a waiting file too big for the fast inbox

// A stamp, so you can prove which version is really live: open
// YOUR_EXEC_URL?action=version and compare. Change this string whenever you
// change anything below it, or two different versions will claim to be the
// same one. Editing code changes nothing until you Deploy again, which is the
// most common reason a fix appears to do nothing.
const BUILD = '2026-11-30-delete';

// Pasting a fresh copy of this file overwrites the two lines above, so this is
// worth stating rather than letting Google answer with a raw exception.
function configError_() {
  if (String(SHEET_ID).indexOf('PASTE_YOUR') === 0) {
    return 'SHEET_ID is still the placeholder. Put your own sheet id on that line, save, and Deploy again.';
  }
  return '';
}

// One spreadsheet handle per request.
//
// SpreadsheetApp.openById sometimes answers "You do not have permission to
// access the requested document" for a sheet this script plainly owns. It is
// Google failing for a moment, not a sharing problem, and it gets likelier the
// more requests arrive together. When the script lives in this very sheet
// (Extensions -> Apps Script) it uses it directly, with no lookup to fail;
// otherwise the lookup is tried three times. If it still fails, the answers go
// to the inbox below instead of back to the client as an error.
var book = null;
function book_() {
  if (book) return book;
  try {
    const own = SpreadsheetApp.getActiveSpreadsheet();
    if (own && own.getId() === SHEET_ID) return (book = own);
  } catch (err) {}
  var last = null;
  for (var t = 0; t < 3; t++) {
    if (t) Utilities.sleep(600 * t + Math.floor(Math.random() * 300));
    try { return (book = SpreadsheetApp.openById(SHEET_ID)); } catch (err) { last = err; }
  }
  throw last;
}

function sheet_() {
  const ss = book_();
  return ss.getSheetByName('Clients') || ss.insertSheet('Clients');
}

function json_(o) {
  return ContentService.createTextOutput(JSON.stringify(o))
    .setMimeType(ContentService.MimeType.JSON);
}

// ── The inbox ────────────────────────────────────────────────────────────────
// A waiting room for a client's answers when the sheet will not open, or is busy
// saving someone else. The client is told their file arrived — because it has —
// and the next request that does get the sheet open moves everything waiting
// into it, oldest first. The console shows waiting files too, so nothing is
// invisible in the meantime.
//
// It is the script's own property store, not a second spreadsheet: a second
// sheet is opened the same way as the first and fails at the same moment. A
// file too big for one property (about 9KB) waits as a small JSON file in Drive.
const INBOX = 'inbox:';
const INBOX_FILES = 'inboxHasFiles';
const PROP_MAX = 8000;   // bytes; Google's limit is 9KB a value

function props_() { return PropertiesService.getScriptProperties(); }
function bytes_(t) { return Utilities.newBlob(t).getBytes().length; }

function inboxDir_() {
  const it = DriveApp.getFoldersByName(INBOX_DIR);
  return it.hasNext() ? it.next() : DriveApp.createFolder(INBOX_DIR);
}

// put a submission in the inbox; true when it is safely stored
function park_(obj) {
  if (!obj.submissionId) obj.submissionId = Utilities.getUuid();
  if (!obj.parkedAt) obj.parkedAt = new Date().toISOString();
  const id = String(obj.submissionId), txt = JSON.stringify(obj);
  try {
    if (bytes_(txt) <= PROP_MAX) { props_().setProperty(INBOX + id, txt); return true; }
  } catch (err) {}
  try {
    const dir = inboxDir_(), old = dir.getFilesByName(id + '.json');
    if (old.hasNext()) old.next().setContent(txt);
    else dir.createFile(id + '.json', txt, MimeType.PLAIN_TEXT);
    props_().setProperty(INBOX_FILES, '1');
    return true;
  } catch (err) {}
  return false;
}

// everything waiting, oldest first: [{ id, obj, key } or { id, obj, file }]
function parked_() {
  const out = [], all = props_().getProperties();
  Object.keys(all).forEach(function (k) {
    if (k.indexOf(INBOX) !== 0) return;
    try { out.push({ id: k.slice(INBOX.length), key: k, obj: JSON.parse(all[k]) }); } catch (err) {}
  });
  if (all[INBOX_FILES]) {
    try {
      const files = inboxDir_().getFiles();
      while (files.hasNext()) {
        const f = files.next();
        if (f.isTrashed() || !/\.json$/.test(f.getName())) continue;
        try { out.push({ id: f.getName().replace(/\.json$/, ''), file: f, obj: JSON.parse(f.getBlob().getDataAsString()) }); } catch (err) {}
      }
    } catch (err) {}
  }
  out.sort(function (a, b) { return String(a.obj.parkedAt || '').localeCompare(String(b.obj.parkedAt || '')); });
  return out;
}

function parkedOne_(id) {
  if (!id) return null;
  const k = INBOX + id, txt = props_().getProperty(k);
  if (txt) { try { return { id: id, key: k, obj: JSON.parse(txt) }; } catch (err) { return null; } }
  if (!props_().getProperty(INBOX_FILES)) return null;
  try {
    const it = inboxDir_().getFilesByName(id + '.json');
    while (it.hasNext()) {
      const f = it.next();
      if (!f.isTrashed()) return { id: id, file: f, obj: JSON.parse(f.getBlob().getDataAsString()) };
    }
  } catch (err) {}
  return null;
}

function unpark_(item) {
  if (item.key) props_().deleteProperty(item.key);
  if (item.file) item.file.setTrashed(true);
}

// add fields to a waiting submission (a photo that arrived before the sheet did)
function patchParked_(item, fields) {
  Object.keys(fields).forEach(function (k) { item.obj[k] = fields[k]; });
  const txt = JSON.stringify(item.obj);
  if (item.file) { item.file.setContent(txt); return; }
  if (bytes_(txt) <= PROP_MAX) { props_().setProperty(item.key, txt); return; }
  // outgrew a property: move it to a file first, then drop the property
  const dir = inboxDir_();
  dir.createFile(item.id + '.json', txt, MimeType.PLAIN_TEXT);
  props_().setProperty(INBOX_FILES, '1');
  props_().deleteProperty(item.key);
}

// write one submission as a row, unless its submissionId is already there
function write_(sh, head, obj) {
  Object.keys(obj).forEach(function (k) {
    if (head.indexOf(k) === -1) { head.push(k); sh.getRange(1, head.length).setValue(k); }
  });
  if (obj.submissionId && rowOf_(sh, head, obj.submissionId)) return false;
  sh.appendRow(head.map(function (h) { return obj[h] == null ? '' : obj[h]; }));
  return true;
}

// Move everything waiting into the sheet. Caller holds the lock and the sheet.
// A failure here never costs the request that triggered it: what could not be
// moved simply waits for the next one.
function drain_(sh) {
  const items = parked_();
  if (!items.length) return 0;
  const head = head_(sh);
  var moved = 0;
  items.forEach(function (it) {
    const obj = {};
    Object.keys(it.obj).forEach(function (k) { if (k !== 'parkedAt') obj[k] = it.obj[k]; });
    write_(sh, head, obj);
    unpark_(it);
    moved++;
  });
  if (props_().getProperty(INBOX_FILES)) {
    var left = false;
    try { const f = inboxDir_().getFiles(); while (f.hasNext()) { if (!f.next().isTrashed()) { left = true; break; } } } catch (err) { left = true; }
    if (!left) props_().deleteProperty(INBOX_FILES);
  }
  return moved;
}

// Delete one client, from the console. Asked for with the access code, like
// everything else the console does. Removes their row (every row with that
// submissionId, should a duplicate ever have slipped in), anything of theirs
// still waiting in the inbox, and moves their photo folder to the Drive trash,
// where it can still be restored for 30 days. Answers deleted: n so the console
// can tell a real delete from an older deployment that ignored the request.
function delete_(id) {
  if (!id) return { ok: false, error: 'No client id.' };
  const lock = LockService.getScriptLock();
  if (!lock.tryLock(20000)) return { ok: false, error: 'Busy saving a client. Try again in a moment.' };
  try {
    var removed = 0, folder = '';
    const waiting = parkedOne_(id);
    if (waiting) { folder = String(waiting.obj.photosFolder || ''); unpark_(waiting); removed++; }

    const sh = sheet_(), head = head_(sh);
    const idCol = head.indexOf('submissionId') + 1, fCol = head.indexOf('photosFolder') + 1;
    const rows = sh.getLastRow();
    if (idCol && rows >= 2) {
      const ids = sh.getRange(2, idCol, rows - 1, 1).getValues();
      for (var i = ids.length - 1; i >= 0; i--) {      // bottom up, so row numbers stay true
        if (String(ids[i][0]) !== id) continue;
        if (fCol && !folder) folder = String(sh.getRange(i + 2, fCol).getValue() || '');
        sh.deleteRow(i + 2);
        removed++;
      }
    }
    if (!removed) return { ok: false, error: 'Client not found. It may already have been deleted.' };

    var photos = false;
    const m = folder.match(/folders\/([A-Za-z0-9_-]+)/);
    if (m) { try { DriveApp.getFolderById(m[1]).setTrashed(true); photos = true; } catch (err) {} }
    return { ok: true, deleted: removed, photosTrashed: photos };
  } finally {
    lock.releaseLock();
  }
}

// Can be run from the editor (or put on a timer) to empty the inbox by hand.
// Nothing needs it: every client who sends and every time you open the console
// empties it already.
function drainInbox() {
  const lock = LockService.getScriptLock();
  if (!lock.tryLock(30000)) return 'busy';
  try { const n = drain_(sheet_()); Logger.log('Moved ' + n + ' waiting file(s) into the sheet.'); return n; }
  finally { lock.releaseLock(); }
}

// answers saved in the inbox count as delivered; only if even that fails is the
// client asked to send again
function parkOrBusy_(obj, err) {
  if (park_(obj)) return json_({ ok: true, parked: true });
  return json_({ ok: false, retry: true, error: err ? String(err) : 'Busy saving another client. Sending again.' });
}

// header row, extended on the right if this key has never been seen
function head_(sh) {
  if (sh.getLastRow() === 0) sh.appendRow(['submittedAt', 'fullName', 'phone']);
  return sh.getRange(1, 1, 1, sh.getLastColumn()).getValues()[0];
}

function colOf_(sh, head, key) {
  var i = head.indexOf(key);
  if (i === -1) { head.push(key); i = head.length - 1; sh.getRange(1, i + 1).setValue(key); }
  return i + 1;
}

// which row holds this submission, or 0
function rowOf_(sh, head, id) {
  const idCol = head.indexOf('submissionId') + 1;
  const rows = sh.getLastRow();
  if (idCol < 1 || !id || rows < 2) return 0;
  const seen = sh.getRange(2, idCol, rows - 1, 1).getValues();
  for (var i = 0; i < seen.length; i++) {
    if (String(seen[i][0]) === String(id)) return i + 2;
  }
  return 0;
}

// one folder for everyone, one subfolder per client
function folder_(name) {
  const it = DriveApp.getFoldersByName(PHOTO_DIR);
  const root = it.hasNext() ? it.next() : DriveApp.createFolder(PHOTO_DIR);
  const sub = root.getFoldersByName(name);
  return sub.hasNext() ? sub.next() : root.createFolder(name);
}

// where a submission is now: its row in the sheet, or waiting in the inbox
function locate_(id) {
  try {
    const sh = sheet_(), head = head_(sh), row = rowOf_(sh, head, id);
    if (row) return { sh: sh, row: row };
  } catch (err) {}
  const item = parkedOne_(id);
  return item ? { item: item } : null;
}

// A photo from the form. doPost is deliberately unauthenticated — the form is
// public — so a file is only accepted when its submissionId is already known:
// a row in the sheet, or a file waiting in the inbox. Without that check anyone
// holding the URL could fill your Drive.
//
// The submission is waited for rather than demanded. The form cannot tell when
// this script finished saving it — Google answers with a redirect the browser
// usually refuses to let the page read — so the photos leave at the same moment
// as the answers. Refusing them outright threw all four away.
function photo_(obj) {
  const slots = { front: 1, back: 1, side: 1, inbody: 1 };
  const slot = String(obj.slot || '');
  if (!slots[slot]) return json_({ ok: false, error: 'Unknown slot.' });
  const data = String(obj.data || '');
  if (!data || data.length > PHOTO_MAX) return json_({ ok: false, error: 'Bad photo size.' });
  const id = String(obj.submissionId || '');

  // no lock while waiting: the submission we are waiting for needs it to be saved
  var found = null;
  for (var t = 0; t < 8 && !found; t++) {
    if (t) Utilities.sleep(1500);
    found = locate_(id);
  }
  if (!found) return json_({ ok: false, error: 'No such submission.', retry: true });

  const lock = LockService.getScriptLock();
  if (!lock.tryLock(20000)) return json_({ ok: false, retry: true, error: 'Busy. Sending again.' });
  try {
    // look again under the lock: the inbox may have been emptied meanwhile
    found = locate_(id);
    if (!found) return json_({ ok: false, error: 'No such submission.', retry: true });

    const who = String(obj.fullName || 'client').replace(/[\\/:*?"<>|]/g, ' ').trim() || 'client';
    const dir = folder_(who + ' - ' + id.slice(0, 8));
    const name = slot + '.jpg';
    const old = dir.getFilesByName(name);
    while (old.hasNext()) old.next().setTrashed(true);   // a re-send replaces
    const blob = Utilities.newBlob(Utilities.base64Decode(data), obj.mime || 'image/jpeg', name);
    const file = dir.createFile(blob);

    const key = 'photo' + slot.charAt(0).toUpperCase() + slot.slice(1);
    if (found.row) {
      const head = head_(found.sh);
      found.sh.getRange(found.row, colOf_(found.sh, head, key)).setValue(file.getId());
      found.sh.getRange(found.row, colOf_(found.sh, head, 'photosFolder')).setValue(dir.getUrl());
    } else {
      // the answers are still in the inbox: the photo rides along into the sheet
      const add = {}; add[key] = file.getId(); add.photosFolder = dir.getUrl();
      patchParked_(found.item, add);
    }
    return json_({ ok: true, id: file.getId() });
  } catch (err) {
    return json_({ ok: false, retry: true, error: String(err) });
  } finally {
    lock.releaseLock();
  }
}

// RUN THIS ONCE, from the editor, after pasting the code.
//
// Writing to Drive needs a permission the script did not have before, and a web
// app request can never ask you for it — it just fails with "you do not have
// permission to call DriveApp". Only running a function here brings up the
// consent screen. Pick authorizeDrive in the dropdown, press Run, and approve;
// the permission list must mention Google Drive. It creates a folder and throws
// it away, so nothing is left behind.
function authorizeDrive() {
  const probe = DriveApp.createFolder('FORMA permission check');
  probe.setTrashed(true);
  const dir = folder_('__authorised__');
  dir.setTrashed(true);
  Logger.log('Drive is authorised. Photos will be stored in: ' + PHOTO_DIR);
  return 'ok';
}

function doPost(e) {
  var obj = null;
  try { obj = JSON.parse(e.postData.contents); }
  catch (err) { return json_({ ok: false, error: String(err) }); }

  // photos do their own locking, and must not hold it while they wait
  if (obj && obj.action === 'photo') {
    try { return photo_(obj); }
    catch (err) { return json_({ ok: false, retry: true, error: String(err) }); }
  }

  const bad = configError_();
  if (bad) return json_({ ok: false, error: bad });

  // Someone else is being saved: rather than make this client wait, or fail,
  // their answers go to the inbox and are told they arrived.
  const lock = LockService.getScriptLock();
  if (!lock.tryLock(10000)) return parkOrBusy_(obj);
  try {
    var sh = null;
    try { sh = sheet_(); } catch (err) { return parkOrBusy_(obj, err); }

    // anything waiting goes in first, so the sheet stays in the order people sent
    try { drain_(sh); } catch (err) {}

    // the form gives every file a submissionId, so a retry or a double tap
    // can never write the same client twice
    const head = head_(sh);
    if (!write_(sh, head, obj)) return json_({ ok: true, duplicate: true });
    return json_({ ok: true });
  } catch (err) {
    return parkOrBusy_(obj, err);
  } finally {
    lock.releaseLock();
  }
}

function doGet(e) {
  const p = e.parameter || {};
  function out(o) {
    if (p.callback) {
      return ContentService.createTextOutput(p.callback + '(' + JSON.stringify(o) + ')')
        .setMimeType(ContentService.MimeType.JAVASCRIPT);
    }
    return json_(o);
  }
  try {
    return get_(p, out);
  } catch (err) {
    // without this, a script error answers with Google's own HTML page, and the
    // console can only report it as a sharing problem, which it is not
    return out({ ok: false, error: String(err) });
  }
}

function get_(p, out) {
  // deliberately before the access-code check: a build stamp is not a secret,
  // and being able to ask a deployment what it is saves an hour of guessing
  if (p.action === 'version') {
    // Drive is a separate hurdle from deploying: the code can be live and still
    // unauthorised, in which case photos fail here and nowhere else. Asking in a
    // try/catch reports it without being able to break anything.
    var drive = false, why = '';
    try { DriveApp.getRootFolder().getId(); drive = true; }
    catch (err) { why = String(err); }
    var sheetOk = false, sheetWhy = configError_();
    if (!sheetWhy) {
      try { sheet_().getLastRow(); sheetOk = true; }
      catch (err2) { sheetWhy = String(err2); }
    }
    var waiting = -1;
    try { waiting = parked_().length; } catch (err3) {}
    return out({ ok: true, build: BUILD, drive: drive, driveError: why,
      sheet: sheetOk, sheetError: sheetWhy, inbox: waiting });
  }

  if (String(p.code) !== ACCESS_CODE) return out({ ok: false, error: 'Wrong access code.' });

  // A client photo, for the console. The files stay private in your Drive —
  // nothing is shared by link — so your access code is the only way to see them.
  if (p.action === 'photo') {
    try {
      const file = DriveApp.getFileById(String(p.id));
      var blob = null;
      if (p.size === 'thumb') { try { blob = file.getThumbnail(); } catch (er) { blob = null; } }
      if (!blob) blob = file.getBlob();
      return out({ ok: true, mime: blob.getContentType(),
        data: Utilities.base64Encode(blob.getBytes()) });
    } catch (err) {
      return out({ ok: false, error: 'Photo not found.' });
    }
  }

  if (p.action === 'delete') return out(delete_(String(p.id || '')));

  const sh = sheet_();

  // opening the console empties the inbox too
  const lock = LockService.getScriptLock();
  if (lock.tryLock(5000)) {
    try { drain_(sh); } catch (err) {} finally { lock.releaseLock(); }
  }

  // A cell is never worth more than this to the console. The longest answer the
  // form can send is 2000 characters, so real data is untouched — but an older
  // deployment used to write whole base64 photos into the sheet, and 16 of those
  // turned one client list into a 2.9MB download that failed intermittently.
  const CELL_MAX = 4000;
  const cell = function (v) {
    var t = (v instanceof Date) ? v.toISOString() : String(v == null ? '' : v);
    return t.length > CELL_MAX ? t.slice(0, CELL_MAX) + '…' : t;
  };

  const n = sh.getLastRow();
  var clients = [];
  if (n >= 2) {
    const cols = sh.getLastColumn();
    const head = sh.getRange(1, 1, 1, cols).getValues()[0];
    const start = Math.max(2, n - MAX_ROWS + 1);
    const values = sh.getRange(start, 1, n - start + 1, cols).getValues();
    clients = values.map(function (r) {
      const o = {};
      head.forEach(function (h, i) { o[h] = cell(r[i]); });
      return o;
    });
  }

  // anything still waiting (the sheet was busy just now) is shown anyway
  var waiting = [];
  try { waiting = parked_(); } catch (err) {}
  const have = {};
  var extra = 0;
  clients.forEach(function (c) { if (c.submissionId) have[c.submissionId] = 1; });
  waiting.forEach(function (it) {
    if (have[it.id]) return;
    const o = {};
    Object.keys(it.obj).forEach(function (k) { if (k !== 'parkedAt') o[k] = cell(it.obj[k]); });
    o._parked = '1';      // the console marks it "waiting"
    clients.push(o);
    extra++;
  });

  return out({ ok: true, clients: clients, total: Math.max(0, n - 1) + extra });
}

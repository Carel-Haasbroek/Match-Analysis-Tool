'use strict';
/*
 * A notes folder you can actually open.
 *
 * The renderer still sees the same flat key/value store it always has, so app.js
 * needs no knowledge of any of this. What changes is the shape on disk: instead of
 * base64-named blobs in AppData, each session is a folder holding a small readable
 * session.json, its summary as markdown, and its drawings as real PNG files.
 *
 *   <root>/
 *     paths.json                  key -> folder: a cache, rebuilt by scanning
 *     library.<author>.json       the session index, one per coach
 *     Competition 2026/           a group folder, mirroring the app's folders
 *       Joe_1/
 *         notes.joe-7f3a.json     only this coach's app ever writes this file
 *         notes.joe-2b91.json     another coach's, sitting alongside
 *         deleted.joe-7f3a.json   note ids this coach removed
 *         summary.joe-7f3a.md
 *         trash.joe-7f3a.json     deleted notes, kept
 *         session.json            written before this, still read
 *         drawings/
 *           1788593316500-jt19c.png
 *
 * One file per coach is what makes a vault safe to share through Google Drive or
 * Dropbox. Two machines never write the same file, so the sync tool has nothing to
 * conflict over; everyone's files are unioned on read instead. A note or comment
 * belongs to whoever's file it is in, recorded as `by` so the split survives a round
 * trip through the renderer, which only ever sees one merged list.
 *
 * Writes go through a temp file and a rename, as before: an interrupted write can
 * never truncate a session.
 */

const fs = require('fs');
const path = require('path');

const INDEX_KEY = 'vnotes:index';
const PREFS_KEY = 'vnotes:prefs';
const SUMMARY_PREFIX = 'vnotes:summary:';
const SUMMARIES_PREFIX = 'vnotes:summaries:';
const TRASH_PREFIX = 'vnotes:trash:';

/* data:image/png;base64,.... */
const DATA_URL = /^data:image\/(png|jpeg|jpg|webp);base64,([A-Za-z0-9+/=]+)$/;

/* One coach's files. The patterns are loose on purpose: Drive and Dropbox fork a file
   they cannot merge into "notes.joe (Joe's conflicted copy 2026-09-05).json", and a
   fork that is never read is work that has quietly vanished. Adopting them costs
   nothing - they merge by id like any other author's file. */
const NOTES_FILE = /^notes\..+\.json$/i;
const DELETED_FILE = /^deleted\..+\.json$/i;
const LIBRARY_FILE = /^library\..+\.json$/i;
const SUMMARY_FILE = /^summary\..+\.md$/i;
const TRASH_FILE = /^trash\..+\.json$/i;

/*
 * Small lists of records that each have an id - a session's clips, and later a match's
 * videos and cuts. Notes are merged by id with tombstones for deletions; these follow
 * the same one-file-per-coach rule, so a shared vault stays conflict-free:
 *
 *   clips.<coach>.json  { key, author, saved,
 *                         records: { clips: [ { id, ..., updated, by } ] },
 *                         removed: { clips: [ { id, at } ] } }
 *
 * Reading merges every coach's file: per id the newest `updated` wins, and a deletion
 * hides a record unless it was edited after the deletion. Writing puts only what this
 * coach created, changed or removed into this coach's own file - a record somebody else
 * made, left alone, is never copied into yours. Nothing is ever deleted from disk; a
 * "removed" record is only hidden by a tombstone.
 *
 * Each family names its collections and how to order them. The renderer sees one
 * object of arrays, { clips: [...] }, in and out.
 */
const RECORD_FAMILIES = [
  {
    kind: 'clips',
    prefix: 'vnotes:clips:',
    file: /^clips\..+\.json$/i,
    sets: { clips: (a, b) => (a.start || 0) - (b.start || 0) || String(a.id).localeCompare(String(b.id)) }
  }
];

function familyOf(key){
  for (const f of RECORD_FAMILIES) if (key.startsWith(f.prefix)) return f;
  return null;
}
function isRecordFile(name){
  return RECORD_FAMILIES.some((f) => f.file.test(name));
}

/* newer edit wins; on an exact tie the larger coach name does, so every machine picks
   the same one */
function newerRecord(a, b){
  const au = a.updated || 0, bu = b.updated || 0;
  if (au !== bu) return au > bu;
  return String(a.by || '') > String(b.by || '');
}

/* the same sort order of keys regardless of how a record was built, so two records can
   be compared as text */
function stableJson(v){
  return JSON.stringify(v, (k, x) => {
    if (!x || typeof x !== 'object' || Array.isArray(x)) return x;
    const o = {};
    for (const kk of Object.keys(x).sort()) o[kk] = x[kk];
    return o;
  });
}
function bare(r){
  const o = Object.assign({}, r);
  delete o.updated;
  delete o.by;
  return o;
}
function sameRecord(a, b){ return stableJson(bare(a)) === stableJson(bare(b)); }

/*
 * One collection, merged across coaches. recordLists and tombstoneLists are arrays of
 * arrays, one per file. Pure, so the rule can be tested without a folder.
 */
function mergeRecords(recordLists, tombstoneLists, sort){
  const best = new Map();
  for (const list of recordLists){
    if (!Array.isArray(list)) continue;
    for (const r of list){
      if (!r || typeof r.id === 'undefined') continue;
      const have = best.get(r.id);
      if (!have || newerRecord(r, have)) best.set(r.id, r);
    }
  }
  const gone = goneTimes(tombstoneLists);
  const out = [];
  for (const r of best.values()){
    const g = gone.get(r.id);
    if (g !== undefined && g >= (r.updated || 0)) continue;
    out.push(Object.assign({}, r));
  }
  if (sort) out.sort(sort);
  return out;
}

/* id -> the latest moment anybody deleted it */
function goneTimes(tombstoneLists){
  const gone = new Map();
  for (const list of tombstoneLists){
    if (!Array.isArray(list)) continue;
    for (const t of list){
      if (!t || typeof t.id === 'undefined') continue;
      gone.set(t.id, Math.max(gone.get(t.id) || 0, t.at || 0));
    }
  }
  return gone;
}

function listDir(dir){
  try { return fs.readdirSync(dir); } catch (e) { return []; }
}

function parseJson(buf){
  if (!buf) return null;
  try { return JSON.parse(buf.toString('utf8')); } catch (e) { return null; }
}

/*
 * Union several coaches' note lists. Matches on note id and merges comment threads by
 * comment id, which is the same rule the renderer's own mergeNoteLists applies to an
 * imported file - the two are deliberate mirrors of each other, kept apart only
 * because app.js is a plain browser script with no require.
 *
 * A file may hold a stub: { id, time, comments } for a note someone else created that
 * this coach commented on. Whichever copy is seen first, the full note fills in the
 * fields the stub does not carry.
 */
function unionNotes(lists){
  const byId = new Map();
  for (const list of lists){
    if (!Array.isArray(list)) continue;
    for (const n of list){
      if (!n || typeof n.id === 'undefined') continue;
      const have = byId.get(n.id);
      if (!have){ byId.set(n.id, Object.assign({}, n)); continue; }

      const seen = new Set((have.comments || []).map((c) => c && c.id));
      const merged = (have.comments || []).slice();
      for (const c of (n.comments || [])){
        if (c && !seen.has(c.id)){ merged.push(c); seen.add(c.id); }
      }
      if (merged.length) have.comments = merged;

      for (const k of Object.keys(n)){
        if (k === 'comments') continue;
        if (have[k] === undefined) have[k] = n[k];
      }
    }
  }
  const out = Array.from(byId.values());
  out.sort((a, b) => (a.time || 0) - (b.time || 0));
  return out;
}

function safeSegment(s){
  /* Windows forbids these outright; control codes are dropped rather than turned
     into spaces. Hyphens and spaces are legal and kept - a readable name is worth
     more here than a slug. */
  var FORBIDDEN = '\\/:*?\"<>|';
  var str = String(s || ''), out = '';
  for (var i = 0; i < str.length; i++){
    var ch = str.charAt(i);
    if (str.charCodeAt(i) < 32) continue;
    out += FORBIDDEN.indexOf(ch) >= 0 ? ' ' : ch;
  }
  return out
    .replace(/\s+/g, ' ')
    .replace(/^\.+/, '')          /* a leading dot hides the folder */
    .replace(/[. ]+$/, '')          /* Windows drops trailing dots and spaces */
    .trim()
    .slice(0, 80) || 'session';
}

function writeAtomic(file, data){
  fs.mkdirSync(path.dirname(file), { recursive: true });
  const tmp = file + '.' + process.pid + '.tmp';
  fs.writeFileSync(tmp, data);
  fs.renameSync(tmp, file);
}

/* A path that exists but cannot be written to - a Drive/Dropbox folder shared as
   Viewer refuses every write, and only a directory check means anything, since a
   write is always "new file, then rename" into somewhere that may not exist yet.
   fs.accessSync(dir, W_OK) is not trustworthy here: on Windows it does not evaluate
   an NTFS deny-ACE on a directory the way the real write APIs do, so it reports a
   locked Drive/Dropbox folder as writable. A real probe write is the only check that
   agrees with what actually happens when this app tries to save. */
function writableDir(dir){
  const probe = path.join(dir, '.vn-write-check.' + process.pid + '.tmp');
  try { fs.writeFileSync(probe, ''); }
  catch (e) { return false; }
  try { fs.unlinkSync(probe); } catch (e) {}
  return true;
}

function readIfPresent(file){
  try { return fs.readFileSync(file); } catch (e) { return null; }
}

class FolderStore {
  constructor(root, author){
    this.root = root;
    fs.mkdirSync(this.root, { recursive: true });
    this.pathsFile = path.join(this.root, 'paths.json');
    this.paths = this._readPaths();
    /* key -> any further folders holding the same session; see rescan */
    this.extra = {};
    this.others = this._readOthers();
    /* Until the renderer says who is here, writes land in a neutral file rather than
       being guessed at. It sends the name at boot, before anything can be saved. */
    this.author = author || 'me';
    this.rescan();
  }

  setAuthor(author){ if (author) this.author = safeSegment(author); }

  _mine(kind, ext){ return kind + '.' + this.author + (ext || '.json'); }

  /*
   * paths.json is a cache, not the truth. A coach sharing a vault writes their own
   * copy of it, so trusting it would hide sessions another coach created - the folders
   * are there, but this machine's index has never heard of them. Reading the key out
   * of the files themselves cannot go stale.
   */
  rescan(){
    const found = {};
    const walk = (dir, rel) => {
      for (const name of listDir(dir)){
        if (name === 'drawings' || name === 'other') continue;
        const full = path.join(dir, name);
        let st;
        try { st = fs.statSync(full); } catch (e) { continue; }
        if (!st.isDirectory()) continue;
        const childRel = rel ? rel + path.sep + name : name;
        const key = this._keyInFolder(full);
        if (key) (found[key] = found[key] || []).push(childRel);
        walk(full, childRel);
      }
    };
    walk(this.root, '');

    /*
     * Two folders can hold the same key - a vault copied by hand, or a folder moved
     * while another copy stayed behind. This used to keep whichever was walked last
     * and say nothing, so the notes in the other one sat on disk and invisible.
     * Everything is kept now: paths is where writes go, extra is what else is read.
     */
    this.extra = {};
    let changed = false;
    for (const key of Object.keys(found)){
      const rels = found[key];
      /* keep writing where this store already wrote, so a rescan never moves it */
      const canonical = rels.indexOf(this.paths[key]) >= 0 ? this.paths[key] : rels[0];
      if (this.paths[key] !== canonical){ this.paths[key] = canonical; changed = true; }
      const others = rels.filter((r) => r !== canonical);
      if (others.length) this.extra[key] = others;
    }
    /* a folder that has gone stops being claimed, but nothing on disk is touched */
    for (const key of Object.keys(this.paths)){
      if (!fs.existsSync(path.join(this.root, this.paths[key]))){
        delete this.paths[key]; changed = true;
      }
    }
    if (changed){ try { this._savePaths(); } catch (e) {} }
  }

  /* ---------- folders you made, as opposed to sessions ---------- */

  /*
   * A folder used to exist only as a property on a library entry, so an empty one had
   * nowhere to live and vanished on the next read. These work on the directories
   * themselves, which is what makes "create a folder" mean anything.
   *
   * Paths are the app's own shape - "Competition 2026/Nationals" - not the platform's.
   */
  folders(){
    const out = [];
    const walk = (dir, rel) => {
      for (const name of listDir(dir)){
        if (name === 'drawings' || name === 'other') continue;
        const full = path.join(dir, name);
        let st;
        try { st = fs.statSync(full); } catch (e) { continue; }
        if (!st.isDirectory()) continue;
        if (this._keyInFolder(full)) continue;        /* a session, not a folder */
        const childRel = rel ? rel + '/' + name : name;
        out.push(childRel);
        walk(full, childRel);
      }
    };
    walk(this.root, '');
    return out.sort();
  }

  /* Same folders as folders(), each with whether this coach can write into it right
     now - a Viewer-only Drive/Dropbox share reads fine but throws on every write. */
  folderAccess(){
    const out = {};
    this.folders().forEach((rel) => { out[rel] = writableDir(this._groupPath(rel)); });
    return out;
  }

  _groupPath(rel){
    const parts = String(rel || '').split('/')
      .map((x) => x.trim()).filter(Boolean).map(safeSegment);
    return parts.length ? path.join(this.root, ...parts) : null;
  }

  createFolder(rel){
    const dir = this._groupPath(rel);
    if (!dir) return false;
    try { fs.mkdirSync(dir, { recursive: true }); return true; } catch (e) { return false; }
  }

  renameFolder(from, to){
    const src = this._groupPath(from), dst = this._groupPath(to);
    if (!src || !dst || src === dst) return false;
    if (!fs.existsSync(src) || fs.existsSync(dst)) return false;
    try {
      fs.mkdirSync(path.dirname(dst), { recursive: true });
      fs.renameSync(src, dst);
    } catch (e) { return false; }
    this.rescan();                       /* the sessions inside moved with it */
    return true;
  }

  /* Only when there is no session anywhere inside. Removing a folder must never be a
     roundabout way of deleting notes - what goes is empty directories and stray files. */
  removeFolder(rel){
    const dir = this._groupPath(rel);
    if (!dir || !fs.existsSync(dir)) return false;
    if (this._holdsSession(dir)) return false;
    try { fs.rmSync(dir, { recursive: true, force: true }); } catch (e) { return false; }
    this.rescan();
    return true;
  }

  _holdsSession(dir){
    if (this._keyInFolder(dir)) return true;
    for (const name of listDir(dir)){
      const full = path.join(dir, name);
      try {
        if (fs.statSync(full).isDirectory() && this._holdsSession(full)) return true;
      } catch (e) {}
    }
    return false;
  }

  /* ---------- what a move between vaults needs ---------- */

  /* Where a session's folder is, for a copy that has to take every coach's file. */
  sessionPath(key){ return this._existingDir(key); }

  /* A session with no folder yet - brand new, nothing saved - is not "not writable",
     it just has nowhere on disk to check yet. Falls back to the vault root, which is
     where its folder would actually be created. */
  sessionWritable(key){
    return writableDir(this.sessionPath(key) || this.root);
  }

  /* A free directory for a session arriving from elsewhere, under an optional group. */
  freeSessionPath(name, groupPath){
    const base = safeSegment(name || 'session');
    const group = this._groupPath(groupPath);
    const parent = group || this.root;
    let rel = base, n = 2;
    while (fs.existsSync(path.join(parent, rel))) rel = base + ' (' + (n++) + ')';
    return path.join(parent, rel);
  }

  _keyInFolder(dir){
    const names = listDir(dir);
    for (const n of names){
      /* a clips or match file carries its session's key too, so a folder that holds
         only those is still recognised as that session rather than as a plain folder */
      if (n !== 'session.json' && !NOTES_FILE.test(n) && !isRecordFile(n)) continue;
      const doc = parseJson(readIfPresent(path.join(dir, n)));
      if (doc && doc.key) return doc.key;
    }
    return null;
  }

  _readOthers(){
    const dir = path.join(this.root, 'other');
    const out = {};
    let names;
    try { names = fs.readdirSync(dir); } catch (e) { return out; }
    const raw = readIfPresent(path.join(dir, '.keys.json'));
    if (raw){ try { return JSON.parse(raw.toString('utf8')); } catch (e) {} }
    for (const n of names){ if (n.endsWith('.json') && n !== '.keys.json') out[n.slice(0, -5)] = n; }
    return out;
  }

  _readPaths(){
    const raw = readIfPresent(this.pathsFile);
    if (!raw) return {};
    try { return JSON.parse(raw.toString('utf8')); } catch (e) { return {}; }
  }
  _savePaths(){ writeAtomic(this.pathsFile, JSON.stringify(this.paths, null, 2)); }

  /* ---------- where a session lives ---------- */

  /* Folder names come from the session's display name, but the mapping is recorded
     rather than recomputed: a rename must not orphan the notes already on disk. */
  sessionDir(key, hint){
    if (this.paths[key]) return path.join(this.root, this.paths[key]);

    const base = safeSegment(hint || key.replace(/^vnotes:/, ''));
    let rel = base, n = 2;
    const taken = new Set(Object.values(this.paths));
    while (taken.has(rel) || fs.existsSync(path.join(this.root, rel))){
      rel = base + ' (' + (n++) + ')';
    }
    this.paths[key] = rel;
    this._savePaths();
    return path.join(this.root, rel);
  }

  /* Move a session's folder, which is how grouping is applied on disk. */
  moveSession(key, groupPath){
    const cur = this.paths[key];
    if (!cur) return false;
    const name = path.basename(cur);
    /* Drop empty segments BEFORE sanitising: safeSegment turns '' into 'session',
       so sanitising first would give an empty group path a folder of that name. */
    const relGroup = (groupPath || '')
      .split('/')
      .map(function(x){ return x.trim(); })
      .filter(Boolean)
      .map(safeSegment)
      .join(path.sep);
    let rel = relGroup ? path.join(relGroup, name) : name;
    if (rel === cur) return true;

    let target = path.join(this.root, rel), n = 2;
    while (fs.existsSync(target)){
      rel = relGroup ? path.join(relGroup, name + ' (' + n + ')') : name + ' (' + n + ')';
      target = path.join(this.root, rel);
      n++;
    }
    fs.mkdirSync(path.dirname(target), { recursive: true });
    try { fs.renameSync(path.join(this.root, cur), target); }
    catch (e) { return false; }
    this.paths[key] = rel;
    this._savePaths();
    return true;
  }

  /* ---------- the key/value face the renderer sees ---------- */

  get(key){
    if (key === INDEX_KEY) return this._readLibrary();
    if (key === PREFS_KEY) return this._readJsonFile('prefs.json');

    if (key.startsWith(SUMMARY_PREFIX)){
      const dirs = this._allDirs(key.slice(SUMMARY_PREFIX.length));
      if (!dirs.length) return null;
      return this._readSummaryAcross(dirs);
    }

    if (key.startsWith(SUMMARIES_PREFIX)){
      const dirs = this._allDirs(key.slice(SUMMARIES_PREFIX.length));
      if (!dirs.length) return null;
      return this._readAllSummaries(dirs);
    }

    const fam = familyOf(key);
    if (fam) return this._getRecords(fam, key.slice(fam.prefix.length));

    if (key.startsWith(TRASH_PREFIX)){
      const dirs = this._allDirs(key.slice(TRASH_PREFIX.length));
      if (!dirs.length) return null;
      const all = [];
      for (const dir of dirs) for (const name of listDir(dir)){
        if (name !== 'trash.json' && !TRASH_FILE.test(name)) continue;
        const list = parseJson(readIfPresent(path.join(dir, name)));
        if (Array.isArray(list)) for (const item of list) all.push(item);
      }
      if (!all.length) return null;
      all.sort((a, b) => (b.deleted || 0) - (a.deleted || 0));
      return JSON.stringify(all);
    }

    /* a session's notes, or a plain value stored under an unrecognised key */
    const dirs = this._allDirs(key);
    if (!dirs.length){
      const other = readIfPresent(this._otherFile(key));
      return other ? other.toString('utf8') : null;
    }
    const notes = this._readNotesAcross(dirs);
    if (!notes) return null;
    return JSON.stringify(this._inlineImages(dirs, notes));
  }

  /*
   * Every coach's file in this session, unioned, with anyone's deletions honoured -
   * across every folder that holds the session, for the same reason it is across every
   * coach: a file nobody reads is work that has quietly vanished.
   */
  _readNotesAcross(dirs){
    const lists = [];
    const gone = new Set();
    let any = false;

    for (const dir of dirs){
      const legacy = parseJson(readIfPresent(path.join(dir, 'session.json')));
      if (legacy){ lists.push(legacy.notes || []); any = true; }

      for (const name of listDir(dir)){
        if (!NOTES_FILE.test(name)) continue;
        const doc = parseJson(readIfPresent(path.join(dir, name)));
        if (!doc) continue;
        lists.push(Array.isArray(doc) ? doc : (doc.notes || []));
        any = true;
      }
      for (const id of this._tombstones(dir)) gone.add(id);
    }
    if (!any) return null;

    const merged = unionNotes(lists);
    return gone.size ? merged.filter((n) => !gone.has(n.id)) : merged;
  }

  _readNotes(dir){ return this._readNotesAcross([dir]); }

  /* ---------- record sets: clips now, a match's videos and cuts later ---------- */

  /* Every coach's file, merged. `any` says whether a file of this family exists at all,
     so an empty list can be told from a session that has never had one. */
  _readRecordsAcross(fam, dirs){
    const names = Object.keys(fam.sets);
    const recs = {}, tombs = {};
    for (const n of names){ recs[n] = []; tombs[n] = []; }
    let any = false;

    for (const dir of dirs){
      for (const file of listDir(dir)){
        if (!fam.file.test(file)) continue;
        const doc = parseJson(readIfPresent(path.join(dir, file)));
        if (!doc) continue;
        any = true;
        for (const n of names){
          if (doc.records && Array.isArray(doc.records[n])) recs[n].push(doc.records[n]);
          if (doc.removed && Array.isArray(doc.removed[n])) tombs[n].push(doc.removed[n]);
        }
      }
    }
    const merged = {}, gone = {};
    for (const n of names){
      merged[n] = mergeRecords(recs[n], tombs[n], fam.sets[n]);
      gone[n] = goneTimes(tombs[n]);
    }
    return { merged, gone, any };
  }

  _getRecords(fam, sessionKey){
    const dirs = this._allDirs(sessionKey);
    if (!dirs.length) return null;
    const r = this._readRecordsAcross(fam, dirs);
    return r.any ? JSON.stringify(r.merged) : null;
  }

  /*
   * What a save sends is what changed, not the list it was working from:
   *
   *   { clips: [ ...records that are new or edited... ],
   *     removed: { clips: [ ...ids the person deleted... ] } }
   *
   * That is the whole contract, and it is what keeps a shared vault safe. A window that
   * has been open for an hour holds an hour-old copy of the list; if saving sent the
   * list, then saving one rename would delete whatever another coach added meanwhile and
   * bring back whatever they deleted. Sending only the change means a record nobody
   * touched is never rewritten, never deleted and never resurrected by someone else's
   * save, and the merge on read does the rest.
   *
   * Each new or edited record is stamped with who and when, and goes into this coach's
   * file only. A record that is already exactly as sent is left alone, and a save that
   * changes nothing does not touch the disk at all.
   */
  _writeRecords(fam, sessionKey, incoming){
    const dirs = this._allDirs(sessionKey);
    const before = this._readRecordsAcross(fam, dirs);
    const writeDir = dirs.length ? dirs[0] : null;
    const mineName = this._mine(fam.kind);
    const mine = (writeDir && parseJson(readIfPresent(path.join(writeDir, mineName)))) || {};

    const records = {}, removed = {};
    for (const n of Object.keys(fam.sets)){
      records[n] = (mine.records && Array.isArray(mine.records[n])) ? mine.records[n].slice() : [];
      removed[n] = (mine.removed && Array.isArray(mine.removed[n])) ? mine.removed[n].slice() : [];
    }

    const now = Date.now();
    let changed = false;
    const removals = (incoming.removed && typeof incoming.removed === 'object') ? incoming.removed : {};

    for (const n of Object.keys(fam.sets)){
      const have = new Map(before.merged[n].map((r) => [r.id, r]));
      const goneAt = new Map(before.gone[n]);

      /* deletions first, so an id that is both removed and sent comes out as sent */
      if (Array.isArray(removals[n])){
        for (const id of removals[n]){
          const was = have.get(id);
          if (!was) continue;                                  /* not there to remove */
          const at = Math.max(now, (was.updated || 0) + 1);
          removed[n] = removed[n].filter((t) => t && t.id !== id);
          removed[n].push({ id, at });
          goneAt.set(id, at);
          have.delete(id);
          changed = true;
        }
      }

      if (!Array.isArray(incoming[n])) continue;
      for (const r of incoming[n]){
        if (!r || typeof r.id === 'undefined') continue;
        const was = have.get(r.id);
        if (was && sameRecord(was, r)) continue;               /* already exactly this */

        /* newer than the version it replaces and than any deletion of it, so an edit
           always beats the thing it is editing */
        const updated = Math.max(now, was ? (was.updated || 0) + 1 : 0,
                                 goneAt.has(r.id) ? goneAt.get(r.id) + 1 : 0);
        const next = Object.assign({}, r, { updated, by: this.author });
        const at = records[n].findIndex((x) => x && x.id === r.id);
        if (at >= 0) records[n][at] = next; else records[n].push(next);
        have.set(r.id, next);
        changed = true;
      }
    }

    if (!changed) return true;

    const dir = writeDir || this.sessionDir(sessionKey, this._hintFor(sessionKey));
    writeAtomic(path.join(dir, mineName), JSON.stringify({
      key: sessionKey,
      author: this.author,
      saved: new Date().toISOString(),
      records,
      removed
    }, null, 2));
    return true;
  }

  /* A deletion has to travel too, or a note another coach removed would come back from
     their file on the next read. The note itself stays in their trash. */
  _tombstones(dir){
    const out = new Set();
    for (const name of listDir(dir)){
      if (!DELETED_FILE.test(name)) continue;
      const ids = parseJson(readIfPresent(path.join(dir, name)));
      if (Array.isArray(ids)) for (const id of ids) out.add(id);
    }
    return out;
  }

  /*
   * A summary is one free-text field, so it cannot be unioned the way notes can. Yours
   * wins when you have one; otherwise you see whoever wrote most recently, and if you
   * edit it, it becomes yours as well. Nobody's file is ever written by anyone else.
   */
  _readSummaryAcross(dirs){
    let best = null, mine = null;
    const mineName = this._mine('summary', '.md');

    for (const dir of dirs){
      for (const name of listDir(dir)){
        if (name !== 'summary.md' && !SUMMARY_FILE.test(name)) continue;
        const md = readIfPresent(path.join(dir, name));
        if (!md) continue;
        const metaName = name.replace(/\.md$/i, '.meta.json');
        const meta = parseJson(readIfPresent(path.join(dir, metaName)));
        const rec = { text: md.toString('utf8'), updated: (meta && meta.updated) || 0,
                      author: (meta && meta.author) || '' };
        if (name === mineName){ if (!mine || rec.updated >= mine.updated) mine = rec; }
        else if (!best || rec.updated > best.updated) best = rec;
      }
    }
    const chosen = mine || best;
    return chosen ? JSON.stringify(chosen) : null;
  }

  /*
   * Every coach's own summary, kept separate rather than picking a winner - the
   * plural counterpart to the one above. Deduped by filename across the folders a
   * session can span, newest copy winning, the same way a two-folder session already
   * dedupes everything else.
   */
  _readAllSummaries(dirs){
    const mineName = this._mine('summary', '.md');
    const byFile = new Map();

    for (const dir of dirs){
      for (const name of listDir(dir)){
        if (name !== 'summary.md' && !SUMMARY_FILE.test(name)) continue;
        const md = readIfPresent(path.join(dir, name));
        if (!md) continue;
        const metaName = name.replace(/\.md$/i, '.meta.json');
        const meta = parseJson(readIfPresent(path.join(dir, metaName)));
        const rec = {
          author: (meta && meta.author) || '',
          text: md.toString('utf8'),
          updated: (meta && meta.updated) || 0,
          mine: name === mineName
        };
        const have = byFile.get(name);
        if (!have || rec.updated >= have.updated) byFile.set(name, rec);
      }
    }
    const list = Array.from(byFile.values());
    list.sort((a, b) => (b.mine - a.mine) || (b.updated - a.updated));
    return list.length ? JSON.stringify(list) : null;
  }

  _readSummary(dir){ return this._readSummaryAcross([dir]); }

  /*
   * Each coach keeps their own index; they are merged by key, newest opening winning.
   *
   * library.json is different from the rest: it is the single index written before
   * there was one per coach, so it is a snapshot of how things were, not a record
   * anybody still updates. It has to lose a tie. It was winning them - read first,
   * kept unless something was strictly newer - which pinned those sessions to the
   * folder they were in before folders existed. Moving one appeared to work and was
   * back where it started on the next read, because a tie on lastOpened is exactly
   * what you get for a session nobody has opened since.
   */
  _readLibrary(){
    const lists = [];
    const legacy = parseJson(readIfPresent(path.join(this.root, 'library.json')));
    if (Array.isArray(legacy)) lists.push({ entries: legacy, legacy: true });
    for (const name of listDir(this.root)){
      if (!LIBRARY_FILE.test(name)) continue;
      const doc = parseJson(readIfPresent(path.join(this.root, name)));
      if (Array.isArray(doc)) lists.push({ entries: doc, legacy: false });
    }
    if (!lists.length) return null;

    const byKey = new Map();
    const stale = new Set();                  /* keys currently held by the old snapshot */
    for (const list of lists){
      for (const e of list.entries){
        if (!e || !e.key) continue;
        const have = byKey.get(e.key);
        const newer = have && (e.lastOpened || 0) > (have.lastOpened || 0);
        /* a coach's own file takes a tie off the old snapshot, but never off another coach */
        const unseats = have && !list.legacy && stale.has(e.key) &&
                        (e.lastOpened || 0) >= (have.lastOpened || 0);
        if (!have || newer || unseats){
          byKey.set(e.key, e);
          if (list.legacy) stale.add(e.key); else stale.delete(e.key);
        }
      }
    }
    const out = Array.from(byKey.values());
    out.sort((a, b) => (b.lastOpened || 0) - (a.lastOpened || 0));
    return JSON.stringify(out);
  }

  set(key, value){
    if (key === INDEX_KEY){
      writeAtomic(path.join(this.root, this._mine('library')), value);
      return true;
    }
    if (key === PREFS_KEY){ writeAtomic(path.join(this.root, 'prefs.json'), value); return true; }

    if (key.startsWith(SUMMARY_PREFIX)){
      const rec = JSON.parse(value);
      const dir = this.sessionDir(key.slice(SUMMARY_PREFIX.length), this._hintFor(key.slice(SUMMARY_PREFIX.length)));
      writeAtomic(path.join(dir, this._mine('summary', '.md')), rec.text || '');
      writeAtomic(path.join(dir, this._mine('summary', '.meta.json')),
        JSON.stringify({ updated: rec.updated || Date.now(), author: rec.author || '' }, null, 2));
      return true;
    }

    if (key.startsWith(TRASH_PREFIX)){
      const dir = this.sessionDir(key.slice(TRASH_PREFIX.length), this._hintFor(key.slice(TRASH_PREFIX.length)));
      writeAtomic(path.join(dir, this._mine('trash')), value);
      return true;
    }

    const fam = familyOf(key);
    if (fam){
      let parsed;
      try { parsed = JSON.parse(value); } catch (e) { return false; }
      if (!parsed || typeof parsed !== 'object' || Array.isArray(parsed)) return false;
      return this._writeRecords(fam, key.slice(fam.prefix.length), parsed);
    }

    /* A session is an array of notes. Anything else with a vnotes-ish key is stored
       as a plain file rather than assumed to be one - an unexpected shape should not
       be able to break the store. */
    let parsed;
    try { parsed = JSON.parse(value); } catch (e) { parsed = null; }
    if (!Array.isArray(parsed)){
      writeAtomic(this._otherFile(key), value);
      this.others[key] = safeSegment(key) + '.json';
      writeAtomic(path.join(this.root, 'other', '.keys.json'),
        JSON.stringify(this.others, null, 2));
      return true;
    }

    const dir = this.sessionDir(key, this._hintFor(key));
    this._writeSession(dir, key, parsed);
    return true;
  }

  _otherFile(key){
    return path.join(this.root, 'other', safeSegment(key) + '.json');
  }

  keys(){
    /* a shared vault can have grown since this store was opened */
    this.rescan();

    const out = [];
    const rootNames = listDir(this.root);
    if (rootNames.some((n) => n === 'library.json' || LIBRARY_FILE.test(n))) out.push(INDEX_KEY);
    if (rootNames.indexOf('prefs.json') >= 0) out.push(PREFS_KEY);
    for (const k of Object.keys(this.others)) out.push(k);

    for (const key of Object.keys(this.paths)){
      const names = [];
      for (const dir of this._allDirs(key)) for (const n of listDir(dir)) names.push(n);
      if (names.some((n) => n === 'session.json' || NOTES_FILE.test(n))) out.push(key);
      if (names.some((n) => n === 'summary.md' || SUMMARY_FILE.test(n))) out.push(SUMMARY_PREFIX + key);
      if (names.some((n) => n === 'trash.json' || TRASH_FILE.test(n))) out.push(TRASH_PREFIX + key);
      for (const fam of RECORD_FAMILIES){
        if (names.some((n) => fam.file.test(n))) out.push(fam.prefix + key);
      }
    }
    return out;
  }

  /*
   * Deleting a session removes this coach's files from it and nothing else. In a shared
   * vault the folder holds other people's notes too, and one person tidying up must not
   * take the squad's work with it. The folder itself goes only when no notes of any kind
   * are left - which, in a vault nobody shares, is always.
   */
  delete(key){
    const dirs = this._allDirs(key);
    if (!dirs.length) return false;

    /* Every folder holding this session, or deleting one would leave the other to
       bring the notes back on the next read. */
    let emptied = 0;
    for (const dir of dirs){
      for (const name of listDir(dir)){
        const mine = name === this._mine('notes') || name === this._mine('deleted') ||
                     name === this._mine('trash') || name === this._mine('summary', '.md') ||
                     name === this._mine('summary', '.meta.json') ||
                     RECORD_FAMILIES.some((f) => name === this._mine(f.kind));
        if (!mine) continue;
        try { fs.unlinkSync(path.join(dir, name)); } catch (e) {}
      }

      /* another coach's clips or match setup is their work too: it keeps the folder */
      const left = listDir(dir);
      if (left.some((n) => n === 'session.json' || NOTES_FILE.test(n) || isRecordFile(n))) continue;
      try { fs.rmSync(dir, { recursive: true, force: true }); emptied++; } catch (e) {}
    }

    if (emptied < dirs.length) return true;       /* their notes stay, and so do those folders */

    delete this.paths[key];
    delete this.extra[key];
    this._savePaths();
    return true;
  }

  /* ---------- internals ---------- */

  _readJsonFile(name){
    const raw = readIfPresent(path.join(this.root, name));
    return raw ? raw.toString('utf8') : null;
  }

  /*
   * A key this store has never seen may be a session another coach has just created in a
   * shared vault: the library lists it, because that is read from their file directly,
   * but nothing here knows which folder it is in. Scan once before giving up, or the
   * session would show in the list and read back empty until the app was restarted.
   *
   * Only a genuinely unknown key gets here - a summary or trash key resolves through
   * its session's folder like any other - so the scan is rare rather than per-read.
   */
  _existingDir(key){
    let rel = this.paths[key];
    if (!rel){
      this.rescan();
      rel = this.paths[key];
    }
    if (!rel) return null;
    const dir = path.join(this.root, rel);
    return fs.existsSync(dir) ? dir : null;
  }

  /*
   * Every folder holding this session, the one written to first. Almost always one.
   * Reading uses all of them; writing uses only the first, so a session that has two
   * folders converges on one rather than growing a third.
   */
  _allDirs(key){
    const first = this._existingDir(key);          /* rescans on a miss */
    if (!first) return [];
    const out = [first];
    for (const rel of (this.extra[key] || [])){
      const dir = path.join(this.root, rel);
      if (fs.existsSync(dir) && out.indexOf(dir) < 0) out.push(dir);
    }
    return out;
  }

  /* The folders beyond the first, for a caller that must not silently take one. */
  duplicateDirs(key){ return this._allDirs(key).slice(1); }

  /* A readable folder name, taken from the library entry when there is one. */
  _hintFor(key){
    const raw = this._readLibrary();
    if (!raw) return null;
    try {
      const lib = JSON.parse(raw);
      const e = lib.find((x) => x && x.key === key);
      if (!e) return null;
      return (e.customName && e.customName.trim()) || e.label || e.fileName || e.videoId || null;
    } catch (err) { return null; }
  }

  /*
   * Drawings become real files. Base64 inside json is a third larger than the bytes it
   * carries and cannot be opened by anything else.
   *
   * They are named for the note rather than its position, because two coaches adding a
   * note would otherwise both write 000_*.png - and because inserting a note used to
   * rename every file after it. The drawings folder is shared, so the keep-set is built
   * from everyone's notes: reclaiming space must never take another coach's picture.
   */
  _writeSession(dir, key, notes){
    const drawings = path.join(dir, 'drawings');
    fs.mkdirSync(drawings, { recursive: true });

    /* What the renderer was given, which is every folder's notes and not just this
       one's. Diffing against less would read the other folder's notes as deletions and
       tombstone them, which is the exact opposite of the point. */
    const before = this._readNotesAcross(this._allDirs(key)) || [];
    const keep = new Set();

    const slim = notes.map((n, i) => {
      const out = Object.assign({}, n);
      ['image', 'overlayImage'].forEach((field) => {
        const val = n[field];
        if (val && typeof val === 'object' && val.file){ keep.add(val.file); return; }
        if (typeof val !== 'string') return;
        const m = DATA_URL.exec(val);
        if (!m) return;
        const ext = m[1] === 'jpeg' ? 'jpg' : m[1];
        const base = safeSegment(String(n.id || i)) || String(i);
        const name = base + (field === 'overlayImage' ? '_overlay' : '') + '.' + ext;
        writeAtomic(path.join(drawings, name), Buffer.from(m[2], 'base64'));
        keep.add(name);
        out[field] = { file: name };            /* referenced, not embedded */
      });
      return out;
    });

    /* Keep only what is this coach's: their own notes whole, and for a note somebody
       else created, a stub carrying nothing but their comments. Ownership is recorded
       rather than inferred, so it survives the round trip through the renderer - which
       only ever sees one merged list and cannot tell the files apart. */
    const me = this.author;
    const mine = [];
    for (const n of slim){
      const comments = (n.comments || []).filter((c) => {
        if (c && !c.by) c.by = me;              /* new: claim it */
        return c && c.by === me;
      });
      if (!n.by) n.by = me;                     /* a note nobody has claimed is new */
      if (n.by === me){
        mine.push(Object.assign({}, n, comments.length ? { comments: comments } : {}));
      } else if (comments.length){
        mine.push({ id: n.id, time: n.time, by: me, stub: true, comments: comments });
      }
    }

    writeAtomic(path.join(dir, this._mine('notes')), JSON.stringify({
      key: key,
      author: me,
      saved: new Date().toISOString(),
      notes: mine
    }, null, 2));

    /*
     * What was here a moment ago and is not now was deleted. Recording the ids is the
     * only way a deletion reaches the coach whose file the note lives in.
     *
     * And the other way: an id that is back must come off the list, or restoring a note
     * from the trash would put it on screen and then lose it again on the next read,
     * which filters tombstoned ids out. The two halves have to move together.
     */
    const now = new Set(notes.map((n) => n.id));
    const removed = before.filter((n) => !now.has(n.id)).map((n) => n.id);
    const file = path.join(dir, this._mine('deleted'));
    const had = parseJson(readIfPresent(file));
    const all = new Set(Array.isArray(had) ? had : []);
    const was = all.size;
    for (const id of removed) all.add(id);
    for (const id of now) all.delete(id);
    if (all.size !== was || removed.length){
      if (all.size) writeAtomic(file, JSON.stringify(Array.from(all), null, 2));
      else { try { fs.unlinkSync(file); } catch (e) {} }
    }

    /* A tombstone of mine in another folder for this same session has to come off as
       well. Tombstones are read from every folder, so leaving one there would show a
       restored note once and lose it again on the next read. */
    for (const other of this._allDirs(key)){
      if (other === dir) continue;
      const f = path.join(other, this._mine('deleted'));
      const list = parseJson(readIfPresent(f));
      if (!Array.isArray(list) || !list.length) continue;
      const left = list.filter((id) => !now.has(id));
      if (left.length === list.length) continue;
      if (left.length) writeAtomic(f, JSON.stringify(left, null, 2));
      else { try { fs.unlinkSync(f); } catch (e) {} }
    }

    /* drop drawings whose note has gone, so deleting a note reclaims its file */
    for (const f of fs.readdirSync(drawings)){
      if (!keep.has(f) && !f.endsWith('.tmp')){
        try { fs.unlinkSync(path.join(drawings, f)); } catch (e) {}
      }
    }
  }

  _inlineImages(dirs, notes){
    /* A note read from a second folder points at that folder's drawings, so each file
       is looked for in all of them rather than only the one written to. */
    const list = Array.isArray(dirs) ? dirs : [dirs];
    return notes.map((n) => {
      const out = Object.assign({}, n);
      ['image', 'overlayImage'].forEach((field) => {
        const ref = n[field];
        if (!ref || typeof ref !== 'object' || !ref.file) return;
        let buf = null;
        for (const dir of list){
          buf = readIfPresent(path.join(dir, 'drawings', ref.file));
          if (buf) break;
        }
        if (!buf){ delete out[field]; return; }
        const ext = path.extname(ref.file).slice(1).toLowerCase();
        const mime = ext === 'jpg' ? 'image/jpeg' : 'image/' + ext;
        out[field] = 'data:' + mime + ';base64,' + buf.toString('base64');
      });
      return out;
    });
  }
}

module.exports = { FolderStore, safeSegment, mergeRecords, RECORD_FAMILIES };

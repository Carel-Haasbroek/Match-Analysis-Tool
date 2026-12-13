'use strict';

const { app, BrowserWindow, ipcMain, dialog, shell, Menu, MenuItem, session } = require('electron');
const path = require('path');
const fs = require('fs');
const https = require('https');

const { Store } = require('./store');
const { FolderStore } = require('./folderstore');
const { Vaults } = require('./vaults');
const { VaultStore } = require('./vaultstore');
const { resolveDataDir, migrateIfNeeded } = require('./datadir');
const { createServer } = require('./server');
const { Tools } = require('./tools');
const { createDownloader } = require('./ytdl');
const { createExporter } = require('./clipexport');

const ROOT = path.join(__dirname, '..');

let win = null;
let store = null;            /* a VaultStore: one FolderStore per vault, routed by key */
let vaults = null;
let dataDir = null;          /* { dir, kind } - the first vault, where legacy keys live */
let migration = null;        /* what happened on first run, reported to the window */
let http = null;
let port = 0;
let tools = null;            /* yt-dlp and ffmpeg, found in the app's own folders */
let downloader = null;
let exporter = null;

function createWindow(){
  /* A packaged app takes its window icon from the exe. Running from source there is
     no exe, so point at the png or the window shows Electron's default. */
  const devIcon = path.join(ROOT, 'build', 'icon.png');

  win = new BrowserWindow({
    icon: app.isPackaged ? undefined : (fs.existsSync(devIcon) ? devIcon : undefined),
    width: 1440,
    height: 900,
    minWidth: 900,
    minHeight: 560,
    backgroundColor: '#171326',
    title: 'Video Notes',
    webPreferences: {
      preload: path.join(__dirname, 'preload.js'),
      contextIsolation: true,
      nodeIntegration: false,
      sandbox: false
    }
  });
  win.removeMenu();
  win.loadURL('http://127.0.0.1:' + port + '/app.html');
  win.on('closed', () => { win = null; });

  /* Right-click in a text field: spelling suggestions where Chromium found a misspelling,
     plus the usual cut/copy/paste - Electron shows nothing on its own. */
  win.webContents.on('context-menu', (event, params) => {
    if (!params.isEditable) return;

    const menu = new Menu();
    if (params.misspelledWord){
      for (const suggestion of params.dictionarySuggestions){
        menu.append(new MenuItem({
          label: suggestion,
          click: () => win.webContents.replaceMisspelling(suggestion)
        }));
      }
      if (params.dictionarySuggestions.length) menu.append(new MenuItem({ type: 'separator' }));
      menu.append(new MenuItem({
        label: 'Add to dictionary',
        click: () => session.defaultSession.addWordToSpellCheckerDictionary(params.misspelledWord)
      }));
      menu.append(new MenuItem({ type: 'separator' }));
    }
    menu.append(new MenuItem({ label: 'Undo', role: 'undo', enabled: params.editFlags.canUndo }));
    menu.append(new MenuItem({ label: 'Redo', role: 'redo', enabled: params.editFlags.canRedo }));
    menu.append(new MenuItem({ type: 'separator' }));
    menu.append(new MenuItem({ label: 'Cut', role: 'cut', enabled: params.editFlags.canCut }));
    menu.append(new MenuItem({ label: 'Copy', role: 'copy', enabled: params.editFlags.canCopy }));
    menu.append(new MenuItem({ label: 'Paste', role: 'paste', enabled: params.editFlags.canPaste }));
    menu.append(new MenuItem({ type: 'separator' }));
    menu.append(new MenuItem({ label: 'Select All', role: 'selectAll', enabled: params.editFlags.canSelectAll }));
    menu.popup();
  });
}

/* ---------- storage bridge: exactly the shape app.js already looks for ---------- */
ipcMain.handle('store:get', (e, key) => store.get(key));
ipcMain.handle('store:set', (e, key, value) => store.set(key, value));
ipcMain.handle('store:keys', () => store.keys());
/* Who is writing. Every note and comment this app saves goes in that coach's own file,
   which is what lets a vault be shared without two machines touching one file. */
ipcMain.handle('store:author', (e, author) => { store.setAuthor(author); return true; });
/* Removes a session's notes for good. The renderer confirms first; this does not. */
ipcMain.handle('store:delete', (e, key) => store.delete(key));

/* where the notes actually are, and what the first run did with them */
ipcMain.handle('app:dataDir', () => ({
  dir: dataDir.dir, kind: dataDir.kind, migration: migration
}));
/* Read from package.json rather than app.getVersion(): that reports Electron's own
   version when main.js is launched as a script, which is how every test runs. */
const APP_VERSION = require('../package.json').version;
ipcMain.handle('app:version', () => APP_VERSION);

ipcMain.handle('app:reveal', (e, target) => {
  shell.openPath(target || dataDir.dir);
  return true;
});

/* A startup check, not an updater: this only ever reports what's out there and lets
   shell.openExternal hand the actual download to the user's own browser. Any failure -
   offline, GitHub unreachable, rate-limited, a response that doesn't parse - resolves
   null rather than rejecting, since an update check must never interrupt startup. */
ipcMain.handle('app:checkUpdate', () => new Promise((resolve) => {
  const req = https.get(
    'https://api.github.com/repos/Carel-Haasbroek/Match-Analysis-Tool/releases/latest',
    { headers: { 'User-Agent': 'Video-Notes' } },   /* GitHub's API refuses requests with none */
    (res) => {
      let body = '';
      res.on('data', (c) => { body += c; });
      res.on('end', () => {
        try {
          const rel = JSON.parse(body);
          resolve({ latest: (rel.tag_name || '').replace(/^v/, ''), url: rel.html_url });
        } catch (e) { resolve(null); }
      });
    });
  req.on('error', () => resolve(null));
  req.setTimeout(5000, () => { req.destroy(); resolve(null); });
}));
ipcMain.handle('app:openExternal', (e, url) => { shell.openExternal(url); return true; });

/* ---------- vaults ---------- */
/* Counting sessions means opening the vault, so it is done here rather than asked of
   the renderer, which only ever sees keys. An unavailable vault reports nothing rather
   than failing: a Drive folder that has not synced yet is normal, not broken. */
function vaultRows(){
  return vaults.list().map((v) => {
    let sessions = 0;
    if (v.available){
      try {
        const s = store.storeFor(v.id);
        const lib = s ? JSON.parse(s.get('vnotes:index') || '[]') : [];
        sessions = Array.isArray(lib) ? lib.length : 0;
      } catch (e) { sessions = 0; }
    }
    return Object.assign({ sessions: sessions }, v);
  });
}

ipcMain.handle('vault:list', () => vaultRows());

/* folders, which are real directories in a vault */
ipcMain.handle('vault:folders', (e, id) => store.folders(id));
ipcMain.handle('vault:folderAccess', (e, id) => store.folderAccess(id));
ipcMain.handle('folder:create', (e, id, rel) => store.createFolder(id, rel));
ipcMain.handle('folder:rename', (e, id, a, b) => store.renameFolder(id, a, b));
ipcMain.handle('folder:remove', (e, id, rel) => store.removeFolder(id, rel));
ipcMain.handle('session:writable', (e, key) => store.sessionWritable(key));

/* dragging a session into another vault moves its files between roots */
ipcMain.handle('session:toVault', (e, key, toVaultId, groupPath) =>
  store.moveSessionToVault(key, toVaultId, groupPath));

ipcMain.handle('vault:add', async () => {
  const r = await dialog.showOpenDialog(win, {
    title: 'Choose a folder to keep notes in',
    properties: ['openDirectory', 'createDirectory']
  });
  if (r.canceled || !r.filePaths.length) return null;
  const added = vaults.add(r.filePaths[0]);
  return { vault: added.vault, added: added.added, list: vaultRows() };
});

ipcMain.handle('vault:rename', (e, id, name) => {
  vaults.rename(id, name);
  return vaultRows();
});

/* Forgets the vault. The folder is left exactly where it is - it holds someone's work,
   and removing a row from a list is not a request to delete it. */
ipcMain.handle('vault:remove', (e, id) => {
  const ok = vaults.remove(id);
  if (ok) store.forget(id);
  return { ok: ok, list: vaultRows() };
});

ipcMain.handle('vault:default', (e, id) => {
  vaults.setDefault(id);
  return vaultRows();
});

/* grouping: the app's folders are the folders on disk */
ipcMain.handle('session:move', (e, key, groupPath) => store.moveSession(key, groupPath));

/* ---------- videos ---------- */
ipcMain.handle('video:open', async () => {
  const r = await dialog.showOpenDialog(win, {
    title: 'Choose a video',
    properties: ['openFile'],
    filters: [
      { name: 'Video', extensions: ['mp4','m4v','webm','mkv','mov','avi','ogv'] },
      { name: 'All files', extensions: ['*'] }
    ]
  });
  if (r.canceled || !r.filePaths.length) return null;
  return describe(r.filePaths[0]);
});

ipcMain.handle('video:stat', (e, filePath) => {
  if (!filePath) return null;
  return describe(filePath);
});

function describe(filePath){
  let stat;
  try { stat = fs.statSync(filePath); }
  catch (err) { return null; }
  if (!stat.isFile()) return null;
  http.allow(filePath);                 /* only now may it be served */
  return {
    path: filePath,
    name: path.basename(filePath),
    size: stat.size,
    url: 'http://127.0.0.1:' + port + '/media?p=' +
         Buffer.from(filePath, 'utf8').toString('base64url')
  };
}

/* ---------- downloading a video, and cutting clips ---------- */
/* The programs that do the work are yt-dlp and ffmpeg, shipped with the app and found
   only in its own folders (electron/tools.js). The window never names a program or a
   command: it sends a link, or a file and two times, and this process builds the rest. */

function sendToWindow(channel, payload){
  if (win && !win.isDestroyed()) win.webContents.send(channel, payload);
}

/* where downloads and exported clips go unless the person chose somewhere else */
function defaultDownloadDir(){ return path.join(app.getPath('downloads'), 'Video Notes'); }
function downloadDir(dir){ return (typeof dir === 'string' && path.isAbsolute(dir)) ? dir : defaultDownloadDir(); }
/* the downloads folder as saved in Preferences - not whatever a caller says it is */
function savedDownloadDir(){
  try { return downloadDir(JSON.parse(store.get('vnotes:prefs') || '{}').downloadDir); }
  catch (e) { return defaultDownloadDir(); }
}
/* a folder inside the downloads folder, from its 'a/b' path; null if it would leave it */
function insideDownloads(root, sub){
  const parts = String(sub || '').split(/[\\/]/).map((p) => p.trim()).filter(Boolean);
  if (!parts.length || parts.some((p) => p === '.' || p === '..' || /[<>:"|?*\u0000-\u001f]/.test(p))) return null;
  const full = path.join(root, ...parts);
  const rel = path.relative(root, full);
  return (rel && !rel.startsWith('..') && !path.isAbsolute(rel)) ? full : null;
}

ipcMain.handle('tools:status', () => tools.status());
ipcMain.handle('tools:update', () => tools.updateYtdlp());

ipcMain.handle('dl:defaultDir', () => defaultDownloadDir());
ipcMain.handle('dl:chooseDir', async (e, current) => {
  const r = await dialog.showOpenDialog(win, {
    title: 'Choose where downloads and clips are saved',
    defaultPath: downloadDir(current),
    properties: ['openDirectory', 'createDirectory']
  });
  return (r.canceled || !r.filePaths.length) ? null : r.filePaths[0];
});
/* The folders inside the downloads folder, a few levels deep, as 'a/b' paths - for
   choosing where clips go. Only reads; hidden and dot folders are left out. */
ipcMain.handle('dl:folders', () => {
  const root = savedDownloadDir(), out = [];
  const walk = (abs, rel, depth) => {
    let names;
    try { names = fs.readdirSync(abs, { withFileTypes: true }); } catch (err) { return; }
    names.filter((d) => d.isDirectory() && !d.name.startsWith('.'))
      .sort((a, b) => a.name.localeCompare(b.name))
      .forEach((d) => {
        const r = rel ? rel + '/' + d.name : d.name;
        out.push(r);
        if (depth < 3 && out.length < 500) walk(path.join(abs, d.name), r, depth + 1);
      });
  };
  walk(root, '', 1);
  return { root, folders: out };
});
ipcMain.handle('dl:openDir', (e, dir, sub) => {
  const d = sub ? insideDownloads(downloadDir(dir), sub) : downloadDir(dir);
  if (!d) return false;
  try { fs.mkdirSync(d, { recursive: true }); } catch (err) {}
  shell.openPath(d);
  return true;
});
ipcMain.handle('shell:show', (e, file) => {
  if (typeof file === 'string' && path.isAbsolute(file) && fs.existsSync(file)) shell.showItemInFolder(file);
  return true;
});

ipcMain.handle('ytdl:probe', (e, link) => downloader.probe(link));
ipcMain.handle('ytdl:start', async (e, link, o) => {
  o = o || {};
  const r = await downloader.start(link, {
    dir: downloadDir(o.dir),
    height: o.height,
    expectedBytes: typeof o.expectedBytes === 'number' ? o.expectedBytes : 0
  });
  /* the same shape a video chosen from disk has, so it opens as an ordinary session */
  if (r.ok) r.file = describe(r.path);
  return r;
});
ipcMain.handle('ytdl:cancel', () => { downloader.cancel(); return true; });

ipcMain.handle('clip:export', (e, job) => {
  job = job || {};
  /* a folder inside the downloads folder is resolved here, so it never depends on the
     window having worked out where that folder is */
  let dir = downloadDir(job.dir), flat = !!job.flat && typeof job.dir === 'string' && path.isAbsolute(job.dir);
  if (job.sub){
    dir = insideDownloads(dir, job.sub);
    if (!dir) return { ok: false, error: { code: 'folder', message: 'That folder name cannot be used.' } };
    flat = true;
  }
  return exporter.exportClip({
    id: job.id, src: job.src, start: job.start, end: job.end, name: job.name,
    sessionName: job.sessionName, rotation: job.rotation, edit: job.edit, quick: !!job.quick,
    duration: job.duration, srcBytes: job.srcBytes,
    dir, flat
  });
});
ipcMain.handle('clip:cancel', () => { exporter.cancel(); return true; });

/* A test can stand scripts in for yt-dlp and ffmpeg through this variable. A packaged
   app ignores it, so nobody can redirect what a shipped app runs. */
function testTools(){
  if (app.isPackaged || !process.env.VN_TEST_TOOLS) return null;
  try { return JSON.parse(process.env.VN_TEST_TOOLS); } catch (e) { return null; }
}

app.on('before-quit', () => {
  if (downloader) downloader.shutdown();
  if (exporter) exporter.shutdown();
});

app.whenReady().then(async () => {
  /* The folder notes lived in before vaults existed becomes the first vault, in place. */
  dataDir = resolveDataDir(app);
  vaults = new Vaults(app.getPath('userData'), dataDir.dir);
  store = new VaultStore(vaults, path.join(app.getPath('userData'), 'prefs.json'));

  /* One-time move out of the old base64-blob store, into the first vault. It writes a
     backup first and never deletes the old copy: this is work that cannot be recreated. */
  try {
    migration = migrateIfNeeded(path.join(app.getPath('userData'), 'store'),
      store.storeFor(vaults.first().id),
      (m) => console.log('[migrate] ' + m));
    if (migration && migration.migrated){
      console.log('[migrate] moved ' + migration.migrated + ' keys, ' +
        migration.notesBefore + ' notes -> ' + migration.notesAfter +
        (migration.intact ? ' (intact)' : ' (MISMATCH)'));
    }
  } catch (err) {
    migration = { error: String(err && err.message || err) };
    console.error('[migrate] failed: ' + migration.error);
  }
  for (const v of vaults.list()){
    console.log('[vault] ' + v.name + '  ' + v.path +
                (v.available ? '' : '  (NOT FOUND)') + (v.isDefault ? '  [default]' : ''));
  }
  /* A dictionary-less locale (bare "en", or one Chromium has no dictionary for at all)
     would otherwise leave the spellchecker quietly checking nothing. */
  const locale = app.getLocale();
  session.defaultSession.setSpellCheckerLanguages(
    session.defaultSession.availableSpellCheckerLanguages.includes(locale) ? [locale] : ['en-US']
  );

  tools = new Tools({
    userData: app.getPath('userData'),
    resources: app.isPackaged ? process.resourcesPath : null,
    packaged: app.isPackaged,
    fixed: testTools()
  });
  downloader = createDownloader({ tools, onProgress: (p) => sendToWindow('ytdl:progress', p) });
  exporter = createExporter({ tools, onProgress: (p) => sendToWindow('clip:progress', p) });
  /* an updated yt-dlp must not outstay a newer one that shipped with a new version */
  tools.reconcile().catch(() => {});

  http = createServer({ root: ROOT });
  port = await http.listen();
  createWindow();

  app.on('activate', () => {
    if (BrowserWindow.getAllWindows().length === 0) createWindow();
  });
});

app.on('window-all-closed', () => {
  if (process.platform !== 'darwin') app.quit();
});

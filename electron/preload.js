'use strict';

const { contextBridge, ipcRenderer, webUtils } = require('electron');

/*
 * window.storage is deliberately the shape app.js already probes for, so the
 * renderer's storage layer needs no Electron-specific branch: values are JSON
 * strings, get() resolves to { value } or null.
 */
contextBridge.exposeInMainWorld('storage', {
  get: (key) => ipcRenderer.invoke('store:get', key)
    .then((value) => (value == null ? null : { value })),
  set: (key, value) => ipcRenderer.invoke('store:set', key, value),
  keys: () => ipcRenderer.invoke('store:keys'),
  setAuthor: (author) => ipcRenderer.invoke('store:author', author),
  remove: (key) => ipcRenderer.invoke('store:delete', key)
});

/* Everything the browser cannot do. Its presence is how app.js detects desktop. */
contextBridge.exposeInMainWorld('desktop', {
  openVideo: () => ipcRenderer.invoke('video:open'),
  /* Electron 32 removed File.path, so a dropped video has no path the page can see.
     This is the sanctioned replacement, and it has to live here: webUtils is not
     available to the page itself. */
  pathForFile: (file) => {
    try { return webUtils.getPathForFile(file) || null; } catch (e) { return null; }
  },
  statVideo: (filePath) => ipcRenderer.invoke('video:stat', filePath),
  dataDir: () => ipcRenderer.invoke('app:dataDir'),
  version: () => ipcRenderer.invoke('app:version'),
  reveal: (target) => ipcRenderer.invoke('app:reveal', target),
  checkUpdate: () => ipcRenderer.invoke('app:checkUpdate'),
  openExternal: (url) => ipcRenderer.invoke('app:openExternal', url),
  moveSession: (key, groupPath) => ipcRenderer.invoke('session:move', key, groupPath),

  /* vaults: named root folders, all live at once */
  vaults: () => ipcRenderer.invoke('vault:list'),
  vaultAdd: () => ipcRenderer.invoke('vault:add'),
  vaultRename: (id, name) => ipcRenderer.invoke('vault:rename', id, name),
  vaultRemove: (id) => ipcRenderer.invoke('vault:remove', id),
  vaultDefault: (id) => ipcRenderer.invoke('vault:default', id),

  /* folders, and moving a session into another vault */
  folders: (id) => ipcRenderer.invoke('vault:folders', id),
  folderAccess: (id) => ipcRenderer.invoke('vault:folderAccess', id),
  folderCreate: (id, rel) => ipcRenderer.invoke('folder:create', id, rel),
  folderRename: (id, a, b) => ipcRenderer.invoke('folder:rename', id, a, b),
  folderRemove: (id, rel) => ipcRenderer.invoke('folder:remove', id, rel),
  sessionWritable: (key) => ipcRenderer.invoke('session:writable', key),
  moveToVault: (key, toVaultId, groupPath) =>
    ipcRenderer.invoke('session:toVault', key, toVaultId, groupPath),

  /* downloading a YouTube video and cutting clips. The programs that do it live in the
     main process; the page only ever hands over a link, or a file and two times. */
  toolsStatus: () => ipcRenderer.invoke('tools:status'),
  toolsUpdate: () => ipcRenderer.invoke('tools:update'),
  downloadDir: () => ipcRenderer.invoke('dl:defaultDir'),
  chooseDownloadDir: (current) => ipcRenderer.invoke('dl:chooseDir', current),
  openDownloadDir: (dir, sub) => ipcRenderer.invoke('dl:openDir', dir, sub),
  downloadFolders: () => ipcRenderer.invoke('dl:folders'),
  showInFolder: (file) => ipcRenderer.invoke('shell:show', file),
  probeVideo: (link) => ipcRenderer.invoke('ytdl:probe', link),
  downloadVideo: (link, opts) => ipcRenderer.invoke('ytdl:start', link, opts),
  cancelDownload: () => ipcRenderer.invoke('ytdl:cancel'),
  onDownloadProgress: (cb) => {
    const h = (e, p) => cb(p);
    ipcRenderer.on('ytdl:progress', h);
    return () => ipcRenderer.removeListener('ytdl:progress', h);
  },
  exportClip: (job) => ipcRenderer.invoke('clip:export', job),
  cancelClip: () => ipcRenderer.invoke('clip:cancel'),
  onClipProgress: (cb) => {
    const h = (e, p) => cb(p);
    ipcRenderer.on('clip:progress', h);
    return () => ipcRenderer.removeListener('clip:progress', h);
  }
});

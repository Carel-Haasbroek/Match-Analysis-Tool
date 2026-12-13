(function(){
  "use strict";

  /* The browser build is gone. Without the preload bridge there is no storage, no way
     to open a video by path, and no loopback server for YouTube to embed into - so say
     so plainly instead of failing piecemeal halfway through boot. */
  if (!window.storage || typeof window.storage.get !== 'function' ||
      !window.desktop || typeof window.desktop.openVideo !== 'function'){
    document.body.innerHTML =
      '<div class="needs-desktop">' +
        '<h1>This needs the desktop app</h1>' +
        '<p>Video Notes used to run as a plain web page too. That version is gone: notes ' +
        'live in a folder on disk, videos are remembered by their path, and YouTube will ' +
        'not embed without the app\u2019s own local server.</p>' +
        '<p><a href="https://github.com/Carel-Haasbroek/Match-Analysis-Tool/releases/latest">' +
        'Download the latest release</a></p>' +
      '</div>';
    return;
  }

  var $ = function(id){ return document.getElementById(id); };

  /* A colour of the look in use, for the few things drawn on a canvas, which cannot use the
     stylesheet's variables directly. The fallback is the default look's colour. */
  function themeColor(name, fallback){
    var v = getComputedStyle(document.documentElement).getPropertyValue(name);
    return (v && v.trim()) || fallback;
  }

  var video = $('video'), ytHolder = $('yt-holder');
  var canvas = $('draw-canvas'), ctx = canvas.getContext('2d');
  var frameBuf = document.createElement('canvas'), fctx = frameBuf.getContext('2d');
  var fileNameEl = $('file-name'), statusEl = $('status');
  var homeView = $('home'), startClose = $('start-close'), videoWrap = $('video-wrap');
  var workspace = document.querySelector('.workspace');
  var recentList = $('recent-list');
  var seek = $('seek'), markStrip = $('mark-strip');
  var playBtn = $('play-btn'), backBtn = $('back-btn'), fwdBtn = $('fwd-btn');
  var timeDisplay = $('time-display'), markBtn = $('mark-btn');
  var drawToolbar = $('draw-toolbar'), noteTextInput = $('note-text'), drawHint = $('draw-hint');
  var notesList = $('notes-list'), notesHeading = $('notes-heading');
  var summaryValue = '';
  /* every OTHER coach's summary for the current session - read-only, never written by
     this install; refreshed by loadSummary() */
  var summaryOthers = [];
  var holdRange = $('hold-range'), holdValue = $('hold-value');
  var playerHud = $('player-hud'), nextNoteBtn = $('next-note-btn'), autoPauseBox = $('auto-pause');
  var noteView = $('note-view'), noteViewTime = $('note-view-time'), noteViewText = $('note-view-text');
  var muteBtn = $('mute-btn'), volumeRange = $('volume');
  var rotor = $('rotor'), rotateBtn = $('rotate-btn'), rateBtn = $('rate-btn');
  var summaryModal = $('summary-modal'), summaryModalText = $('summary-modal-text');
  var lightbox = $('lightbox'), lightboxImg = $('lightbox-img'), lightboxTime = $('lightbox-time'),
      lightboxText = $('lightbox-text');

  var notes = [], videoKey = null, currentLabel = '';
  var player = null, source = null, library = [], pendingNotice = '';
  var drawing = false, shapes = [], activeShape = null, startPt = null;
  var tool = 'pen', color = '#ff2d78', size = 3, capturedTime = 0, lightboxNote = null;
  var hasFrame = false, reviewNote = null, overlayKey = null;
  var overlayTimer = null, overlayEndsAt = 0, overlayRemaining = 0, lastSyncTime = 0;
  var autoPause = false, playTarget = null, panelNoteId = null, notePanelOpen = true;
  var hudOpen = true;
  var volume = 1, muted = false, theme = '';
  var rotation = 0, rate = 1;
  var RATES = [1, 0.5, 0.25];
  var hudIdleTimer = null;

  /* Who is commenting. Asked for at first startup and put on every note this person
     adds, so several coaches can annotate one video and stay distinguishable. */
  var userName = '';
  /* The name that notes written before authorship existed are read as. Captured once,
     when a name is first entered, and never changed afterwards: renaming yourself later
     must not rewrite who wrote the old ones. */
  var legacyAuthor = '';
  /* The note whose comment box should regain focus after a re-render. */
  var focusNoteId = null;
  /* This install, so two coaches both called "Coach" get their own files in a shared
     vault. Kept with prefs, which are per-machine. */
  var authorId = '';

  var LIB_KEY = 'vnotes:index', LIB_MAX = 40;

  /* name, label, and the three colours the swatch shows */
  var THEMES = [
    { id:'',          name:'Neo retro',  swatch:['#171326','#e8689f','#6fcfc8'] },
    { id:'dos',       name:'MS-DOS',     swatch:['#000000','#33ff33','#1f7a1f'] },
    { id:'win95',     name:'Windows 95', swatch:['#008080','#c0c0c0','#000080'] },
    { id:'amber',     name:'Amber CRT',  swatch:['#0d0700','#ffb000','#7a4a11'] },
    { id:'gameboy',   name:'Game Boy',   swatch:['#9bbc0f','#306230','#0f380f'] },
    { id:'blueprint', name:'Blueprint',  swatch:['#0d2b58','#ffffff','#9fd3ff'] },
    { id:'paper',     name:'Paper',      swatch:['#f4f1ea','#b5341f','#2f6f5e'] },
    { id:'vapor',     name:'Vaporwave',  swatch:['#2b1055','#ff8ad8','#7ef0e0'] }
  ];
  /* The preload bridge. Guaranteed by the check at the top of this file. */
  var DESKTOP = window.desktop;

  /* How long a note's drawing stays on screen once the playhead reaches it,
     in seconds. User-adjustable; persisted in PREFS_KEY. */
  var overlayHold = 1;
  var HOLD_MIN = 0.01, HOLD_MAX = 2, PREFS_KEY = 'vnotes:prefs';

  /* Tests get their own notes folder by pointing Electron's userData somewhere
     temporary, so there is nothing to keep separate in here. */

  /* ---------- storage ---------- */
  /* One tier: the preload bridge onto the folder store on disk. Values cross it as
     JSON strings. It used to fall back to IndexedDB and then to memory, for the
     browser build that no longer exists. */
  var store = {
    label: 'saved on this device',
    get: function(key){
      return window.storage.get(key)
        .then(function(r){ return r && r.value ? JSON.parse(r.value) : null; })
        .catch(function(){ return null; });
    },
    set: function(key, value){
      return window.storage.set(key, JSON.stringify(value)).catch(function(){});
    },
    /* Every stored key - used only to build a full backup. */
    keys: function(){
      return Promise.resolve(window.storage.keys())
        .then(function(list){
          return (list || []).filter(function(k){ return typeof k === 'string'; });
        })
        .catch(function(){ return []; });
    }
  };

  /* ---------- helpers ---------- */
  function fmt(sec){
    if (!isFinite(sec) || sec < 0) sec = 0;
    var h = Math.floor(sec/3600), m = Math.floor((sec%3600)/60), s = Math.floor(sec%60);
    var mm = h > 0 ? String(m).padStart(2,'0') : String(m);
    return (h > 0 ? h + ':' : '') + mm + ':' + String(s).padStart(2,'0');
  }
  /* ---------- vault-qualified keys ---------- */
  /* Two vaults can hold the same video, so a session key has to say which vault it is
     in. The vault goes outermost, so the store routes on one split:

       vault:v2|vnotes:Joe_1.mp4_65939131

     A key with no prefix belongs to the first vault, which is every note written before
     vaults existed. Derived keys - summary, trash - are built by wrapping the *inner*
     key and re-attaching the vault, so the prefix never ends up buried in the middle. */
  var VAULT_RE = /^vault:([^|]+)\|([\s\S]+)$/;
  function withVault(id, inner){ return id ? 'vault:' + id + '|' + inner : inner; }
  function vaultOf(key){ var m = VAULT_RE.exec(key || ''); return m ? m[1] : ''; }
  function innerOf(key){ var m = VAULT_RE.exec(key || ''); return m ? m[2] : (key || ''); }
  /* a key beside another one, in the same vault */
  function siblingKey(key, prefix){ return withVault(vaultOf(key), prefix + innerOf(key)); }

  /* Which vault a new session goes into. The renderer learns it from the list. */
  var vaults = [], newSessionVault = '';
  /* The vault picked in the top bar: Home and the editor show only its sessions. Empty
     means every vault. Choosing one also makes it where new sessions go. */
  var vaultView = '';
  function vaultById(id){
    for (var i = 0; i < vaults.length; i++) if (vaults[i].id === id) return vaults[i];
    return null;
  }
  function viewing(){
    var v = vaultView && vaults.length > 1 ? vaultById(vaultView) : null;
    return v && v.available ? v.id : '';
  }
  function inView(e){
    var v = viewing();
    return !v || (e.vault || (vaults.length ? vaults[0].id : '')) === v;
  }
  function defaultVault(){
    if (newSessionVault) return newSessionVault;
    for (var i = 0; i < vaults.length; i++) if (vaults[i].isDefault) return vaults[i].id;
    return vaults.length ? vaults[0].id : '';
  }
  function vaultName(id){
    for (var i = 0; i < vaults.length; i++) if (vaults[i].id === id) return vaults[i].name;
    return '';
  }
  function vaultWritable(id){
    for (var i = 0; i < vaults.length; i++) if (vaults[i].id === id) return vaults[i].writable !== false;
    return true;
  }

  /* vaultId is which vault to key into - omit it for a genuinely new session (lands
     wherever new sessions go), pass the entry's own vault when reopening a known one. */
  function keyFor(file, vaultId){
    return withVault(vaultId === undefined ? defaultVault() : vaultId,
      'vnotes:' + (file.name + '_' + file.size).replace(/[^a-zA-Z0-9_.-]/g,'_').slice(0,150));
  }
  function setStatus(msg){ statusEl.textContent = msg; }

  /* A notice outranks the routine note-count line for a moment, so that async
     work finishing in any order (metadata, stored notes) cannot wipe it. */
  var noticeUntil = 0;
  function setNotice(msg, ms){
    noticeUntil = Date.now() + (ms || 6000);
    setStatus(msg);
  }
  function refreshStatus(){
    if (Date.now() < noticeUntil) return;
    setStatus(notes.length
      ? notes.length + ' note' + (notes.length === 1 ? '' : 's') + ' · ' + store.label
      : '');
  }
  /* A session's name: whatever the user typed, else the auto-derived filename or
     YouTube title. The storage key never changes, so renaming can't detach notes. */
  function entryFor(key){
    for (var i = 0; i < library.length; i++){
      if (library[i].key === key) return library[i];
    }
    return null;
  }
  function autoName(entry){
    return entry.label || entry.fileName || entry.videoId || 'Untitled';
  }
  function entryName(entry){
    return (entry.customName && entry.customName.trim()) || autoName(entry);
  }
  function displayName(){
    var e = videoKey ? entryFor(videoKey) : null;
    return (e && e.customName && e.customName.trim()) || currentLabel || '';
  }
  function refreshName(){
    var n = displayName();
    fileNameEl.textContent = n;
    fileNameEl.title = (source && source.url) ? source.url + ' — ' + n : n;
  }

  function relTime(ts){
    if (!ts) return '';
    var d = Date.now() - ts;
    if (d < 60e3) return 'just now';
    if (d < 3600e3) return Math.round(d/60e3) + ' min ago';
    if (d < 86400e3) return Math.round(d/3600e3) + 'h ago';
    if (d < 172800e3) return 'yesterday';
    if (d < 2592000e3) return Math.round(d/86400e3) + ' days ago';
    return new Date(ts).toLocaleDateString();
  }
  function safeName(s){
    return String(s || 'video').replace(/[\\/:*?"<>|]+/g,'-').replace(/\s+/g,' ').trim().slice(0,80);
  }

  /* ---------- youtube link parsing ---------- */
  function parseTimeParam(v){
    if (!v) return 0;
    v = String(v).trim();
    if (/^\d+$/.test(v)) return parseInt(v, 10);
    var m = /^(?:(\d+)h)?(?:(\d+)m)?(?:(\d+)s)?$/i.exec(v);
    if (!m || (!m[1] && !m[2] && !m[3])) return 0;
    return (+(m[1]||0))*3600 + (+(m[2]||0))*60 + (+(m[3]||0));
  }

  function parseYouTube(str){
    if (!str) return null;
    str = String(str).trim();
    if (/^[A-Za-z0-9_-]{11}$/.test(str)) return { videoId: str, startAt: 0 };

    var url;
    try{ url = new URL(/^[a-z]+:\/\//i.test(str) ? str : 'https://' + str); }
    catch(e){ return null; }

    var host = url.hostname.replace(/^www\./,'').replace(/^m\./,'');
    var id = null;
    if (host === 'youtu.be'){
      id = url.pathname.slice(1).split('/')[0];
    } else if (host === 'youtube.com' || host === 'youtube-nocookie.com'){
      if (url.pathname === '/watch'){
        id = url.searchParams.get('v');
      } else {
        var m = /^\/(?:embed|shorts|live|v)\/([^/?#]+)/.exec(url.pathname);
        if (m) id = m[1];
      }
    }
    if (!id || !/^[A-Za-z0-9_-]{11}$/.test(id)) return null;
    return {
      videoId: id,
      startAt: parseTimeParam(url.searchParams.get('t') || url.searchParams.get('start') || '')
    };
  }

  /* What people actually type for a timestamp: 90, 1:30, 1:02:03, 2:05.5, or
     YouTube's own 1h2m3s. Returns null for anything it cannot read, so the caller
     can tell "nothing entered" from "zero". */
  function parseClock(v){
    v = String(v == null ? '' : v).trim();
    if (!v) return null;
    if (/^\d+(?:\.\d+)?$/.test(v)) return parseFloat(v);
    var m = /^(?:(\d+):)?(\d{1,2}):(\d{1,2}(?:\.\d+)?)$/.exec(v);
    if (m){
      var mins = +m[2], secs = parseFloat(m[3]);
      if (mins > 59 || secs >= 60) return null;
      return (+(m[1] || 0)) * 3600 + mins * 60 + secs;
    }
    if (/^(?:\d+h)?(?:\d+m)?(?:\d+s)?$/i.test(v)){
      var t = parseTimeParam(v);
      if (t) return t;
    }
    return null;
  }

  /* ---------- source: local file ---------- */
  /* src is { url, revoke }: a browser passes an object URL that must be revoked,
     the desktop passes a /media stream URL that must not be. */
  function createFileSource(src){
    var api = { kind:'file', onReady:null, onTick:null, onPlayState:null, onError:null };
    var myUrl = null;

    function onMeta(){ if (api.onReady) api.onReady(); }
    function onTU(){ if (api.onTick) api.onTick(video.currentTime || 0); }
    function onPlay(){ if (api.onPlayState) api.onPlayState(true); }
    function onPause(){ if (api.onPlayState) api.onPlayState(false); }
    function onErr(){ if (api.onError) api.onError('This browser could not decode that video file.'); }

    video.addEventListener('loadedmetadata', onMeta);
    video.addEventListener('timeupdate', onTU);
    video.addEventListener('play', onPlay);
    video.addEventListener('pause', onPause);
    video.addEventListener('error', onErr);

    ytHolder.style.display = 'none';
    ytHolder.innerHTML = '';
    video.style.display = 'block';
    myUrl = src.revoke ? src.url : null;
    video.src = src.url;
    video.load();

    api.play = function(){ video.play(); };
    api.pause = function(){ video.pause(); };
    api.isPaused = function(){ return video.paused; };
    api.getTime = function(){ return video.currentTime || 0; };
    api.setTime = function(t){ video.currentTime = t; };
    api.getDuration = function(){ return video.duration || 0; };
    api.getAspect = function(){
      return video.videoWidth ? { w: video.videoWidth, h: video.videoHeight } : null;
    };
    api.getTitle = function(){ return ''; };
    api.getRate = function(){ return video.playbackRate; };
    api.setRate = function(r){ video.playbackRate = r; };
    api.getVolume = function(){ return video.volume; };            /* 0..1 */
    api.setVolume = function(v){ video.volume = v; };
    api.isMuted = function(){ return video.muted; };
    api.setMuted = function(m){ video.muted = !!m; };
    api.canCaptureFrame = function(){ return true; };
    api.captureFrame = function(c, w, h, deg){
      if (!deg){ c.drawImage(video, 0, 0, w, h); return; }
      /* draw into a canvas already sized for the rotated result */
      c.save();
      c.translate(w / 2, h / 2);
      c.rotate(deg * Math.PI / 180);
      var dw = (deg === 90 || deg === 270) ? h : w;
      var dh = (deg === 90 || deg === 270) ? w : h;
      c.drawImage(video, -dw / 2, -dh / 2, dw, dh);
      c.restore();
    };
    api.destroy = function(){
      video.removeEventListener('loadedmetadata', onMeta);
      video.removeEventListener('timeupdate', onTU);
      video.removeEventListener('play', onPlay);
      video.removeEventListener('pause', onPause);
      video.removeEventListener('error', onErr);
      try{ video.pause(); }catch(e){}
      video.removeAttribute('src');
      try{ video.load(); }catch(e){}
      if (myUrl){ URL.revokeObjectURL(myUrl); myUrl = null; }
    };
    return api;
  }

  /* ---------- source: youtube ---------- */
  var ytApiPromise = null;
  function loadYouTubeApi(){
    if (ytApiPromise) return ytApiPromise;
    ytApiPromise = new Promise(function(resolve, reject){
      if (window.YT && window.YT.Player){ resolve(); return; }
      var prev = window.onYouTubeIframeAPIReady;
      window.onYouTubeIframeAPIReady = function(){
        if (typeof prev === 'function') prev();
        resolve();
      };
      var s = document.createElement('script');
      s.src = 'https://www.youtube.com/iframe_api';
      s.onerror = function(){ reject(new Error('Could not reach YouTube — check your connection.')); };
      document.head.appendChild(s);
      setTimeout(function(){
        if (!(window.YT && window.YT.Player)){
          reject(new Error('The YouTube player did not load. Serve this page over http:// rather than opening the file directly.'));
        }
      }, 12000);
    }).catch(function(err){ ytApiPromise = null; throw err; });
    return ytApiPromise;
  }

  function ytErrorText(code){
    if (code === 2) return 'That video id is not valid.';
    if (code === 5) return 'YouTube could not play that video here.';
    if (code === 100) return 'That video is private or no longer available.';
    if (code === 101 || code === 150) return 'The owner of that video has disabled embedding, so it cannot be annotated here.';
    return 'YouTube reported an error loading that video.';
  }

  function createYouTubeSource(videoId, startAt, endAt){
    var api = { kind:'youtube', onReady:null, onTick:null, onPlayState:null, onError:null };
    var yt = null, timer = null, dead = false, dur = 0, title = '';
    /* YT.seekTo() starts playback unless the player is already paused, which would
       wipe a note's replay overlay the moment you jump to it. pauseRequested records
       what we asked for; repauseUntil is the short window in which an unwanted
       PLAYING state gets pushed back to paused. */
    var pauseRequested = false, repauseUntil = 0;
    /* Volume can be set before the iframe API is ready; apply it on load. */
    var pendingVolume = 1, pendingMuted = false, pendingRate = 1;

    video.style.display = 'none';
    ytHolder.style.display = 'block'; /* the stylesheet hides it by default */
    ytHolder.innerHTML = '<div id="yt-frame"></div>';

    function tick(){
      if (!yt || dead) return;
      var d = yt.getDuration ? (yt.getDuration() || 0) : 0;
      if (d) dur = d;
      if (api.onTick) api.onTick(yt.getCurrentTime() || 0);
    }

    var vars = { playsinline:1, rel:0, modestbranding:1, start: Math.floor(startAt || 0) };
    if (endAt) vars.end = Math.ceil(endAt);
    if (location.protocol === 'http:' || location.protocol === 'https:') vars.origin = location.origin;

    loadYouTubeApi().then(function(){
      if (dead) return;
      yt = new YT.Player('yt-frame', {
        videoId: videoId,
        playerVars: vars,
        events: {
          onReady: function(){
            if (dead) return;
            dur = yt.getDuration() || 0;
            try{ title = (yt.getVideoData() || {}).title || ''; }catch(e){}
            try{
              yt.setVolume(Math.round(pendingVolume * 100));
              if (pendingMuted) yt.mute(); else yt.unMute();
              yt.setPlaybackRate(pendingRate);
            }catch(e){}
            if (startAt) yt.seekTo(startAt, true);
            timer = setInterval(tick, 150);
            if (api.onReady) api.onReady();
          },
          onStateChange: function(e){
            if (dead) return;
            if (!title){
              try{ title = (yt.getVideoData() || {}).title || ''; }catch(err){}
            }
            if (e.data === YT.PlayerState.PLAYING){
              if (repauseUntil && Date.now() < repauseUntil){
                repauseUntil = 0;
                yt.pauseVideo();
                return;
              }
              pauseRequested = false;
              dur = yt.getDuration() || dur;
              if (api.onPlayState) api.onPlayState(true);
            } else if (e.data === YT.PlayerState.PAUSED || e.data === YT.PlayerState.ENDED){
              if (api.onPlayState) api.onPlayState(false);
            }
          },
          onError: function(e){
            if (!dead && api.onError) api.onError(ytErrorText(e.data));
          }
        }
      });
    }).catch(function(err){
      if (!dead && api.onError) api.onError(err.message);
    });

    api.play = function(){
      pauseRequested = false; repauseUntil = 0;
      if (yt && yt.playVideo) yt.playVideo();
    };
    api.pause = function(){
      pauseRequested = true;
      if (yt && yt.pauseVideo) yt.pauseVideo();
    };
    api.isPaused = function(){
      if (!yt || !yt.getPlayerState) return true;
      return yt.getPlayerState() !== 1;
    };
    api.getTime = function(){ return (yt && yt.getCurrentTime) ? (yt.getCurrentTime() || 0) : 0; };
    api.setTime = function(t){
      if (!yt || !yt.seekTo) return;
      var state = yt.getPlayerState();
      /* Seeking a *playing* player keeps it playing, so settle it into PAUSED first
         and seek after — otherwise a jump to a note plays straight through the
         moment you wanted to look at. */
      if (pauseRequested && state === YT.PlayerState.PLAYING){
        yt.pauseVideo();
        var tries = 0;
        var wait = setInterval(function(){
          if (dead){ clearInterval(wait); return; }
          var s = yt.getPlayerState();
          if (s === YT.PlayerState.PAUSED || ++tries > 20){
            clearInterval(wait);
            yt.seekTo(t, true);
          }
        }, 50);
        return;
      }
      /* From unstarted/cued/buffering, seekTo starts playback on its own. */
      if (pauseRequested || state !== YT.PlayerState.PLAYING) repauseUntil = Date.now() + 2500;
      yt.seekTo(t, true);
    };
    api.getDuration = function(){ return dur; };
    api.getAspect = function(){ return null; };
    api.getTitle = function(){ return title; };
    api.getRate = function(){
      return (yt && yt.getPlaybackRate) ? yt.getPlaybackRate() : pendingRate;
    };
    api.setRate = function(r){
      pendingRate = r;
      if (yt && yt.setPlaybackRate) yt.setPlaybackRate(r);
    };
    /* YouTube speaks 0..100; the rest of the app speaks 0..1. */
    api.getVolume = function(){
      return (yt && yt.getVolume) ? (yt.getVolume() / 100) : pendingVolume;
    };
    api.setVolume = function(v){
      pendingVolume = v;
      if (yt && yt.setVolume) yt.setVolume(Math.round(v * 100));
    };
    api.isMuted = function(){
      return (yt && yt.isMuted) ? yt.isMuted() : pendingMuted;
    };
    api.setMuted = function(m){
      pendingMuted = !!m;
      if (!yt) return;
      if (m){ if (yt.mute) yt.mute(); }
      else { if (yt.unMute) yt.unMute(); }
    };
    api.canCaptureFrame = function(){ return false; };
    api.captureFrame = function(){};
    api.destroy = function(){
      dead = true;
      if (timer){ clearInterval(timer); timer = null; }
      try{ if (yt && yt.destroy) yt.destroy(); }catch(e){}
      yt = null;
      ytHolder.innerHTML = '';
      ytHolder.style.display = 'none';
    };
    return api;
  }

  /* ---------- opening a source ---------- */
  /* makePlayer is a factory, not an instance: the previous source must be torn
     down before the next one touches the shared <video> / #yt-holder elements. */
  /* ---------- session-level write access ---------- */
  /* Optimistic default, corrected once the real answer comes back: the check is a
     single IPC round trip, essentially always faster than a human can open draw mode,
     draw a shape and click Save, or type a comment and hit Post - holding every
     control disabled until it resolves would make them flicker on every session open,
     to guard against a window nobody can practically act inside. */
  var sessionWritable = true;
  var writabilityCheck = Promise.resolve(true);
  var READONLY_TITLE = 'Read-only — this vault or folder cannot be written to';

  function checkSessionWritable(){
    var key = videoKey;
    if (!DESKTOP.sessionWritable) return Promise.resolve(true);
    return Promise.resolve(DESKTOP.sessionWritable(key)).then(function(w){
      if (videoKey !== key) return sessionWritable;      /* superseded by a newer open */
      if (w === false) applySessionReadOnly();
      return w !== false;
    }, function(){ return true; });                       /* a failed check must not block writing */
  }

  function applySessionReadOnly(){
    sessionWritable = false;
    markBtn.disabled = true;
    markBtn.title = READONLY_TITLE;
    renderNotes();              /* rebuilds comment composers/delete buttons, which read sessionWritable */
    applySummaryAccess();
    updateClipUi();             /* the clips list is the same kind of thing: look, don't touch */
    renderClips();
  }

  function applySummaryAccess(){
    summaryModalText.disabled = !sessionWritable;
    summaryModalText.title = sessionWritable ? '' : READONLY_TITLE;
    if (!sessionWritable) setSummaryStatus(READONLY_TITLE);
  }

  function openSource(makePlayer, src){
    if (player){ player.destroy(); player = null; }
    exitDraw();
    imgCache = {};
    playTarget = null;
    panelNoteId = null;
    noteView.classList.add('hidden');
    clearHideTimer();
    overlayRemaining = 0;
    lastSyncTime = 0;
    overlayKey = null;
    hideOverlay();
    sessionWritable = true;
    markBtn.title = '';

    source = src;
    videoKey = src.key;
    notesLoadedFor = null;      /* notes still holds the last session's until the read below */
    currentLabel = src.label;
    fileNameEl.textContent = src.label;
    fileNameEl.title = src.url || src.label;
    hideStart();

    [playBtn, backBtn, fwdBtn, nextNoteBtn, markBtn, seek, muteBtn, volumeRange,
     rotateBtn, rateBtn, $('view-summary-btn')].forEach(function(el){ el.disabled = false; });
    videoWrap.style.setProperty('--ar', 16/9);
    seek.value = 0;
    seek.max = 100;
    playerHud.classList.remove('playing');
    rate = 1;
    rotation = 0;
    clipIn = clipOut = null;
    resetClips();          /* the last session's clips are not this one's */
    noticeUntil = 0; /* a new source supersedes any notice about the previous one */
    setStatus(src.kind === 'youtube' ? 'Loading the YouTube player…' : '');

    var p = player = makePlayer();
    applySound();

    p.onReady = function(){
      applyRotation();     /* sets --ar from the real dimensions, turned if needed */
      applyRate();
      updateClipUi();
      var d = p.getDuration();
      if (d) seek.max = d;
      var t = p.getTitle();
      if (t && t !== source.label){
        /* Refresh the auto-derived name only; a name the user typed still wins. */
        source.label = currentLabel = t;
        touchLibrary();
        refreshName();
      }
      updateTime();
      renderMarks();
      refreshStatus();
    };

    p.onTick = function(t){
      var d = p.getDuration();
      if (d && Math.abs(parseFloat(seek.max) - d) > 0.5){
        seek.max = d;
        renderMarks();
      }
      if (document.activeElement !== seek) seek.value = t;
      updateTime();

      var prev = lastSyncTime;      /* read before syncOverlay advances it */
      syncOverlay(t);
      considerStop(prev, t);
      markClipAt(t);
    };

    p.onPlayState = function(playing){
      playerHud.classList.toggle('playing', playing);
      if (playing){ thawHide(); hudIdleSoon(); }
      else { freezeHide(); showHud(); }
    };

    p.onError = function(msg){ setNotice(msg, 60000); };

    store.get(videoKey).then(function(saved){
      notes = Array.isArray(saved) ? saved : [];
      notesLoadedFor = videoKey;
      renderNotes();
      renderMarks();
      touchLibrary();
      refreshName();
      refreshTrashButton();      /* this session may have things waiting in the trash */
      var e = entryFor(videoKey);
      if (e && pendingClipName && !e.customName){
        e.customName = pendingClipName;
        saveLibrary();
        refreshName();
      }
      pendingClipName = null;
      rotation = (e && typeof e.rotation === 'number') ? e.rotation : 0;
      applyRotation();
      updateClipUi();
      /* set last: renderNotes() rewrites the status line */
      if (pendingNotice){ setNotice(pendingNotice); pendingNotice = ''; }
    });
    writabilityCheck = checkSessionWritable();
    loadSummary();
    loadClips();
  }

  function loadFileVideo(file, expectKey){
    openFileDescriptor({
      name: file.name, size: file.size,
      url: URL.createObjectURL(file), revoke: true
    }, expectKey);
  }

  /* The desktop route: a remembered path, streamed. The key is still name + size,
     so a video reopened this way lands on the notes it already had. */
  /* extra, for a video this app has just downloaded: { vault } is where the session
     goes (the vault of the YouTube session it came from), { downloadedFrom } is where
     the file came from, kept on the session so it is never a mystery */
  function loadFilePath(info, expectKey, extra){
    openFileDescriptor({
      name: info.name, size: info.size, url: info.url, revoke: false, path: info.path
    }, expectKey, extra);
  }

  function openFileDescriptor(d, expectKey, extra){
    extra = extra || {};
    /* reopening a known session keys into the vault it actually lives in, not
       whichever vault is currently default - the file only reads as "different" now
       when it genuinely is, not because of which vault it happened to be filed under */
    var vaultId = expectKey ? vaultOf(expectKey) : extra.vault;
    var key = keyFor({ name: d.name, size: d.size }, vaultId);
    pendingNotice = (expectKey && expectKey !== key)
      ? 'That is a different file — starting a fresh set of notes.'
      : '';
    openSource(function(){ return createFileSource(d); }, {
      kind: 'file', key: key, label: d.name,
      fileName: d.name, fileSize: d.size, filePath: d.path || null,
      downloadedFrom: extra.downloadedFrom || null
    });
  }

  function loadYouTubeVideo(videoId, startAt, label, vaultId){
    openSource(function(){ return createYouTubeSource(videoId, startAt); }, {
      kind: 'youtube',
      key: withVault(vaultId === undefined ? defaultVault() : vaultId, 'vnotes:yt:' + videoId),
      label: label || ('YouTube · ' + videoId),
      videoId: videoId,
      url: 'https://www.youtube.com/watch?v=' + videoId
    });
  }


  /* ---------- clips: a YouTube session bounded to one segment ---------- */
  /* Everything downstream — the overlay, note marks, auto-pause, play-to-next-note,
     the seek bar — talks to the player through the facade. So a clip is just a facade
     that reports clip-relative time: nothing else in the app needs to know.

     Note times are therefore stored clip-relative too, which keeps every comparison
     conversion-free. The source timestamp is not lost: the bounds live on the session,
     so absolute = segment.start + note.time whenever it is wanted. */

  function clipKey(videoId, start, end, vaultId){
    return withVault(vaultId === undefined ? defaultVault() : vaultId,
      'vnotes:yt:' + videoId + '@' + start.toFixed(2) + '-' + end.toFixed(2));
  }

  function clipSource(inner, start, end){
    var span = Math.max(0.1, end - start);
    var api = { kind: 'youtube', segment: { start: start, end: end } };

    /* pass-through, with time translated at the boundary */
    api.play = function(){ inner.play(); };
    api.pause = function(){ inner.pause(); };
    api.isPaused = function(){ return inner.isPaused(); };
    api.getTime = function(){
      return Math.min(span, Math.max(0, inner.getTime() - start));
    };
    api.setTime = function(t){
      inner.setTime(start + Math.min(span, Math.max(0, t)));
    };
    api.getDuration = function(){ return span; };
    api.getAspect = function(){ return inner.getAspect(); };
    api.getTitle = function(){ return inner.getTitle(); };
    api.getRate = function(){ return inner.getRate(); };
    api.setRate = function(r){ inner.setRate(r); };
    api.getVolume = function(){ return inner.getVolume(); };
    api.setVolume = function(v){ inner.setVolume(v); };
    api.isMuted = function(){ return inner.isMuted(); };
    api.setMuted = function(m){ inner.setMuted(m); };
    api.canCaptureFrame = function(){ return inner.canCaptureFrame(); };
    api.captureFrame = function(c, w, h, deg){ inner.captureFrame(c, w, h, deg); };
    api.destroy = function(){ inner.destroy(); };

    inner.onReady = function(){
      /* land on the segment rather than the video's own beginning */
      inner.setTime(start);
      if (api.onReady) api.onReady();
    };
    /* YouTube's endSeconds is approximate, so stop on our own boundary too. Fire once
       and re-arm only after the playhead comes back inside: an unlatched check keeps
       re-triggering at the boundary and pins the clip at its end, undoing every seek. */
    var stoppedAtEnd = false;
    inner.onTick = function(t){
      if (t < end - 0.15) stoppedAtEnd = false;
      if (!stoppedAtEnd && t >= end - 0.05 && !inner.isPaused()){
        stoppedAtEnd = true;
        inner.pause();          /* pause only — seeking here would fight the user's own seeks */
      }
      if (api.onTick) api.onTick(Math.min(span, Math.max(0, t - start)));
    };
    inner.onPlayState = function(p){ if (api.onPlayState) api.onPlayState(p); };
    inner.onError = function(m){ if (api.onError) api.onError(m); };

    return api;
  }

  function loadYouTubeClip(videoId, start, end, label, vaultId){
    /* Held as the session's name rather than its auto label: otherwise YouTube's
       title arrives on ready and overwrites it. It stays renameable like any other. */
    pendingClipName = label || null;
    openSource(function(){
      return clipSource(createYouTubeSource(videoId, start, end), start, end);
    }, {
      kind: 'youtube',
      key: clipKey(videoId, start, end, vaultId),
      label: label || ('Clip · ' + fmt(start) + '–' + fmt(end)),
      videoId: videoId,
      url: 'https://www.youtube.com/watch?v=' + videoId,
      segment: { start: start, end: end }
    });
  }

  function openUrl(str){
    var p = parseYouTube(str);
    if (!p){
      setNotice('That does not look like a YouTube link.');
      return false;
    }
    var known = null;
    for (var i = 0; i < library.length; i++){
      if (innerOf(library[i].key) === 'vnotes:yt:' + p.videoId){ known = library[i]; break; }
    }
    loadYouTubeVideo(p.videoId, p.startAt, known && known.label,
      known ? vaultOf(known.key) : undefined);
    return true;
  }

  /* ---------- picking a file ---------- */
  function chooseVideo(expectKey){
    DESKTOP.openVideo().then(function(info){
      if (info) loadFilePath(info, expectKey || null);
      else pendingFolder = null;
    });
  }
  videoWrap.addEventListener('dragover', function(e){ e.preventDefault(); });
  videoWrap.addEventListener('drop', function(e){
    e.preventDefault();
    var f = e.dataTransfer.files && e.dataTransfer.files[0];
    if (!f || f.type.indexOf('video/') !== 0) return;

    /* A dropped file used to open without a path, so its session could not find the
       video again and asked you to pick it - the same action as "Choose a video file"
       with a quietly worse result. With the path it goes down the identical route. */
    var p = DESKTOP.pathForFile ? DESKTOP.pathForFile(f) : null;
    if (p){
      DESKTOP.statVideo(p).then(function(info){
        if (info) loadFilePath(info, null);
        else loadFileVideo(f, null);
      });
      return;
    }
    loadFileVideo(f, null);
  });

  /* ---------- start screen + library ---------- */
  /* Home and the player are alternate views of the whole page, not an overlay. */
  /* Three views along the top: Home (sessions), the Video editor, and - once a video is
     open - its Notes. The editor is the same player with the Clips tab as the whole side
     panel and the note-taking put away; its clips are the video's own, so a clip made in
     one view is there in the other. `wantEditor` says which way the next video opens. */
  var editorHome = $('editor-home');
  var wantEditor = false;
  var editing = false;

  function paintTopTabs(which){
    [['recent-btn', 'home'], ['editor-btn', 'editor'], ['session-tab', 'session']].forEach(function(t){
      var on = t[1] === which;
      $(t[0]).classList.toggle('selected', on);
      $(t[0]).setAttribute('aria-selected', on ? 'true' : 'false');
    });
    $('session-tab').classList.toggle('hidden', !player);
  }

  function setEditing(on){
    editing = !!on;
    document.querySelector('.app').classList.toggle('editing', editing);
    if (editing && clipsTabAvailable()) showTab('clips');
    if (!editing && clipTab === 'clips' && !player) showTab('notes');
  }

  function showStart(){
    wantEditor = false;
    pendingFolder = null;
    homeView.classList.remove('hidden');
    editorHome.classList.add('hidden');
    workspace.classList.add('hidden');
    startClose.classList.toggle('hidden', !player);
    $('view-summary-btn').classList.add('hidden');
    paintTopTabs('home');
    renderRecent();
    loadFolders().then(renderSessionTree);
  }
  function hideStart(){
    homeView.classList.add('hidden');
    editorHome.classList.add('hidden');
    workspace.classList.remove('hidden');
    var edit = wantEditor && !!source && source.kind === 'file';
    setEditing(edit);
    $('view-summary-btn').classList.toggle('hidden', edit);
    paintTopTabs(edit ? 'editor' : 'session');
  }

  function showEditorHome(){
    wantEditor = true;
    pendingFolder = null;
    homeView.classList.add('hidden');
    workspace.classList.add('hidden');
    editorHome.classList.remove('hidden');
    $('view-summary-btn').classList.add('hidden');
    $('editor-dl-error').textContent = '';
    refreshDownloadDir();
    /* a YouTube video that is open can be downloaded from here in one step */
    if (source && source.kind === 'youtube' && source.videoId && !$('editor-url').value){
      $('editor-url').value = 'https://www.youtube.com/watch?v=' + source.videoId;
    }
    paintTopTabs('editor');
    renderEditorList();
    refreshEditorTools();
  }

  /* the videos on this computer, newest first: the ones the editor can cut */
  function renderEditorList(){
    var list = $('editor-list');
    list.innerHTML = '';
    var files = library.filter(function(e){ return e.kind === 'file' && e.filePath && inView(e); });
    $('editor-empty').classList.toggle('hidden', files.length > 0);
    files.forEach(function(entry){
      var row = el('div', 'recent-row plain');
      if (entry.missing) row.classList.add('missing');
      var kind = el('span', 'recent-kind ' + (entry.downloadedFrom ? 'yt' : 'file'), entry.downloadedFrom ? 'YT' : 'FILE');
      kind.title = entry.downloadedFrom ? 'Downloaded from YouTube' : 'A video file';
      var main = el('div', 'recent-main');
      main.appendChild(el('div', 'recent-label', entryName(entry)));
      var made = entry.clipFiles ? Object.keys(entry.clipFiles).length : 0;
      var bits = [];
      if (made) bits.push(made + ' clip' + (made === 1 ? '' : 's') + ' saved');
      if (entry.lastOpened) bits.push(relTime(entry.lastOpened));
      bits.push(entry.fileName || entry.filePath);
      main.appendChild(el('div', 'recent-meta', bits.join(' · ')));
      if (entry.missing) main.appendChild(el('div', 'recent-missing', 'Video not found at ' + entry.filePath));
      row.appendChild(kind);
      row.appendChild(main);
      row.addEventListener('click', function(){ wantEditor = true; openEntry(entry); });
      list.appendChild(row);
    });
  }

  function refreshEditorTools(){
    var line = $('editor-tools');
    if (!DESKTOP.toolsStatus){ line.textContent = ''; return; }
    Promise.resolve(DESKTOP.toolsStatus()).then(function(s){
      if (!s){ line.textContent = ''; return; }
      var y = s.ytdlp && s.ytdlp.version, f = s.ffmpeg && s.ffmpeg.version;
      line.textContent = (y ? 'Downloader ' + y : 'The downloader is not installed') + ' · ' +
                         (f ? 'cutter ' + f : 'the cutter is not installed');
      line.classList.toggle('missing', !y || !f);
    });
  }

  $('recent-btn').addEventListener('click', showStart);
  $('editor-btn').addEventListener('click', function(){
    if (clipsAvailable()){ wantEditor = true; hideStart(); return; }
    showEditorHome();
  });
  $('session-tab').addEventListener('click', function(){
    if (!player) return;
    wantEditor = false;
    hideStart();
    showTab('notes');
  });
  $('editor-change-btn').addEventListener('click', showEditorHome);
  $('editor-open-btn').addEventListener('click', function(){ wantEditor = true; chooseVideo(null); });
  $('editor-dl-form').addEventListener('submit', function(e){
    e.preventDefault();
    var link = parseYouTube($('editor-url').value);
    if (!link){
      $('editor-dl-error').textContent = 'Paste the link of a YouTube video first.';
      $('editor-url').focus();
      return;
    }
    $('editor-dl-error').textContent = '';
    var known = null;
    for (var i = 0; i < library.length; i++){
      if (innerOf(library[i].key) === 'vnotes:yt:' + link.videoId){ known = library[i]; break; }
    }
    wantEditor = true;
    openDownload(link.videoId, known ? known.key : null);
  });
  $('session-filter').addEventListener('input', renderSessionTree);
  startClose.addEventListener('click', function(){ if (player) hideStart(); });

  function loadLibrary(){
    return store.get(LIB_KEY).then(function(v){
      library = Array.isArray(v) ? v : [];
      renderRecent();
    });
  }
  function saveLibrary(){ store.set(LIB_KEY, library); }

  function touchLibrary(){
    if (!source) return;
    var entry = null;
    for (var i = 0; i < library.length; i++){
      if (library[i].key === source.key){ entry = library.splice(i, 1)[0]; break; }
    }
    /* The folder from New session is for the very next session opened, and only that -
       decided once its own notes have been read, never on the previous session's. */
    var claim = null;
    if (pendingFolder && notesLoadedFor === source.key){ claim = pendingFolder; pendingFolder = null; }
    if (!entry){
      entry = { key: source.key, kind: source.kind };
      if (claim && !notes.length &&
          (vaultOf(source.key) || onlyVault()) === (claim.vault || onlyVault())){
        entry.folder = claim.folder;
        entry.placeIn = claim.folder;     /* moved there once it exists on disk */
      }
    }
    entry.label = source.label;
    entry.videoId = source.videoId || null;
    entry.url = source.url || null;
    entry.fileName = source.fileName || null;
    entry.fileSize = source.fileSize || null;
    if (source.filePath) entry.filePath = source.filePath;
    if (source.segment) entry.segment = source.segment;
    if (source.downloadedFrom) entry.downloadedFrom = source.downloadedFrom;
    entry.noteCount = notes.length;
    entry.lastOpened = Date.now();
    library.unshift(entry);
    if (library.length > LIB_MAX) library.length = LIB_MAX;
    saveLibrary();
    renderRecent();
  }

  /* The one thing in the app that destroys notes, so it says so plainly and says how
     many. In a shared vault only this coach's own files go; the others' stay. */
  function deleteSession(entry){
    if (!DESKTOP.remove) return;
    var n = entry.noteCount || 0;
    var what = n ? n + ' note' + (n === 1 ? '' : 's') : 'no notes';
    if (!confirm('Delete “' + entryName(entry) + '” and its ' + what + '?\n\n' +
                 'This cannot be undone. If the vault is shared, only the notes you ' +
                 'wrote are removed — the other coaches keep theirs.')) return;

    DESKTOP.remove(entry.key).then(function(){
      if (videoKey === entry.key){ notes = []; renderNotes(); renderMarks(); }
      forgetEntry(entry.key);
      setNotice('Deleted “' + entryName(entry) + '”.');
    });
  }

  function forgetEntry(key){
    library = library.filter(function(e){ return e.key !== key; });
    saveLibrary();
    renderRecent();
  }

  function openEntry(entry){
    if (entry.kind === 'youtube' && entry.videoId){
      var v = vaultOf(entry.key);
      if (entry.segment){
        loadYouTubeClip(entry.videoId, entry.segment.start, entry.segment.end, entry.label, v);
      } else {
        loadYouTubeVideo(entry.videoId, 0, entry.label, v);   /* customName applied by refreshName */
      }
      return;
    }
    if (entry.filePath){
      DESKTOP.statVideo(entry.filePath).then(function(info){
        if (info){ loadFilePath(info, entry.key); return; }
        markUnavailable(entry);
      });
      return;
    }
    chooseVideo(entry.key);
  }

  /* The video has moved or its drive is not connected. Say which file, and offer to
     point at it again — the key is name + size, so the notes reattach untouched. */
  function markUnavailable(entry){
    entry.missing = true;
    saveLibrary();
    renderRecent();
    setNotice('“' + entryName(entry) + '” — video not found at ' + entry.filePath, 20000);
  }

  function relocate(entry){
    DESKTOP.openVideo().then(function(info){
      if (!info) return;
      delete entry.missing;
      entry.filePath = info.path;
      saveLibrary();
      loadFilePath(info, entry.key);
    });
  }

  /* sentinel for the 'New folder...' entry in the folder chooser */
  var NEW_FOLDER_OPTION = '__new_folder__';

  function folderOf(entry){ return (entry && entry.folder) ? String(entry.folder) : ''; }

  function allFolders(){
    var set = {};
    library.forEach(function(e){ if (folderOf(e)) set[folderOf(e)] = true; });
    return Object.keys(set).sort();
  }

  /* The recent list is a shortcut to the few sessions you keep coming back to.
     Folders, searching, renaming and moving all live in the tree beside it. */
  var RECENT_ON_HOME = 8;

  function renderRecent(){
    renderHomeRecent();
    renderSessionTree();
  }

  function renderHomeRecent(){
    recentList.innerHTML = '';
    var list = library.filter(inView);
    if (!list.length){
      var empty = document.createElement('div');
      empty.className = 'recent-empty';
      empty.textContent = library.length
        ? 'Nothing in this vault yet. Open a video or a link and it shows up here.'
        : 'Nothing yet. Open a video or a link and it shows up here.';
      recentList.appendChild(empty);
      return;
    }

    list.slice(0, RECENT_ON_HOME).forEach(function(entry){
      var row = document.createElement('div');
      row.className = 'recent-row plain';

      var kind = document.createElement('span');
      kind.className = 'recent-kind ' + (entry.kind === 'youtube' ? 'yt' : 'file');
      kind.textContent = entry.kind === 'youtube' ? 'YT' : 'FILE';

      var main = document.createElement('div');
      main.className = 'recent-main';
      var label = document.createElement('div');
      label.className = 'recent-label';
      label.textContent = entryName(entry);
      var meta = document.createElement('div');
      meta.className = 'recent-meta';
      var bits = [(entry.noteCount || 0) + ' note' + (entry.noteCount === 1 ? '' : 's')];
      if (entry.lastOpened) bits.push(relTime(entry.lastOpened));
      if (vaults.length > 1 && entry.vaultName) bits.push(entry.vaultName);
      if (folderOf(entry)) bits.push(folderOf(entry));
      meta.textContent = bits.join(' · ');
      main.appendChild(label);
      main.appendChild(meta);

      /* a moved video is worth saying here even though fixing it is done in the tree */
      if (entry.missing && entry.filePath){
        row.classList.add('missing');
        var warn = document.createElement('div');
        warn.className = 'recent-missing';
        warn.textContent = 'Video not found at ' + entry.filePath;
        main.appendChild(warn);
      }

      row.appendChild(kind);
      row.appendChild(main);
      row.addEventListener('click', function(){ openEntry(entry); });
      recentList.appendChild(row);
    });
  }

  /* ---------- the sessions tree ---------- */
  /* Folders nest the way they do on disk, so what you fold open here is the same shape
     you see in Explorer. Collapsed state is per-run: it is a view preference, not
     something worth writing to the notes folder. */
  var collapsed = {};

  /* Folders that hold nothing still exist on disk, so the tree asks the vault for them
     rather than inferring the whole shape from the sessions. */
  var folderIndex = {};
  var folderAccessIndex = {};

  function loadFolders(){
    if (!DESKTOP.folders) return Promise.resolve();
    var live = vaults.filter(function(v){ return v.available; });
    return Promise.all(live.map(function(v){
      return Promise.all([
        Promise.resolve(DESKTOP.folders(v.id)),
        Promise.resolve(DESKTOP.folderAccess ? DESKTOP.folderAccess(v.id) : {})
      ]).then(function(r){
        folderIndex[v.id] = Array.isArray(r[0]) ? r[0] : [];
        folderAccessIndex[v.id] = r[1] || {};
      });
    }));
  }

  function onlyVault(){ return vaults.length ? vaults[0].id : ''; }

  function renderSessionTree(){
    var host = $('sessions-tree');
    host.innerHTML = '';
    var q = ($('session-filter').value || '').trim().toLowerCase();
    var shown = q
      ? library.filter(function(e){
          return entryName(e).toLowerCase().indexOf(q) >= 0 ||
                 treePathOf(e).toLowerCase().indexOf(q) >= 0;
        })
      : library;
    shown = shown.filter(inView);

    var root = node('', '', '');

    /*
     * A node knows which vault it belongs to and its folder path *within* that vault,
     * because the path drawn on screen carries the vault's name in front of it once
     * there is more than one. Dropping onto a node needs the vault-relative one.
     */
    function nodeFor(vaultId, folderPath){
      var at = root, acc = '', rel = [];
      var segs = [];
      var showVault = vaults.length > 1;
      if (showVault) segs.push(vaultName(vaultId) || 'Vault');
      String(folderPath || '').split('/').forEach(function(p){
        p = p.trim();
        if (p) segs.push(p);
      });
      segs.forEach(function(part, i){
        acc = acc ? acc + '/' + part : part;
        var isVaultRoot = showVault && i === 0;
        if (!isVaultRoot) rel.push(part);
        if (!at.kids[part]) at.kids[part] = node(acc, vaultId, isVaultRoot ? '' : rel.join('/'));
        at = at.kids[part];
        at.isVaultRoot = isVaultRoot;
      });
      return at;
    }

    /* folders first, so an empty one still draws */
    vaults.forEach(function(v){
      if (!v.available) return;
      if (viewing() && v.id !== viewing()) return;
      (folderIndex[v.id] || []).forEach(function(f){
        if (q && f.toLowerCase().indexOf(q) < 0 &&
            (vaultName(v.id) || '').toLowerCase().indexOf(q) < 0) return;
        nodeFor(v.id, f);
      });
    });
    shown.forEach(function(e){ nodeFor(e.vault || onlyVault(), folderOf(e)).entries.push(e); });

    if (!shown.length && !q && !Object.keys(root.kids).length){
      host.appendChild(emptyLine('Nothing yet. Open a video or a link and it shows up here.'));
      return;
    }
    if (q && !shown.length && !Object.keys(root.kids).length){
      host.appendChild(emptyLine('No session matches "' + $('session-filter').value.trim() + '".'));
      return;
    }

    Object.keys(root.kids).sort().forEach(function(k){ drawFolder(root.kids[k], host, 0); });
    if (root.entries.length){
      if (Object.keys(root.kids).length){
        var loose = document.createElement('div');
        loose.className = 'tree-folder loose';
        loose.textContent = 'Not in a folder';
        dropInto(loose, { vaultId: onlyVault(), folder: '' });
        host.appendChild(loose);
      }
      root.entries.forEach(function(e){
        host.appendChild(sessionRow(e, 0, { vaultId: onlyVault(), folder: '' }));
      });
    }

    function node(path, vaultId, folder){
      return { path: path, vaultId: vaultId, folder: folder, kids: {}, entries: [] };
    }
    function emptyLine(text){
      var d = document.createElement('div');
      d.className = 'recent-empty';
      d.textContent = text;
      return d;
    }
    function countIn(n){
      var total = n.entries.length;
      Object.keys(n.kids).forEach(function(k){ total += countIn(n.kids[k]); });
      return total;
    }

    function drawFolder(n, host, depth){
      /* a search result inside a folded folder would otherwise be invisible */
      var open = q ? true : !collapsed[n.path];
      var head = document.createElement('div');
      head.className = 'tree-folder' + (open ? '' : ' shut') +
                       (n.isVaultRoot ? ' vault-root' : '');
      head.style.paddingLeft = (10 + depth * 16) + 'px';

      var caret = document.createElement('span');
      caret.className = 'tree-caret';
      caret.textContent = open ? '▾' : '▸';
      var name = document.createElement('span');
      name.className = 'tree-name';
      name.textContent = n.path.split('/').pop();
      var count = document.createElement('span');
      count.className = 'recent-group-count';
      count.textContent = countIn(n);

      head.appendChild(caret); head.appendChild(name); head.appendChild(count);

      var folderWritable = n.isVaultRoot ? vaultWritable(n.vaultId)
        : (folderAccessIndex[n.vaultId] && (n.folder in folderAccessIndex[n.vaultId])
            ? folderAccessIndex[n.vaultId][n.folder] : true);   /* not loaded yet -> assume writable */
      head.appendChild(accessBadge(folderWritable,
        folderWritable ? 'You can add and edit notes in this folder' : READONLY_TITLE));

      /* a vault's own row is not a folder, so it can be dropped onto but not renamed */
      if (!n.isVaultRoot){
        var ren = document.createElement('button');
        ren.type = 'button';
        ren.className = 'tree-act';
        ren.textContent = '✎';
        ren.title = 'Rename this folder';
        ren.addEventListener('click', function(e){ e.stopPropagation(); renameFolder(n); });
        head.appendChild(ren);

        /* only an empty folder can be removed: this must never delete notes */
        if (countIn(n) === 0){
          var del = document.createElement('button');
          del.type = 'button';
          del.className = 'tree-act';
          del.textContent = '✕';
          del.title = 'Remove this empty folder';
          del.addEventListener('click', function(e){ e.stopPropagation(); removeFolder(n); });
          head.appendChild(del);
        }
      }

      head.addEventListener('click', function(){
        collapsed[n.path] = !collapsed[n.path];
        renderSessionTree();
      });
      head.addEventListener('contextmenu', function(e){
        e.preventDefault();
        e.stopPropagation();
        var items = [{ label: n.isVaultRoot ? 'New folder' : 'New subfolder',
                        action: function(){ newSubfolder(n); } }];
        if (!n.isVaultRoot){
          items.push({ label: 'Rename', action: function(){ renameFolder(n); } });
          if (countIn(n) === 0) items.push({ label: 'Delete', action: function(){ removeFolder(n); } });
        }
        openCtxMenu(e.clientX, e.clientY, items);
      });
      dropInto(head, n);
      host.appendChild(head);
      if (!open) return;

      Object.keys(n.kids).sort().forEach(function(k){ drawFolder(n.kids[k], host, depth + 1); });
      n.entries.forEach(function(e){ host.appendChild(sessionRow(e, depth + 1, n)); });
    }
  }

  /* ---------- dragging a session somewhere ---------- */
  var dragKey = null;

  function dragOut(row, entry){
    row.setAttribute('draggable', 'true');
    row.addEventListener('dragstart', function(e){
      dragKey = entry.key;
      try { e.dataTransfer.setData('text/plain', entry.key); } catch (err) {}
      e.dataTransfer.effectAllowed = 'move';
      row.classList.add('dragging');
    });
    row.addEventListener('dragend', function(){
      dragKey = null;
      row.classList.remove('dragging');
    });
  }

  function dropInto(el, target, isRow){
    /* Dropping a row onto itself, or onto another row already in the same folder, is
       not a move - saying so with the cursor beats a highlight that promises one. */
    function inert(){
      if (!isRow || !dragKey) return false;
      var entry = entryFor(dragKey);
      return !!entry && folderOf(entry) === (target.folder || '') &&
             (entry.vault || onlyVault()) === (target.vaultId || onlyVault());
    }
    el.addEventListener('dragover', function(e){
      e.preventDefault();
      if (inert()){ e.dataTransfer.dropEffect = 'none'; return; }
      e.dataTransfer.dropEffect = 'move';
      el.classList.add('drop-into');
    });
    el.addEventListener('dragleave', function(){ el.classList.remove('drop-into'); });
    el.addEventListener('drop', function(e){
      e.preventDefault();
      e.stopPropagation();
      el.classList.remove('drop-into');
      var key = dragKey;
      try { key = e.dataTransfer.getData('text/plain') || dragKey; } catch (err) {}
      if (key) dropSession(key, target);
    });
  }

  function dropSession(key, target){
    var entry = entryFor(key);
    if (!entry) return;
    var toVault = target.vaultId || onlyVault();
    var toFolder = target.folder || '';
    var fromVault = entry.vault || onlyVault();

    if (fromVault === toVault){
      if (folderOf(entry) === toFolder) return;
      setEntryFolder(entry, toFolder);
      return;
    }

    /* the one drag that moves files between roots, so it asks first */
    if (!DESKTOP.moveToVault) return;
    if (!confirm('Move “' + entryName(entry) + '” from ' + vaultName(fromVault) +
                 ' to ' + vaultName(toVault) + '?\n\n' +
                 'Its notes move with it, including any other coach\'s.')) return;

    DESKTOP.moveToVault(entry.key, toVault, toFolder).then(function(r){
      if (!r || !r.ok){
        setNotice(r && r.reason === 'exists'
          ? vaultName(toVault) + ' already has that session. Use Export all notes and ' +
            'Import backup to combine the two.'
          : r && r.reason === 'duplicates'
          ? 'That session has two folders in this vault. Both are read, so nothing is ' +
            'missing, but a move has to pick one - open the vault folder and merge them first.'
          : 'That could not be moved: ' + ((r && r.reason) || 'unknown'), 12000);
        return;
      }
      if (videoKey === entry.key){ videoKey = r.key; if (source) source.key = r.key; }
      entry.key = r.key;
      entry.vault = toVault;
      if (toFolder) entry.folder = toFolder; else delete entry.folder;
      saveLibrary();
      setNotice('Moved “' + entryName(entry) + '” to ' + vaultName(toVault) + '.');
      loadFolders().then(loadLibrary);
    });
  }

  /* ---------- making and changing folders ---------- */
  function foldersFor(vaultId){ return folderIndex[vaultId] || []; }

  /* every folder that exists anywhere, for autocomplete - the vault a new folder
     lands in isn't chosen until submit, so this can't scope to just one */
  function allKnownFolders(){
    var seen = [];
    vaults.filter(function(v){ return v.available; }).forEach(function(v){
      foldersFor(v.id).forEach(function(f){ if (seen.indexOf(f) < 0) seen.push(f); });
    });
    return seen.sort();
  }

  function newFolder(){
    if (!DESKTOP.folderCreate) return;
    /* which vault only needs asking when there is more than one to choose from */
    var choices = vaults.length > 1
      ? vaults.filter(function(v){ return v.available; })
              .map(function(v){ return { value: v.id, label: v.name }; })
      : [];

    askText({
      title: 'New folder',
      hint: 'Use / to nest, as in “Competition 2026/Nationals”.',
      label: 'Folder name',
      placeholder: 'Competition 2026',
      choiceLabel: 'In which vault',
      choices: choices,
      choice: defaultVault(),
      suggestions: allKnownFolders()
    }).then(function(r){
      if (!r) return;
      var vaultId = choices.length ? r.choice : onlyVault();
      return Promise.resolve(DESKTOP.folderCreate(vaultId, r.text))
        .then(loadFolders).then(renderSessionTree);
    });
  }

  function renameFolder(n){
    if (!DESKTOP.folderRename) return;
    var was = n.folder;
    var leaf = was.split('/').pop();

    askText({ title: 'Rename folder', label: 'Folder name', value: leaf,
              suggestions: foldersFor(n.vaultId) }).then(function(r){
      if (!r || r.text === leaf) return;
      var parent = was.split('/').slice(0, -1).join('/');
      var to = parent ? parent + '/' + r.text : r.text;
      return renameFolderTo(n, was, to);
    });
  }

  function renameFolderTo(n, was, to){
    return Promise.resolve(DESKTOP.folderRename(n.vaultId, was, to)).then(function(ok){
      if (!ok){ setNotice('That folder could not be renamed.'); return; }
      /* the sessions moved with the directory, so their entries follow */
      library.forEach(function(e){
        if ((e.vault || onlyVault()) !== n.vaultId) return;
        var f = folderOf(e);
        if (f === was) e.folder = to;
        else if (f.indexOf(was + '/') === 0) e.folder = to + f.slice(was.length);
      });
      saveLibrary();
      loadFolders().then(loadLibrary);
    });
  }

  function removeFolder(n){
    if (!DESKTOP.folderRemove) return;
    if (!confirm('Remove the empty folder “' + n.folder + '”?')) return;
    Promise.resolve(DESKTOP.folderRemove(n.vaultId, n.folder)).then(function(ok){
      if (!ok){ setNotice('That folder still has sessions in it.'); return; }
      loadFolders().then(renderSessionTree);
    });
  }

  /* right-click's "New subfolder" - and, on a vault's own row, "New folder", since
     n.folder is '' there and this produces exactly a new top-level one */
  function newSubfolder(n){
    if (!DESKTOP.folderCreate) return;
    askText({
      title: n.isVaultRoot ? 'New folder' : 'New subfolder',
      label: 'Folder name',
      hint: 'Use / to nest.',
      value: n.folder ? n.folder + '/' : '',
      suggestions: foldersFor(n.vaultId)
    }).then(function(r){
      if (!r) return;
      return Promise.resolve(DESKTOP.folderCreate(n.vaultId, r.text))
        .then(loadFolders).then(renderSessionTree);
    });
  }

  /* a vault reads as one more level of folder, so the tree needs no special case */
  function treePathOf(e){
    var f = folderOf(e);
    if (vaults.length <= 1) return f;
    var v = vaultName(e.vault) || 'Vault';
    return f ? v + '/' + f : v;
  }

  /*
   * A session row is both something you can drag and somewhere you can drop.
   *
   * Only the folder's own one-line header used to accept a drop, so letting go over
   * the sessions inside it - which is most of what a folder looks like on screen -
   * did nothing at all. Worse with more than one vault, because then the vault's own
   * row sits directly above the folder and accepts drops too, meaning a near miss
   * upwards quietly took the session OUT of its folder instead.
   */
  function sessionRow(entry, depth, owner){
    var row = renderRow(entry);
    row.style.paddingLeft = (10 + (depth || 0) * 16) + 'px';
    dragOut(row, entry);
    if (owner) dropInto(row, owner, true);
    return row;
  }

  function renderRow(entry){
      var row = document.createElement('div');
      row.className = 'recent-row';

      var kind = document.createElement('span');
      kind.className = 'recent-kind ' + (entry.kind === 'youtube' ? 'yt' : 'file');
      kind.textContent = entry.kind === 'youtube' ? 'YT' : 'FILE';

      var main = document.createElement('div');
      main.className = 'recent-main';
      var label = document.createElement('div');
      label.className = 'recent-label';
      label.textContent = entryName(entry);
      var meta = document.createElement('div');
      meta.className = 'recent-meta';
      var bits = [(entry.noteCount || 0) + ' note' + (entry.noteCount === 1 ? '' : 's')];
      if (entry.lastOpened) bits.push(relTime(entry.lastOpened));
      /* once renamed, still say which video it is */
      if (entry.customName && entry.customName.trim()) bits.push(autoName(entry));
      if (entry.kind === 'file' && !entry.filePath) bits.push('pick the file again');
      meta.textContent = bits.join(' · ');
      if (entry.missing && entry.filePath){
        row.classList.add('missing');
        var warn = document.createElement('div');
        warn.className = 'recent-missing';
        warn.textContent = 'Video not found at ' + entry.filePath;
        main.appendChild(warn);
      }
      main.appendChild(label);
      main.appendChild(meta);

      function beginRename(){
        if (main.querySelector('.recent-rename')) return;
        var input = document.createElement('input');
        input.type = 'text';
        input.className = 'recent-rename';
        input.value = entryName(entry);
        input.setAttribute('aria-label', 'Session name');
        main.replaceChild(input, label);
        input.focus();
        input.select();

        var settled = false;
        function commit(save){
          if (settled) return;
          settled = true;
          if (save){
            var v = input.value.trim();
            /* clearing the box hands the name back to the file or video title */
            if (v && v !== autoName(entry)) entry.customName = v;
            else delete entry.customName;
            saveLibrary();
            if (videoKey === entry.key) refreshName();
          }
          renderRecent();
        }
        input.addEventListener('click', function(e){ e.stopPropagation(); });
        input.addEventListener('keydown', function(e){
          e.stopPropagation();
          if (e.key === 'Enter'){ e.preventDefault(); commit(true); }
          if (e.key === 'Escape'){ e.preventDefault(); commit(false); }
        });
        input.addEventListener('blur', function(){ commit(true); });
      }

      if (entry.missing){
        var loc = document.createElement('button');
        loc.type = 'button';
        loc.className = 'recent-locate';
        loc.textContent = 'Locate video';
        loc.addEventListener('click', function(e){ e.stopPropagation(); relocate(entry); });
        row.appendChild(loc);
      }

      var rename = document.createElement('button');
      rename.type = 'button';
      rename.className = 'recent-edit';
      rename.textContent = '✎';
      rename.title = 'Rename this session';
      rename.addEventListener('click', function(e){ e.stopPropagation(); beginRename(); });

      var forget = document.createElement('button');
      forget.type = 'button';
      forget.className = 'recent-forget';
      forget.textContent = '✕';
      forget.title = 'Forget this entry - the notes stay on disk';
      forget.addEventListener('click', function(e){ e.stopPropagation(); forgetEntry(entry.key); });

      /* Forget hides a session and keeps its notes; this is the other one, and the
         wording has to make the difference obvious because the buttons sit together. */
      var burn = document.createElement('button');
      burn.type = 'button';
      burn.className = 'recent-delete';
      burn.textContent = '🗑';
      burn.title = 'Delete this session and its notes';
      burn.addEventListener('click', function(e){
        e.stopPropagation();
        deleteSession(entry);
      });

      /* choosing a folder moves the session's directory on disk, so what you see
         in the app and what you see in Explorer stay the same thing */
      var move = document.createElement('select');
      move.className = 'recent-folder';
      move.title = 'Move this session to a folder';
      function opt(value, label){
        var o = document.createElement('option');
        o.value = value; o.textContent = label;
        if (folderOf(entry) === value) o.selected = true;
        move.appendChild(o);
      }
      opt('', 'No folder');
      allFolders().forEach(function(f){ if (f) opt(f, f); });
      var mk = document.createElement('option');
      mk.value = NEW_FOLDER_OPTION; mk.textContent = 'New folder…';
      move.appendChild(mk);
      move.addEventListener('click', function(e){ e.stopPropagation(); });
      move.addEventListener('change', function(e){
        e.stopPropagation();
        var v = move.value;
        if (v === NEW_FOLDER_OPTION){
          askText({ title: 'New folder', label: 'Folder name',
                    hint: 'Use / to nest.', value: folderOf(entry),
                    suggestions: foldersFor(entry.vault || onlyVault()) }).then(function(r){
            if (!r){ renderRecent(); return; }
            setEntryFolder(entry, r.text);
          });
          return;
        }
        setEntryFolder(entry, v);
      });

      row.appendChild(kind);
      row.appendChild(main);
      row.appendChild(move);
      row.appendChild(rename);
      row.appendChild(forget);
      row.appendChild(burn);
      row.addEventListener('click', function(){
        if (main.querySelector('.recent-rename')) return;   /* mid-edit */
        openEntry(entry);
      });
      return row;
  }

  function setEntryFolder(entry, folder){
    entry.folder = folder || '';
    if (!entry.folder) delete entry.folder;
    /* not on disk yet: where it goes when it is follows the latest choice */
    if (typeof entry.placeIn === 'string') entry.placeIn = entry.folder || '';
    saveLibrary();
    /* on the desktop the folder is real: move the directory to match */
    if (DESKTOP.moveSession){
      DESKTOP.moveSession(entry.key, entry.folder || '')
        .then(loadFolders).then(function(){ renderRecent(); });
    } else {
      renderRecent();
    }
  }

  /* ---------- playback ---------- */
  playBtn.addEventListener('click', function(){
    if (!player) return;
    if (player.isPaused()) player.play(); else player.pause();
  });
  backBtn.addEventListener('click', function(){
    if (player) player.setTime(Math.max(0, player.getTime() - 5));
  });
  fwdBtn.addEventListener('click', function(){
    if (!player) return;
    var d = player.getDuration() || 0;
    player.setTime(d ? Math.min(d, player.getTime() + 5) : player.getTime() + 5);
  });

  seek.addEventListener('input', function(){
    if (!player) return;
    var t = parseFloat(seek.value);
    player.setTime(t);
    syncOverlay(t, true);   /* scrubbing while paused emits no ticks */
  });

  function updateTime(){
    if (!player){ timeDisplay.textContent = '0:00 / 0:00'; return; }
    timeDisplay.textContent = fmt(player.getTime()) + ' / ' + fmt(player.getDuration());
  }

  document.addEventListener('keydown', function(e){
    if (e.target.tagName === 'TEXTAREA' || e.target.tagName === 'INPUT') return;
    if (e.key === 'Escape'){ closeSummaryModal(); closeLightbox(); muteOverlay(); return; }
    if (!player) return;
    if (e.code === 'Space'){ e.preventDefault(); playBtn.click(); }
    if (e.key === 'ArrowLeft') backBtn.click();
    if (e.key === 'ArrowRight') fwdBtn.click();
    if ((e.key === 'n' || e.key === 'N') && !editing) playToNextNote();
    if (e.key === 'm' || e.key === 'M') muteBtn.click();
    if (e.key === 'r' || e.key === 'R') rotateBtn.click();
    /* I and O mark where a clip starts and ends, C adds it - whenever the clip controls
       are on screen, which is a video file or a whole YouTube video, and never while
       drawing, or with a modifier held (Ctrl+C is copy) */
    if (!drawing && !e.ctrlKey && !e.metaKey && !e.altKey &&
        !$('clip-control').classList.contains('hidden') &&
        !document.querySelector('.lightbox.open')){
      var k = e.key.toLowerCase();
      if (k === 'i') $('clip-in-btn').click();
      if (k === 'o') $('clip-out-btn').click();
      if (k === 'c'){
        var go = $('clip-add-btn').classList.contains('hidden') ? $('clip-make-btn') : $('clip-add-btn');
        if (!go.disabled) go.click();
      }
    }
    if ((e.ctrlKey || e.metaKey) && (e.key === 'z' || e.key === 'Z') && drawing){
      e.preventDefault();
      shapes.pop();
      redraw();
    }
  });

  /* ---------- draw mode ---------- */
  markBtn.addEventListener('click', enterDraw);

  function enterDraw(){
    if (!player || !sessionWritable || editing) return;     /* the editor takes no notes */
    clearHideTimer();
    overlayRemaining = 0;
    hideOverlay();
    player.pause();
    capturedTime = player.getTime();

    var a = player.getAspect();
    var vw = (a && a.w) || 960, vh = (a && a.h) || 540;
    if (quarterTurned()){ var sw = vw; vw = vh; vh = sw; }   /* drawing space follows the picture */
    var scale = Math.min(1, 960 / vw);
    var w = Math.round(vw * scale), h = Math.round(vh * scale);
    canvas.width = w; canvas.height = h;
    frameBuf.width = w; frameBuf.height = h;

    hasFrame = false;
    if (player.canCaptureFrame()){
      try{ player.captureFrame(fctx, w, h, rotation); hasFrame = true; }
      catch(err){ setNotice('Could not capture this frame.'); }
    }
    drawHint.textContent = hasFrame
      ? ''
      : 'Drawing over the live player — saved as a replayable overlay.';

    playerHud.classList.add('hidden');
    noteView.classList.add('hidden');
    shapes = [];
    redraw();
    canvas.classList.remove('review');
    canvas.style.display = 'block';
    drawToolbar.classList.add('active');
    drawing = true;
    noteTextInput.value = '';
  }

  function exitDraw(){
    drawToolbar.classList.remove('active');
    playerHud.classList.remove('hidden');
    showHud();
    drawing = false;
    panelNoteId = null;
    syncNotePanel(player ? player.getTime() : 0);
    shapes = [];
    activeShape = null;
    if (!reviewNote){
      canvas.style.display = 'none';
      canvas.classList.remove('review');
    }
  }
  $('cancel-btn').addEventListener('click', exitDraw);

  function drawShape(c, s){
    c.strokeStyle = s.color;
    c.fillStyle = s.color;
    c.lineWidth = s.size;
    c.lineCap = 'round';
    c.lineJoin = 'round';
    if (s.tool === 'pen'){
      c.beginPath();
      for (var i = 0; i < s.points.length; i++){
        var p = s.points[i];
        if (i === 0) c.moveTo(p.x, p.y); else c.lineTo(p.x, p.y);
      }
      if (s.points.length === 1){ c.lineTo(s.points[0].x + 0.1, s.points[0].y); }
      c.stroke();
    } else if (s.tool === 'rect'){
      c.strokeRect(s.a.x, s.a.y, s.b.x - s.a.x, s.b.y - s.a.y);
    } else if (s.tool === 'arrow'){
      var dx = s.b.x - s.a.x, dy = s.b.y - s.a.y;
      var ang = Math.atan2(dy, dx);
      var head = Math.max(12, s.size * 4);
      c.beginPath(); c.moveTo(s.a.x, s.a.y); c.lineTo(s.b.x, s.b.y); c.stroke();
      c.beginPath();
      c.moveTo(s.b.x, s.b.y);
      c.lineTo(s.b.x - head * Math.cos(ang - Math.PI/7), s.b.y - head * Math.sin(ang - Math.PI/7));
      c.lineTo(s.b.x - head * Math.cos(ang + Math.PI/7), s.b.y - head * Math.sin(ang + Math.PI/7));
      c.closePath(); c.fill();
    }
  }

  function redraw(){
    ctx.clearRect(0, 0, canvas.width, canvas.height);
    if (hasFrame) ctx.drawImage(frameBuf, 0, 0);
    shapes.forEach(function(s){ drawShape(ctx, s); });
    if (activeShape) drawShape(ctx, activeShape);
  }

  /* Strokes on a flat card, for the notes list when there is no frame to capture. The card
     is saved inside the note and seen by the other coaches, so its dark ground is fixed, as
     the pen colours are: it does not follow the look this machine happens to be using. */
  function shapesThumb(list, w, h){
    var c = document.createElement('canvas');
    c.width = w; c.height = h;
    var g = c.getContext('2d');
    g.fillStyle = '#150f28';
    g.fillRect(0, 0, w, h);
    list.forEach(function(s){ drawShape(g, s); });
    return c.toDataURL('image/jpeg', 0.72);
  }

  /* getBoundingClientRect on a rotated element gives the axis-aligned bounding box,
     not the rotated frame, so at 90/270 the naive mapping puts strokes in the wrong
     place. Work from the rect's centre and undo the rotation. */
  function pointAt(e){
    var r = canvas.getBoundingClientRect();
    var cx = r.left + r.width / 2, cy = r.top + r.height / 2;
    var dx = e.clientX - cx, dy = e.clientY - cy;

    var rad = -rotation * Math.PI / 180;          /* inverse */
    var cos = Math.cos(rad), sin = Math.sin(rad);
    var lx = dx * cos - dy * sin;                 /* local, still centre-origin */
    var ly = dx * sin + dy * cos;

    /* the drawn box's on-screen size, with axes swapped at a quarter turn */
    var boxW = quarterTurned() ? r.height : r.width;
    var boxH = quarterTurned() ? r.width : r.height;

    return {
      x: (lx + boxW / 2) * (canvas.width / boxW),
      y: (ly + boxH / 2) * (canvas.height / boxH)
    };
  }

  canvas.addEventListener('pointerdown', function(e){
    if (!drawing) return;
    e.preventDefault();
    canvas.setPointerCapture(e.pointerId);
    startPt = pointAt(e);
    activeShape = (tool === 'pen')
      ? { tool:'pen', color:color, size:size, points:[startPt] }
      : { tool:tool, color:color, size:size, a:startPt, b:startPt };
    redraw();
  });

  canvas.addEventListener('pointermove', function(e){
    if (!activeShape) return;
    var p = pointAt(e);
    if (activeShape.tool === 'pen') activeShape.points.push(p);
    else activeShape.b = p;
    redraw();
  });

  ['pointerup','pointercancel'].forEach(function(evt){
    canvas.addEventListener(evt, function(){
      if (activeShape){ shapes.push(activeShape); activeShape = null; redraw(); }
    });
  });

  function pickGroup(sel, attr, cb){
    document.querySelectorAll(sel).forEach(function(btn){
      btn.addEventListener('click', function(){
        document.querySelectorAll(sel).forEach(function(b){ b.classList.remove('selected'); });
        btn.classList.add('selected');
        cb(btn.dataset[attr]);
      });
    });
  }
  /* ---------- how long a drawing stays on screen ---------- */
  function savePrefs(){
    store.set(PREFS_KEY, {
      overlayHold: overlayHold,
      autoPause: autoPause,
      notePanelOpen: notePanelOpen,
      hudOpen: hudOpen,
      volume: volume,
      muted: muted,
      theme: theme,
      userName: userName,
      legacyAuthor: legacyAuthor,
      authorId: authorId,
      downloadDir: dlDir,
      downloadAck: downloadAck,
      quickCut: quickCut,
      vaultView: vaultView,
      clipDest: clipDest
    });
  }

  function applyHold(v, save){
    overlayHold = Math.min(HOLD_MAX, Math.max(HOLD_MIN, parseFloat(v) || HOLD_MIN));
    holdRange.value = overlayHold;
    holdValue.textContent = overlayHold.toFixed(2) + 's';
    if (save) savePrefs();
  }
  holdRange.addEventListener('input', function(){ applyHold(this.value, false); });
  holdRange.addEventListener('change', function(){ applyHold(this.value, true); });

  autoPauseBox.addEventListener('change', function(){
    autoPause = this.checked;
    if (!autoPause) playTarget = null;
    savePrefs();
  });

  function loadPrefs(){
    return store.get(PREFS_KEY).then(function(p){
      p = p || {};
      applyHold(typeof p.overlayHold === 'number' ? p.overlayHold : overlayHold, false);
      autoPause = !!p.autoPause;
      autoPauseBox.checked = autoPause;
      applyNotePanelOpen(p.notePanelOpen !== false, false);
      applyHudOpen(p.hudOpen !== false, false);
      volume = (typeof p.volume === 'number') ? Math.min(1, Math.max(0, p.volume)) : 1;
      muted = !!p.muted;
      applySound();
      applyTheme(typeof p.theme === 'string' ? p.theme : '', false);
      userName = typeof p.userName === 'string' ? p.userName : '';
      dlDir = typeof p.downloadDir === 'string' ? p.downloadDir : '';
      downloadAck = !!p.downloadAck;
      quickCut = !!p.quickCut;
      vaultView = typeof p.vaultView === 'string' ? p.vaultView : '';
      clipDest = typeof p.clipDest === 'string' && p.clipDest ? p.clipDest : 'dl:';
      renderVaultSwitch();
      renderRecent();
      refreshDlFolders();
      legacyAuthor = typeof p.legacyAuthor === 'string' ? p.legacyAuthor : '';
      authorId = typeof p.authorId === 'string' && p.authorId ? p.authorId
                                                             : Math.random().toString(36).slice(2, 6);
      if (p.authorId !== authorId) savePrefs();
      sendAuthor();
      refreshWho();
      renderNotes();
      if (!userName) askName(true);
    });
  }

  pickGroup('.tool-btn', 'tool', function(v){ tool = v; });
  pickGroup('.swatch', 'color', function(v){
    color = v;
    document.querySelector('.swatch-custom').classList.remove('selected');
  });
  pickGroup('.size-btn', 'size', function(v){ size = parseInt(v, 10); });

  /* Anything outside the presets. */
  $('custom-color').addEventListener('input', function(){
    color = this.value;
    document.querySelectorAll('.swatch').forEach(function(b){ b.classList.remove('selected'); });
    document.querySelector('.swatch-custom').classList.add('selected');
  });

  $('undo-btn').addEventListener('click', function(){ shapes.pop(); redraw(); });
  $('clear-btn').addEventListener('click', function(){ shapes = []; redraw(); });

  $('save-btn').addEventListener('click', function(){
    var first = noteTextInput.value.trim();
    var note = {
      id: uid(),
      time: capturedTime,
      /* text mirrors the first comment; comments is the thread coaches add to */
      text: first,
      author: first ? userName : '',
      comments: first ? [{ id: uid(), author: userName, text: first, at: Date.now() }] : []
    };
    /* Shapes are recorded for every source, so any note can be replayed over live
       video. `image` keeps its old meaning: the lightbox and summary view still read it. */
    note.shapes = shapes;
    note.canvasW = canvas.width;
    note.canvasH = canvas.height;
    note.image = hasFrame ? canvas.toDataURL('image/jpeg', 0.72)
                          : shapesThumb(shapes, canvas.width, canvas.height);
    notes.push(note);
    notes.sort(function(a,b){ return a.time - b.time; });
    persist();
    renderNotes();
    renderMarks();
    exitDraw();
  });

  function persist(){
    if (!videoKey) return;
    var k = videoKey;
    Promise.resolve(store.set(k, notes)).then(function(){ placeSession(k); });
    touchLibrary();
    refreshStatus();
  }

  /* ---------- review overlay (youtube notes) ---------- */
  /* Notes are anchored to the timeline: a drawing shows itself while the playhead
     is reached, for an adjustable hold, over live video. */

  var imgCache = {};
  function imgFor(note, src){
    var key = note.id + (src === note.overlayImage ? ':o' : ':i');
    var hit = imgCache[key];
    if (hit) return hit;
    var img = new Image();
    img.onload = function(){ overlayKey = null; syncOverlay(player ? player.getTime() : 0, true); };
    img.src = src;
    imgCache[key] = img;
    return img;
  }
  function hasShapes(n){ return !!(n.shapes && n.shapes.length); }

  /* Which notes this sync should put on screen. Playback is sampled only every
     150-250ms, so a short hold can never be found by testing "is the playhead
     inside the window" — instead we look for the moment the playhead CROSSED the
     note, and a timer decides how long it then stays. */
  function triggeredNotes(time, prev, isSeek){
    if (isSeek){
      /* Jumping or scrubbing to a note is a deliberate "show me this one". */
      var reach = Math.max(overlayHold, 0.5);
      return notes.filter(function(n){
        return time >= n.time - 0.05 && time <= n.time + reach;
      });
    }
    return notes.filter(function(n){ return prev < n.time && n.time <= time; });
  }

  function paintNote(n){
    if (hasShapes(n)){
      ctx.save();
      ctx.scale(canvas.width / (n.canvasW || 960), canvas.height / (n.canvasH || 540));
      n.shapes.forEach(function(s){ drawShape(ctx, s); });
      ctx.restore();
      return;
    }
    /* Some older notes carry a transparent PNG of just the drawing, recovered back
       when that tool existed. Those sit in place exactly like a vector note. */
    if (n.overlayImage){
      var rec = imgFor(n, n.overlayImage);
      if (rec.complete && rec.naturalWidth){
        ctx.drawImage(rec, 0, 0, canvas.width, canvas.height);
      }
      return;
    }
    /* Only a flattened still: show it as a corner inset so the live video
       underneath stays completely unobscured. */
    var img = imgFor(n, n.image);
    if (!img.complete || !img.naturalWidth) return;
    var iw = Math.round(canvas.width * 0.28);
    var ih = Math.round(iw * (img.naturalHeight / img.naturalWidth));
    var x = canvas.width - iw - Math.round(canvas.width * 0.02);
    var y = canvas.height - ih - Math.round(canvas.height * 0.03);
    ctx.save();
    ctx.shadowColor = 'rgba(0,0,0,.65)'; ctx.shadowBlur = 12;
    ctx.fillStyle = themeColor('--field', '#191429');
    ctx.fillRect(x - 3, y - 3, iw + 6, ih + 6);
    ctx.restore();
    ctx.drawImage(img, x, y, iw, ih);
    ctx.strokeStyle = themeColor('--accent', '#e8689f');
    ctx.lineWidth = 2;
    ctx.strokeRect(x - 2, y - 2, iw + 4, ih + 4);
  }

  function hideOverlay(){
    reviewNote = null;
    overlayKey = '';
    if (!drawing){
      canvas.style.display = 'none';
      canvas.classList.remove('review');
    }
  }

  /* The hold counts down in wall-clock time, which tracks playback at 1x, and is
     frozen while paused — so clicking a note lets you study it for as long as you
     like, and it only expires once the match is actually running. */
  function clearHideTimer(){
    if (overlayTimer){ clearTimeout(overlayTimer); overlayTimer = null; }
  }
  function startHide(ms){
    clearHideTimer();
    overlayRemaining = ms;
    if (!player || player.isPaused()) return;   /* frozen until playback resumes */
    overlayEndsAt = Date.now() + ms;
    overlayTimer = setTimeout(function(){
      overlayTimer = null;
      overlayRemaining = 0;
      hideOverlay();
    }, ms);
  }
  function freezeHide(){
    if (!overlayTimer) return;
    overlayRemaining = Math.max(0, overlayEndsAt - Date.now());
    clearHideTimer();
  }
  function thawHide(){
    if (overlayRemaining > 0 && reviewNote) startHide(overlayRemaining);
  }

  function syncOverlay(time, isSeek){
    var prev = lastSyncTime;
    lastSyncTime = time;
    syncNotePanel(time);
    if (drawing) return;            /* draw mode owns the canvas */

    var live = triggeredNotes(time, prev, isSeek);
    if (!live.length) return;       /* nothing newly reached — the timer does the hiding */

    var key = live.map(function(n){ return n.id; }).join(',');
    if (key === overlayKey && overlayTimer) return;   /* already showing exactly these */
    overlayKey = key;

    var a = player && player.getAspect();
    var vw = (a && a.w) || 960, vh = (a && a.h) || 540;
    if (quarterTurned()){ var sw = vw; vw = vh; vh = sw; }
    var scale = Math.min(1, 960 / vw);
    canvas.width = Math.round(vw * scale);
    canvas.height = Math.round(vh * scale);

    ctx.clearRect(0, 0, canvas.width, canvas.height);
    live.forEach(paintNote);
    canvas.classList.add('review');
    canvas.style.display = 'block';
    reviewNote = live[live.length - 1];
    startHide(overlayHold * 1000);
  }

  /* Escape clears what is on screen; the next note you reach shows normally. */
  function muteOverlay(){
    if (!reviewNote) return;
    clearHideTimer();
    overlayRemaining = 0;
    hideOverlay();
  }

  /* ---------- comments ---------- */
  /* A moment holds a thread, not one line of text. Notes written before this existed
     have `text` and no `comments`; they are read as a single comment signed with the
     name captured at first startup, and only materialise into a real `comments` array
     when someone adds to them. Nothing is rewritten on load, so opening the app never
     touches an existing note. `text` is kept in step with the first comment, so
     exports, tooltips, the folder store and older builds all keep working. */

  function uid(){ return Date.now() + '-' + Math.random().toString(36).slice(2,7); }

  function commentsOf(note){
    if (Array.isArray(note.comments) && note.comments.length) return note.comments;
    var t = (note.text || '').trim();
    if (!t) return [];
    return [{ id: note.id + ':1', author: note.author || legacyAuthor || '',
              text: t, at: note.at || 0 }];
  }

  function authorOf(c){ return ((c && c.author) || '').trim(); }

  /* one line per comment, for the places with room for only a line */
  function noteLines(note){
    return commentsOf(note).map(function(c){
      var who = authorOf(c);
      return who ? who + ': ' + c.text : c.text;
    });
  }
  function noteSummaryText(note){ return noteLines(note).join('  ·  '); }

  function addComment(note, text){
    text = (text || '').trim();
    if (!text) return false;
    var list = commentsOf(note).slice();
    list.push({ id: uid(), author: userName, text: text, at: Date.now() });
    note.comments = list;
    note.text = list[0].text;
    if (!note.author) note.author = authorOf(list[0]);
    return true;
  }

  function deleteComment(note, commentId){
    var list = commentsOf(note).filter(function(c){ return c.id !== commentId; });
    note.comments = list;
    note.text = list.length ? list[0].text : '';
    note.author = list.length ? authorOf(list[0]) : '';
  }

  /* Two coaches can each hold the same note and add to it, so merging matches on note
     id and then unions the two threads by comment id. Nothing is ever replaced. */
  function mergeNoteLists(existing, incoming){
    var out = Array.isArray(existing) ? existing.slice() : [];
    var byId = {}, addedNotes = 0, addedComments = 0;
    out.forEach(function(n){ byId[n.id] = n; });
    (incoming || []).forEach(function(n){
      if (!n || typeof n.id === 'undefined') return;
      var have = byId[n.id];
      if (!have){ out.push(n); byId[n.id] = n; addedNotes++; return; }
      var mine = commentsOf(have), merged = mine.slice(), seen = {};
      mine.forEach(function(c){ seen[c.id] = true; });
      commentsOf(n).forEach(function(c){
        if (!seen[c.id]){ merged.push(c); seen[c.id] = true; addedComments++; }
      });
      if (merged.length !== mine.length){
        have.comments = merged;
        have.text = merged[0].text;
      }
    });
    out.sort(function(a,b){ return a.time - b.time; });
    return { notes: out, addedNotes: addedNotes, addedComments: addedComments };
  }

  function countLabel(n, one, many){ return n + ' ' + (n === 1 ? one : many); }

  /* one comment in the notes list, with the author it belongs to */
  function commentRow(note, c){
    var row = document.createElement('div');
    row.className = 'cmt';
    var who = authorOf(c);
    if (who){
      var a = document.createElement('span');
      a.className = 'cmt-author';
      a.textContent = who;
      row.appendChild(a);
    }
    var tx = document.createElement('span');
    tx.className = 'cmt-text';
    tx.textContent = c.text;
    row.appendChild(tx);

    var del = document.createElement('button');
    del.type = 'button';
    del.className = 'cmt-del';
    del.textContent = '✕';
    del.title = sessionWritable ? 'Delete this comment' : READONLY_TITLE;
    del.disabled = !sessionWritable;
    del.addEventListener('click', function(e){
      e.stopPropagation();
      if (!confirm('Delete this comment?')) return;
      deleteComment(note, c.id);
      afterThreadChange(note);
    });
    row.appendChild(del);
    return row;
  }

  function commentComposer(note){
    var wrap = document.createElement('div');
    wrap.className = 'cmt-add';
    var input = document.createElement('input');
    input.type = 'text';
    input.className = 'cmt-input';
    input.placeholder = !sessionWritable ? 'Read-only — comments cannot be added'
      : (userName ? 'Add a comment as ' + userName + '…' : 'Add a comment…');
    input.setAttribute('data-note-id', note.id);
    input.disabled = !sessionWritable;
    var post = document.createElement('button');
    post.type = 'button';
    post.className = 'cmt-post';
    post.textContent = 'Post';
    post.disabled = !sessionWritable;
    if (!sessionWritable){ input.title = READONLY_TITLE; post.title = READONLY_TITLE; }

    function submit(){
      if (!addComment(note, input.value)) return;
      input.value = '';
      focusNoteId = note.id;
      afterThreadChange(note);
    }
    /* clicking the row jumps the video, which must not happen while typing */
    wrap.addEventListener('click', function(e){ e.stopPropagation(); });
    input.addEventListener('input', function(){
      wrap.classList.toggle('ready', !!input.value.trim());
    });
    input.addEventListener('keydown', function(e){
      if (e.key === 'Enter'){ e.preventDefault(); submit(); }
    });
    post.addEventListener('click', submit);
    wrap.appendChild(input);
    wrap.appendChild(post);
    return wrap;
  }

  /* one path for every edit to a thread: save, then redraw wherever it shows */
  function afterThreadChange(note){
    persist();
    renderNotes();
    renderMarks();
    if (panelNoteId === note.id){
      panelNoteId = null;
      syncNotePanel(player ? player.getTime() : 0);
    }
    if (lightboxNote && lightboxNote.id === note.id) openLightbox(note);
    if (summaryModal.classList.contains('open')) renderSummaryModalList();
  }

  /* ---------- making a segment straight from a link ---------- */
  /* Every way into a session is this one modal. A segment is just a link with bounds,
     so the two share a form rather than sitting in separate places; the clip key is the
     same one marking in and out produces, so the same segment twice is one session. */
  var newSessionModal = $('new-session-modal');
  var settingsModal = $('settings-modal');

  /* every modal here closes on its backdrop and on Escape, which the global key
     handler cannot do for it because it steps aside for form fields */
  function wireModal(el, close){
    el.addEventListener('click', function(e){ if (e.target === el) close(); });
    el.addEventListener('keydown', function(e){
      if (e.key === 'Escape'){ e.stopPropagation(); close(); }
    });
  }

  /* ---------- a small right-click menu, built fresh each time ---------- */
  var ctxMenuEl = null;
  function closeCtxMenu(){
    if (ctxMenuEl){ ctxMenuEl.remove(); ctxMenuEl = null; }
    document.removeEventListener('mousedown', ctxMenuOutside, true);
    document.removeEventListener('keydown', ctxMenuEscape, true);
  }
  function ctxMenuOutside(e){ if (ctxMenuEl && !ctxMenuEl.contains(e.target)) closeCtxMenu(); }
  function ctxMenuEscape(e){ if (e.key === 'Escape') closeCtxMenu(); }
  /* items: [{ label, action }, ...] */
  function openCtxMenu(x, y, items){
    closeCtxMenu();
    var el = document.createElement('div');
    el.className = 'context-menu';
    items.forEach(function(it){
      var row = document.createElement('button');
      row.type = 'button';
      row.className = 'context-menu-item';
      row.textContent = it.label;
      row.addEventListener('click', function(){ closeCtxMenu(); it.action(); });
      el.appendChild(row);
    });
    document.body.appendChild(el);

    var vw = window.innerWidth, vh = window.innerHeight, r = el.getBoundingClientRect();
    el.style.left = Math.min(x, vw - r.width - 4) + 'px';
    el.style.top = Math.min(y, vh - r.height - 4) + 'px';

    ctxMenuEl = el;
    /* deferred, so the mousedown that opened it doesn't immediately close it */
    setTimeout(function(){
      document.addEventListener('mousedown', ctxMenuOutside, true);
      document.addEventListener('keydown', ctxMenuEscape, true);
    }, 0);
  }

  /* ---------- asking for a line of text ---------- */
  /*
   * Electron does not implement window.prompt - it throws "prompt() is not supported" -
   * so every place that needed a name got one back and silently did nothing. This is
   * the replacement, and it returns a promise so the callers read the same way.
   */
  var askResolve = null;

  function askText(opts){
    opts = opts || {};
    $('ask-title').textContent = opts.title || 'Name';
    var hint = $('ask-hint');
    hint.textContent = opts.hint || '';
    hint.classList.toggle('hidden', !opts.hint);
    $('ask-label').textContent = opts.label || 'Name';

    var input = $('ask-input');
    input.value = opts.value || '';
    input.placeholder = opts.placeholder || '';

    var choices = opts.choices || [], sel = $('ask-choice');
    $('ask-choice-row').classList.toggle('hidden', !choices.length);
    $('ask-choice-label').textContent = opts.choiceLabel || '';
    sel.innerHTML = '';
    choices.forEach(function(c){
      var o = document.createElement('option');
      o.value = c.value;
      o.textContent = c.label;
      sel.appendChild(o);
    });
    if (choices.length && opts.choice) sel.value = opts.choice;

    var dl = $('ask-suggestions');
    dl.innerHTML = '';
    (opts.suggestions || []).forEach(function(f){
      var o = document.createElement('option');
      o.value = f;
      dl.appendChild(o);
    });

    $('ask-modal').classList.add('open');
    setTimeout(function(){ input.focus(); input.select(); }, 30);
    return new Promise(function(resolve){ askResolve = resolve; });
  }

  function closeAsk(value){
    $('ask-modal').classList.remove('open');
    var r = askResolve;
    askResolve = null;
    if (r) r(value);
  }

  $('ask-form').addEventListener('submit', function(e){
    e.preventDefault();
    var text = $('ask-input').value.trim();
    if (!text){ $('ask-input').focus(); return; }
    closeAsk({ text: text, choice: $('ask-choice').value });
  });
  $('ask-cancel').addEventListener('click', function(){ closeAsk(null); });
  wireModal($('ask-modal'), function(){ closeAsk(null); });

  function segmentOn(){ return $('segment-toggle').checked; }

  /* The folder picked in the New session window, for the session it opens. Only ever
     applied to a session that is new and has no notes yet - an existing one is never
     moved from here. The directory is moved once it exists, which is at the first note. */
  var pendingFolder = null, notesLoadedFor = null;
  function folderLabel(f){ return String(f).split('/').join(' / '); }
  function renderSegmentFolders(keep){
    var sel = $('segment-folder');
    if (!sel) return;
    $('segment-folder-row').classList.toggle('hidden', !DESKTOP.folders);
    if (keep === undefined) keep = sel.value;
    var list = foldersFor(defaultVault());
    sel.innerHTML = '';
    function add(value, label){
      var o = document.createElement('option');
      o.value = value; o.textContent = label;
      sel.appendChild(o);
    }
    add('', 'None (top of the vault)');
    list.forEach(function(f){ add(f, folderLabel(f)); });
    if (DESKTOP.folderCreate) add(NEW_FOLDER_OPTION, 'New folder…');
    sel.value = list.indexOf(keep) >= 0 ? keep : '';
  }
  /* what folderCreate made of a typed name: it cleans each part, so look it up again */
  function findFolder(list, typed){
    var want = String(typed || '').split('/').map(function(x){ return x.trim().toLowerCase(); })
      .filter(Boolean).join('/');
    for (var i = 0; i < list.length; i++) if (list[i].toLowerCase() === want) return list[i];
    return '';
  }
  function cleanRel(text){
    return String(text || '').split(/[\\/]/).map(function(x){
      return x.replace(/[<>:"|?*\u0000-\u001f]/g, '').trim().replace(/[. ]+$/, '');
    }).filter(function(x){ return x && x !== '.' && x !== '..'; }).join('/');
  }
  $('segment-folder').addEventListener('change', function(){
    var sel = this;
    if (sel.value !== NEW_FOLDER_OPTION) return;
    var vid = defaultVault();
    renderSegmentFolders('');
    askText({ title: 'New folder', label: 'Folder name',
              hint: 'Made in ' + (vaultName(vid) || 'the vault') + '. Use / to nest.',
              suggestions: foldersFor(vid) }).then(function(r){
      var name = r && cleanRel(r.text);
      if (!name) return;
      return Promise.resolve(DESKTOP.folderCreate(vid, name)).then(loadFolders).then(function(){
        renderSegmentFolders(findFolder(foldersFor(vid), name));
        renderRecent();
      });
    });
  });
  function takeFolderChoice(){
    var sel = $('segment-folder');
    var f = sel && !$('segment-folder-row').classList.contains('hidden') ? sel.value : '';
    pendingFolder = f && f !== NEW_FOLDER_OPTION ? { vault: defaultVault(), folder: f } : null;
  }
  function placeSession(key){
    var e = entryFor(key);
    if (!e || typeof e.placeIn !== 'string' || !DESKTOP.moveSession) return;
    Promise.resolve(DESKTOP.moveSession(key, e.placeIn)).then(function(ok){
      if (!ok) return;                    /* not on disk yet: tried again at the next save */
      delete e.placeIn;
      saveLibrary();
      return loadFolders().then(renderRecent);
    });
  }

  function openNewSession(){
    $('segment-error').textContent = '';
    newSessionVault = '';
    pendingFolder = null;
    renderVaultPicker();
    renderSegmentFolders();
    loadFolders().then(function(){ renderSegmentFolders(); });   /* folders made in Explorer too */
    newSessionModal.classList.add('open');
    setTimeout(function(){ $('segment-url').focus(); }, 30);
  }
  function closeNewSession(){ newSessionModal.classList.remove('open'); }

  function segmentError(msg, focusId){
    $('segment-error').textContent = msg;
    if (focusId) $(focusId).focus();
  }

  function clearNewSession(){
    ['segment-url', 'segment-start', 'segment-end', 'segment-name'].forEach(function(id){
      $(id).value = '';
    });
  }

  $('new-session-btn').addEventListener('click', openNewSession);
  $('segment-cancel').addEventListener('click', cancelNewSession);
  function cancelNewSession(){ pendingFolder = null; closeNewSession(); }
  wireModal(newSessionModal, cancelNewSession);

  /* the times only exist when you say you want part of the video */
  $('segment-toggle').addEventListener('change', function(){
    $('segment-times').classList.toggle('hidden', !segmentOn());
    $('segment-hint').classList.toggle('hidden', !segmentOn());
    if (segmentOn()) $('segment-start').focus();
  });

  $('segment-file-btn').addEventListener('click', function(){
    takeFolderChoice();
    closeNewSession();
    chooseVideo(null);
  });

  if (DESKTOP.folderCreate) $('new-folder-btn').addEventListener('click', newFolder);

  /* Help sits over settings rather than replacing it, so closing it puts you back
     where you were rather than out on the home screen. */
  var helpModal = $('help-modal');
  function closeHelp(){ helpModal.classList.remove('open'); }
  $('help-btn').addEventListener('click', function(){
    helpModal.classList.add('open');
    $('help-modal').querySelector('.help-body').scrollTop = 0;
  });
  $('help-close').addEventListener('click', closeHelp);
  wireModal(helpModal, closeHelp);

  function closeSettings(){ settingsModal.classList.remove('open'); }
  $('settings-btn').addEventListener('click', function(){
    settingsModal.classList.add('open');
    loadVaults();
    refreshTools();
  });
  $('settings-close').addEventListener('click', closeSettings);
  wireModal(settingsModal, closeSettings);

  $('segment-form').addEventListener('submit', function(e){
    e.preventDefault();
    var link = parseYouTube($('segment-url').value);
    if (!link){
      segmentError('Paste a YouTube link, or choose a video file.', 'segment-url');
      return;
    }

    takeFolderChoice();
    /* the whole video: nothing more to read */
    if (!segmentOn()){
      closeNewSession();
      var name = $('segment-name').value.trim();
      if (openUrl($('segment-url').value)){
        if (name) nameOpenSession(name);
        clearNewSession();
      }
      return;
    }

    var startRaw = $('segment-start').value.trim();
    /* an empty start means the beginning - or wherever the link itself points */
    var start = startRaw ? parseClock(startRaw) : (link.startAt || 0);
    if (start === null){
      segmentError('Read the start as 1:30, 1:02:03 or a number of seconds.', 'segment-start');
      return;
    }
    var end = parseClock($('segment-end').value);
    if (end === null){
      segmentError('Give the segment an end - 4:00, 1:02:03 or a number of seconds.',
                   'segment-end');
      return;
    }
    if (end <= start){
      segmentError('The end has to come after the start.', 'segment-end');
      return;
    }

    var segName = $('segment-name').value.trim();
    closeNewSession();
    loadYouTubeClip(link.videoId, start, end, segName || null);
    setNotice('Segment ' + fmt(start) + '-' + fmt(end) + '. Marks you make are timed from ' +
              'the start of the segment.', 9000);
    clearNewSession();
  });

  /* A name typed for a whole video cannot be handed to loadYouTubeVideo the way a clip's
     can, so apply it to the entry once the session is registered. */
  function nameOpenSession(name){
    setTimeout(function(){
      var e = entryFor(videoKey);
      if (!e) return;
      e.customName = name;
      saveLibrary();
      refreshName();
      renderRecent();
    }, 400);
  }

  /* The file this app writes into inside a shared session folder. The name is there so
     the folder stays readable; the install id is there so two coaches with the same name
     still get a file each. */
  function sendAuthor(){
    if (!DESKTOP.setAuthor) return;
    var who = (userName || 'me').toLowerCase().replace(/[^a-z0-9]+/g, '-')
                .replace(/^-+|-+$/g, '').slice(0, 24) || 'me';
    DESKTOP.setAuthor(who + '-' + (authorId || '0000'));
  }

  /* ---------- vaults ---------- */
  function loadVaults(){
    if (!DESKTOP.vaults) return Promise.resolve();
    return DESKTOP.vaults().then(function(list){
      vaults = Array.isArray(list) ? list : [];
      renderVaultList();
      renderVaultPicker();
      renderVaultSwitch();
      showVaultFooter();
    });
  }

  /* adding or forgetting a vault changes which sessions exist, so the library follows */
  function refreshVaults(){
    return loadVaults().then(function(){ return loadLibrary(); }).then(loadFolders);
  }

  /* everything the sessions panel shows, re-read from disk: vault availability, the
     session index, and the folder tree - what the refresh button is for */
  function refreshSessions(){
    var btn = $('refresh-sessions-btn');
    btn.disabled = true;
    btn.classList.add('spinning');
    return refreshVaults().then(loadFolders).then(renderSessionTree).then(function(){
      btn.disabled = false;
      btn.classList.remove('spinning');
    });
  }
  $('refresh-sessions-btn').addEventListener('click', refreshSessions);

  /* This footer used to name the one folder notes were in. With several vaults
     a single path is a half-truth, so it points at the list instead. */
  function showVaultFooter(){
    var el = $('notes-folder');
    if (!el || vaults.length < 2) return;
    el.textContent = vaults.length + ' vaults · manage them in Preferences';
    el.title = 'Open Preferences';
    el.classList.remove('hidden');
    el.onclick = function(){
      settingsModal.classList.add('open');
      loadVaults();
    };
  }

  /* A small badge saying whether this coach can write here right now - shared between
     the vault list and the folder tree, since both need the same open/shut-lock signal. */
  var SVG_NS = 'http://www.w3.org/2000/svg';
  var LOCK_OPEN_D = 'M4.5 7V5a3.5 3.5 0 0 1 6.5-1.8M3.5 7h8v6h-8z';
  var LOCK_SHUT_D = 'M4.5 7V5a3.5 3.5 0 0 1 7 0v2M3.5 7h9v6h-9z';
  function accessBadge(writable, title){
    var el = document.createElement('span');
    el.className = 'access-badge' + (writable ? '' : ' read-only');
    el.title = title;
    var svg = document.createElementNS(SVG_NS, 'svg');
    svg.setAttribute('viewBox', '0 0 16 16');
    svg.setAttribute('aria-hidden', 'true');
    var path = document.createElementNS(SVG_NS, 'path');
    path.setAttribute('d', writable ? LOCK_OPEN_D : LOCK_SHUT_D);
    svg.appendChild(path);
    el.appendChild(svg);
    var sr = document.createElement('span');
    sr.className = 'sr';
    sr.textContent = title;
    el.appendChild(sr);
    return el;
  }

  function renderVaultList(){
    var host = $('vault-list');
    if (!host) return;
    host.innerHTML = '';

    vaults.forEach(function(v){
      var row = document.createElement('div');
      row.className = 'vault-row' + (v.isDefault ? ' is-default' : '') +
                      (v.available ? '' : ' gone');

      var main = document.createElement('div');
      main.className = 'vault-main';
      var name = document.createElement('div');
      name.className = 'vault-name';
      name.textContent = v.name;
      var meta = document.createElement('div');
      meta.className = 'vault-meta vault-path';
      meta.title = 'Open this folder';
      meta.textContent = v.available
        ? v.sessions + ' session' + (v.sessions === 1 ? '' : 's') + ' · ' + v.path
        : 'Folder not found · ' + v.path;
      meta.addEventListener('click', function(){ DESKTOP.reveal(v.path); });
      main.appendChild(name);
      main.appendChild(meta);
      row.appendChild(main);

      if (v.available){
        row.appendChild(accessBadge(v.writable,
          v.writable ? 'You can add and edit notes in this vault' : READONLY_TITLE));
      }

      if (v.isDefault){
        var tag = document.createElement('span');
        tag.className = 'vault-tag';
        tag.textContent = 'new notes';
        row.appendChild(tag);
      } else if (v.available){
        var mk = document.createElement('button');
        mk.type = 'button';
        mk.textContent = 'Make default';
        mk.title = 'New sessions go here';
        mk.addEventListener('click', function(){
          DESKTOP.vaultDefault(v.id).then(function(){ newSessionVault = ''; return refreshVaults(); });
        });
        row.appendChild(mk);
      }

      var ren = document.createElement('button');
      ren.type = 'button';
      ren.textContent = '✎';
      ren.title = 'Rename this vault';
      ren.addEventListener('click', function(){
        askText({ title: 'Rename vault', label: 'Name', value: v.name,
                  hint: 'The name is only ours. The folder keeps its own.' })
          .then(function(r){
            if (!r) return;
            return DESKTOP.vaultRename(v.id, r.text).then(refreshVaults);
          });
      });
      row.appendChild(ren);

      if (vaults.length > 1){
        var del = document.createElement('button');
        del.type = 'button';
        del.className = 'vault-del';
        del.textContent = '✕';
        del.title = 'Forget this vault';
        del.addEventListener('click', function(){
          /* the wording matters: a cross beside a folder full of work reads as delete */
          if (!confirm('Forget the vault "' + v.name + '"?\n\nIts folder and every note ' +
                       'in it stay exactly where they are — this only takes it off the ' +
                       'list. You can add it again at any time.')) return;
          DESKTOP.vaultRemove(v.id).then(function(){ newSessionVault = ''; return refreshVaults(); });
        });
        row.appendChild(del);
      }

      host.appendChild(row);
    });
  }

  function renderVaultSwitch(){
    var wrap = $('vault-switch-wrap'), sel = $('vault-switch');
    if (!wrap || !sel) return;
    wrap.classList.toggle('hidden', !DESKTOP.vaults || !vaults.length);
    sel.innerHTML = '';
    function add(value, label, off){
      var o = document.createElement('option');
      o.value = value; o.textContent = label; o.disabled = !!off;
      sel.appendChild(o);
    }
    if (vaults.length > 1) add('*', 'All vaults');
    vaults.forEach(function(v){ add(v.id, v.name + (v.available ? '' : ' (not found)'), !v.available); });
    if (DESKTOP.vaultAdd) add('+', 'Add a vault…');
    sel.value = viewing() || (vaults.length > 1 ? '*' : defaultVault());
  }
  $('vault-switch').addEventListener('change', function(){
    var pick = this.value;
    if (pick === '+'){
      renderVaultSwitch();
      $('vault-add').click();
      return;
    }
    vaultView = pick === '*' ? '' : pick;
    savePrefs();
    var v = vaultView ? vaultById(vaultView) : null;
    if (v && v.writable === false){
      setNotice('“' + v.name + '” is read-only for you, so new sessions still go into “' +
                vaultName(defaultVault()) + '”.', 12000);
      v = null;
    }
    var then = (v && !v.isDefault && DESKTOP.vaultDefault)
      ? Promise.resolve(DESKTOP.vaultDefault(v.id)).then(function(){ newSessionVault = ''; return refreshVaults(); })
      : Promise.resolve();
    then.then(function(){
      renderVaultSwitch();
      renderRecent();
      if (!editorHome.classList.contains('hidden')) renderEditorList();
      renderClipDest();
    });
  });

  function renderVaultPicker(){
    var row = $('segment-vault-row'), sel = $('segment-vault');
    if (!row || !sel) return;
    /* with one vault there is nothing to choose, so the row is not there at all */
    row.classList.toggle('hidden', vaults.length <= 1);
    sel.innerHTML = '';
    vaults.forEach(function(v){
      if (!v.available) return;
      var o = document.createElement('option');
      o.value = v.id;
      o.textContent = v.name;
      sel.appendChild(o);
    });
    sel.value = defaultVault();
  }

  if (DESKTOP.vaultAdd){
    $('vault-add').addEventListener('click', function(){
      DESKTOP.vaultAdd().then(function(r){
        if (!r) return;
        newSessionVault = '';
        return refreshVaults().then(function(){
          setNotice(r.added
            ? 'Added the vault “' + r.vault.name + '”. Its sessions are in the list now.'
            : 'That folder is already a vault.', 9000);
        });
      });
    });
    $('segment-vault').addEventListener('change', function(){
      newSessionVault = this.value;
      renderSegmentFolders('');
    });
  }

  /* ---------- who is commenting ---------- */
  function refreshWho(){
    var el = $('who-name');
    if (el) el.textContent = userName || 'not set yet';
  }

  function askName(first){
    var input = $('name-input');
    $('name-title').textContent = first ? 'Who is commenting?' : 'Change your name';
    $('name-hint').textContent = first
      ? 'Your name goes on every note you add, so several coaches can comment on the same video. Notes already saved on this machine are signed with this name too.'
      : 'New comments are signed with this name. Comments already saved keep the name they were saved under.';
    $('name-cancel').classList.toggle('hidden', !!first);
    input.value = userName;
    $('name-modal').classList.add('open');
    setTimeout(function(){ input.focus(); input.select(); }, 30);
  }

  $('name-form').addEventListener('submit', function(e){
    e.preventDefault();
    var v = $('name-input').value.trim().slice(0, 40);
    if (!v){ $('name-input').focus(); return; }
    var firstTime = !userName;
    userName = v;
    /* Notes that predate authorship become this person's, once. */
    if (!legacyAuthor) legacyAuthor = v;
    savePrefs();
    sendAuthor();
    $('name-modal').classList.remove('open');
    refreshWho();
    renderNotes();
    if (firstTime) setNotice('Notes you add are signed ' + v + '.');
  });
  $('name-cancel').addEventListener('click', function(){
    $('name-modal').classList.remove('open');
  });
  $('who-change').addEventListener('click', function(){ askName(false); });

  /* ---------- notes list ---------- */
  function renderNotes(){
    notesList.innerHTML = '';
    notesHeading.textContent = notes.length ? 'Notes (' + notes.length + ')' : 'Notes';
    if (!notes.length){
      var empty = document.createElement('div');
      empty.className = 'note-empty';
      empty.textContent = 'No notes yet. Pause where you want, then click "Create Note" to draw on the frame and save it.';
      notesList.appendChild(empty);
      refreshStatus();
      return;
    }
    refreshStatus();

    notes.forEach(function(note){
      var item = document.createElement('div');
      item.className = 'note-item' + (note.id === panelNoteId ? ' current' : '');
      item.dataset.noteId = note.id;

      var body = document.createElement('div');
      body.className = 'note-body';
      var t = document.createElement('div');
      t.className = 'note-time mono';
      t.textContent = fmt(note.time);
      body.appendChild(t);

      var thread = commentsOf(note);
      if (!thread.length){
        var none = document.createElement('div');
        none.className = 'note-text muted';
        none.textContent = 'Drawing only';
        body.appendChild(none);
      }
      thread.forEach(function(c){ body.appendChild(commentRow(note, c)); });
      body.appendChild(commentComposer(note));

      var view = document.createElement('button');
      view.className = 'note-drawing-btn';
      view.textContent = '⛶';
      view.title = 'View drawing';
      view.addEventListener('click', function(e){ e.stopPropagation(); openLightbox(note); });

      var del = document.createElement('button');
      del.className = 'note-del';
      del.textContent = '✕';
      del.title = sessionWritable ? 'Delete note' : READONLY_TITLE;
      del.disabled = !sessionWritable;
      del.addEventListener('click', function(e){ e.stopPropagation(); removeNote(note.id); });

      item.appendChild(body); item.appendChild(view); item.appendChild(del);
      item.addEventListener('click', function(){ jumpTo(note.time, note); });
      notesList.appendChild(item);
    });

    /* posting re-renders the list, so put the cursor back where it was */
    if (focusNoteId){
      var back = notesList.querySelector('.cmt-input[data-note-id="' + focusNoteId + '"]');
      focusNoteId = null;
      if (back) back.focus();
    }
  }

  function renderMarks(){
    markStrip.innerHTML = '';
    var d = player ? player.getDuration() : 0;
    if (!d || !isFinite(d)) return;

    /* the clips of this video, as thin bars under the note marks; and the one being
       marked out right now, dashed, until it is added */
    if (clipsAvailable()){
      var bar = function(a, b, title, cls){
        var r = document.createElement('div');
        r.className = 'mark-range' + (cls ? ' ' + cls : '');
        /* a fraction of the strip; a very short clip is still wide enough to see and click
           (a fifth of one per cent), and never runs past the end */
        var least = 0.002;
        var from = Math.min(Math.max(0, a / d), 1 - least);
        var to = Math.min(1, b / d);
        r.style.left = (from * 100) + '%';
        r.style.width = (Math.max(least, to - from) * 100) + '%';
        r.title = title;
        markStrip.appendChild(r);
        return r;
      };
      if (clipIn !== null && clipOut !== null && clipOut > clipIn){
        bar(clipIn, clipOut, 'The clip being marked: ' + fmt(clipIn) + ' – ' + fmt(clipOut), 'pending');
      }
      clips.forEach(function(c){
        var r = bar(c.start, c.end, c.name + ' · ' + fmt(c.start) + ' – ' + fmt(c.end),
                    c.id === currentClipId ? 'current' : '');
        r.addEventListener('click', function(){
          showTab('clips');
          setCurrentClip(c.id);
          jumpTo(c.start);
          var row = document.querySelector('.clip-row[data-id="' + c.id + '"]');
          if (row) row.scrollIntoView({ block: 'nearest' });
        });
      });
    }
    [clipIn, clipOut].forEach(function(t, i){
      if (t === null || t === undefined) return;
      var e = document.createElement('div');
      e.className = 'mark clip-edge';
      e.style.left = ((t / d) * 100) + '%';
      e.title = (i === 0 ? 'Clip starts ' : 'Clip ends ') + fmt(t);
      markStrip.appendChild(e);
    });
    notes.forEach(function(note){
      var m = document.createElement('div');
      m.className = 'mark';
      m.style.left = ((note.time / d) * 100) + '%';
      var line = noteSummaryText(note);
      m.title = fmt(note.time) + (line ? ' — ' + line : '');
      m.addEventListener('click', function(){ jumpTo(note.time, note); });
      markStrip.appendChild(m);
    });
  }

  function jumpTo(time, note){
    if (!player) return;
    player.pause();
    player.setTime(time);
    seek.value = time;
    updateTime();
    overlayKey = null;
    syncOverlay(time, true);   /* an explicit jump always shows its note */
  }

  function removeNote(id){
    if (!sessionWritable){ setNotice(READONLY_TITLE); return; }
    if (!confirm('Delete this note?')) return;
    var gone = null;
    notes = notes.filter(function(n){
      if (n.id === id){ gone = n; return false; }
      return true;
    });
    if (gone) trash(gone);
    overlayKey = null;
    panelNoteId = null;
    syncNotePanel(player ? player.getTime() : 0);
    persist(); renderNotes(); renderMarks();
    if (lightboxNote && lightboxNote.id === id) closeLightbox();
  }

  /* ---------- recently deleted ---------- */
  /* A deleted note is kept aside rather than destroyed, so a mis-click is never final -
     which was only half true until this could read it back. */
  var trashModal = $('trash-modal');

  function trashKey(){ return videoKey ? siblingKey(videoKey, 'vnotes:trash:') : null; }

  function readTrash(){
    var k = trashKey();
    if (!k) return Promise.resolve([]);
    return store.get(k).then(function(v){ return Array.isArray(v) ? v : []; });
  }

  /* the line only appears when there is something to put back */
  function refreshTrashButton(){
    var btn = $('trash-btn');
    readTrash().then(function(list){
      btn.classList.toggle('hidden', !list.length);
      btn.textContent = 'Recently deleted (' + list.length + ')';
    });
  }

  function openTrash(){
    trashModal.classList.add('open');
    renderTrash();
  }
  function closeTrash(){ trashModal.classList.remove('open'); }

  function renderTrash(){
    var host = $('trash-list');
    host.innerHTML = '';
    readTrash().then(function(list){
      if (!list.length){
        var none = document.createElement('div');
        none.className = 'recent-empty';
        none.textContent = 'Nothing deleted from this session.';
        host.appendChild(none);
        return;
      }
      list.forEach(function(row, i){
        var n = row && row.note;
        if (!n) return;
        var el = document.createElement('div');
        el.className = 'trash-row';

        if (n.image){
          var img = document.createElement('img');
          img.className = 'trash-thumb';
          img.src = n.image;
          img.alt = '';
          el.appendChild(img);
        }

        var main = document.createElement('div');
        main.className = 'trash-main';
        var t = document.createElement('div');
        t.className = 'trash-time mono';
        t.textContent = fmt(n.time);
        var lines = noteLines(n);
        var tx = document.createElement('div');
        tx.className = 'trash-text' + (lines.length ? '' : ' muted');
        tx.textContent = lines.length ? lines.join('  ·  ') : 'Drawing only';
        var when = document.createElement('div');
        when.className = 'trash-when';
        when.textContent = row.deleted ? 'deleted ' + relTime(row.deleted) : '';
        main.appendChild(t); main.appendChild(tx); main.appendChild(when);
        el.appendChild(main);

        var back = document.createElement('button');
        back.type = 'button';
        back.textContent = 'Restore';
        back.addEventListener('click', function(){ restoreNote(i); });
        el.appendChild(back);

        host.appendChild(el);
      });
    });
  }

  /* Back into the notes, and off the trash list. The store drops its tombstone when it
     sees the id again, which is what makes the restore survive a reload. */
  function restoreNote(index){
    if (!sessionWritable){ setNotice(READONLY_TITLE); return; }
    var k = trashKey();
    if (!k) return;
    readTrash().then(function(list){
      var row = list[index];
      if (!row || !row.note) return;
      var already = notes.some(function(n){ return n.id === row.note.id; });
      if (!already){
        notes.push(row.note);
        notes.sort(function(a, b){ return a.time - b.time; });
      }
      list.splice(index, 1);
      return Promise.resolve(store.set(k, list)).then(function(){
        persist();
        renderNotes();
        renderMarks();
        renderTrash();
        refreshTrashButton();
        setNotice(already ? 'That note was already back.'
                          : 'Restored the note at ' + fmt(row.note.time) + '.');
      });
    });
  }

  $('trash-btn').addEventListener('click', openTrash);
  $('trash-close').addEventListener('click', closeTrash);
  wireModal(trashModal, closeTrash);

  var TRASH_MAX = 50;
  function trash(note){
    if (!videoKey) return;
    var key = siblingKey(videoKey, 'vnotes:trash:');
    store.get(key).then(function(old){
      var list = Array.isArray(old) ? old : [];
      list.unshift({ deleted: Date.now(), note: note });
      if (list.length > TRASH_MAX) list.length = TRASH_MAX;
      return store.set(key, list);
    }).then(refreshTrashButton);
  }

  /* ---------- export / import ---------- */
  function downloadBlob(blob, name){
    var url = URL.createObjectURL(blob);
    var a = document.createElement('a');
    a.href = url; a.download = name;
    document.body.appendChild(a); a.click(); a.remove();
    setTimeout(function(){ URL.revokeObjectURL(url); }, 1000);
  }

  $('export-btn').addEventListener('click', function(){
    if (!notes.length){ setNotice('Nothing to export yet.'); return; }
    var payload = {
      video: displayName(),
      summary: summaryValue || '',
      source: source ? {
        kind: source.kind,
        videoId: source.videoId || null,
        url: source.url || null,
        fileName: source.fileName || null
      } : null,
      exported: new Date().toISOString(),
      notes: notes
    };
    downloadBlob(new Blob([JSON.stringify(payload, null, 2)], { type:'application/json' }),
      safeName(displayName()) + '-notes.json');
  });

  /* ---------- stopping on notes ---------- */
  /* Auto-pause and "play to next note" share one stop path. Detection lands up to a
     tick late, so we snap back to the note's exact timestamp — that is the frame the
     drawing was made on, and the only place it lines up with what is underneath. */

  function firstCrossed(prev, t){
    var hit = null;
    notes.forEach(function(n){
      if (prev < n.time && n.time <= t && (hit === null || n.time < hit)) hit = n.time;
    });
    return hit;
  }

  function considerStop(prev, t){
    if (!player || drawing) return;
    var target = null;
    if (autoPause) target = firstCrossed(prev, t);
    if (playTarget !== null && t >= playTarget){
      target = (target === null) ? playTarget : Math.min(target, playTarget);
    }
    if (target === null) return;

    playTarget = null;
    player.pause();
    player.setTime(target);
    /* Load-bearing: without this the next tick sees the same note as freshly
       crossed and pauses again, forever. */
    lastSyncTime = target;
    seek.value = target;
    updateTime();
    syncOverlay(target, true);
  }

  nextNoteBtn.addEventListener('click', playToNextNote);
  function playToNextNote(){
    if (!player || nextNoteBtn.disabled) return;
    var now = player.getTime(), next = null;
    notes.forEach(function(n){
      if (n.time > now + 0.05 && (next === null || n.time < next)) next = n.time;
    });
    if (next === null){ setNotice('No notes after this point.'); return; }
    playTarget = next;
    player.play();
  }

  /* ---------- the note shown over the video ---------- */
  function noteAt(time){
    var hit = null;
    notes.forEach(function(n){
      if (n.time <= time + 0.05 && (hit === null || n.time > hit.time)) hit = n;
    });
    return hit;
  }

  function syncNotePanel(time){
    if (drawing){ noteView.classList.add('hidden'); return; }
    var n = noteAt(time);
    if (!n){
      noteView.classList.add('hidden');
      if (panelNoteId !== null){ panelNoteId = null; highlightCurrentNote(); }
      return;
    }
    noteView.classList.remove('hidden');
    if (n.id === panelNoteId) return;   /* same note — leave it alone */
    panelNoteId = n.id;
    highlightCurrentNote();
    /* Reaching a note reveals it, even if the panel was collapsed. Collapsing
       therefore dismisses the current note rather than muting the panel for good.
       Not saved to prefs — only an explicit chevron click records a preference. */
    if (!notePanelOpen) applyNotePanelOpen(true, false);
    noteViewTime.textContent = fmt(n.time);
    var thread = commentsOf(n);
    noteViewText.innerHTML = '';
    noteViewText.classList.toggle('muted', !thread.length);
    if (!thread.length){
      noteViewText.textContent = 'Drawing only';
    } else {
      /* every comment, scrolled within the strip when there are more than fit */
      thread.forEach(function(c){
        var line = document.createElement('div');
        line.className = 'nv-cmt';
        var who = authorOf(c);
        if (who){
          var a = document.createElement('span');
          a.className = 'nv-who';
          a.textContent = who;
          line.appendChild(a);
        }
        line.appendChild(document.createTextNode(c.text));
        noteViewText.appendChild(line);
      });
      noteViewText.scrollTop = 0;
    }
  }

  function applyNotePanelOpen(open, save){
    notePanelOpen = !!open;
    noteView.classList.toggle('collapsed', !notePanelOpen);
    var btn = $('note-view-toggle');
    btn.setAttribute('aria-expanded', notePanelOpen ? 'true' : 'false');
    btn.title = notePanelOpen ? 'Hide the note' : 'Show the note';
    if (save) savePrefs();
  }
  $('note-view-toggle').addEventListener('click', function(){
    applyNotePanelOpen(!notePanelOpen, true);
  });

  /* ---------- HUD collapse: a manual choice, and an automatic fade ---------- */
  /* Manual: the chevron toggles this, and it's remembered like the note strip's. */
  function applyHudOpen(open, save){
    hudOpen = !!open;
    playerHud.classList.toggle('collapsed', !hudOpen);
    var btn = $('hud-toggle');
    btn.setAttribute('aria-expanded', hudOpen ? 'true' : 'false');
    btn.title = hudOpen ? 'Collapse the controls' : 'Show the controls';
    if (save) savePrefs();
  }
  $('hud-toggle').addEventListener('click', function(){
    applyHudOpen(!hudOpen, true);
  });

  /* Automatic: fades on its own once the cursor stops moving or wanders away from it,
     regardless of the manual choice above - reappears the moment it's needed again. */
  function showHud(){
    playerHud.classList.remove('idle');
    if (hudIdleTimer){ clearTimeout(hudIdleTimer); hudIdleTimer = null; }
  }
  function hudIdleSoon(){
    showHud();
    hudIdleTimer = setTimeout(function(){
      hudIdleTimer = null;
      if (player && !drawing) playerHud.classList.add('idle');
    }, 2000);
  }
  videoWrap.addEventListener('pointermove', hudIdleSoon);


  /* ---------- setting in/out and making a clip ---------- */
  var clipIn = null, clipOut = null, pendingClipName = null;

  function isClip(){ return !!(source && source.segment); }

  function updateClipUi(){
    var box = $('clip-control');
    /* The Clips tab is where every clip and editing tool lives. On a full YouTube video
       the marks make a clip *session* (a clip of a clip is confusing, so a segment offers
       neither), and the tab offers to download the video, which is what makes cutting and
       editing possible. On a video file the marks add a clip to the list below it, which
       can be edited and saved as a file of its own. */
    var yt = !!player && !!source && source.kind === 'youtube' && !isClip();
    var file = clipsAvailable();
    var can = yt || file;
    box.classList.toggle('hidden', !can);
    $('share-clip-btn').classList.toggle('hidden', !isClip());
    $('tab-clips').classList.toggle('hidden', !can);
    if (!can && clipTab === 'clips') showTab('notes');
    /* in the editor the clips are the whole panel, as soon as the video can be cut */
    if (editing && file && clipTab !== 'clips') showTab('clips');
    $('session-tab').classList.toggle('hidden', !player);   /* the player only now exists */
    $('clips-yt').classList.toggle('hidden', !yt);
    $('clips-bar').classList.toggle('hidden', !file);
    $('clips-list').classList.toggle('hidden', !file);
    $('clip-make-btn').classList.toggle('hidden', !yt);
    $('clip-add-btn').classList.toggle('hidden', !file);
    paintClipsHint();
    if (!can) return;

    var label = $('clip-range'), ready = clipIn !== null && clipOut !== null && clipOut > clipIn;
    if (clipIn === null && clipOut === null) label.textContent = '—';
    else label.textContent = (clipIn === null ? '?' : fmt(clipIn)) + ' – ' +
                             (clipOut === null ? '?' : fmt(clipOut));
    label.classList.toggle('partial', !ready);
    $('clip-make-btn').disabled = !ready;
    $('clip-add-btn').disabled = !ready || !sessionWritable;
    $('clip-add-btn').title = sessionWritable ? 'Add a clip from these marks (C)' : READONLY_TITLE;
    renderMarks();
  }

  /* I, O and C work from the Notes tab too; the readout is in the Clips tab, so say what
     happened where the person is looking */
  function markingNotice(text){ if (clipTab !== 'clips') setNotice(text, 7000); }

  $('clip-in-btn').addEventListener('click', function(){
    if (!player) return;
    clipIn = player.getTime();
    if (clipOut !== null && clipOut <= clipIn) clipOut = null;
    updateClipUi();
    markingNotice('Clip starts at ' + fmt(clipIn) +
                  (clipOut !== null ? ' and ends at ' + fmt(clipOut) + ' — press C to add it' : ' — press O where it ends'));
  });
  $('clip-out-btn').addEventListener('click', function(){
    if (!player) return;
    clipOut = player.getTime();
    if (clipIn !== null && clipIn >= clipOut) clipIn = null;
    updateClipUi();
    markingNotice('Clip ends at ' + fmt(clipOut) +
                  (clipIn !== null ? ' — press C to add it' : ' — press I where it starts'));
  });
  $('clip-reset-btn').addEventListener('click', function(){
    clipIn = clipOut = null;
    updateClipUi();
  });
  $('clip-make-btn').addEventListener('click', function(){
    if (!source || !source.videoId || clipIn === null || clipOut === null) return;
    var start = clipIn, end = clipOut;
    var name = (displayName() || 'Clip') + ' · ' + fmt(start) + '–' + fmt(end);
    clipIn = clipOut = null;
    loadYouTubeClip(source.videoId, start, end, name);
    setNotice('Clip created — ' + fmt(end - start) + ' long. Its notes are kept separately.', 10000);
  });
  $('clip-add-btn').addEventListener('click', addClipFromMarks);

  /* ---------- clips cut from a video file ---------- */
  /* A clip here is a named stretch of a video that is on this computer - "Amy, 12:03 to
     12:41" - which can be saved as a file of its own to send to that person. (The clip
     made from a YouTube video, above, is a different thing: a whole session bounded to
     one segment, with notes of its own.)

     A session's clips are a small shared record set, one file per coach and merged by id
     (FolderStore._writeRecords). The contract that keeps it safe in a shared vault is
     that a save sends only what changed - the clips added or edited since the last save,
     and the ids deleted - never the list this window happens to be holding. Where a
     clip was last saved to is not part of that: it is a fact about this computer, and
     lives on this computer's library entry. */
  var clips = [];                  /* this session's clips, in order of start */
  var dirtyClips = {};             /* id -> true: added or edited since the last save */
  var removedClips = [];           /* ids deleted since the last save */
  var clipTab = 'notes', currentClipId = null;
  var clipJobs = {};               /* id -> { percent } while exporting, { error } after a failure */
  var exportingId = null, exportingAll = false;
  var quickCut = false;
  var dlDir = '';                  /* where downloads and clips go; empty means the app's default */
  var editingId = null;            /* the clip whose editor is open (one at a time) */
  var cropMode = false;            /* the crop box is on the picture, to be moved and resized */
  var cropShape = 'free';          /* the shape the box is held to: an id from ClipEdit.ASPECTS */
  var cropDrag = null;             /* a box being dragged: { handle, box, from, ratio, now } */
  var ed = null;                   /* the open editor's pieces: { id, stage, canvas, ctx } */
  var edPaintTimer = 0, edPaintFrame = 0;

  /* only a video file on this computer can be cut and edited: a YouTube player cannot, and
     a session of several videos has no single file to cut (that is for later) */
  function clipsAvailable(){ return !!(player && source && source.kind === 'file' && source.filePath); }

  /* The tab itself is there for that, and for a whole YouTube video, where it offers the
     download that makes cutting possible. Not for a clip of one. */
  function clipsTabAvailable(){
    return clipsAvailable() || !!(player && source && source.kind === 'youtube' && !isClip());
  }

  function clipsKey(){ return videoKey ? siblingKey(videoKey, 'vnotes:clips:') : null; }
  function sortClips(){
    clips.sort(function(a, b){ return (a.start - b.start) || (a.id < b.id ? -1 : 1); });
  }
  function resetClips(){
    clips = []; dirtyClips = {}; removedClips = []; clipJobs = {};
    currentClipId = null; exportingAll = false;
    closeEditor();
    showTab('notes');
    renderClips();
  }

  function loadClips(){
    var key = clipsKey();
    if (!key) return Promise.resolve();
    return store.get(key).then(function(v){
      if (key !== clipsKey()) return;                    /* another session opened meanwhile */
      clips = (v && Array.isArray(v.clips)) ? v.clips : [];
      /* an edit written by another version, or half-written, is made safe here and only in
         memory: nothing is marked changed, so nothing is rewritten because of it */
      clips.forEach(function(c){
        var e = ClipEdit.normaliseEdit(c && c.edit);
        if (e) c.edit = e; else if (c) delete c.edit;
      });
      sortClips();
      renderClips();
      renderMarks();
    });
  }

  /* the fields a clip has, and nothing a window added to it for its own use. `edit` is
     there only when something has been done, so a clip nobody has edited is stored exactly
     as it was before editing existed, and an older version reads it unchanged. */
  function plainClip(c){
    var out = { id: c.id, name: c.name, start: c.start, end: c.end, created: c.created || 0 };
    var e = ClipEdit.normaliseEdit(c.edit);
    if (e) out.edit = e;
    return out;
  }

  /* Sends the changes. The pending sets are emptied before the write starts, so a second
     change made while it is in flight is kept for the next one; if the write fails they
     are put back. */
  function saveClips(){
    var key = clipsKey();
    if (!key || !sessionWritable) return Promise.resolve(false);
    var upserts = clips.filter(function(c){ return dirtyClips[c.id]; });
    var gone = removedClips.slice();
    if (!upserts.length && !gone.length) return Promise.resolve(true);
    upserts.forEach(function(c){ delete dirtyClips[c.id]; });
    removedClips = [];
    return store.set(key, { clips: upserts.map(plainClip), removed: { clips: gone } }).then(function(ok){
      if (ok !== false && ok !== undefined) return true;
      if (key === clipsKey()){
        upserts.forEach(function(c){ dirtyClips[c.id] = true; });
        removedClips = gone.concat(removedClips);
      }
      setNotice('The clips could not be saved just now.');
      return false;
    });
  }

  function round3(t){ return Math.round(t * 1000) / 1000; }
  function defaultClipName(start, end){ return 'Clip ' + fmt(start) + '–' + fmt(end); }
  function clipById(id){
    for (var i = 0; i < clips.length; i++) if (clips[i].id === id) return clips[i];
    return null;
  }

  function addClipFromMarks(){
    if (!clipsAvailable()) return;
    if (!sessionWritable){ setNotice(READONLY_TITLE); return; }
    if (clipIn === null || clipOut === null || clipOut <= clipIn){
      setNotice('Set where the clip starts and ends first (I and O).');
      return;
    }
    var c = {
      id: uid(), name: defaultClipName(clipIn, clipOut),
      start: round3(clipIn), end: round3(clipOut), created: Date.now()
    };
    clips.push(c);
    sortClips();
    dirtyClips[c.id] = true;
    clipIn = clipOut = null;
    saveClips();
    updateClipUi();
    showTab('clips');
    renderClips();
    /* the name is what the person came to type: put the cursor in it, selected */
    var input = document.querySelector('.clip-row[data-id="' + c.id + '"] .clip-name');
    if (input){ input.focus(); input.select(); input.scrollIntoView({ block: 'nearest' }); }
  }

  /* What a saved file was made from, besides the stretch it covers: what was done to the
     clip, and how the session was turned at the time. A file made from something else is
     not this clip's any more. */
  function clipSig(c){
    var k = ClipEdit.editKey(c.edit);
    return k + (rotation ? (k ? ' ' : '') + 'r' + rotation : '');
  }

  /* where a clip's file was last saved, if it is still the same stretch of video, edited
     the same way */
  function clipFileOf(c){
    var e = videoKey ? entryFor(videoKey) : null;
    var f = e && e.clipFiles && e.clipFiles[c.id];
    return (f && f.path && f.start === c.start && f.end === c.end && (f.sig || '') === clipSig(c)) ? f : null;
  }
  function clipEverExported(c){
    var e = videoKey ? entryFor(videoKey) : null;
    return !!(e && e.clipFiles && e.clipFiles[c.id]);
  }
  /* `made` is what the file was cut from when the export began: the clip may have been
     changed while it ran, and the file is then not the clip's */
  function rememberClipFile(key, c, path, made){
    var e = entryFor(key);
    if (!e) return;
    if (!e.clipFiles) e.clipFiles = {};
    e.clipFiles[c.id] = { path: path, start: made.start, end: made.end, sig: made.sig };
    saveLibrary();
  }

  function showTab(name){
    if (name === 'clips' && !clipsTabAvailable()) name = 'notes';
    clipTab = name;
    var clipsOn = name === 'clips';
    $('tab-notes').classList.toggle('selected', !clipsOn);
    $('tab-notes').setAttribute('aria-selected', clipsOn ? 'false' : 'true');
    $('tab-clips').classList.toggle('selected', clipsOn);
    $('tab-clips').setAttribute('aria-selected', clipsOn ? 'true' : 'false');
    $('pane-notes').classList.toggle('hidden', clipsOn);
    $('pane-clips').classList.toggle('hidden', !clipsOn);
    if (clipsOn) refreshDlFolders();     /* folders may have been made since */
    /* these two are about the notes, and sitting over the clips they read as being about those */
    $('export-btn').classList.toggle('hidden', clipsOn);
    if (clipsOn) $('share-clip-btn').classList.add('hidden');
    else $('share-clip-btn').classList.toggle('hidden', !isClip());
  }
  $('tab-notes').addEventListener('click', function(){ showTab('notes'); });
  $('tab-clips').addEventListener('click', function(){ showTab('clips'); });

  function playClip(c){
    if (!player) return;
    player.pause();
    player.setTime(c.start);
    seek.value = c.start;
    updateTime();
    overlayKey = null;
    syncOverlay(c.start, true);
    playTarget = c.end;                 /* the same stop the "play to next note" uses */
    player.play();
    setCurrentClip(c.id);
  }

  /* the clip the playhead is inside, marked in the list and on the strip */
  function setCurrentClip(id){
    if (id === currentClipId) return;
    currentClipId = id;
    var rows = $('clips-list').children;
    for (var i = 0; i < rows.length; i++) rows[i].classList.toggle('current', rows[i].dataset.id === id);
    renderMarks();
  }
  function markClipAt(t){
    if (!clips.length){ if (currentClipId !== null) setCurrentClip(null); return; }
    var hit = null;
    for (var i = 0; i < clips.length; i++){
      if (clips[i].start <= t + 0.05 && t < clips[i].end - 0.02){ hit = clips[i].id; break; }
    }
    setCurrentClip(hit);
  }

  function trimClip(c, which){
    if (!player || !sessionWritable) return;
    var t = round3(player.getTime());
    if (which === 'start'){
      if (t >= c.end - 0.1){ setNotice('The start has to come before the end.'); return; }
      c.start = t;
    } else {
      if (t <= c.start + 0.1){ setNotice('The end has to come after the start.'); return; }
      c.end = t;
    }
    sortClips();
    dirtyClips[c.id] = true;
    saveClips();
    renderClips();
    renderMarks();
  }

  function removeClip(c){
    if (!sessionWritable){ setNotice(READONLY_TITLE); return; }
    var exported = clipEverExported(c);
    if (!confirm('Remove the clip “' + c.name + '”?' +
                 (exported ? '\n\nThe file you saved from it is not deleted.' : ''))) return;
    clips = clips.filter(function(x){ return x.id !== c.id; });
    delete dirtyClips[c.id];
    removedClips.push(c.id);
    delete clipJobs[c.id];
    if (currentClipId === c.id) currentClipId = null;
    if (editingId === c.id) closeEditor();
    saveClips();
    renderClips();
    renderMarks();
  }

  function el(tag, cls, text){
    var n = document.createElement(tag);
    if (cls) n.className = cls;
    if (text !== undefined) n.textContent = text;
    return n;
  }
  var PLAY_ICON = 'M4 2.5v11l9-5.5z';
  function svgIcon(d){
    var s = document.createElementNS(SVG_NS, 'svg');
    s.setAttribute('viewBox', '0 0 16 16');
    s.setAttribute('aria-hidden', 'true');
    var p = document.createElementNS(SVG_NS, 'path');
    p.setAttribute('d', d);
    s.appendChild(p);
    return s;
  }

  /* what the tab says under the list, which differs for a video file and a YouTube video */
  function paintClipsHint(){
    var hint = $('clips-hint');
    if (!hint) return;
    /* the editor has its own hints, and the room is better spent on the editor */
    hint.classList.toggle('hidden', !!editingId);
    if (source && source.kind === 'youtube' && !isClip()){
      hint.textContent = 'Mark where a part starts and ends with I and O, and Make clip opens just that ' +
        'part as a session of its own, with notes of its own. To save clips as video files — and to ' +
        'crop, mirror, flip, turn or slow them down — download the video first.';
      return;
    }
    hint.textContent = clips.length
      ? (sessionWritable ? 'Name each clip for the person it is for, press Edit to crop, mirror, flip, ' +
         'turn or slow it down, then export it. ' : '') +
        'Clips are saved as ordinary video files that play on any phone. A quick cut copies the ' +
        'picture as it is, so a clip with edits is always saved the full way.'
      : 'Mark where a clip starts and ends with I and O while you watch, then press C to add it. ' +
        'Give it the name of the person it is for, edit it if it needs it, and export it to send ' +
        'them just that part.';
  }

  function renderClips(){
    var list = $('clips-list');
    if (!list) return;
    var focused = document.activeElement && document.activeElement.classList &&
                  document.activeElement.classList.contains('clip-name')
                    ? document.activeElement.closest('.clip-row').dataset.id : null;
    var typed = focused ? document.activeElement.value : null;
    /* a button that was just pressed (Edit, or one in the editor): the list is rebuilt
       around it, so the one that was pressed is found again by its row and name */
    var act = document.activeElement, focusTool = null;
    if (act && act.dataset && act.dataset.tool && act.closest && act.closest('.clip-row')){
      focusTool = '.clip-row[data-id="' + act.closest('.clip-row').dataset.id + '"] [data-tool="' + act.dataset.tool + '"]';
    }
    list.innerHTML = '';
    ed = null;                 /* the open editor's pieces are about to be made again */

    $('clips-heading').textContent = clips.length ? 'Clips (' + clips.length + ')' : 'Clips';
    var pending = clips.filter(function(c){ return !clipFileOf(c); }).length;
    var busy = !!exportingId;
    $('clips-all-btn').textContent = busy && exportingAll ? 'Stop' : 'Export all' + (pending ? ' (' + pending + ')' : '');
    $('clips-all-btn').disabled = !clips.length || (!busy && !pending) || (busy && !exportingAll);
    $('clips-quick').checked = quickCut;
    paintClipsHint();

    clips.forEach(function(c){
      var row = el('div', 'clip-row' + (c.id === currentClipId ? ' current' : ''));
      row.dataset.id = c.id;

      var top = el('div', 'clip-top');
      var play = el('button', 'clip-play');
      play.type = 'button';
      play.title = 'Play this clip';
      play.appendChild(svgIcon(PLAY_ICON));
      play.addEventListener('click', function(){ playClip(c); });

      var name = el('input', 'clip-name');
      name.type = 'text';
      name.maxLength = 100;
      name.value = (focused === c.id && typed !== null) ? typed : c.name;
      name.setAttribute('aria-label', 'Clip name');
      name.placeholder = defaultClipName(c.start, c.end);
      name.disabled = !sessionWritable;
      if (!sessionWritable) name.title = READONLY_TITLE;
      name.addEventListener('change', function(){
        var v = name.value.trim() || defaultClipName(c.start, c.end);
        name.value = v;
        if (v === c.name) return;
        c.name = v;
        dirtyClips[c.id] = true;
        saveClips();
        renderMarks();
      });
      name.addEventListener('keydown', function(e){
        if (e.key === 'Enter'){ e.preventDefault(); name.blur(); }
        if (e.key === 'Escape'){ e.stopPropagation(); name.value = c.name; name.blur(); }
      });

      var editOpen = editingId === c.id;
      var editBtn = el('button', 'clip-edit-btn' + (editOpen ? ' selected' : ''), editOpen ? 'Done' : 'Edit');
      editBtn.type = 'button';
      editBtn.dataset.tool = 'open';
      editBtn.title = editOpen ? 'Close the editor'
                    : sessionWritable ? 'Crop, mirror, flip, turn or slow down this clip' : READONLY_TITLE;
      editBtn.disabled = !sessionWritable && !editOpen;
      editBtn.setAttribute('aria-expanded', editOpen ? 'true' : 'false');
      editBtn.addEventListener('click', function(){ toggleEditor(c); });

      var del = el('button', 'clip-del', '✕');
      del.type = 'button';
      del.title = sessionWritable ? 'Remove this clip' : READONLY_TITLE;
      del.disabled = !sessionWritable;
      del.addEventListener('click', function(){ removeClip(c); });
      top.appendChild(play); top.appendChild(name); top.appendChild(editBtn); top.appendChild(del);
      row.appendChild(top);

      var bottom = el('div', 'clip-bottom');
      bottom.appendChild(el('span', 'clip-range-text mono',
        fmt(c.start) + ' – ' + fmt(c.end) + ' · ' + Math.max(1, Math.round(c.end - c.start)) + 's'));
      [['start', 'In', 'Make the clip start at the current moment'],
       ['end', 'Out', 'Make the clip end at the current moment']].forEach(function(t){
        var b = el('button', 'clip-trim', t[1]);
        b.type = 'button';
        b.title = sessionWritable ? t[2] : READONLY_TITLE;
        b.disabled = !sessionWritable;
        b.addEventListener('click', function(){ trimClip(c, t[0]); });
        bottom.appendChild(b);
      });

      var state = el('span', 'clip-state');
      var job = clipJobs[c.id], file = clipFileOf(c);
      if (job && typeof job.percent === 'number'){
        state.appendChild(el('span', '', Math.round(job.percent) + '%'));
        var stop = el('button', '', 'Cancel');
        stop.type = 'button';
        stop.addEventListener('click', function(){ exportingAll = false; DESKTOP.cancelClip(); });
        state.appendChild(stop);
      } else {
        if (job && job.error) state.appendChild(el('span', 'error', job.error));
        else if (file) state.appendChild(el('span', 'done', 'Saved ✓'));
        else if (clipEverExported(c)) state.appendChild(el('span', '', 'Changed since saved'));
        if (file){
          var show = el('button', '', 'Show');
          show.type = 'button';
          show.title = 'Show the file in its folder';
          show.addEventListener('click', function(){ DESKTOP.showInFolder(file.path); });
          state.appendChild(show);
        }
        var go = el('button', file ? '' : 'primary', file ? 'Again' : (job && job.error ? 'Try again' : 'Export'));
        go.type = 'button';
        go.title = file ? 'Save this clip again' : 'Save this clip as a video file';
        go.disabled = busy;
        go.addEventListener('click', function(){ exportClipNow(c); });
        state.appendChild(go);
      }
      bottom.appendChild(state);
      row.appendChild(bottom);

      if (job && typeof job.percent === 'number'){
        var bar = el('div', 'clip-bar');
        var fill = document.createElement('i');
        fill.style.width = job.percent + '%';
        bar.appendChild(fill);
        row.appendChild(bar);
      }

      /* what has been done to it, at a glance; while the editor is open it says so itself */
      var said = ClipEdit.summaryOf(c.edit);
      if (said.length && !editOpen){
        var tags = el('div', 'clip-edits');
        said.forEach(function(s){ tags.appendChild(el('span', 'tag', s)); });
        row.appendChild(tags);
      }
      if (editOpen) row.appendChild(buildEditor(c));
      list.appendChild(row);
    });
    if (editingId && !ed) closeEditor();     /* its clip is gone, removed from another machine */

    /* a rebuild must not take the cursor out of a name being typed, or off the button
       that was just pressed */
    if (focused){
      var again = list.querySelector('.clip-row[data-id="' + focused + '"] .clip-name');
      if (again) again.focus();
    } else if (focusTool){
      var pressed = list.querySelector(focusTool);
      if (pressed && !pressed.disabled) pressed.focus();
    }
    queueEditorPaint();
  }

  /* Progress arrives many times a second; the bar and the number are updated in place
     rather than rebuilding the list, which would also reset anything being typed. */
  function paintClipProgress(id){
    var job = clipJobs[id];
    var row = document.querySelector('.clip-row[data-id="' + id + '"]');
    if (!job || !row || typeof job.percent !== 'number') return;
    var fill = row.querySelector('.clip-bar i');
    if (fill) fill.style.width = job.percent + '%';
    var num = row.querySelector('.clip-state span');
    if (num) num.textContent = Math.round(job.percent) + '%';
  }
  if (DESKTOP.onClipProgress){
    DESKTOP.onClipProgress(function(p){
      if (p && p.phase === 'exporting' && clipJobs[p.id]){
        clipJobs[p.id].percent = p.percent;
        paintClipProgress(p.id);
      }
    });
  }

  /* Where exported clips go. 'dl:' is the downloads folder's Clips/<session> (the old
     behaviour), 'dlf:<a/b>' a folder in the downloads folder, 'v:<vault>|<a/b>' a folder
     in a vault - the last two take the clip straight in, with no subfolder added. */
  var clipDest = 'dl:', dlRoot = '', dlFolders = [];
  function joinPath(root, rel){
    return rel ? String(root).replace(/[\\/]+$/, '') + '\\' + rel.split('/').join('\\') : root;
  }
  function clipTarget(){
    if (clipDest.indexOf('dlf:') === 0) return { dir: dlDir || undefined, sub: clipDest.slice(4), flat: true };
    if (clipDest.indexOf('v:') === 0){
      var bar = clipDest.indexOf('|');
      var v = vaultById(clipDest.slice(2, bar));
      if (v && v.available && v.path) return { dir: joinPath(v.path, clipDest.slice(bar + 1)), flat: true };
      return { error: 'The vault “' + ((v && v.name) || 'chosen') + '” is not available. ' +
                      'Connect it, or pick another place under Save clips to.' };
    }
    return { dir: dlDir || undefined, flat: false };
  }
  function refreshDlFolders(){
    if (!DESKTOP.downloadFolders) return Promise.resolve();
    return Promise.resolve(DESKTOP.downloadFolders(dlDir || undefined)).then(function(r){
      dlRoot = (r && r.root) || '';
      dlFolders = (r && r.folders) || [];
      renderClipDest();
    });
  }
  function renderClipDest(){
    var sel = $('clip-dest');
    if (!sel) return;
    sel.innerHTML = '';
    var values = [];
    function group(label){
      var g = document.createElement('optgroup');
      g.label = label;
      sel.appendChild(g);
      return g;
    }
    function opt(g, value, label){
      var o = document.createElement('option');
      o.value = value; o.textContent = label;
      g.appendChild(o);
      values.push(value);
    }
    var dl = group('Downloads folder');
    opt(dl, 'dl:', 'Clips / ' + ((source && (displayName() || source.label)) || 'the session name'));
    dlFolders.forEach(function(f){ opt(dl, 'dlf:' + f, folderLabel(f)); });
    if (clipDest.indexOf('dlf:') === 0 && values.indexOf(clipDest) < 0) opt(dl, clipDest, folderLabel(clipDest.slice(4)));
    opt(dl, 'dlf+', 'New folder…');

    var v = vaultById(defaultVault());
    if (v && v.available && v.path){
      var vg = group('Vault: ' + v.name);
      opt(vg, 'v:' + v.id + '|', 'Top of the vault');
      foldersFor(v.id).forEach(function(f){ opt(vg, 'v:' + v.id + '|' + f, folderLabel(f)); });
      if (DESKTOP.folderCreate) opt(vg, 'v+', 'New folder…');
    }
    if (values.indexOf(clipDest) < 0 && clipDest.indexOf('v:') === 0){
      var bar = clipDest.indexOf('|'), other = vaultById(clipDest.slice(2, bar));
      if (other){
        /* kept even while it is offline, so the choice does not drift from day to day */
        opt(group('Vault: ' + other.name + (other.available ? '' : ' (not available)')), clipDest,
            folderLabel(clipDest.slice(bar + 1)) || 'Top of the vault');
      }
    }
    if (values.indexOf(clipDest) < 0){ clipDest = 'dl:'; savePrefs(); }
    sel.value = clipDest;
  }
  $('clip-dest').addEventListener('change', function(){
    var pick = this.value;
    if (pick !== 'dlf+' && pick !== 'v+'){ clipDest = pick; savePrefs(); return; }
    this.value = clipDest;
    var vid = defaultVault();
    askText({ title: 'New folder for clips', label: 'Folder name',
              hint: pick === 'v+' ? 'Made in the vault “' + (vaultName(vid) || 'Vault') + '”. Use / to nest.'
                                  : 'Made in your downloads folder when the first clip is saved. Use / to nest.',
              suggestions: pick === 'v+' ? foldersFor(vid) : dlFolders }).then(function(r){
      var name = r && cleanRel(r.text);
      if (!name) return;
      if (pick === 'dlf+'){
        clipDest = 'dlf:' + name;
        savePrefs();
        renderClipDest();
        return;
      }
      return Promise.resolve(DESKTOP.folderCreate(vid, name)).then(loadFolders).then(function(){
        clipDest = 'v:' + vid + '|' + (findFolder(foldersFor(vid), name) || name);
        savePrefs();
        renderClipDest();
        renderRecent();
      });
    });
  });

  /* Cut one clip. Resolves true if a file was made, 'cancelled' if it was stopped. */
  function exportClipNow(c){
    if (exportingId) return Promise.resolve(false);
    if (!clipsAvailable() || !source.filePath){
      setNotice('That video has to be on this computer to cut a clip from it.');
      return Promise.resolve(false);
    }
    var key = videoKey;
    var made = { start: c.start, end: c.end, sig: clipSig(c) };
    var target = clipTarget();
    if (target.error){ setNotice(target.error, 12000); return Promise.resolve(false); }
    exportingId = c.id;
    clipJobs[c.id] = { percent: 0 };
    renderClips();
    return Promise.resolve(DESKTOP.exportClip({
      id: c.id, src: source.filePath, start: c.start, end: c.end, name: c.name,
      sessionName: displayName() || source.label, rotation: rotation, quick: quickCut,
      edit: ClipEdit.normaliseEdit(c.edit) || undefined,
      duration: player ? player.getDuration() : 0, srcBytes: source.fileSize || 0,
      dir: target.dir, sub: target.sub || undefined, flat: target.flat || undefined
    })).then(function(r){
      exportingId = null;
      var here = key === videoKey;
      var outcome = false;
      if (r && r.ok){
        rememberClipFile(key, c, r.path, made);
        if (here) delete clipJobs[c.id];
        outcome = true;
      } else if (r && r.error && r.error.code === 'cancelled'){
        if (here) delete clipJobs[c.id];
        outcome = 'cancelled';
      } else if (here){
        clipJobs[c.id] = { error: (r && r.error && r.error.message) || 'The clip could not be made.' };
      }
      if (here) renderClips();
      return outcome;
    }, function(){
      exportingId = null;
      if (key === videoKey){ clipJobs[c.id] = { error: 'The clip could not be made.' }; renderClips(); }
      return false;
    });
  }

  function exportAllClips(){
    if (exportingId){ exportingAll = false; DESKTOP.cancelClip(); return; }
    var todo = clips.filter(function(c){ return !clipFileOf(c); });
    if (!todo.length) return;
    var made = 0, key = videoKey;
    exportingAll = true;
    renderClips();
    (function next(i){
      if (!exportingAll || i >= todo.length || key !== videoKey){
        exportingAll = false;
        if (key === videoKey) renderClips();
        if (made) setNotice('Saved ' + made + ' clip' + (made === 1 ? '' : 's') + '.', 9000);
        return;
      }
      exportClipNow(todo[i]).then(function(r){
        if (r === true) made++;
        if (r === 'cancelled') exportingAll = false;
        next(i + 1);
      });
    })(0);
  }
  $('clips-all-btn').addEventListener('click', exportAllClips);
  $('clips-folder-btn').addEventListener('click', function(){
    var t = clipTarget();
    if (t.error){ setNotice(t.error, 12000); return; }
    DESKTOP.openDownloadDir(t.dir, t.sub);
  });
  $('clips-quick').addEventListener('change', function(){
    quickCut = this.checked;
    savePrefs();
  });

  /* ---------- editing a clip ---------- */
  /* The editor is a card inside the clip's row. It draws a preview from the video that is
     already loaded - the picture as the saved file will have it: turned, mirrored, cropped -
     so the player above, with its notes and drawings, is left exactly as it is. What is done
     to a clip is stored on the clip alone (`edit`, see clipedit.js), and the saved file is
     cut from the original video by ffmpeg from that same description (clipexport.js); a
     test holds the preview and the file to the same picture.

     Speed and sound are not part of the preview, which is a still frame or the notes player
     going at its own pace: they are in the file. */

  function toggleEditor(c){
    if (editingId === c.id){ closeEditor(); renderClips(); return; }
    editingId = c.id;
    cropMode = false; cropShape = 'free'; cropDrag = null;
    /* the picture to work on is this clip's: if the video is somewhere else, go to its start */
    if (player){
      var t = player.getTime();
      if (t < c.start - 0.05 || t > c.end) jumpTo(c.start);
    }
    renderClips();
    var card = document.querySelector('.clip-row[data-id="' + c.id + '"] .clip-editor');
    if (card && card.scrollIntoView) card.scrollIntoView({ block: 'nearest' });
  }

  function closeEditor(){
    editingId = null; cropMode = false; cropDrag = null; ed = null; cropShape = 'free';
    if (edPaintTimer){ clearTimeout(edPaintTimer); edPaintTimer = 0; }
    if (edPaintFrame){ cancelAnimationFrame(edPaintFrame); edPaintFrame = 0; }
  }

  /* Every tool ends here: the clip is changed, saved, and the row and card drawn again.
     Returns whether anything changed. */
  function changeEdit(c, next){
    if (!sessionWritable){ setNotice(READONLY_TITLE); return false; }
    next = ClipEdit.normaliseEdit(next);
    if (ClipEdit.editKey(next) === ClipEdit.editKey(c.edit)) return false;
    if (next) c.edit = next; else delete c.edit;
    dirtyClips[c.id] = true;
    saveClips();
    renderClips();
    return true;
  }

  /* the size of the picture as it stands, in the video's own pixels: after the session's turn
     and the clip's own */
  function frameOf(c){
    return ClipEdit.orientedSize(video.videoWidth || 16, video.videoHeight || 9,
                                 ClipEdit.totalTurn(rotation, c.edit));
  }
  function shapeRatio(){
    for (var i = 0; i < ClipEdit.ASPECTS.length; i++){
      if (ClipEdit.ASPECTS[i].id === cropShape) return ClipEdit.ASPECTS[i].ratio;
    }
    return null;
  }

  function turnOrMirror(c, what){
    /* a quarter turn changes a box's shape, so a held shape (16:9) would be the wrong way round */
    if (what === 'left' || what === 'right') cropShape = 'free';
    changeEdit(c, ClipEdit.act(c.edit, what));
  }
  function toggleCrop(c){
    cropMode = !cropMode;
    cropDrag = null;
    var e = ClipEdit.normaliseEdit(c.edit);
    /* start with most of the picture, so there is a box to see and to pull in */
    if (cropMode && !(e && e.crop) &&
        changeEdit(c, ClipEdit.withCrop(c.edit, { x: 0.1, y: 0.1, w: 0.8, h: 0.8 }))) return;
    renderClips();
  }
  function chooseShape(c, id){
    cropShape = id;
    var ratio = shapeRatio();
    var e = ClipEdit.normaliseEdit(c.edit), b = e && e.crop, f = frameOf(c);
    if (ratio && changeEdit(c, ClipEdit.withCrop(c.edit,
          ClipEdit.boxForRatio(ratio, f.w, f.h, b ? b.x + b.w / 2 : 0.5, b ? b.y + b.h / 2 : 0.5)))) return;
    renderClips();
  }
  function clearCrop(c){
    cropMode = false; cropDrag = null; cropShape = 'free';
    if (!changeEdit(c, ClipEdit.withCrop(c.edit, null))) renderClips();
  }
  function resetEdits(c){
    cropMode = false; cropDrag = null; cropShape = 'free';
    if (!changeEdit(c, null)) renderClips();
  }

  function buildEditor(c){
    var card = el('div', 'clip-editor');
    var edit = ClipEdit.normaliseEdit(c.edit) || {};
    var can = sessionWritable;

    function tool(text, title, name, on){
      var b = el('button', 'ed-btn', text);
      b.type = 'button';
      b.dataset.tool = name;
      b.title = can ? title : READONLY_TITLE;
      b.disabled = !can;
      b.addEventListener('click', on);
      return b;
    }
    function line(label){
      var r = el('div', 'ed-row');
      r.appendChild(el('span', 'ed-label', label));
      card.appendChild(r);
      return r;
    }

    var stage = el('div', 'ed-stage');
    var canvas = document.createElement('canvas');
    canvas.className = 'ed-canvas';
    canvas.setAttribute('role', 'img');
    canvas.setAttribute('aria-label', 'How the clip will look when it is saved');
    stage.appendChild(canvas);
    card.appendChild(stage);
    ed = { id: c.id, stage: stage, canvas: canvas, ctx: canvas.getContext('2d') };
    wireCropPointer(c, canvas);

    var picture = line('Picture');
    [['left', '↺', 'Turn left', 'Turn the picture a quarter turn to the left'],
     ['right', '↻', 'Turn right', 'Turn the picture a quarter turn to the right'],
     ['mirror', '⇆', 'Mirror', 'Swap left and right, as in a mirror'],
     ['flip', '⇅', 'Flip', 'Swap top and bottom']].forEach(function(t){
      var b = tool(t[1] + ' ' + t[2], t[3], t[0], function(){ turnOrMirror(c, t[0]); });
      b.setAttribute('aria-label', t[2]);
      picture.appendChild(b);
    });

    var crop = line('Crop');
    var cb = tool(cropMode ? 'Done cropping' : (edit.crop ? 'Adjust crop' : 'Crop'),
                  'Choose the part of the picture to keep', 'crop', function(){ toggleCrop(c); });
    cb.classList.toggle('selected', cropMode);
    crop.appendChild(cb);
    if (edit.crop) crop.appendChild(tool('Clear', 'Keep the whole picture', 'clearcrop', function(){ clearCrop(c); }));
    if (cropMode){
      var shapes = line('Shape');
      ClipEdit.ASPECTS.forEach(function(a){
        var b = tool(a.label, a.ratio ? 'Hold the box to ' + a.label : 'Any shape you like',
                     'shape-' + a.id, function(){ chooseShape(c, a.id); });
        b.classList.toggle('selected', cropShape === a.id);
        b.setAttribute('aria-pressed', cropShape === a.id ? 'true' : 'false');
        shapes.appendChild(b);
      });
      card.appendChild(el('p', 'ed-hint', 'Drag the box to move it, and a corner to resize it' +
        (cropShape === 'free' ? ' (or an edge)' : '') + '.'));
    }

    var speed = line('Speed');
    ClipEdit.SPEEDS.forEach(function(s){
      var b = tool(ClipEdit.speedText(s), s < 1 ? 'Slow motion' : s > 1 ? 'Faster than filmed' : 'As filmed',
                   'speed-' + s, function(){ changeEdit(c, ClipEdit.withSpeed(c.edit, s)); });
      b.classList.toggle('selected', Math.abs((edit.speed || 1) - s) < 0.001);
      b.setAttribute('aria-pressed', b.classList.contains('selected') ? 'true' : 'false');
      speed.appendChild(b);
    });

    var sound = line('Sound');
    var lab = el('label', 'seg-check');
    var box = document.createElement('input');
    box.type = 'checkbox';
    box.checked = !!edit.mute;
    box.disabled = !can;
    box.dataset.tool = 'mute';
    box.addEventListener('change', function(){ changeEdit(c, ClipEdit.withMute(c.edit, box.checked)); });
    lab.appendChild(box);
    lab.appendChild(el('span', '', 'Remove the sound'));
    sound.appendChild(lab);

    var said = ClipEdit.summaryOf(edit);
    var foot = el('div', 'ed-foot');
    foot.appendChild(el('span', 'ed-summary', said.length ? said.join(' · ')
                                                          : 'Nothing changed — saved just as filmed.'));
    var reset = tool('Reset', 'Undo everything done to this clip', 'reset', function(){ resetEdits(c); });
    reset.disabled = !can || !said.length;
    foot.appendChild(reset);
    card.appendChild(foot);
    if (edit.speed || edit.mute){
      card.appendChild(el('p', 'ed-hint', 'Speed and sound are in the saved file, not in this preview.'));
    }
    return card;
  }

  /* what is under the pointer decides what dragging does; see ClipEdit.hitTest */
  function wireCropPointer(c, canvas){
    function point(ev){
      var r = canvas.getBoundingClientRect();
      return { x: (ev.clientX - r.left) / r.width, y: (ev.clientY - r.top) / r.height, r: r };
    }
    function hitAt(p){
      return ClipEdit.hitTest(currentBox(c), p.x, p.y, 12 / p.r.width, 12 / p.r.height, !!shapeRatio());
    }
    function cursorFor(hit){
      return hit === 'nw' || hit === 'se' ? 'nwse-resize'
           : hit === 'ne' || hit === 'sw' ? 'nesw-resize'
           : hit === 'n' || hit === 's' ? 'ns-resize'
           : hit === 'e' || hit === 'w' ? 'ew-resize'
           : hit === 'move' ? 'move' : 'default';
    }
    canvas.addEventListener('pointerdown', function(ev){
      if (!cropMode || !sessionWritable || ev.button !== 0) return;
      var p = point(ev), hit = hitAt(p);
      if (!hit) return;
      var box = currentBox(c), f = frameOf(c);
      /* a held shape is the box's own shape as it is now, so it survives a turn */
      cropDrag = { handle: hit, box: box, from: p, now: null,
                   ratio: shapeRatio() ? ClipEdit.pixelRatio(box, f.w, f.h) : null };
      try { canvas.setPointerCapture(ev.pointerId); } catch (e) {}
      ev.preventDefault();
    });
    canvas.addEventListener('pointermove', function(ev){
      if (!cropMode) return;
      var p = point(ev);
      if (!cropDrag){ canvas.style.cursor = sessionWritable ? cursorFor(hitAt(p)) : 'default'; return; }
      var f = frameOf(c);
      cropDrag.now = cropDrag.handle === 'move'
        ? ClipEdit.moveBox(cropDrag.box, p.x - cropDrag.from.x, p.y - cropDrag.from.y)
        : ClipEdit.resizeBox(cropDrag.box, cropDrag.handle, p.x, p.y, cropDrag.ratio, f.w, f.h);
      paintEditor();
    });
    function finish(ev){
      if (!cropDrag) return;
      var done = cropDrag.now;
      cropDrag = null;
      try { canvas.releasePointerCapture(ev.pointerId); } catch (e) {}
      if (done) changeEdit(c, ClipEdit.withCrop(c.edit, done));
    }
    canvas.addEventListener('pointerup', finish);
    canvas.addEventListener('pointercancel', finish);
  }

  /* the box being shown: the one being dragged, else the clip's, else all of the picture */
  function currentBox(c){
    if (cropDrag && cropDrag.now) return cropDrag.now;
    var e = ClipEdit.normaliseEdit(c.edit);
    return (e && e.crop) || { x: 0, y: 0, w: 1, h: 1 };
  }

  /* Paint when the picture changes, and keep painting while it plays. A window that is not
     on screen is given no animation frames, so a timer is set beside the frame request and
     whichever comes first does the work. */
  function queueEditorPaint(){
    if (!ed || edPaintFrame || edPaintTimer) return;
    var run = function(){
      if (edPaintFrame){ cancelAnimationFrame(edPaintFrame); edPaintFrame = 0; }
      if (edPaintTimer){ clearTimeout(edPaintTimer); edPaintTimer = 0; }
      paintEditor();
      if (ed && !video.paused && !video.ended) queueEditorPaint();
    };
    edPaintFrame = requestAnimationFrame(run);
    edPaintTimer = setTimeout(run, 80);
  }
  ['loadeddata', 'seeked', 'play', 'playing', 'pause', 'timeupdate'].forEach(function(n){
    video.addEventListener(n, queueEditorPaint);
  });
  window.addEventListener('resize', queueEditorPaint);

  /*
   * The preview. The saved file is the original picture turned, then mirrored, then cropped
   * (clipexport.js builds the filters in that order), and this draws it in the same order:
   * the frame is centred, mirrored, turned, and drawn, and the part to keep is then moved
   * into the canvas. While the box is being drawn the whole picture is shown with the
   * outside of the box dimmed, because that is what there is to point at.
   */
  function paintEditor(){
    if (!ed || !ed.canvas.isConnected) return;
    var c = clipById(ed.id);
    if (!c) return;
    var cv = ed.canvas, ctx = ed.ctx;
    var vw = video.videoWidth, vh = video.videoHeight;
    var edit = ClipEdit.normaliseEdit(c.edit);
    var turn = ClipEdit.totalTurn(rotation, edit);
    var o = ClipEdit.orientedSize(vw || 16, vh || 9, turn);
    var crop = (!cropMode && edit && edit.crop) ? edit.crop : null;
    var viewW = crop ? crop.w * o.w : o.w, viewH = crop ? crop.h * o.h : o.h;

    var availW = Math.max(120, ed.stage.clientWidth - 8);
    var scale = Math.min(availW / viewW, 240 / viewH);
    var cssW = Math.max(1, Math.round(viewW * scale)), cssH = Math.max(1, Math.round(viewH * scale));
    var dpr = window.devicePixelRatio || 1;
    var pw = Math.max(1, Math.round(cssW * dpr)), ph = Math.max(1, Math.round(cssH * dpr));
    if (cv.width !== pw || cv.height !== ph){ cv.width = pw; cv.height = ph; }   /* resizing clears it */
    cv.style.width = cssW + 'px';
    cv.style.height = cssH + 'px';

    ctx.setTransform(1, 0, 0, 1, 0, 0);
    ctx.fillStyle = '#000';
    ctx.fillRect(0, 0, pw, ph);
    if (!(vw > 0 && vh > 0 && video.readyState >= 2)) return;         /* nothing to show yet */

    var k = pw / viewW;                                  /* canvas pixels per picture pixel */
    ctx.setTransform(k, 0, 0, k, crop ? -crop.x * o.w * k : 0, crop ? -crop.y * o.h * k : 0);
    ctx.translate(o.w / 2, o.h / 2);
    if (edit && edit.mirror) ctx.scale(-1, 1);           /* after the turn, so it comes first here */
    ctx.rotate(turn * Math.PI / 180);
    ctx.drawImage(video, -vw / 2, -vh / 2, vw, vh);
    ctx.setTransform(1, 0, 0, 1, 0, 0);

    if (cropMode) paintCropBox(ctx, cv, c, dpr);
  }

  function paintCropBox(ctx, cv, c, dpr){
    var b = currentBox(c), W = cv.width, H = cv.height;
    var x = b.x * W, y = b.y * H, w = b.w * W, h = b.h * H;
    var accent = themeColor('--accent-2', '#6fcfc8');
    ctx.fillStyle = 'rgba(0,0,0,.6)';
    ctx.fillRect(0, 0, W, y);
    ctx.fillRect(0, y + h, W, H - y - h);
    ctx.fillRect(0, y, x, h);
    ctx.fillRect(x + w, y, W - x - w, h);
    ctx.lineWidth = dpr;
    ctx.strokeStyle = 'rgba(255,255,255,.35)';
    ctx.beginPath();
    for (var i = 1; i < 3; i++){
      ctx.moveTo(x + w * i / 3, y); ctx.lineTo(x + w * i / 3, y + h);
      ctx.moveTo(x, y + h * i / 3); ctx.lineTo(x + w, y + h * i / 3);
    }
    ctx.stroke();
    ctx.lineWidth = 2 * dpr;
    ctx.strokeStyle = accent;
    ctx.strokeRect(x, y, w, h);
    ctx.fillStyle = accent;
    var s = 4 * dpr;
    var pts = [[x, y], [x + w, y], [x, y + h], [x + w, y + h]];
    if (!shapeRatio()) pts.push([x + w / 2, y], [x + w / 2, y + h], [x, y + h / 2], [x + w, y + h / 2]);
    pts.forEach(function(p){ ctx.fillRect(p[0] - s, p[1] - s, 2 * s, 2 * s); });
  }

  /* ---------- downloading a YouTube video ---------- */
  /* The download itself is the main process's job (electron/ytdl.js): this sends it a
     link and shows what it reports. It is for finished videos, and the person has to say
     they may save the one in front of them, once. What comes back is a file like any
     other, so it opens as an ordinary session - with a frame to draw on, offline, and
     clips - and keeps a note of where it came from. */
  var dl = null;                      /* the download in front of the person, or null */
  var downloadAck = false;
  var DL_HEIGHTS = [1080, 720, 480];

  function fmtBytes(n){
    if (!isFinite(n) || n <= 0) return '';
    return n >= 1e9 ? (n / 1e9).toFixed(1) + ' GB' : Math.max(1, Math.round(n / 1e6)) + ' MB';
  }
  function fmtLeft(sec){
    if (!isFinite(sec) || sec < 0) return '';
    if (sec < 90) return Math.round(sec) + ' s';
    return Math.round(sec / 60) + ' min';
  }

  /* the folder shown in the download window and in Preferences */
  function refreshDownloadDir(){
    return Promise.resolve(DESKTOP.downloadDir ? DESKTOP.downloadDir() : '').then(function(def){
      var shown = dlDir || def || '';
      $('dl-dest').textContent = shown;
      $('dl-dest').title = shown;
      $('dl-dir-text').textContent = shown || '—';
      $('editor-dl-dir').textContent = shown || '—';
      $('editor-dl-dir').title = shown;
      $('dl-dir-text').title = shown;
      return shown;
    });
  }
  function chooseDownloadDir(){
    return Promise.resolve(DESKTOP.chooseDownloadDir(dlDir || undefined)).then(function(p){
      if (!p) return;
      dlDir = p;
      savePrefs();
      refreshDownloadDir();
      refreshDlFolders();
    });
  }
  $('dl-dest-change').addEventListener('click', chooseDownloadDir);
  $('dl-dir-change').addEventListener('click', chooseDownloadDir);
  $('editor-dl-dir-change').addEventListener('click', chooseDownloadDir);
  $('dl-dir-open').addEventListener('click', function(){ DESKTOP.openDownloadDir(dlDir || undefined); });

  function showDlError(err){
    var e = err || {};
    $('dl-error').textContent = e.message || 'Something went wrong.';
    /* the failures a newer downloader can fix */
    $('dl-update').classList.toggle('hidden', ['bot', 'extractor', 'failed'].indexOf(e.code) < 0);
  }

  /* what the video offers, as the choices of quality that are actually different */
  function fillQualities(info){
    var sel = $('dl-quality');
    sel.innerHTML = '';
    var have = info.heights || [], seen = {};
    DL_HEIGHTS.forEach(function(ceiling){
      var chosen = 0;
      have.forEach(function(h){ if (h <= ceiling && h > chosen) chosen = h; });
      var tag = have.length ? (chosen || ceiling) : ceiling;
      if (seen[tag]) return;                         /* the same picture under two names */
      seen[tag] = true;
      var size = fmtBytes(info.bytes && info.bytes[ceiling]);
      var o = document.createElement('option');
      o.value = ceiling;
      o.textContent = tag + 'p' + (size ? ' · about ' + size : '') + (ceiling === 1080 ? ' · best' : '');
      sel.appendChild(o);
    });
  }

  function openDownload(videoId, fromKey){
    var mine = dl = {
      videoId: videoId, link: 'https://www.youtube.com/watch?v=' + videoId,
      info: null, fromKey: fromKey || null, running: false
    };
    ['dl-card', 'dl-options', 'dl-progress'].forEach(function(id){ $(id).classList.add('hidden'); });
    $('dl-error').textContent = '';
    $('dl-update').classList.add('hidden');
    $('dl-lookup').textContent = 'Looking up the video…';
    $('dl-start').disabled = true;
    $('dl-start').textContent = 'Download';
    $('dl-cancel').textContent = 'Cancel';
    $('download-modal').classList.add('open');
    refreshDownloadDir();

    Promise.resolve(DESKTOP.probeVideo(mine.link)).then(function(r){
      if (dl !== mine) return;                       /* closed while it was looking */
      $('dl-lookup').textContent = '';
      if (!r || !r.ok){ showDlError(r && r.error); return; }

      var info = mine.info = r.info;
      var thumb = /^https:\/\//.test(info.thumbnail || '') ? info.thumbnail : '';
      $('dl-thumb').src = thumb;
      $('dl-thumb').classList.toggle('hidden', !thumb);
      $('dl-title').textContent = info.title || mine.videoId;
      $('dl-sub').textContent = [info.channel, info.duration ? fmt(info.duration) : ''].filter(Boolean).join(' · ');
      fillQualities(info);
      $('dl-ack').checked = downloadAck;
      $('dl-ack-row').classList.toggle('hidden', downloadAck);
      $('dl-card').classList.remove('hidden');
      $('dl-options').classList.remove('hidden');
      $('dl-start').disabled = false;
      $('dl-start').focus();
    }, function(){
      if (dl === mine){ $('dl-lookup').textContent = ''; showDlError({ message: 'The video could not be looked up.' }); }
    });
  }

  function closeDownload(){
    if (dl && dl.running) return;                    /* only the Cancel button stops a download */
    pendingFolder = null;                            /* given up: the folder was for that video */
    $('download-modal').classList.remove('open');
    dl = null;
  }
  $('dl-cancel').addEventListener('click', function(){
    if (dl && dl.running){ DESKTOP.cancelDownload(); return; }
    closeDownload();
  });
  wireModal($('download-modal'), closeDownload);

  $('dl-start').addEventListener('click', function(){
    var mine = dl;
    if (!mine || !mine.info || mine.running) return;
    if (!downloadAck){
      if (!$('dl-ack').checked){
        $('dl-error').textContent = 'Tick the box to say you may save this video.';
        $('dl-ack').focus();
        return;
      }
      downloadAck = true;
      savePrefs();
    }
    var height = parseInt($('dl-quality').value, 10) || 1080;
    mine.running = true;
    $('dl-error').textContent = '';
    $('dl-update').classList.add('hidden');
    $('dl-options').classList.add('hidden');
    $('dl-progress').classList.remove('hidden');
    $('dl-progress').querySelector('.dl-bar').classList.add('busy');
    $('dl-bar-fill').style.width = '';
    $('dl-progress-text').textContent = 'Starting…';
    $('dl-start').disabled = true;
    $('dl-cancel').textContent = 'Cancel download';

    Promise.resolve(DESKTOP.downloadVideo(mine.link, {
      dir: dlDir || undefined, height: height,
      expectedBytes: (mine.info.bytes && mine.info.bytes[height]) || 0
    })).then(function(r){
      if (dl !== mine) return;
      mine.running = false;
      if (r && r.ok && r.file){ finishDownload(mine, r.file); return; }

      /* back to the choices, with what went wrong */
      $('dl-progress').classList.add('hidden');
      $('dl-options').classList.remove('hidden');
      $('dl-start').disabled = false;
      $('dl-cancel').textContent = 'Cancel';
      if (r && r.error && r.error.code === 'cancelled') $('dl-error').textContent = '';
      else showDlError(r && r.error);
    }, function(){
      if (dl !== mine) return;
      mine.running = false;
      $('dl-progress').classList.add('hidden');
      $('dl-options').classList.remove('hidden');
      $('dl-start').disabled = false;
      $('dl-cancel').textContent = 'Cancel';
      showDlError({ message: 'The download failed.' });
    });
  });

  if (DESKTOP.onDownloadProgress){
    DESKTOP.onDownloadProgress(function(p){
      if (!dl || !dl.running || !p || p.id !== dl.videoId) return;
      var box = $('dl-progress').querySelector('.dl-bar');
      var known = p.phase === 'downloading' && typeof p.percent === 'number';
      box.classList.toggle('busy', !known);
      if (known) $('dl-bar-fill').style.width = p.percent + '%';
      var what = p.phase === 'merging' ? 'Joining the picture and the sound…'
               : p.phase === 'done' ? 'Done'
               : p.phase === 'starting' ? 'Starting…'
               : (p.stream >= 2 ? 'Downloading the sound' : 'Downloading the video');
      var bits = [what];
      if (known) bits[0] += ' · ' + Math.round(p.percent) + '%';
      if (p.speed > 0) bits.push(fmtBytes(p.speed) + '/s');
      if (p.eta > 0 && known) bits.push(fmtLeft(p.eta) + ' left');
      $('dl-progress-text').textContent = bits.join(' · ');
    });
  }

  $('dl-update').addEventListener('click', function(){
    var mine = dl;
    if (!mine || mine.running) return;
    var btn = $('dl-update');
    btn.disabled = true;
    $('dl-error').textContent = 'Updating the downloader…';
    Promise.resolve(DESKTOP.toolsUpdate()).then(function(r){
      btn.disabled = false;
      if (dl !== mine) return;
      if (r && r.ok){ openDownload(mine.videoId, mine.fromKey); return; }   /* look again with the new one */
      $('dl-error').textContent = (r && r.message) || 'The update did not work.';
    });
  });

  /* The file is on disk: open it as a session of its own. It lands in the vault of the
     YouTube session it came from, named for the video, and remembers where it is from. */
  function finishDownload(d, file){
    closeDownloadNow();
    pendingClipName = (d.info.title || '').slice(0, 80) || null;
    loadFilePath(file, null, {
      vault: d.fromKey ? vaultOf(d.fromKey) : undefined,
      downloadedFrom: { videoId: d.videoId, url: d.link, title: d.info.title || '', at: Date.now() }
    });
    setNotice('Downloaded “' + (d.info.title || file.name) + '”. You can cut clips from it now.', 12000);
    if (d.fromKey) offerNotesAcross(d.fromKey);
  }
  function closeDownloadNow(){
    $('download-modal').classList.remove('open');
    dl = null;
  }

  /* The notes made on the YouTube version line up with the downloaded one - it is the
     same recording - so offer to bring them over. Only ever adds, and the originals stay. */
  function offerNotesAcross(fromKey){
    var toKey = videoKey;
    store.get(fromKey).then(function(list){
      if (!isNoteList(list) || !list.length) return;
      var n = list.length;
      if (!confirm('The YouTube version of this video has ' + n + ' note' + (n === 1 ? '' : 's') +
                   '.\n\nCopy ' + (n === 1 ? 'it' : 'them') + ' across, so ' +
                   (n === 1 ? 'it appears' : 'they appear') + ' on the downloaded video too?\n\n' +
                   'The originals stay where they are.')) return;
      return store.get(toKey).then(function(existing){
        var res = mergeNoteLists(existing, list);
        if (!res.addedNotes && !res.addedComments) return;
        return store.set(toKey, res.notes).then(function(){
          if (videoKey === toKey){
            notes = res.notes;
            overlayKey = null;
            renderNotes(); renderMarks(); touchLibrary();
          }
          setNotice('Copied ' + res.addedNotes + ' note' + (res.addedNotes === 1 ? '' : 's') + ' across.', 9000);
        });
      });
    });
  }

  $('segment-download-btn').addEventListener('click', function(){
    var link = parseYouTube($('segment-url').value);
    if (!link){
      segmentError('Paste the link of the YouTube video to download first.', 'segment-url');
      return;
    }
    /* if this video already has a session here, its notes can follow it */
    var known = null;
    for (var i = 0; i < library.length; i++){
      if (innerOf(library[i].key) === 'vnotes:yt:' + link.videoId){ known = library[i]; break; }
    }
    takeFolderChoice();
    closeNewSession();
    openDownload(link.videoId, known ? known.key : null);
  });
  $('clip-download-btn').addEventListener('click', function(){
    if (source && source.videoId) openDownload(source.videoId, videoKey);
  });

  /* ---------- the video tools, in Preferences ---------- */
  function refreshTools(){
    refreshDownloadDir();
    var line = $('tools-line');
    if (!DESKTOP.toolsStatus){ line.textContent = 'not available'; return Promise.resolve(); }
    line.textContent = 'checking…';
    return Promise.resolve(DESKTOP.toolsStatus()).then(function(s){
      if (!s){ line.textContent = 'not available'; return; }
      var y = s.ytdlp && s.ytdlp.version ? 'downloader ' + s.ytdlp.version + (s.ytdlp.updated ? ' (updated)' : '') : 'downloader missing';
      var f = s.ffmpeg && s.ffmpeg.version ? 'cutter ' + s.ffmpeg.version : 'cutter missing';
      line.textContent = y + ' · ' + f;
    });
  }
  $('tools-update').addEventListener('click', function(){
    var btn = $('tools-update');
    btn.disabled = true;
    $('tools-line').textContent = 'updating…';
    Promise.resolve(DESKTOP.toolsUpdate()).then(function(r){
      btn.disabled = false;
      $('tools-hint').textContent = (r && r.message) || 'The update did not work.';
      return refreshTools();
    });
  });

  /* ---------- sharing a clip ---------- */
  function clipPayload(){
    var seg = source.segment;
    return {
      format: 'video-notes-clip', version: 1,
      saved: new Date().toISOString(),
      name: displayName(),
      videoId: source.videoId,
      url: source.url,
      /* deep link straight to the segment, so the file is useful without the app */
      sourceUrl: 'https://www.youtube.com/watch?v=' + source.videoId +
                 '&t=' + Math.floor(seg.start),
      segment: { start: seg.start, end: seg.end },
      summary: summaryValue || '',
      notes: notes                       /* times are relative to segment.start */
    };
  }

  $('share-clip-btn').addEventListener('click', function(){
    if (!isClip()){ setNotice('Only a clip can be shared this way.'); return; }
    if (!notes.length && !summaryValue.trim()){
      setNotice('Add a note or a summary before sharing this clip.');
      return;
    }
    var p = clipPayload();
    downloadBlob(new Blob([JSON.stringify(p, null, 2)], { type:'application/json' }),
      safeName(p.name) + '-clip.json');
    setNotice('Clip saved with ' + notes.length + ' note' + (notes.length === 1 ? '' : 's') + '.');
  });

  $('open-clip-btn').addEventListener('click', function(){ $('clip-input').click(); });
  $('clip-input').addEventListener('change', function(e){
    var f = e.target.files && e.target.files[0];
    if (!f) return;
    var reader = new FileReader();
    reader.onload = function(){
      var data;
      try{ data = JSON.parse(reader.result); }
      catch(err){ setNotice('That file could not be read.'); return; }
      openSharedClip(data);
    };
    reader.readAsText(f);
    e.target.value = '';
  });

  function openSharedClip(data){
    if (!data || data.format !== 'video-notes-clip' || !data.videoId || !data.segment){
      setNotice('That is not a shared clip file.');
      return;
    }
    var start = +data.segment.start, end = +data.segment.end;
    if (!isFinite(start) || !isFinite(end) || end <= start){
      setNotice('That clip file has an unusable segment.');
      return;
    }
    var key = clipKey(data.videoId, start, end);
    var incoming = Array.isArray(data.notes) ? data.notes : [];

    /* merge rather than replace, so opening a clip twice - or a newer copy of one
       you have already annotated - cannot cost you your own notes */
    store.get(key).then(function(existing){
      var merged = Array.isArray(existing) ? existing.slice() : [];
      var seen = {};
      merged.forEach(function(n){ seen[n.id] = true; });
      var added = 0;
      incoming.forEach(function(n){
        if (n && !seen[n.id]){ merged.push(n); seen[n.id] = true; added++; }
      });
      merged.sort(function(a, b){ return a.time - b.time; });
      return store.set(key, merged).then(function(){
        /* only fill an empty summary, never overwrite one already written */
        if (typeof data.summary === 'string' && data.summary.trim()){
          return store.get('vnotes:summary:' + key).then(function(cur){
            var have = cur && typeof cur.text === 'string' ? cur.text.trim() : '';
            if (!have) return store.set('vnotes:summary:' + key,
              { text: data.summary, updated: Date.now(), author: userName });
          }).then(function(){ return added; });
        }
        return added;
      });
    }).then(function(added){
      loadYouTubeClip(data.videoId, start, end, data.name || null);
      setNotice(added
        ? 'Opened shared clip — ' + added + ' note' + (added === 1 ? '' : 's') + ' added.'
        : 'Opened shared clip — you already had every note in it.', 12000);
    }).catch(function(err){
      /* without this a storage failure is completely silent: nothing opens and
         nothing is said, which is indistinguishable from the click not registering */
      setNotice('Could not open that clip: ' + (err && err.message ? err.message : err), 20000);
    });
  }

  /* ---------- themes ---------- */
  /* Every theme is a token set on the root element, so nothing else has to know
     which one is on. The pen palette is not themed: those colours are content. */
  function applyTheme(id, save){
    theme = id || '';
    if (theme) document.documentElement.setAttribute('data-theme', theme);
    else document.documentElement.removeAttribute('data-theme');
    var chips = $('theme-row').children;
    for (var i = 0; i < chips.length; i++){
      chips[i].classList.toggle('selected', chips[i].dataset.theme === theme);
    }
    if (save) savePrefs();
  }

  function renderThemes(){
    var row = $('theme-row');
    row.innerHTML = '';
    THEMES.forEach(function(t){
      var chip = document.createElement('button');
      chip.type = 'button';
      chip.className = 'theme-chip' + (t.id === theme ? ' selected' : '');
      chip.dataset.theme = t.id;
      chip.title = t.name;

      var sw = document.createElement('span');
      sw.className = 'theme-swatch';
      t.swatch.forEach(function(c){
        var i = document.createElement('i');
        i.style.background = c;
        sw.appendChild(i);
      });
      chip.appendChild(sw);
      chip.appendChild(document.createTextNode(t.name));
      chip.addEventListener('click', function(){ applyTheme(t.id, true); });
      row.appendChild(chip);
    });
  }

  /* ---------- sound ---------- */
  /* Both sources speak 0..1 through the facade; YouTube's 0..100 is its own problem. */
  function applySound(){
    if (player && player.setVolume){
      player.setVolume(volume);
      player.setMuted(muted);
    }
    volumeRange.value = volume;
    muteBtn.classList.toggle('muted', muted || volume === 0);
    muteBtn.title = muted ? 'Unmute (M)' : 'Mute (M)';
  }

  volumeRange.addEventListener('input', function(){
    volume = parseFloat(this.value);
    /* dragging up from silence is an unmute */
    if (volume > 0 && muted) muted = false;
    applySound();
  });
  volumeRange.addEventListener('change', savePrefs);

  muteBtn.addEventListener('click', function(){
    muted = !muted;
    /* unmuting from a zeroed slider needs an audible level to return to */
    if (!muted && volume === 0){ volume = 0.5; }
    applySound();
    savePrefs();
  });


  /* ---------- playback rate ---------- */
  /* Not persisted: opening a match already in slow motion would be a surprise, and
     <video> resets playbackRate on a source change anyway. */
  function applyRate(){
    if (player && player.setRate) player.setRate(rate);
    rateBtn.textContent = (rate === 1 ? '1' : String(rate)) + '×';
    rateBtn.classList.toggle('slow', rate !== 1);
  }
  rateBtn.addEventListener('click', function(){
    rate = RATES[(RATES.indexOf(rate) + 1) % RATES.length];
    applyRate();
  });

  /* ---------- rotation ---------- */
  /* The rotor holds the video and the canvas, so both turn together and a drawing
     stays on the thing it marks. Two consequences handled below: at 90/270 the box
     ratio inverts, and the rotor has to be sized with width and height swapped —
     a rotated 100%x100% box cannot be made to fill by any uniform scale. */
  function quarterTurned(){ return rotation === 90 || rotation === 270; }

  function baseAspect(){
    var a = player && player.getAspect && player.getAspect();
    return (a && a.w && a.h) ? (a.w / a.h) : (16 / 9);
  }

  function applyRotation(){
    var ar = baseAspect();
    videoWrap.style.setProperty('--ar', quarterTurned() ? (1 / ar) : ar);
    rotor.style.setProperty('--rot', rotation + 'deg');
    sizeRotor();
    rotateBtn.classList.toggle('slow', rotation !== 0);
    rotateBtn.title = 'Rotate the video (R) — now ' + rotation + '°';
  }

  function sizeRotor(){
    var r = videoWrap.getBoundingClientRect();
    if (!r.width || !r.height) return;
    /* swapped at a quarter turn, so the rotated picture fills the box exactly */
    var w = quarterTurned() ? r.height : r.width;
    var h = quarterTurned() ? r.width : r.height;
    rotor.style.width = w + 'px';
    rotor.style.height = h + 'px';
  }

  if (typeof ResizeObserver === 'function'){
    new ResizeObserver(function(){ sizeRotor(); }).observe(videoWrap);
  } else {
    window.addEventListener('resize', sizeRotor);
  }

  rotateBtn.addEventListener('click', function(){
    if (!player) return;
    rotation = (rotation + 90) % 360;
    applyRotation();
    var e = videoKey ? entryFor(videoKey) : null;
    if (e){ e.rotation = rotation; saveLibrary(); }
    overlayKey = null;
    syncOverlay(player.getTime(), true);
    /* a saved clip was made with the old turn, and a clip's preview is drawn with the new */
    if (clips.length){
      renderClips();
      if (clips.some(function(c){ return c.edit && c.edit.crop; })){
        setNotice('A crop is drawn on the picture as it is turned — look over the crops on your clips again.', 9000);
      }
    }
  });

  /* ---------- highlighting the note playback has reached ---------- */
  function highlightCurrentNote(){
    var rows = notesList.querySelectorAll('.note-item');
    for (var i = 0; i < rows.length; i++){
      var on = rows[i].dataset.noteId === panelNoteId;
      rows[i].classList.toggle('current', on);
      if (on) scrollIntoList(rows[i]);
    }
    var mrows = $('summary-modal-list').querySelectorAll('.summary-modal-row');
    for (var j = 0; j < mrows.length; j++){
      mrows[j].classList.toggle('current', mrows[j].dataset.noteId === panelNoteId);
    }
  }

  /* Scroll the panel, not the page — scrollIntoView would drag the whole layout.
     Measured with rects rather than offsetTop, which is relative to the nearest
     positioned ancestor and so not comparable with the list's own scrollTop. */
  function scrollIntoList(el){
    var lr = notesList.getBoundingClientRect(), er = el.getBoundingClientRect();
    if (er.top < lr.top){
      notesList.scrollTop -= (lr.top - er.top) + 8;
    } else if (er.bottom > lr.bottom){
      notesList.scrollTop += (er.bottom - lr.bottom) + 8;
    }
  }

  /* A resize changes the list's height, which can leave the highlighted row out of
     view. Only re-anchor on resize — doing it every tick would fight manual scrolling. */
  window.addEventListener('resize', function(){
    var el = notesList.querySelector('.note-item.current');
    if (el) scrollIntoList(el);
  });

  /* ---------- summary modal ---------- */
  function openSummaryModal(){
    $('summary-modal-sub').textContent = displayName();
    renderSummaryModalList();
    highlightCurrentNote();
    applySummaryAccess();
    summaryModal.classList.add('open');
    summaryModalText.focus();
  }
  function closeSummaryModal(){
    summaryModal.classList.remove('open');
  }

  $('view-summary-btn').addEventListener('click', openSummaryModal);
  $('summary-modal-close').addEventListener('click', closeSummaryModal);
  summaryModal.addEventListener('click', function(e){
    if (e.target === summaryModal) closeSummaryModal();
  });

  summaryModalText.addEventListener('input', function(){
    summaryValue = this.value;
    queueSummarySave();
    $('summary-modal-status').textContent = 'Saving…';
  });
  summaryModalText.addEventListener('blur', function(){
    if (summarySaveTimer){ clearTimeout(summarySaveTimer); summarySaveTimer = null;
      var k = summaryKey();
      if (k) store.set(k, { text: summaryValue, updated: Date.now(), author: userName });
    }
  });

  /* every other coach's summary, read-only - yours is the only one this install
     ever writes */
  function renderSummaryOthers(){
    var host = $('summary-others');
    if (!host) return;
    host.innerHTML = '';
    host.classList.toggle('hidden', !summaryOthers.length);
    summaryOthers.forEach(function(s){
      var card = document.createElement('div');
      card.className = 'summary-other';
      var head = document.createElement('div');
      head.className = 'summary-other-head';
      var who = document.createElement('span');
      who.className = 'summary-other-author';
      who.textContent = s.author || 'Another coach';
      head.appendChild(who);
      if (s.updated){
        var when = document.createElement('span');
        when.className = 'summary-other-time';
        when.textContent = relTime(s.updated);
        head.appendChild(when);
      }
      card.appendChild(head);
      var body = document.createElement('div');
      body.className = 'summary-other-text';
      body.textContent = s.text || '';
      card.appendChild(body);
      host.appendChild(card);
    });
  }

  function renderSummaryModalList(){
    var host = $('summary-modal-list');
    host.innerHTML = '';
    if (!notes.length){
      var empty = document.createElement('div');
      empty.className = 'summary-empty';
      empty.textContent = 'No notes on this video yet.';
      host.appendChild(empty);
      return;
    }
    notes.forEach(function(note){
      var row = document.createElement('div');
      row.className = 'summary-modal-row';
      row.dataset.noteId = note.id;

      if (note.image){
        var img = document.createElement('img');
        img.src = note.image;
        img.alt = 'Drawing at ' + fmt(note.time);
        row.appendChild(img);
      }

      var m = document.createElement('div');
      m.className = 'm';
      var mt = document.createElement('div');
      mt.className = 'mt';
      mt.textContent = fmt(note.time);
      var lines = noteLines(note);
      var mx = document.createElement('div');
      mx.className = 'mx' + (lines.length ? '' : ' muted');
      if (!lines.length) mx.textContent = 'Drawing only';
      else lines.forEach(function(l){
        var d = document.createElement('div');
        d.textContent = l;
        mx.appendChild(d);
      });
      m.appendChild(mt); m.appendChild(mx);
      row.appendChild(m);

      row.addEventListener('click', function(){
        closeSummaryModal();
        jumpTo(note.time, note);
      });
      host.appendChild(row);
    });
  }

  /* ---------- per-video summary, one per coach ---------- */
  /* Kept under its own key so the notes array is never touched by summary edits. */
  function summaryKey(){ return videoKey ? siblingKey(videoKey, 'vnotes:summary:') : null; }
  function summariesKey(){ return videoKey ? siblingKey(videoKey, 'vnotes:summaries:') : null; }

  function loadSummary(){
    summaryValue = '';
    summaryOthers = [];
    summaryModalText.value = '';
    setSummaryStatus('');
    renderSummaryOthers();
    var k = summaryKey(), sk = summariesKey();
    if (!k) return Promise.resolve();
    return store.get(sk).then(function(list){
      /* videoKey may have moved on while this was in flight */
      if (summaryKey() !== k) return;
      list = Array.isArray(list) ? list : [];
      var mine = list.filter(function(s){ return s.mine; })[0];
      var others = list.filter(function(s){ return !s.mine; });

      if (mine){
        summaryValue = mine.text || '';
        setSummaryStatus(mine.updated ? 'Last edited ' + relTime(mine.updated) : '');
      } else if (others.length){
        /* nothing of yours yet on this session - what's already here becomes your
           own starting point, exactly once: the moment you have a file of your own,
           this branch never runs again for this session. */
        var best = others.reduce(function(a, b){
          return (b.updated || 0) > (a.updated || 0) ? b : a;
        });
        summaryValue = best.text || '';
        setSummaryStatus('From ' + (best.author || 'another coach') + ' · edit to make it yours');
        writabilityCheck.then(function(writable){
          if (summaryKey() !== k || !writable) return;
          store.set(k, { text: summaryValue, updated: Date.now(), author: userName });
        });
      }
      summaryModalText.value = summaryValue;
      summaryOthers = others;
      renderSummaryOthers();
      applySummaryAccess();
    });
  }

  var summarySaveTimer = null;
  function setSummaryStatus(msg){
    $('summary-modal-status').textContent = msg;
  }
  function queueSummarySave(){
    if (summarySaveTimer) clearTimeout(summarySaveTimer);
    setSummaryStatus('Saving…');
    summarySaveTimer = setTimeout(function(){
      summarySaveTimer = null;
      var k = summaryKey();
      if (!k) return;
      var rec = { text: summaryValue, updated: Date.now(), author: userName };
      Promise.resolve(store.set(k, rec)).then(function(){
        setSummaryStatus('Saved · ' + store.label);
      });
    }, 600);
  }

  /* ---------- whole-library backup / restore ---------- */
  /* Restore only ever adds. It never overwrites a stored note and never removes
     anything absent from the file, so a restore can't cost you work. */

  function isNoteList(v){
    return Array.isArray(v) && v.every(function(n){
      return n && typeof n === 'object' && typeof n.id !== 'undefined' && typeof n.time === 'number';
    });
  }

  var SUMMARY_PREFIX = 'vnotes:summary:';
  var CLIPS_PREFIX = 'vnotes:clips:';

  /* A backup keeps each key's vault, and records what the vaults were called, because
     two vaults can hold the same video and flattening them would quietly drop one.
     Restoring matches vaults by name, so a file carries between machines where the same
     vault has a different id - and a backup written before vaults still restores, into
     whichever vault new sessions go to. */
  function backupVaultKey(k){ return k; }

  function restoreVaultKey(payloadKey, data){
    var id = vaultOf(payloadKey), inner = innerOf(payloadKey);
    if (!id) return withVault(defaultVault(), inner);
    var names = (data && data.vaults) || {};
    var wanted = names[id];
    if (wanted){
      for (var i = 0; i < vaults.length; i++){
        if (vaults[i].name === wanted) return withVault(vaults[i].id, inner);
      }
    }
    return withVault(defaultVault(), inner);
  }

  $('backup-btn').addEventListener('click', function(){
    store.keys().then(function(keys){
      var wanted = keys.filter(function(k){
        var inner = innerOf(k);
        return inner.indexOf('vnotes:') === 0 && inner !== LIB_KEY &&
               inner.indexOf('vnotes:trash:') !== 0;
      });
      return Promise.all(wanted.map(function(k){
        return store.get(k).then(function(v){ return { key: k, value: v }; });
      })).then(function(rows){
        var videos = {}, summaries = {}, clipSets = {}, total = 0, notesWith = 0, clipTotal = 0;
        rows.forEach(function(r){
          if (innerOf(r.key).indexOf(SUMMARY_PREFIX) === 0){
            if (r.value && typeof r.value.text === 'string' && r.value.text.trim()){
              summaries[backupVaultKey(r.key)] = r.value;
            }
            return;
          }
          if (innerOf(r.key).indexOf(CLIPS_PREFIX) === 0){
            if (r.value && Array.isArray(r.value.clips) && r.value.clips.length){
              clipSets[backupVaultKey(r.key)] = r.value.clips.map(plainClip);
              clipTotal += r.value.clips.length;
            }
            return;
          }
          if (isNoteList(r.value) && r.value.length){
            videos[backupVaultKey(r.key)] = r.value; total += r.value.length; notesWith++;
          }
        });
        var sCount = Object.keys(summaries).length;
        if (!total && !sCount && !clipTotal){ setNotice('There is nothing to back up yet.'); return; }
        var vaultNames = {};
        vaults.forEach(function(v){ vaultNames[v.id] = v.name; });
        var payload = {
          format: 'video-notes-backup', version: 1,
          saved: new Date().toISOString(),
          vaults: vaultNames,
          library: library, videos: videos, summaries: summaries, clips: clipSets
        };
        var stamp = new Date().toISOString().slice(0,16).replace(/[:T]/g,'-');
        downloadBlob(new Blob([JSON.stringify(payload)], { type:'application/json' }),
          'video-notes-backup-' + stamp + '.json');
        var bits = [];
        if (total) bits.push(total + ' note' + (total === 1 ? '' : 's') +
                             ' across ' + notesWith + ' video' + (notesWith === 1 ? '' : 's'));
        if (sCount) bits.push(sCount + ' summar' + (sCount === 1 ? 'y' : 'ies'));
        if (clipTotal) bits.push(clipTotal + ' clip' + (clipTotal === 1 ? '' : 's'));
        setNotice('Backed up ' + bits.join(' and ') + '.');
      });
    });
  });

  $('restore-btn').addEventListener('click', function(){ $('restore-input').click(); });
  $('restore-input').addEventListener('change', function(e){
    var f = e.target.files && e.target.files[0];
    if (!f) return;
    var reader = new FileReader();
    reader.onload = function(){
      var data;
      try{ data = JSON.parse(reader.result); }
      catch(err){ setNotice('That file could not be read as a backup.'); return; }
      if (!data || data.format !== 'video-notes-backup' || !data.videos){
        setNotice('That is not a Video Notes backup file.');
        return;
      }
      restoreBackup(data);
    };
    reader.readAsText(f);
    e.target.value = '';
  });

  /* Summaries are free text, so a clash cannot be merged the way note ids can.
     An empty local summary takes the backup's copy; a non-empty one is left exactly
     as it is and reported, so restoring can never overwrite something you wrote. */
  function restoreSummaries(map, data){
    if (!map) return Promise.resolve({ added: 0, kept: 0 });
    var added = 0, kept = 0;
    var jobs = Object.keys(map).map(function(payloadKey){
      var incoming = map[payloadKey];
      var k = restoreVaultKey(payloadKey, data);
      if (!incoming || typeof incoming.text !== 'string' || !incoming.text.trim()){
        return Promise.resolve();
      }
      return store.get(k).then(function(existing){
        var have = existing && typeof existing.text === 'string' ? existing.text.trim() : '';
        if (!have){ added++; return store.set(k, incoming); }
        if (have !== incoming.text.trim()) kept++;
      });
    });
    return Promise.all(jobs).then(function(){ return { added: added, kept: kept }; });
  }

  /* Clips a backup has that this vault does not, by id. Only ever adds: one that is
     already here is left exactly as it is, whatever the backup says about it. */
  function restoreClipSets(map, data){
    if (!map) return Promise.resolve(0);
    var added = 0;
    var jobs = Object.keys(map).map(function(payloadKey){
      var incoming = map[payloadKey];
      if (!Array.isArray(incoming) || !incoming.length) return Promise.resolve();
      var k = restoreVaultKey(payloadKey, data);
      return store.get(k).then(function(existing){
        var have = {};
        ((existing && existing.clips) || []).forEach(function(c){ have[c.id] = true; });
        var fresh = incoming.filter(function(c){
          return c && c.id && typeof c.start === 'number' && typeof c.end === 'number' && !have[c.id];
        }).map(plainClip);
        if (!fresh.length) return;
        added += fresh.length;
        return store.set(k, { clips: fresh });
      });
    });
    return Promise.all(jobs).then(function(){ return added; });
  }

  function restoreBackup(data){
    var keys = Object.keys(data.videos || {});
    var added = 0, touched = 0, summaryAdded = 0, summaryKept = 0, commentsAdded = 0, clipsAdded = 0;

    var work = keys.map(function(payloadKey){
      var incoming = data.videos[payloadKey];
      var k = restoreVaultKey(payloadKey, data);
      if (!isNoteList(incoming)) return Promise.resolve();
      return store.get(k).then(function(existing){
        var res = mergeNoteLists(existing, incoming);
        if (!res.addedNotes && !res.addedComments) return;
        added += res.addedNotes;
        commentsAdded += res.addedComments;
        touched++;
        return store.set(k, res.notes);
      });
    });

    Promise.all(work).then(function(){
      return restoreSummaries(data.summaries, data);
    }).then(function(res){
      summaryAdded = res.added; summaryKept = res.kept;
      return restoreClipSets(data.clips, data);
    }).then(function(n){
      clipsAdded = n;
      return mergeLibrary(data.library);
    }).then(function(){
      /* Reload whatever is open so restored notes show up immediately. */
      if (videoKey){
        loadSummary();
        loadClips();
        return store.get(videoKey).then(function(saved){
          notes = Array.isArray(saved) ? saved : notes;
          overlayKey = null;
          renderNotes(); renderMarks();
        });
      }
    }).then(function(){
      renderRecent();
      var bits = [];
      if (added) bits.push('Restored ' + added + ' note' + (added === 1 ? '' : 's') +
                           ' across ' + touched + ' video' + (touched === 1 ? '' : 's'));
      if (commentsAdded) bits.push((bits.length ? 'and ' : 'Restored ') +
                                   countLabel(commentsAdded, 'comment', 'comments') +
                                   ' on notes you already had');
      if (summaryAdded) bits.push((bits.length ? 'and ' : 'Restored ') + summaryAdded +
                                  ' summar' + (summaryAdded === 1 ? 'y' : 'ies'));
      if (clipsAdded) bits.push((bits.length ? 'and ' : 'Restored ') + clipsAdded +
                                ' clip' + (clipsAdded === 1 ? '' : 's'));
      var msg = bits.length ? bits.join(' ') + '. Nothing was removed.'
                            : 'Everything in that backup was already here — nothing to add.';
      if (summaryKept) msg += ' ' + summaryKept + ' summar' + (summaryKept === 1 ? 'y was' : 'ies were') +
                              ' left alone because you already had text there.';
      setNotice(msg, 14000);
    });
  }

  function mergeLibrary(incoming){
    if (!Array.isArray(incoming) || !incoming.length) return Promise.resolve();
    var known = {};
    library.forEach(function(e){ known[e.key] = true; });
    incoming.forEach(function(e){
      if (e && e.key && !known[e.key]){ library.push(e); known[e.key] = true; }
    });
    library.sort(function(a,b){ return (b.lastOpened || 0) - (a.lastOpened || 0); });
    if (library.length > LIB_MAX) library.length = LIB_MAX;
    return store.set(LIB_KEY, library);
  }

  /* ---------- lightbox ---------- */
  function openLightbox(note){
    lightboxNote = note;
    lightboxImg.src = note.image;
    lightboxTime.textContent = fmt(note.time);
    lightboxText.innerHTML = '';
    noteLines(note).forEach(function(l){
      var d = document.createElement('div');
      d.className = 'lb-cmt';
      d.textContent = l;
      lightboxText.appendChild(d);
    });
    lightbox.classList.add('open');
  }
  function closeLightbox(){ lightbox.classList.remove('open'); lightboxNote = null; }

  $('lightbox-close').addEventListener('click', closeLightbox);
  lightbox.addEventListener('click', function(e){ if (e.target === lightbox) closeLightbox(); });
  $('lightbox-jump').addEventListener('click', function(){
    if (lightboxNote){ var n = lightboxNote; closeLightbox(); jumpTo(n.time, n); }
  });
  $('lightbox-delete').addEventListener('click', function(){
    if (lightboxNote) removeNote(lightboxNote.id);
  });
  $('lightbox-download').addEventListener('click', function(){
    if (!lightboxNote) return;
    var a = document.createElement('a');
    a.href = lightboxNote.image;
    a.download = 'note-' + fmt(lightboxNote.time).replace(/:/g,'-') + '.jpg';
    document.body.appendChild(a); a.click(); a.remove();
  });


  /* Show where the notes actually live, and let it be opened. Also surface what the
     first run did with them, since a silent migration of real work is unnerving. */
  if (DESKTOP.version){
    DESKTOP.version().then(function(v){
      if (v) $('app-version').textContent = 'v' + v;
      if (v && DESKTOP.checkUpdate) checkForUpdate(v);
    });
  }

  if (DESKTOP.dataDir){
    DESKTOP.dataDir().then(function(info){
      if (!info) return;
      var el = $('notes-folder');
      el.textContent = info.dir;
      el.title = 'Notes folder (' + info.kind + ') - click to open';
      el.classList.remove('hidden');
      el.addEventListener('click', function(){ DESKTOP.reveal(info.dir); });
      var m = info.migration;
      if (m && m.migrated){
        setNotice(m.intact
          ? 'Moved ' + m.notesBefore + ' notes into ' + info.dir + '. The old copy was left in place.'
          : 'Migration finished but counts differ (' + m.notesBefore + ' -> ' + m.notesAfter +
            '). The old copy and a backup are intact.', 30000);
      }
    });
  }

  /* ---------- checking for a newer release ---------- */
  /* Plain x.y.z, so no need for a semver library - just compare component by component. */
  function isNewerVersion(a, b){
    var pa = String(a).split('.').map(Number), pb = String(b).split('.').map(Number);
    for (var i = 0; i < Math.max(pa.length, pb.length); i++){
      var x = pa[i] || 0, y = pb[i] || 0;
      if (x !== y) return x > y;
    }
    return false;
  }
  function checkForUpdate(current){
    DESKTOP.checkUpdate().then(function(info){
      if (!info || !info.latest || !isNewerVersion(info.latest, current)) return;
      $('update-modal-body').textContent =
        'v' + info.latest + ' is out — you’re on v' + current + '.';
      $('update-modal').dataset.url = info.url;
      $('update-modal').classList.add('open');
    });
  }
  $('update-later').addEventListener('click', function(){
    $('update-modal').classList.remove('open');
  });
  $('update-download').addEventListener('click', function(){
    var url = $('update-modal').dataset.url;
    if (url && DESKTOP.openExternal) DESKTOP.openExternal(url);
    $('update-modal').classList.remove('open');
  });
  wireModal($('update-modal'), function(){ $('update-modal').classList.remove('open'); });

  renderThemes();
  showStart();   /* home and the player are exclusive views; start on home */
  renderNotes();
  loadPrefs();
  /* showStart() already tried loadFolders(), but vaults is still empty at that first
     call - an empty folder (nothing in `library` to carry it) would never show until
     something reruns it once vaults is real, so do that here too. */
  loadVaults().then(loadLibrary).then(loadFolders).then(renderSessionTree);
})();

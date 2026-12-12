# Video Notes

A match analysis tool. Play a video — a local file or a YouTube link — pause on a moment,
draw on the frame, and write a note against that timestamp. Play back and your drawings
reappear over the moving picture at the moments they belong to.

Everything stays on your machine. Nothing is uploaded.

---

## Installing

**[Download the latest release.](https://github.com/Carel-Haasbroek/Match-Analysis-Tool/releases/latest)**
That link always points at the newest one, and every release carries both builds below.
Take one file, run it; nothing else here is needed.

Building them yourself puts the same two in `dist/`, one per folder so they cannot be
confused:

| | |
|---|---|
| **`dist/installer/Video Notes Setup 1.0.0.exe`** | Normal installer. Start Menu entry, uninstaller, lets you choose the install folder. |
| **`dist/portable/VideoNotes-1.0.0-portable.exe`** | Single file, no installation. Copy it anywhere and double-click. Good for a USB stick or a machine you don't want to install on. |

### Running the installer

1. Double-click **`Video Notes Setup 1.0.0.exe`**.
2. **Windows will show a blue "Windows protected your PC" box.** This is expected —
   the build isn't code-signed, and Windows warns about any unsigned installer.
   Click **More info**, then **Run anyway**.
3. Choose an install folder if you want to change it, and finish.
4. Launch **Video Notes** from the Start Menu.

The portable exe shows the same warning on first run, and is dismissed the same way.
Signing the build would remove it, but that needs a paid certificate.

Copy the portable exe somewhere of its own before you use it — **not** left inside `dist/`,
which a rebuild can empty. Wherever you put it, it reads the same notes as the installed
app; nothing is stored beside the exe.

Uninstall through Settings → Apps, or the uninstaller in the install folder. **Uninstalling
does not delete your notes** — see below.

---

## Where your notes live

In **vaults**. A vault is a folder your notes live in — a plain tree you can open, browse,
copy to a stick or drop in Dropbox. You start with one, at
**`%APPDATA%\video-notes\Notes`**, and can add as many as you like under
**Preferences → Vaults**.

**All your vaults are used at once.** They are not modes you switch between: every session
from every vault appears in the same list, and the All sessions tree shows the vault as the
outermost level, with your folders nested inside it. Only one thing distinguishes them —
which vault a *new* session goes into, marked "new notes" in Preferences and changed with
**Make default**.

The installed app, the portable exe and a run from source all read the same vaults, so it
does not matter which you open.

```
Notes/
  library.json                  the sessions you have opened
  prefs.json                    your name, theme, hold time, volume
  Competition 2026/             a folder you made on the home screen
    Joe round 1/               one session
      session.json              the moments and their comment threads
      summary.md                your written summary, as plain markdown
      drawings/                 one PNG per drawing, named for its timestamp
```

Grouping a session into a folder moves its folder on disk, and the other way round works
too. Sessions are stored the same way in every vault, so a vault is just a folder — there
is nothing special about the one you started with.

### Adding and removing vaults

**Preferences → Vaults → Add a vault…** points at any folder. If it already holds notes —
because a coach shared it, or you kept an old one — its sessions simply appear; there is
nothing to import.

**Removing a vault only forgets it.** The folder and every note in it stay exactly where
they are, and adding it again brings them straight back. Nothing in the app ever deletes a
notes folder.

A vault whose folder has gone — a drive unplugged, a Drive folder not synced yet — is shown
as missing and its sessions are left out of the list. Your other vaults carry on, and
nothing in the missing one is written to or emptied while it is away.

### Sharing a vault with other coaches

Put a vault inside Google Drive, Dropbox or OneDrive and have each coach add that folder as
a vault on their own machine. Everyone's notes land in the same place, and because a session
is keyed by the video's filename and size, you can each keep your own copy of the footage
wherever you like and still be looking at the same session.

**Each coach writes their own file.** Inside a session folder you will see one
`notes.<name>.json` per person, and the app unions them on read:

```
Joe round 1/
  notes.joe-7f3a.json     only this coach's app writes this
  notes.joe-2b91.json     another coach's, sitting alongside
  drawings/
```

That is what makes a shared folder safe. Two machines never write the same file, so Drive
has nothing to resolve and cannot fork anything into a "conflicted copy" you would never
see. Comment on someone else's note and only your comment goes in your file; their note
stays theirs. Delete one and the deletion is recorded so it reaches everyone, while the
note itself stays in your trash.

Changes show when a session is next opened, not while you are watching it. Two coaches
working on the same session at the same moment will each see the other's notes on their
next open, which for match analysis is soon enough.

A session's **summary** is not merged either, for the same reason a comment thread can be
but free text can't: there's no list of ids to union. Instead each coach keeps their own -
**View match summary** shows yours to write, and everyone else's underneath to read.
The first time you open a session that already has a summary and you don't yet have one
of your own, it's copied in as your starting point; edit it and it's yours from then on,
and nobody's summary is ever overwritten by anybody else's edit.

This folder used to sit beside whichever exe you ran, which sounded tidier than it was:
installing the app while also running the portable build gave each its own separate notes,
and they drifted apart within the hour.

Three consequences worth knowing:

- Uninstalling the app leaves your notes untouched. Reinstalling picks them straight back up.
- Notes from before this layout, in `%APPDATA%\video-notes\store`, are moved across
  automatically the first time you run the app. The old copy is left exactly where it was
  and a backup is written first, so the move cannot cost you anything.
- Notes made in the old **browser** version are not reachable from here. They sit in the
  browser's own per-site storage, and the code that could read them is gone — `c1efaeb` is
  the last commit that still had it. If you need them, check that out, serve the folder over
  `http://`, use **Export all notes** there, then **Import backup** in the app.

### Setting up a Google Drive vault

The mechanics, once — for the coach who owns the folder, and for everyone joining it.

**Set it up.** Install [Google Drive for Desktop](https://www.google.com/drive/download/)
and sign in. Drive appears as its own drive letter, usually `G:`. Make a folder for the
squad inside **My Drive** — say `G:\My Drive\Match notes` — then right-click it and turn on
**Offline access → Available offline**. Drive streams by default, fetching files only when
something asks for them, and a vault wants to be genuinely on disk: it reads with no
network, and the folder is never briefly not there. Then, in the app,
**Preferences → Vaults → Add a vault…** and point at it.

**Share it.** Right-click the folder → **Share**, add each coach's Google account, and give
them **Editor**. Viewer is not enough — their app has to write its own file in there.

**Join it.** This is the step that catches people out: a folder somebody shares with you
**does not appear on your machine on its own**. It lands in *Shared with me*, which Drive
for Desktop does not sync. Open Drive in a browser, find the folder, right-click →
**Organise → Add shortcut to Drive**, and put the shortcut in **My Drive**. Now it shows up
under `G:\My Drive\` like anything else. Mark it available offline, then
**Preferences → Vaults → Add a vault…** and pick it. Its sessions appear straight away;
there is nothing to import.

Then set your name under **Preferences → Who is commenting**. Nothing breaks without it —
every machine writes its own file either way — but your comments are signed "me" until you
do, which helps nobody else.

**The video is not in the vault.** Notes, drawings and summaries are; the footage is not.
Each coach keeps their own copy wherever they like, and a session is matched by the file's
**name and byte size** — so the same file gives everyone the same session, while a
re-encoded or renamed copy is a different one. YouTube sessions match on the video id and
never have this problem.

Two smaller things. A folder that has not finished syncing is listed as missing until it
lands — wait, and reopen Preferences. And notes appear when a session is next opened rather
than while you are watching it, so a coach working alongside you turns up on your next open.

Dropbox and OneDrive work the same way. The equivalent of the shortcut step is whatever that
client calls making a shared folder appear locally.

### Backing up

On the home screen, **Export all notes** writes one JSON file holding every note, every
comment, every summary and every session name. **Import backup** merges it back — it only
ever adds, never overwrites or deletes, so restoring an old backup can't cost you newer
work. Threads are merged comment by comment, which is also how you take another coach's
file: their remarks land alongside yours on the same moments.

Worth doing before you rely on the app for anything you'd hate to redo.

---

## Running from source

Needs [Node.js](https://nodejs.org/) (LTS is fine).

```bash
npm install
npm start
```

Or just double-click **`serve.cmd`**, which installs dependencies on first run and then
launches the app.

### Building the exes yourself

```bash
npm run dist
```

Artifacts land in `dist/installer/` and `dist/portable/`; `dist/win-unpacked/` is the
intermediate both are built from. The first build downloads a Windows toolchain, so give it
a few minutes.

It first runs `npm run tools`, which fetches the programs the app ships with for
downloading and cutting video — yt-dlp, a small JavaScript engine for it (QuickJS-ng) and
ffmpeg, about 140 MB to download — into `build/tools/` (git-ignored). They are pinned by
version and SHA-256 in `build/tools.json`; a file that does not match is refused and
deleted, and a second run touches no network. To move to a newer one, change its entry in
`tools.json` (the hash comes from the publisher's own checksum file) and run
`npm run tools -- --force`. ffmpeg is the bulk of the installer's extra size. Their licences
— ffmpeg and the yt-dlp executable are GPL — ship beside them in `THIRD-PARTY-NOTICES.md`.

### Releasing

Tagging a version is what publishes it. A workflow builds on Windows and uploads both exes
to a GitHub Release, so binaries stay out of the repo and clones stay small.

The two exes are the only things the workflow uploads — it names them rather than letting
electron-builder publish everything it produced, which would add `latest.yml` and a
`.blockmap` that only an auto-updater reads. The **Source code (zip)** and **(tar.gz)**
links on the release are GitHub's own, generated from the tag; there is no way to switch
them off.

```bash
npm version 1.0.1                        # bumps package.json, commits, tags v1.0.1
git push origin master --follow-tags     # the tag is what triggers the build
```

Use `npm version` rather than tagging by hand. electron-builder names every artifact from
`package.json`, never from the tag, so a tag that disagrees with it publishes a release full
of files from the wrong version — the workflow refuses to build in that case rather than
letting it happen quietly.

## Using it

**Marking a moment** — pause where you want, click **Create Note**, draw on the frame
(pen, arrow or box, twelve colours plus a custom picker), optionally type a note, and save.
<kbd>Ctrl</kbd>+<kbd>Z</kbd> undoes the last shape while drawing.

**Playback** — controls float in the bottom-right of the player, and fade out of the way
once the cursor sits still or leaves them; move the mouse, or click the chevron on top of
the controls, to bring them back or to collapse them yourself:

| | |
|---|---|
| Play / pause | also <kbd>Space</kbd> |
| −5s / +5s | also <kbd>←</kbd> / <kbd>→</kbd> |
| Play to next note | also <kbd>N</kbd> — runs on and stops at the next marked moment |
| Speed | cycles 1× → 0.5× → 0.25× |
| Mute / volume | also <kbd>M</kbd> |
| Rotate | also <kbd>R</kbd> — 90° at a time, remembered per session, for footage shot sideways |
| Pause at notes | stops playback on each marked moment |
| Hold | how long a drawing stays on screen, from a flash to two seconds |
| Create Note | pause, then draw and write on the frame |

**While you watch**, each drawing reappears as playback reaches its moment and clears again
shortly after, for as long as **Hold** is set to. The note's text shows across the bottom of
the picture; the chevron collapses it, and reaching the next note opens it again.

**The notes panel** lists every mark, highlights the one you've most recently reached, and
scrolls to keep it in view. Click any note to jump there. **View match summary**, next to the
video's name at the top, holds a rundown of every note alongside your own written thoughts on
the match, and is where you write and edit that summary.

**Several coaches on one video** — the first time you open the app it asks for your name,
and everything you write is signed with it. Every marked moment holds a thread rather than a
single line: the box under a moment in the notes panel adds another comment, so two coaches
can disagree about the same tackle and you can see who said what. Change your name from
**Who is commenting** on the home screen; comments already saved keep the name they were
written under. Notes made before this existed are signed with the name you give at that
first prompt.

Send a coach your **Export all notes** file and have them import it: threads are merged
comment by comment, so their remarks land alongside yours instead of replacing them, and
importing the same file twice changes nothing.

**Sessions** — each video you open becomes a session on the home screen, with its notes,
summary and name. Rename one with the pencil that appears when you hover it; the video
itself is remembered, so clicking a session reopens it. If the file has moved, the session
says so and offers to point at its new location — your notes reattach either way.

**Grouping** — the dropdown on a session puts it in a folder, and **New folder…** makes one.
Folders nest, and they are real folders: grouping a session moves its folder inside the
`Notes` tree, so what you see on the home screen is what you see in Explorer.

**The vault you are working in** — the list left of **Home** picks a vault: Home and the
video editor show only its sessions, and new sessions go into it (it becomes the default).
**All vaults** shows everything again. **Add a vault…** is in the same list.

**A new session in a folder** — **+ New session → Folder** lists the folders of that vault
(not the sessions themselves) and can make a new one. The session is created inside it.

**Where downloads and clips go** — downloaded videos are kept in a folder of their own,
shown on the Video editor page and set under **Preferences → Downloads and clips**, never in
a vault, so big files do not land on a shared drive. In the Clips tab, **Save clips to** picks
where exported clips go: `Clips/<session>` in the downloads folder (the default), any folder
in the downloads folder, or a folder of the vault you are working in, which the clip goes
straight into.

**The video editor** — the **Video editor** tab beside **Home** is where you download and
edit. Paste a YouTube link and click **Download…**, open a video file, or pick one of your
videos from the list; it opens with the clip tools as the whole side panel and the note-taking
put away. Clips belong to the video, so the same clips are in its **Clips** tab when you take
notes on it, and **Notes** at the top switches back.

**Downloading a YouTube video** — paste its link in the **Video editor** or **+ New session** and click
**Download…** (or open the video, go to its **Clips** tab and click **Download video…**).
Pick a quality and it saves into the folder under **Preferences → Downloads and clips**
(your *Downloads* folder, in a **Video Notes** folder, unless you change it). It has to be a
*finished* video: a stream that is still live, or has not started, is turned down with a
plain sentence. The first time, you are asked to confirm you may save the video — only save
what is yours or what you have permission to keep; YouTube's terms do not allow the rest.
When it is done it opens as a session of its own, as an ordinary video file (so it plays
offline and you can draw on any frame), and if the YouTube version had notes you are offered
them on the new one. The originals stay where they were.

It uses [yt-dlp](https://github.com/yt-dlp/yt-dlp), which the app carries. YouTube changes
things from time to time and an old downloader stops working; **Update downloader** in
Preferences fetches the newest one, and only when you click it.

**Cutting and editing clips** — the **Clips** tab, beside Notes, is where every clip and
editing tool lives. On a video file, mark where a clip starts and ends with <kbd>I</kbd> and
<kbd>O</kbd> (they work from either tab), then press <kbd>C</kbd> or **Add clip**. It lands in
the list with the cursor in its name: type the name of the person it is for. Each clip can be
played, trimmed (**In** / **Out** take the current moment), renamed and removed, and shows as
a bar on the timeline. A YouTube video has the same tab, where **Make clip** opens the marked
part as a session of its own and **Download video…** saves it so it can be cut like a file.

**Edit** on a clip opens an editor with a preview of the clip as it will be saved:
**Turn** left or right, **Mirror** (left and right swapped), **Flip** (top and bottom
swapped), **Crop** (drag a box over the picture, or pick a shape to hold it to — 16:9, 4:3,
1:1 for a square, 4:5, or 9:16 for a phone held upright), **Speed** (¼× to 2×, for slow
motion) and **Remove the sound**. Everything
is stored on the clip as a small `edit` record and applied by ffmpeg when the clip is
exported; the video itself is never touched, and **Reset** puts the clip back as filmed. The
preview is drawn from the same description the export is made from, and
`electron/clipeditparitytest.js` holds the two to the same picture against a real ffmpeg.

**Export** saves a clip as an ordinary video file — the picture and sound, with its edits — in
`Clips/<session>/<name>.mp4` under the same folder, and **Export all** does every clip that is
not saved yet. Clips are re-encoded so they start exactly where you marked them and play on any
phone; **Quick cut** copies instead, which is instant but can start a few seconds early and
cannot carry edits, so an edited clip is always saved the full way. A clip is never exported
over another file (a second one is `Name (2).mp4`), a clip you change after saving it says
*Changed since saved*, and removing a clip never deletes the file made from it. A session's
clips and their edits are kept beside its notes in a `clips.<name>.json` file, one per coach
like the notes, so clips made by two coaches on the same session merge instead of overwriting
each other.

**Look** — eight themes on the home screen, including MS-DOS phosphor green, an amber CRT,
Windows 95 grey with proper bevels, Game Boy olive, blueprint, paper for daylight and
vaporwave. The default, Neo retro, is kept calm for long reviews: a soft indigo ground, a
rose and an aqua accent a quarter to a third less vivid than the neon it started as, off-white
text and faint glows, with every pair of text and ground well past the contrast a reader
needs (`electron/themetest.js` holds it there). The pen colours are deliberately left alone
by all of them: those are your content, not decoration.

---

## Development

```bash
npm test                          # store, shared records, downloader, clip edits and export,
                                  # the default look and the tool fetcher, headless and offline
npx electron electron/smoke.js       # launches the real window and checks it
npx electron electron/commenttest.js # names, threads and merging, in the real window
npx electron electron/clipstest.js   # the Clips tab and its editor, ffmpeg replaced by a stand-in
npx electron electron/editortest.js  # the Home / Video editor / Notes tabs and the editor page
npx electron electron/placetest.js   # the vault picker, the folder a new session goes in, where clips go
npx electron electron/clipeditparitytest.js # the editor's preview against a real ffmpeg's output
npx electron electron/downloadtest.js # the download window, with yt-dlp replaced by one
npm run tools                     # fetches yt-dlp, QuickJS-ng and ffmpeg into build/tools
npm run icon                      # regenerates build/icon.ico from build/make-icon.js
```

None of the tests reaches YouTube. The downloader and the cutter are replaced by the scripts
in `electron/fixtures/` (`VN_TEST_TOOLS`, honoured only when the app is not packaged), and
the real ones are looked for in the app's own folders only — never on `PATH`. (The one
exception is `clipeditparitytest.js`, a test, which compares the editor's preview with what a
real ffmpeg makes and so looks for one in `VN_REAL_FFMPEG`, then `build/tools`, then `PATH`;
with none, it says so and passes.)

The app itself is four files — `app.html`, `styles.css`, `app.js` and `clipedit.js` — with
no build step and no framework. `clipedit.js` is the one piece of logic the window and the
main process share: what can be done to a clip, and the arithmetic of turning, mirroring and
cropping it, so the preview and the export are described by the same thing and a test can
hold them together. `electron/` adds the desktop shell: a loopback server (which is what
lets YouTube embed and lets local video stream with seeking), a folder-backed store, and a
preload bridge. Opening `app.html` outside that shell now shows a "needs the desktop app"
page rather than half-working.

Every Electron test points `userData` at a temporary directory, which is what keeps them
off your real notes folder.

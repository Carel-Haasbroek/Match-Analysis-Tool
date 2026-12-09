# Third-party software

Video Notes downloads and cuts video with three programs that travel inside it, in the
`tools` folder next to the app. They are separate programs, started as separate processes
when you ask for a download or a clip. None of them is built into Video Notes itself.

The exact versions, where each came from, and the checksum each is verified against are
in `tools.json` in the same folder. Video Notes does not update any of them behind your
back; **Preferences → Downloads and clips → Update downloader** fetches a newer yt-dlp,
and only when you click it.

| Program | Used for | Licence |
| --- | --- | --- |
| yt-dlp | downloading a YouTube video you ask for | its own code: Unlicense; the Windows executable as a whole: GPL v3 or later |
| QuickJS-ng | the small JavaScript engine yt-dlp runs to read YouTube's pages | MIT |
| FFmpeg | cutting clips, and joining a downloaded video's picture to its sound | GPL v3 (this build) |

Downloading a video is for videos that are yours, or that you have permission to keep.
YouTube's terms of service do not allow downloading other people's.

---

## yt-dlp

Project: <https://github.com/yt-dlp/yt-dlp>

**The `yt-dlp.exe` that ships is not just yt-dlp.** It is the project's own Windows
build, a bundle of yt-dlp with the Python interpreter and several other open-source
packages. Of it the yt-dlp project says: "the PyInstaller-bundled executables include
GPLv3+ licensed code, and as such the combined work is licensed under GPLv3+." So, as
a whole, that executable is licensed under the **GNU General Public License, version 3
or later** (<https://www.gnu.org/licenses/gpl-3.0.html>; the same text is in
`FFMPEG-LICENSE.txt` beside it). The licences of everything inside it are compiled in
yt-dlp's `THIRD_PARTY_LICENSES.txt`:

- <https://github.com/yt-dlp/yt-dlp/blob/master/THIRD_PARTY_LICENSES.txt>

The source for exactly this version is the yt-dlp release of the same number, at
<https://github.com/yt-dlp/yt-dlp/releases>. yt-dlp's own code, on its own, is released
into the public domain under the Unlicense:

> This is free and unencumbered software released into the public domain.
>
> Anyone is free to copy, modify, publish, use, compile, sell, or distribute this
> software, either in source code form or as a compiled binary, for any purpose,
> commercial or non-commercial, and by any means.
>
> In jurisdictions that recognize copyright laws, the author or authors of this software
> dedicate any and all copyright interest in the software to the public domain. We make
> this dedication for the benefit of the public at large and to the detriment of our heirs
> and successors. We intend this dedication to be an overt act of relinquishment in
> perpetuity of all present and future copyright interest in the software under copyright
> law.
>
> THE SOFTWARE IS PROVIDED "AS IS", WITHOUT WARRANTY OF ANY KIND, EXPRESS OR IMPLIED,
> INCLUDING BUT NOT LIMITED TO THE WARRANTIES OF MERCHANTABILITY, FITNESS FOR A
> PARTICULAR PURPOSE AND NONINFRINGEMENT. IN NO EVENT SHALL THE AUTHORS BE LIABLE FOR ANY
> CLAIM, DAMAGES OR OTHER LIABILITY, WHETHER IN AN ACTION OF CONTRACT, TORT OR OTHERWISE,
> ARISING FROM, OUT OF OR IN CONNECTION WITH THE SOFTWARE OR THE USE OR OTHER DEALINGS IN
> THE SOFTWARE.
>
> For more information, please refer to <http://unlicense.org/>

## QuickJS-ng

Project: <https://github.com/quickjs-ng/quickjs>

> The MIT License (MIT)
>
> Copyright (c) 2017-2026 Fabrice Bellard
> Copyright (c) 2017-2024 Charlie Gordon
> Copyright (c) 2023-2026 Ben Noordhuis
> Copyright (c) 2023-2026 Saúl Ibarra Corretgé
>
> Permission is hereby granted, free of charge, to any person obtaining a copy of this
> software and associated documentation files (the "Software"), to deal in the Software
> without restriction, including without limitation the rights to use, copy, modify,
> merge, publish, distribute, sublicense, and/or sell copies of the Software, and to
> permit persons to whom the Software is furnished to do so, subject to the following
> conditions:
>
> The above copyright notice and this permission notice shall be included in all copies
> or substantial portions of the Software.
>
> THE SOFTWARE IS PROVIDED "AS IS", WITHOUT WARRANTY OF ANY KIND, EXPRESS OR IMPLIED,
> INCLUDING BUT NOT LIMITED TO THE WARRANTIES OF MERCHANTABILITY, FITNESS FOR A
> PARTICULAR PURPOSE AND NONINFRINGEMENT. IN NO EVENT SHALL THE AUTHORS OR COPYRIGHT
> HOLDERS BE LIABLE FOR ANY CLAIM, DAMAGES OR OTHER LIABILITY, WHETHER IN AN ACTION OF
> CONTRACT, TORT OR OTHERWISE, ARISING FROM, OUT OF OR IN CONNECTION WITH THE SOFTWARE OR
> THE USE OR OTHER DEALINGS IN THE SOFTWARE.

## FFmpeg

Project: <https://ffmpeg.org/>

The `ffmpeg.exe` that ships with Video Notes is the unmodified "essentials" build
published at <https://www.gyan.dev/ffmpeg/builds/> (release assets at
<https://github.com/GyanD/codexffmpeg/releases>). It includes the x264 encoder, which
Video Notes uses to make clips that play on any phone, and so the build as a whole is
licensed under the **GNU General Public License, version 3**. The licence text is in
`FFMPEG-LICENSE.txt` next to `ffmpeg.exe`, and at
<https://www.gnu.org/licenses/gpl-3.0.html>.

FFmpeg is a trademark of Fabrice Bellard, originator of the FFmpeg project.

**Source code.** The source of FFmpeg is published by the FFmpeg project. For the
version Video Notes ships (9.1) it is:

- <https://ffmpeg.org/releases/ffmpeg-9.1.tar.xz>

The build's author lists the exact source revision and the build scripts at
<https://www.gyan.dev/ffmpeg/builds/> and <https://github.com/GyanD/codexffmpeg>. The
other libraries compiled into that build (x264 among them) are listed on the same page,
each available from its own project. Video Notes' own source is
<https://github.com/Carel-Haasbroek/Match-Analysis-Tool>, including the exact download
address and checksum of this build in `build/tools.json`.

Because ffmpeg and yt-dlp each run as a separate program, the GPL applies to them and not
to Video Notes. If you would like the corresponding source of either sent to you rather
than fetched, ask in the repository's issues and it will be provided.

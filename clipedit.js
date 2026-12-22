/*
 * What can be done to a clip, and the geometry behind it.
 *
 * No window and no Node in here, so all three that care can share it: the window draws its
 * preview from it, the main process builds ffmpeg's command from it, and a test can hold
 * the two against each other.
 *
 * An edit is a small plain object, every field optional, nothing at all meaning "as filmed":
 *
 *   turn    90, 180 or 270 - how far the picture is turned clockwise, ON TOP of how the
 *           session already shows it. (The session's own rotation is the fix for footage
 *           shot sideways, and stays separate from this.)
 *   mirror  true - left and right swapped, after the turn
 *   crop    { x, y, w, h }, each 0..1 - the part of the picture to keep, measured on the
 *           picture as it looks AFTER turning and mirroring, which is what the person is
 *           looking at while they draw it
 *   speed   0.25 .. 4 - 1 is as filmed, 0.5 is slow motion
 *   mute    true - no sound
 *
 * "Flip" (top and bottom swapped) is not a field. A flip is a mirror plus a half turn - the
 * very same picture - so it is stored that way. That gives every way of arriving at a
 * picture exactly one stored form, which can be compared, and it means the four buttons
 * (turn left, turn right, mirror, flip) always act on the picture as it appears, however
 * it came to look that way.
 */
(function(root, factory){
  if (typeof module === 'object' && module.exports) module.exports = factory();
  else root.ClipEdit = factory();
})(typeof self !== 'undefined' ? self : this, function(){
  'use strict';

  var MIN_SIDE = 0.05;            /* a crop is never thinner than a twentieth of the picture */
  var SPEED_MIN = 0.25, SPEED_MAX = 4;
  var SPEEDS = [0.25, 0.5, 0.75, 1, 1.5, 2];
  var ASPECTS = [
    { id: 'free', label: 'Free', ratio: null },
    { id: '16:9', label: '16:9', ratio: 16 / 9 },
    { id: '4:3',  label: '4:3',  ratio: 4 / 3 },
    { id: '1:1',  label: '1:1',  ratio: 1 },
    { id: '4:5',  label: '4:5',  ratio: 4 / 5 },
    { id: '9:16', label: '9:16', ratio: 9 / 16 }
  ];

  function num(v){ return (typeof v === 'number' && isFinite(v)) ? v : null; }
  function round4(v){ return Math.round(v * 10000) / 10000; }
  function clamp(v, lo, hi){ return Math.min(hi, Math.max(lo, v)); }
  function quarter(deg){ return (((Math.round(deg / 90) * 90) % 360) + 360) % 360; }

  /* ---------- cleaning up what was stored ---------- */

  function normaliseCrop(c){
    if (!c || typeof c !== 'object') return null;
    var x = num(c.x), y = num(c.y), w = num(c.w), h = num(c.h);
    if (x === null || y === null || w === null || h === null) return null;
    w = round4(clamp(w, MIN_SIDE, 1));
    h = round4(clamp(h, MIN_SIDE, 1));
    x = round4(clamp(x, 0, 1 - w));
    y = round4(clamp(y, 0, 1 - h));
    if (w >= 0.995 && h >= 0.995) return null;       /* all of the picture is no crop at all */
    return { x: x, y: y, w: w, h: h };
  }

  /* Whatever was handed in - something saved by another version, a half-typed object, a
     number - becomes either a clean edit or null. Clean means every field is in range and
     a field that changes nothing is absent, so two edits that look the same are equal. */
  function normaliseEdit(raw){
    if (!raw || typeof raw !== 'object') return null;
    var turn = num(raw.turn) === null ? 0 : quarter(raw.turn);
    var mirror = raw.mirror === true;
    if (raw.flip === true){ mirror = !mirror; turn = quarter(turn + 180); }   /* see the top */
    var out = {};
    if (turn) out.turn = turn;
    if (mirror) out.mirror = true;
    var crop = normaliseCrop(raw.crop);
    if (crop) out.crop = crop;
    var s = num(raw.speed);
    if (s !== null){
      s = Math.round(clamp(s, SPEED_MIN, SPEED_MAX) * 100) / 100;
      if (Math.abs(s - 1) > 0.001) out.speed = s;
    }
    if (raw.mute === true) out.mute = true;
    return (out.turn || out.mirror || out.crop || out.speed || out.mute) ? out : null;
  }

  function hasEdit(raw){ return !!normaliseEdit(raw); }

  /* a short stable text that is the same for the same edit and different for a different
     one: what tells a saved file it no longer matches its clip */
  function editKey(raw){
    var e = normaliseEdit(raw);
    if (!e) return '';
    var p = [];
    if (e.turn) p.push('t' + e.turn);
    if (e.mirror) p.push('m');
    if (e.crop) p.push('c' + [e.crop.x, e.crop.y, e.crop.w, e.crop.h].join(','));
    if (e.speed) p.push('s' + e.speed);
    if (e.mute) p.push('x');
    return p.join(' ');
  }

  /* ---------- turning, mirroring, flipping ---------- */

  /* where a box goes when the picture it is drawn on is turned or flipped, so a crop stays
     on the same part of the picture rather than the same part of the window */
  function turnBox(b, dir){
    return dir > 0
      ? { x: round4(1 - b.y - b.h), y: b.x, w: b.h, h: b.w }           /* a quarter clockwise */
      : { x: b.y, y: round4(1 - b.x - b.w), w: b.h, h: b.w };          /* a quarter back */
  }
  function mirrorBox(b){ return { x: round4(1 - b.x - b.w), y: b.y, w: b.w, h: b.h }; }
  function flipBox(b){ return { x: b.x, y: round4(1 - b.y - b.h), w: b.w, h: b.h }; }

  /*
   * One press of a button. `what` is 'right', 'left', 'mirror' or 'flip', and each acts on
   * the picture as it looks now. The stored form is "turn, then mirror", so after a mirror
   * a clockwise turn on the screen is a counter-clockwise one of the stored turn - which is
   * all the arithmetic below is.
   */
  function act(raw, what){
    var e = normaliseEdit(raw) || {};
    var turn = e.turn || 0, mirror = !!e.mirror, crop = e.crop || null;
    if (what === 'right'){ turn += mirror ? -90 : 90; crop = crop && turnBox(crop, 1); }
    else if (what === 'left'){ turn += mirror ? 90 : -90; crop = crop && turnBox(crop, -1); }
    else if (what === 'mirror'){ mirror = !mirror; crop = crop && mirrorBox(crop); }
    else if (what === 'flip'){ mirror = !mirror; turn += 180; crop = crop && flipBox(crop); }
    else return normaliseEdit(e);
    return normaliseEdit({ turn: turn, mirror: mirror, crop: crop, speed: e.speed, mute: e.mute });
  }

  function withCrop(raw, crop){
    var e = normaliseEdit(raw) || {};
    return normaliseEdit({ turn: e.turn, mirror: e.mirror, crop: crop, speed: e.speed, mute: e.mute });
  }
  function withSpeed(raw, speed){
    var e = normaliseEdit(raw) || {};
    return normaliseEdit({ turn: e.turn, mirror: e.mirror, crop: e.crop, speed: speed, mute: e.mute });
  }
  function withMute(raw, mute){
    var e = normaliseEdit(raw) || {};
    return normaliseEdit({ turn: e.turn, mirror: e.mirror, crop: e.crop, speed: e.speed, mute: !!mute });
  }

  /* how far the picture is turned in all: the way the session shows it, plus the clip's own */
  function totalTurn(sessionRotation, raw){
    var e = normaliseEdit(raw);
    return quarter((Number(sessionRotation) || 0) + (e && e.turn || 0));
  }

  /* the size of the picture once it has been turned: a quarter turn swaps the sides */
  function orientedSize(w, h, turn){
    var t = quarter(turn);
    return (t === 90 || t === 270) ? { w: h, h: w } : { w: w, h: h };
  }

  /* ---------- what the person is told ---------- */

  function speedText(s){ return String(Math.round(s * 100) / 100) + '×'; }

  /* the edit in words, a list of short phrases; empty when there is none */
  function summaryOf(raw){
    var e = normaliseEdit(raw), out = [];
    if (!e) return out;
    var t = e.turn || 0;
    if (e.mirror){
      if (t === 0) out.push('Mirrored');
      else if (t === 180) out.push('Flipped');
      else out.push('Mirrored, turned ' + (t === 90 ? 'right' : 'left'));
    } else if (t){
      out.push(t === 180 ? 'Turned 180°' : 'Turned ' + (t === 90 ? 'right' : 'left'));
    }
    if (e.crop) out.push('Cropped');
    if (e.speed) out.push(speedText(e.speed) + ' speed');
    if (e.mute) out.push('No sound');
    return out;
  }

  /* ---------- the crop box ---------- */

  /* The biggest box of a given shape (width over height, in pixels) that fits a W x H
     picture, centred on (cx, cy) as far as it can be. If that would be the whole picture
     it is drawn a little smaller, so there is a box to see and to move. */
  function boxForRatio(ratio, W, H, cx, cy){
    var bw, bh;
    if (W / H >= ratio){ bh = H; bw = H * ratio; } else { bw = W; bh = W / ratio; }
    var w = bw / W, h = bh / H;
    if (w > 0.995 && h > 0.995){ w *= 0.85; h *= 0.85; }
    var mx = num(cx) === null ? 0.5 : cx, my = num(cy) === null ? 0.5 : cy;
    return {
      x: round4(clamp(mx - w / 2, 0, 1 - w)), y: round4(clamp(my - h / 2, 0, 1 - h)),
      w: round4(w), h: round4(h)
    };
  }

  /* the shape of a box in pixels: width over height */
  function pixelRatio(b, W, H){ return (b.w * W) / (b.h * H); }

  function moveBox(b, dx, dy){
    return {
      x: round4(clamp(b.x + dx, 0, 1 - b.w)), y: round4(clamp(b.y + dy, 0, 1 - b.h)),
      w: b.w, h: b.h
    };
  }

  /*
   * Drag one handle of a box to where the pointer is (px, py, each 0..1). A corner can hold
   * the box's shape: pass `ratio` (width over height in pixels) and the opposite corner stays
   * put while the box grows or shrinks toward the pointer. An edge always moves freely.
   */
  function resizeBox(b, handle, px, py, ratio, W, H){
    var x1 = b.x, y1 = b.y, x2 = b.x + b.w, y2 = b.y + b.h;
    px = clamp(px, 0, 1); py = clamp(py, 0, 1);
    var west = handle.indexOf('w') >= 0, east = handle.indexOf('e') >= 0;
    var north = handle.indexOf('n') >= 0, south = handle.indexOf('s') >= 0;

    if (ratio && handle.length === 2){
      var ax = west ? x2 : x1, ay = north ? y2 : y1;            /* the corner that stays */
      var dx = west ? -1 : 1, dy = north ? -1 : 1;
      var k = W / (ratio * H);                                  /* height = width * k */
      var w = Math.max(Math.max(MIN_SIDE, (px - ax) * dx), Math.max(MIN_SIDE, (py - ay) * dy) / k);
      w = Math.min(w, dx > 0 ? 1 - ax : ax, (dy > 0 ? 1 - ay : ay) / k);
      w = Math.max(w, MIN_SIDE);
      var h = w * k;
      x1 = dx > 0 ? ax : ax - w; x2 = x1 + w;
      y1 = dy > 0 ? ay : ay - h; y2 = y1 + h;
    } else {
      if (west) x1 = Math.min(px, x2 - MIN_SIDE);
      if (east) x2 = Math.max(px, x1 + MIN_SIDE);
      if (north) y1 = Math.min(py, y2 - MIN_SIDE);
      if (south) y2 = Math.max(py, y1 + MIN_SIDE);
    }
    return { x: round4(clamp(x1, 0, 1)), y: round4(clamp(y1, 0, 1)),
             w: round4(Math.min(1, x2 - x1)), h: round4(Math.min(1, y2 - y1)) };
  }

  /* What is under the pointer: a corner ('nw', 'ne', 'sw', 'se'), an edge ('n', 'e', 's',
     'w' - not when the shape is held, where only corners resize), 'move' for the inside,
     or null. tolX and tolY are how close counts, in the same 0..1 units. */
  function hitTest(b, px, py, tolX, tolY, locked){
    function near(a, c, t){ return Math.abs(a - c) <= t; }
    var l = b.x, r = b.x + b.w, t = b.y, d = b.y + b.h;
    if (near(px, l, tolX) && near(py, t, tolY)) return 'nw';
    if (near(px, r, tolX) && near(py, t, tolY)) return 'ne';
    if (near(px, l, tolX) && near(py, d, tolY)) return 'sw';
    if (near(px, r, tolX) && near(py, d, tolY)) return 'se';
    if (!locked){
      if (near(py, t, tolY) && px > l && px < r) return 'n';
      if (near(py, d, tolY) && px > l && px < r) return 's';
      if (near(px, l, tolX) && py > t && py < d) return 'w';
      if (near(px, r, tolX) && py > t && py < d) return 'e';
    }
    if (px > l && px < r && py > t && py < d) return 'move';
    return null;
  }

  /* the part of a W x H picture a crop keeps, in whole pixels with even sides and corner,
     which is how ffmpeg is told to cut it (the video format needs even sizes) */
  function cropPixels(c, W, H){
    var w = Math.max(2, Math.floor(c.w * W / 2) * 2), h = Math.max(2, Math.floor(c.h * H / 2) * 2);
    var x = Math.floor(c.x * W / 2) * 2, y = Math.floor(c.y * H / 2) * 2;
    return { x: Math.min(x, Math.max(0, W - w)), y: Math.min(y, Math.max(0, H - h)), w: Math.min(w, W), h: Math.min(h, H) };
  }

  return {
    MIN_SIDE: MIN_SIDE, SPEEDS: SPEEDS, ASPECTS: ASPECTS,
    normaliseEdit: normaliseEdit, normaliseCrop: normaliseCrop, hasEdit: hasEdit, editKey: editKey,
    act: act, withCrop: withCrop, withSpeed: withSpeed, withMute: withMute,
    turnBox: turnBox, mirrorBox: mirrorBox, flipBox: flipBox,
    totalTurn: totalTurn, orientedSize: orientedSize, summaryOf: summaryOf, speedText: speedText,
    boxForRatio: boxForRatio, pixelRatio: pixelRatio, moveBox: moveBox, resizeBox: resizeBox,
    hitTest: hitTest, cropPixels: cropPixels
  };
});

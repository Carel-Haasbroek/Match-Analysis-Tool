'use strict';
/*
 * The default look, and the few things that have to agree with it.
 *
 *   node electron/themetest.js
 *
 * The default palette is written in the stylesheet's :root block, and copied into two other
 * places that cannot read the stylesheet: the theme chip on the home screen (app.js) and the
 * colour the window opens with before the page has painted (main.js). If the copies drift,
 * the window flashes the wrong colour or the chip shows a look that is not there. The glows
 * and rings are written once, as colour channels, and have to be the channels of the accents
 * they belong to.
 *
 * It also holds the palette to being readable. The look is deliberately soft, and a later
 * tweak that softens the text too far, or lets an accent sink into the panel it sits on,
 * should fail here rather than be found by someone squinting at it.
 *
 * Nothing here needs a window.
 */

const fs = require('fs');
const path = require('path');

const ROOT = path.join(__dirname, '..');
const read = (f) => fs.readFileSync(path.join(ROOT, f), 'utf8');
const css = read('styles.css'), appJs = read('app.js'), mainJs = read('electron/main.js');

let failures = 0;
function ok(name, cond, detail){
  if (cond) console.log('  ok   ' + name);
  else { failures++; console.log('  FAIL ' + name + (detail ? '  -> ' + detail : '')); }
}

/* ---------- reading the palette ---------- */
const rootMatch = /:root\s*\{([\s\S]*?)\r?\n\}/.exec(css);
if (!rootMatch){ console.log('  FAIL the stylesheet has no :root block'); process.exit(1); }
const root = rootMatch[1];
const defined = {};
root.replace(/(--[a-z0-9-]+)\s*:\s*([^;]+);/gi, (m, name, value) => { defined[name] = value.trim(); return m; });
const v = (name) => defined['--' + name];

const hex = (h) => [1, 3, 5].map((i) => parseInt(h.slice(i, i + 2), 16));
const lin = (c) => { c /= 255; return c <= 0.04045 ? c / 12.92 : Math.pow((c + 0.055) / 1.055, 2.4); };
const lum = (h) => { const [r, g, b] = hex(h).map(lin); return 0.2126 * r + 0.7152 * g + 0.0722 * b; };
const contrast = (a, b) => { const x = lum(a), y = lum(b); return (Math.max(x, y) + 0.05) / (Math.min(x, y) + 0.05); };
const isHex = (s) => /^#[0-9a-f]{6}$/i.test(s || '');

console.log('\nthe palette is whole');
const COLOURS = ['bg', 'panel', 'panel-2', 'border', 'border-lit', 'text', 'text-dim', 'accent', 'accent-ink',
  'accent-hi', 'accent-2', 'danger', 'warn', 'field', 'mark-hi'];
COLOURS.forEach((n) => ok('--' + n + ' is a plain colour', isHex(v(n)), String(v(n))));

console.log('\nno variable is defined in terms of itself');
const selfish = [];
css.replace(/(--[a-z0-9-]+)\s*:\s*var\(\s*\1\s*[,)]/gi, (m, name) => { selfish.push(name); return m; });
ok('nothing refers to itself (a mark under the pointer lost its colour that way once)', !selfish.length, selfish.join(', '));

console.log('\nevery variable the rules use is defined somewhere');
const used = {};
css.replace(/var\(\s*(--[a-z0-9-]+)\s*[,)]/gi, (m, name) => { used[name] = true; return m; });
const declared = {};
css.replace(/(--[a-z0-9-]+)\s*:/gi, (m, name) => { declared[name] = true; return m; });
appJs.replace(/setProperty\(\s*'(--[a-z0-9-]+)'/gi, (m, name) => { declared[name] = true; return m; });   /* set per element */
const missing = Object.keys(used).filter((n) => !declared[n]);
ok('in the stylesheet, or set by the script (so a mistyped name is caught)', !missing.length, missing.join(', '));

console.log('\nthe glows and tints are the palette\'s own colours');
const channels = (name) => (v(name) || '').split(',').map((s) => parseInt(s, 10));
const same = (a, b) => a.length === 3 && a.every((n, i) => n === b[i]);
['accent', 'accent-2', 'border-lit', 'danger', 'warn'].forEach((n) => {
  ok('--' + n + '-rgb is --' + n, isHex(v(n)) && same(channels(n + '-rgb'), hex(v(n))), v(n + '-rgb') + ' vs ' + v(n));
});

/* The rules, block by block, so a colour written out inside one can be told from the palette
   itself (:root) and from the other looks, which are free to write theirs. */
function blocks(source){
  const text = source.replace(/\/\*[\s\S]*?\*\//g, '');
  const out = [], stack = [];
  let start = 0, extra = 0;
  for (let i = 0; i < text.length; i++){
    if (text[i] === '{'){ stack.push(text.slice(start, i).trim()); start = i + 1; }
    else if (text[i] === '}'){
      if (!stack.length){ extra++; start = i + 1; continue; }              /* a closing brace with nothing to close */
      out.push({ selectors: stack.slice(), body: text.slice(start, i) }); stack.pop(); start = i + 1;
    }
  }
  return { list: out, unbalanced: stack.length + extra };
}
const parsed = blocks(css);
ok('the stylesheet parses as balanced rules (the check below relies on it)', parsed.unbalanced === 0 && parsed.list.length > 200, parsed.list.length + ' blocks, ' + parsed.unbalanced + ' open');

/* Black and white are not palette colours; the scrims darken whatever picture is under them;
   the wheel is the custom pen swatch, and pen colours are the coach's content. */
const PLAIN = ['0,0,0', '255,255,255'];
const SCRIMS = ['12,8,22', '18,13,31', '9,5,20'];
const PEN_WHEEL = ['#ff2d78', '#ffb020', '#ffe83d', '#3dff9e', '#35c9ff', '#a86bff'];
const stray = [];
parsed.list.forEach((b) => {
  if (b.selectors.some((s) => /\[data-theme=/.test(s))) return;                /* the other looks */
  if (b.selectors.length === 1 && b.selectors[0] === ':root') return;          /* the palette */
  const where = b.selectors[b.selectors.length - 1];
  b.body.replace(/rgba?\(\s*(\d+)\s*,\s*(\d+)\s*,\s*(\d+)/gi, (m, r, g, bl) => {
    const t = r + ',' + g + ',' + bl;
    if (PLAIN.indexOf(t) < 0 && SCRIMS.indexOf(t) < 0) stray.push(where + ' has rgba(' + t + ')');
    return m;
  });
  b.body.replace(/#[0-9a-f]{3,8}\b/gi, (m) => {
    const h = m.toLowerCase();
    if (['#000', '#000000', '#fff', '#ffffff'].indexOf(h) < 0 && PEN_WHEEL.indexOf(h) < 0) stray.push(where + ' has ' + h);
    return m;
  });
});
ok('no rule writes out a palette colour by hand, so changing the palette changes everything',
   !stray.length, stray.slice(0, 5).join('; ') + (stray.length > 5 ? ' ... (' + stray.length + ')' : ''));

console.log('\nthe copies agree');
const chip = /\{\s*id:\s*'',\s*name:\s*'Neo retro',\s*swatch:\s*\[\s*'(#[0-9a-f]{6})'\s*,\s*'(#[0-9a-f]{6})'\s*,\s*'(#[0-9a-f]{6})'\s*\]/i.exec(appJs);
ok('the default theme chip is in app.js', !!chip);
if (chip){
  ok('its ground is --bg', chip[1].toLowerCase() === v('bg').toLowerCase(), chip[1] + ' vs ' + v('bg'));
  ok('its first colour is --accent', chip[2].toLowerCase() === v('accent').toLowerCase(), chip[2] + ' vs ' + v('accent'));
  ok('its second is --accent-2', chip[3].toLowerCase() === v('accent-2').toLowerCase(), chip[3] + ' vs ' + v('accent-2'));
}
const win = /backgroundColor:\s*'(#[0-9a-f]{6})'/i.exec(mainJs);
ok('the window opens on a colour', !!win);
ok('and it is --bg, so there is no flash of another colour before the page paints',
   !!win && win[1].toLowerCase() === v('bg').toLowerCase(), (win && win[1]) + ' vs ' + v('bg'));
const canvasFallbacks = [];
appJs.replace(/themeColor\(\s*'(--[a-z0-9-]+)'\s*,\s*'(#[0-9a-f]{6})'\s*\)/gi, (m, name, colour) => {
  canvasFallbacks.push({ name: name, colour: colour });
  return m;
});
ok('colours drawn on a canvas are looked up, with a fallback', canvasFallbacks.length >= 3, String(canvasFallbacks.length));
canvasFallbacks.forEach((f) => {
  ok(f.name + ' falls back to the default look\'s own', f.colour.toLowerCase() === (defined[f.name] || '').toLowerCase(), f.colour + ' vs ' + defined[f.name]);
});

console.log('\nreadable, however soft');
const AA = 4.5;
const grounds = ['bg', 'panel', 'panel-2'];
function reads(fg, bgName, min){
  const c = contrast(v(fg), v(bgName));
  ok(fg + ' on ' + bgName + ' is ' + c.toFixed(1) + ':1 (at least ' + min + ')', c >= min, c.toFixed(2));
}
grounds.forEach((g) => reads('text', g, 7));            /* the main text is comfortably past AA */
grounds.forEach((g) => reads('text-dim', g, AA));
['panel', 'panel-2'].forEach((g) => reads('accent-2', g, AA));
['panel', 'bg'].forEach((g) => reads('accent', g, AA));
reads('danger', 'panel', AA);
reads('warn', 'panel', AA);
ok('the label on a primary button is readable: accent-ink on accent is ' + contrast(v('accent-ink'), v('accent')).toFixed(1) + ':1',
   contrast(v('accent-ink'), v('accent')) >= AA);
ok('and on its hover colour', contrast(v('accent-ink'), v('accent-hi')) >= AA, contrast(v('accent-ink'), v('accent-hi')).toFixed(2));
ok('a mark under the pointer stands out from the panel behind it', contrast(v('mark-hi'), v('panel')) >= 7);

console.log('\nand soft: not the glare it was');
ok('the text is not near-white on near-black any more (under 14:1 on the ground)', contrast(v('text'), v('bg')) < 14, contrast(v('text'), v('bg')).toFixed(2));
const glowAlpha = /(\.?\d*\.?\d+)\)\s*$/.exec(defined['--glow'] || '');     /* the last number: the glow's strength */
ok('the glow on a primary button is faint (strength .3 or less)', !!glowAlpha && parseFloat(glowAlpha[1]) <= 0.3, defined['--glow']);

if (failures){ console.log('\n' + failures + ' FAILURE(S)'); process.exit(1); }
console.log('\ntheme checks passed');

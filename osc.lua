-- Player's own on-screen controls for films (replaces mpv's stock controls).
--
-- Move the mouse (or press a key) and the controls fade in: a back button top left, a progress bar,
-- skip / play / skip buttons, and icons for the sound track and subtitle menus. They fade away after a few
-- seconds. Everything is drawn here as vector shapes, so it needs no extra files or fonts.
--
-- Keys: Esc closes a menu, or (with no menu open) closes the film and returns to Player.
--       A opens the sound track menu, S the subtitle menu. Space, arrow keys, Q and the rest work as usual.

local mp = require 'mp'

local ov = mp.create_osd_overlay('ass-events')

-- Colours are written blue-green-red, as ASS wants them. Same palette as the app.
local C = {
  accent = '7C33E8',   -- the app's pink
  white  = 'F1F4F6',
  dim    = 'B0ADAD',
  ink    = '0F0E12',   -- near black
  panel  = '16120F',
  shade  = '0F0B0B',
}
local FONT = 'Segoe UI'

local W, H = 1920, 1080
local st = { visible = false, menu = nil, mx = -1, my = -1, down = nil, scrub = false, last_seek = 0 }
local hits = {}
local hide_timer

local function fmt(n) return string.format('%.1f', n) end
local function num(v) return type(v) == 'number' and v or nil end
local function clamp(v, a, b) return math.max(a, math.min(b, v)) end

-- ---------------------------------------------------------------- shape helpers
local function area(p)
  local a, n = 0, #p / 2
  for i = 0, n - 1 do
    local j = (i + 1) % n
    a = a + (p[2 * i + 1] * p[2 * j + 2] - p[2 * j + 1] * p[2 * i + 2])
  end
  return a / 2
end
local function reversed(p)
  local r, n = {}, #p / 2
  for i = n - 1, 0, -1 do r[#r + 1] = p[2 * i + 1]; r[#r + 1] = p[2 * i + 2] end
  return r
end
local function facing(p, positive) -- wind a polygon one way or the other so shapes add up and holes cut out
  local a = area(p)
  if (positive and a < 0) or (not positive and a > 0) then return reversed(p) end
  return p
end
local function sub(p)
  local t = {}
  for i = 1, #p, 2 do t[#t + 1] = (i == 1 and 'm ' or 'l ') .. fmt(p[i]) .. ' ' .. fmt(p[i + 1]) end
  return table.concat(t, ' ')
end
local function circle(cx, cy, r, n)
  n = n or 18
  local p = {}
  for i = 0, n - 1 do
    local a = (i / n) * math.pi * 2
    p[#p + 1] = cx + r * math.cos(a); p[#p + 1] = cy + r * math.sin(a)
  end
  return p
end
local function rrect(x, y, w, h, r)
  r = math.min(r, w / 2, h / 2)
  local p, seg = {}, 6
  local function corner(cx, cy, a0)
    for i = 0, seg do
      local a = a0 + (i / seg) * (math.pi / 2)
      p[#p + 1] = cx + r * math.cos(a); p[#p + 1] = cy + r * math.sin(a)
    end
  end
  corner(x + w - r, y + r, -math.pi / 2)
  corner(x + w - r, y + h - r, 0)
  corner(x + r, y + h - r, math.pi / 2)
  corner(x + r, y + r, math.pi)
  return p
end
-- a thick line with round ends, as one-way polygons
local function seg(x1, y1, x2, y2, w)
  local dx, dy = x2 - x1, y2 - y1
  local len = math.sqrt(dx * dx + dy * dy)
  local out = {}
  if len > 0 then
    local nx, ny = -dy / len * w / 2, dx / len * w / 2
    out[#out + 1] = facing({ x1 + nx, y1 + ny, x2 + nx, y2 + ny, x2 - nx, y2 - ny, x1 - nx, y1 - ny }, true)
  end
  out[#out + 1] = facing(circle(x1, y1, w / 2, 10), true)
  out[#out + 1] = facing(circle(x2, y2, w / 2, 10), true)
  return out
end
local function add(dst, list) for _, s in ipairs(list) do dst[#dst + 1] = s end end
local function arcline(cx, cy, r, a0, a1, w, steps)
  local out = {}
  steps = steps or 14
  local px, py
  for i = 0, steps do
    local a = a0 + (a1 - a0) * i / steps
    local x, y = cx + r * math.cos(a), cy + r * math.sin(a)
    if px then add(out, seg(px, py, x, y, w)) end
    px, py = x, y
  end
  return out
end

-- one filled shape (a list of polygons) as an ASS event
local function shape(polys, col, alpha)
  local parts = {}
  for _, p in ipairs(polys) do parts[#parts + 1] = sub(p) end
  return string.format('{\\an7\\pos(0,0)\\bord0\\shad0\\1c&H%s&\\1a&H%02X&\\p1}%s{\\p0}', col, alpha or 0, table.concat(parts, ' '))
end
local function text(x, y, s, size, col, an, bold, alpha)
  return string.format('{\\an%d\\pos(%s,%s)\\fn%s\\fs%d\\b%d\\bord0\\shad0\\1c&H%s&\\1a&H%02X&}%s',
    an or 5, fmt(x), fmt(y), FONT, size, bold and 1 or 0, col or C.white, alpha or 0, s)
end

-- ---------------------------------------------------------------- icons (all centred on cx, cy; u = half size)
local ICON = {}
function ICON.play(cx, cy, u)
  return { facing({ cx - u * .55, cy - u * .8, cx + u * .85, cy, cx - u * .55, cy + u * .8 }, true) }
end
function ICON.pause(cx, cy, u)
  return { facing(rrect(cx - u * .62, cy - u * .78, u * .46, u * 1.56, u * .1), true),
           facing(rrect(cx + u * .16, cy - u * .78, u * .46, u * 1.56, u * .1), true) }
end
function ICON.back(cx, cy, u)
  local o = {}
  add(o, seg(cx + u * .35, cy - u * .8, cx - u * .45, cy, u * .3))
  add(o, seg(cx - u * .45, cy, cx + u * .35, cy + u * .8, u * .3))
  return o
end
function ICON.speaker(cx, cy, u)
  local o = {}
  o[#o + 1] = facing({ cx - u * .95, cy - u * .35, cx - u * .5, cy - u * .35, cx - u * .05, cy - u * .8, cx - u * .05, cy + u * .8,
    cx - u * .5, cy + u * .35, cx - u * .95, cy + u * .35 }, true)
  add(o, arcline(cx - u * .05, cy, u * .55, -.8, .8, u * .2, 8))
  add(o, arcline(cx - u * .05, cy, u * 1.05, -.8, .8, u * .2, 10))
  return o
end
function ICON.subs(cx, cy, u)
  local o = {}
  local x, y, w, h = cx - u * 1.05, cy - u * .78, u * 2.1, u * 1.56
  o[#o + 1] = facing(rrect(x, y, w, h, u * .32), true)
  o[#o + 1] = facing(rrect(x + u * .16, y + u * .16, w - u * .32, h - u * .32, u * .2), false) -- cut out the middle
  add(o, seg(cx - u * .62, cy - u * .05, cx - u * .12, cy - u * .05, u * .2))
  add(o, seg(cx + u * .15, cy - u * .05, cx + u * .62, cy - u * .05, u * .2))
  add(o, seg(cx - u * .62, cy + u * .36, cx + u * .08, cy + u * .36, u * .2))
  add(o, seg(cx + u * .35, cy + u * .36, cx + u * .62, cy + u * .36, u * .2))
  return o
end
-- skip: a pair of chevrons (« or »); the "10" is added underneath as text
function ICON.skip(cx, cy, u, dir)
  local o = {}
  local w, h, gap = u * .42, u * .55, u * .62
  for i = -1, 1, 2 do
    local tipx = cx + dir * (i * gap / 2 + dir * w / 2 * -1) -- chevron tip (the point), the arms trail behind it
    tipx = cx + i * gap / 2 + dir * w / 2
    add(o, seg(tipx - dir * w, cy - h, tipx, cy, u * .24))
    add(o, seg(tipx, cy, tipx - dir * w, cy + h, u * .24))
  end
  return o
end

-- ---------------------------------------------------------------- tracks
local LANG = {
  eng = 'English', en = 'English', fre = 'French', fra = 'French', fr = 'French', ger = 'German', deu = 'German', de = 'German',
  spa = 'Spanish', es = 'Spanish', ita = 'Italian', it = 'Italian', jpn = 'Japanese', ja = 'Japanese', kor = 'Korean', ko = 'Korean',
  chi = 'Chinese', zho = 'Chinese', zh = 'Chinese', por = 'Portuguese', pt = 'Portuguese', rus = 'Russian', ru = 'Russian',
  hin = 'Hindi', hi = 'Hindi', ara = 'Arabic', ar = 'Arabic', dut = 'Dutch', nld = 'Dutch', swe = 'Swedish', nor = 'Norwegian',
  dan = 'Danish', fin = 'Finnish', pol = 'Polish', tur = 'Turkish', gre = 'Greek', ell = 'Greek', heb = 'Hebrew', tha = 'Thai',
  vie = 'Vietnamese', ind = 'Indonesian', cze = 'Czech', ces = 'Czech', hun = 'Hungarian', und = 'Unknown',
}
local CODEC = {
  truehd = 'Dolby TrueHD', eac3 = 'Dolby Digital Plus', ac3 = 'Dolby Digital', dts = 'DTS', flac = 'FLAC', aac = 'AAC',
  opus = 'Opus', mp3 = 'MP3', pcm_s16le = 'PCM', pcm_s24le = 'PCM', pcm_s32le = 'PCM', vorbis = 'Vorbis',
}
local SUBCODEC = { subrip = 'SRT', srt = 'SRT', ass = 'ASS', hdmv_pgs_subtitle = 'PGS', dvd_subtitle = 'DVD', webvtt = 'VTT', mov_text = 'Text' }

local function tracks(kind)
  local out = {}
  for _, t in ipairs(mp.get_property_native('track-list') or {}) do
    if t.type == kind then out[#out + 1] = t end
  end
  return out
end
local function lang_name(t)
  if t.lang and t.lang ~= '' then return LANG[t.lang:lower()] or t.lang:upper() end
  return nil
end
local function audio_label(t)
  local codec = t['codec-profile']
  if not codec or codec == '' or codec:lower() == 'unknown' then codec = CODEC[t.codec or ''] or (t.codec or ''):upper() end
  local CH = { [1] = '1.0', [2] = '2.0', [3] = '2.1', [6] = '5.1', [7] = '6.1', [8] = '7.1' }
  local ch = t['demux-channels']
  if not ch or ch:find('unknown') then ch = CH[t['demux-channel-count'] or 0] or (t['demux-channel-count'] and (t['demux-channel-count'] .. ' ch')) or '' end
  local parts = { lang_name(t) or (t.title and t.title ~= '' and t.title) or ('Track ' .. t.id), codec, ch }
  local keep = {}
  for _, s in ipairs(parts) do if s and s ~= '' then keep[#keep + 1] = s end end
  return table.concat(keep, '  ·  ')
end
local function sub_label(t)
  local parts = { lang_name(t) or (t.title and t.title ~= '' and t.title) or ('Subtitle ' .. t.id) }
  local title = (t.title or ''):lower()
  if t.forced or title:find('forced') then parts[#parts + 1] = 'Forced' end
  if title:find('sdh') or title:find('hearing') then parts[#parts + 1] = 'SDH' end
  if title:find('commentary') then parts[#parts + 1] = 'Commentary' end
  if SUBCODEC[t.codec or ''] then parts[#parts + 1] = SUBCODEC[t.codec] end
  return table.concat(parts, '  ·  ')
end
local function current_audio()
  for _, t in ipairs(tracks('audio')) do if t.selected then return t end end
end
local function subs_on()
  for _, t in ipairs(tracks('sub')) do if t.selected then return t end end
end

-- ---------------------------------------------------------------- drawing
local function hms(sec)
  sec = math.max(0, math.floor((sec or 0) + .5))
  return string.format('%d:%02d:%02d', math.floor(sec / 3600), math.floor((sec % 3600) / 60), sec % 60)
end

local function hit(x1, y1, x2, y2, id, fn) hits[#hits + 1] = { x1 = x1, y1 = y1, x2 = x2, y2 = y2, id = id, fn = fn } end
local function over(h) return st.mx >= h.x1 and st.mx <= h.x2 and st.my >= h.y1 and st.my <= h.y2 end
local function hovering(id) for _, h in ipairs(hits) do if h.id == id and over(h) then return true end end return false end

-- A soft shade behind the controls: ONE rectangle with a blurred edge (running off-screen on the other sides), so there are
-- no strips or joins that could show up as lines.
local function gradient(out, y0, y1, alpha, blur)
  out[#out + 1] = string.format('{\\an7\\pos(0,0)\\bord0\\shad0\\blur%d\\1c&H%s&\\1a&H%02X&\\p1}m -300 %d l %d %d l %d %d l -300 %d{\\p0}',
    blur, C.shade, alpha, y0, W + 300, y0, W + 300, y1, y1)
end

local function button(out, id, cx, cy, r, fn)
  hit(cx - r, cy - r, cx + r, cy + r, id, fn)
  if hovering(id) then out[#out + 1] = shape({ facing(circle(cx, cy, r, 28), true) }, C.white, 0xE0) end
end

local function render()
  hits = {}
  if not st.visible then ov:remove(); return end
  local d = mp.get_property_native('osd-dimensions')
  if d and d.w and d.w > 0 then W, H = d.w, d.h end
  ov.res_x, ov.res_y = W, H
  local s = H / 1080
  local out = {}
  local mx = 64 * s

  local pos, dur = num(mp.get_property_native('time-pos')) or 0, num(mp.get_property_native('duration')) or 0
  local paused = mp.get_property_native('pause') == true
  local title = mp.get_property('force-media-title') or mp.get_property('media-title') or ''
  if #title > 52 then title = title:sub(1, 50) .. '…' end

  gradient(out, -400, math.floor(120 * s), 0x48, math.floor(38 * s))
  gradient(out, math.floor(H - 260 * s), H + 400, 0x40, math.floor(48 * s))

  -- Back to Player (closes the film). The label says where you go back to: Movies, or TV Shows for an episode.
  do
    local cx, cy = mx + 6 * s, 74 * s
    local hov
    local label = mp.get_opt('osc-back') or 'Movies'
    local bw = 160 + 18 * #label
    hit(mx - 18 * s, cy - 32 * s, mx + (bw - 18) * s, cy + 32 * s, 'back', function() mp.command('quit') end)
    hov = hovering('back')
    if hov then out[#out + 1] = shape({ facing(rrect(mx - 18 * s, cy - 32 * s, bw * s, 64 * s, 32 * s), true) }, C.white, 0xE0) end
    out[#out + 1] = shape(ICON.back(cx, cy, 13 * s), C.white, 0)
    out[#out + 1] = text(mx + 42 * s, cy, label, math.floor(30 * s), C.white, 4, true)
  end

  -- progress bar
  local x0, x1 = mx + 150 * s, W - mx - 150 * s
  local yb = H - 196 * s
  do
    local frac = dur > 0 and clamp(pos / dur, 0, 1) or 0
    local hot = st.scrub or hovering('bar')
    local th = (hot and 10 or 6) * s
    out[#out + 1] = shape({ facing(rrect(x0, yb - th / 2, x1 - x0, th, th / 2), true) }, C.white, 0xA8)
    local cache = num(mp.get_property_native('demuxer-cache-time'))
    if cache and dur > 0 and cache > pos then
      local cx1 = x0 + (x1 - x0) * clamp(cache / dur, 0, 1)
      out[#out + 1] = shape({ facing(rrect(x0, yb - th / 2, cx1 - x0, th, th / 2), true) }, C.white, 0x70)
    end
    if frac > 0 then out[#out + 1] = shape({ facing(rrect(x0, yb - th / 2, math.max(th, (x1 - x0) * frac), th, th / 2), true) }, C.accent, 0) end
    local kx = x0 + (x1 - x0) * frac
    out[#out + 1] = shape({ facing(circle(kx, yb, (hot and 15 or 10) * s, 24), true) }, C.white, 0)
    out[#out + 1] = text(x0 - 24 * s, yb, hms(pos), math.floor(26 * s), C.white, 6)
    out[#out + 1] = text(x1 + 24 * s, yb, '-' .. hms(dur - pos), math.floor(26 * s), C.dim, 4)
    hit(x0 - 10 * s, yb - 30 * s, x1 + 10 * s, yb + 30 * s, 'bar')
    if hovering('bar') and dur > 0 and not st.scrub then
      local f = clamp((st.mx - x0) / (x1 - x0), 0, 1)
      local tx = clamp(st.mx, x0, x1)
      out[#out + 1] = shape({ facing(rrect(tx - 62 * s, yb - 78 * s, 124 * s, 40 * s, 12 * s), true) }, C.panel, 0x10)
      out[#out + 1] = text(tx, yb - 58 * s, hms(f * dur), math.floor(24 * s), C.white, 5, true)
    end
  end

  -- buttons row
  local yc = H - 98 * s
  local xc = W / 2
  do
    button(out, 'skipback', xc - 170 * s, yc, 44 * s, function() mp.commandv('seek', -10) end)
    out[#out + 1] = shape(ICON.skip(xc - 170 * s, yc - 12 * s, 30 * s, -1), C.white, 0)
    out[#out + 1] = text(xc - 170 * s, yc + 24 * s, '10', math.floor(22 * s), C.white, 5, true)
    button(out, 'skipfwd', xc + 170 * s, yc, 44 * s, function() mp.commandv('seek', 10) end)
    out[#out + 1] = shape(ICON.skip(xc + 170 * s, yc - 12 * s, 30 * s, 1), C.white, 0)
    out[#out + 1] = text(xc + 170 * s, yc + 24 * s, '10', math.floor(22 * s), C.white, 5, true)

    local pr = 54 * s
    hit(xc - pr, yc - pr, xc + pr, yc + pr, 'play', function() mp.commandv('cycle', 'pause') end)
    out[#out + 1] = shape({ facing(circle(xc, yc, pr * (hovering('play') and 1.07 or 1), 36), true) }, C.white, hovering('play') and 0 or 0x08)
    out[#out + 1] = shape(paused and ICON.play(xc + 3 * s, yc, 24 * s) or ICON.pause(xc, yc, 24 * s), C.ink, 0)
  end

  -- sound track and subtitle buttons
  do
    local ax, sx = W - mx - 120 * s, W - mx - 26 * s
    local aon, son = current_audio(), subs_on()
    local function toggle(kind) return function() st.menu = (st.menu ~= kind) and kind or nil end end
    button(out, 'audio', ax, yc, 44 * s, toggle('audio'))
    out[#out + 1] = shape(ICON.speaker(ax, yc, 22 * s), st.menu == 'audio' and C.accent or C.white, 0)
    button(out, 'subs', sx, yc, 44 * s, toggle('sub'))
    out[#out + 1] = shape(ICON.subs(sx, yc, 22 * s), (st.menu == 'sub' or son) and C.accent or C.white, 0)
    if son then out[#out + 1] = shape({ facing(circle(sx, yc + 38 * s, 4 * s, 10), true) }, C.accent, 0) end

    -- sound lag: holds the picture back so the sound lines up (useful for network speakers)
    local lx = ax - 210 * s
    local lag = mp.get_property_number('audio-delay', 0) or 0
    local function nudge(d) return function() mp.set_property_number('audio-delay', clamp(math.floor((lag + d) * 100 + 0.5) / 100, -5, 15)) end end
    button(out, 'lagminus', lx - 92 * s, yc, 34 * s, nudge(-0.25))
    out[#out + 1] = text(lx - 92 * s, yc - 2 * s, '−', math.floor(40 * s), C.white, 5, true)
    button(out, 'lagplus', lx + 92 * s, yc, 34 * s, nudge(0.25))
    out[#out + 1] = text(lx + 92 * s, yc - 2 * s, '+', math.floor(40 * s), C.white, 5, true)
    out[#out + 1] = text(lx, yc - 10 * s, string.format('%.2f s', lag), math.floor(28 * s), C.white, 5, true)
    out[#out + 1] = text(lx, yc + 22 * s, 'SOUND LAG', math.floor(16 * s), C.dim, 5, true)
  end

  -- film name and what is playing, bottom left
  do
    out[#out + 1] = text(mx, yc - 14 * s, title, math.floor(32 * s), C.white, 4, true)
    local a = current_audio()
    if a then out[#out + 1] = text(mx, yc + 24 * s, audio_label(a), math.floor(22 * s), C.dim, 4) end
  end

  -- menu panel
  if st.menu then
    local kind = st.menu
    local list, items = tracks(kind == 'audio' and 'audio' or 'sub'), {}
    if kind == 'sub' then items[#items + 1] = { label = 'Off', selected = (subs_on() == nil), id = 'no' } end
    for _, t in ipairs(list) do
      items[#items + 1] = { label = kind == 'audio' and audio_label(t) or sub_label(t), selected = t.selected, id = t.id }
    end
    local rowh, headh = 62 * s, 70 * s
    local pw = 780 * s
    local maxrows = 8
    local first = 1
    if #items > maxrows then -- long lists: keep the chosen one in view
      for i, it in ipairs(items) do if it.selected then first = clamp(i - 3, 1, #items - maxrows + 1) end end
    end
    local last = math.min(#items, first + maxrows - 1)
    local ph = headh + (last - first + 1) * rowh + 14 * s
    local px = W - mx - pw
    local py = yc - 76 * s - ph
    out[#out + 1] = shape({ facing(rrect(px, py, pw, ph, 22 * s), true) }, C.panel, 0x10)
    out[#out + 1] = shape({ facing(rrect(px, py, pw, ph, 22 * s), true), facing(rrect(px + 1.5 * s, py + 1.5 * s, pw - 3 * s, ph - 3 * s, 21 * s), false) }, C.white, 0xC8)
    out[#out + 1] = text(px + 34 * s, py + headh / 2 + 2 * s, kind == 'audio' and 'SOUND TRACK' or 'SUBTITLES', math.floor(20 * s), C.dim, 4, true)
    hit(px, py, px + pw, py + ph, 'panel')
    for i = first, last do
      local it = items[i]
      local ry = py + headh + (i - first) * rowh
      local id = 'item' .. i
      hit(px + 10 * s, ry, px + pw - 10 * s, ry + rowh, id, function()
        if kind == 'audio' then mp.set_property('aid', it.id) else mp.set_property('sid', it.id) end
        st.menu = nil
      end)
      if hovering(id) then out[#out + 1] = shape({ facing(rrect(px + 10 * s, ry, pw - 20 * s, rowh, 14 * s), true) }, C.white, 0xE8) end
      if it.selected then out[#out + 1] = shape({ facing(circle(px + 40 * s, ry + rowh / 2, 7 * s, 16), true) }, C.accent, 0) end
      out[#out + 1] = text(px + 68 * s, ry + rowh / 2 + 1 * s, it.label, math.floor(26 * s), it.selected and C.white or C.dim, 4, it.selected)
    end
  end

  ov.data = table.concat(out, '\n')
  ov:update()
end

-- ---------------------------------------------------------------- showing and hiding
local function safe_render()
  local ok, err = pcall(render)
  if not ok then mp.msg.warn('controls: ' .. tostring(err)) end
end
local function hide()
  if st.menu or st.scrub or mp.get_property_native('pause') == true then return end
  st.visible = false
  safe_render()
end
local function activity()
  st.visible = true
  if hide_timer then hide_timer:kill() end
  hide_timer = mp.add_timeout(3.2, hide)
  safe_render()
end

mp.add_periodic_timer(0.1, function() if st.visible then safe_render() end end)
mp.observe_property('pause', 'bool', function() activity() end)
mp.observe_property('osd-dimensions', 'native', function() if st.visible then safe_render() end end)
mp.observe_property('seeking', 'bool', function(_, v) if v then activity() end end)
mp.observe_property('audio-delay', 'number', function() if st.visible then safe_render() end end)

-- ---------------------------------------------------------------- mouse and keys
local function seek_to_mouse(final)
  local dur = num(mp.get_property_native('duration')) or 0
  if dur <= 0 then return end
  local s = H / 1080
  local x0, x1 = 64 * s + 150 * s, W - 64 * s - 150 * s
  local f = clamp((st.mx - x0) / (x1 - x0), 0, 1)
  local now = mp.get_time()
  if final or now - st.last_seek > 0.15 then
    st.last_seek = now
    mp.commandv('seek', fmt(f * 100), 'absolute-percent')
  end
end

mp.add_forced_key_binding('mouse_move', 'controls-move', function()
  local x, y = mp.get_mouse_pos()
  st.mx, st.my = x, y
  if st.scrub then seek_to_mouse(false) end
  activity()
end)
mp.add_forced_key_binding('MBTN_LEFT', 'controls-click', function(e)
  local x, y = mp.get_mouse_pos()
  st.mx, st.my = x, y
  if e.event == 'down' then
    st.down = nil
    if st.visible then
      for i = #hits, 1, -1 do if over(hits[i]) then st.down = hits[i]; break end end
    end
    if st.down and st.down.id == 'bar' then st.scrub = true; seek_to_mouse(true) end
    activity()
  elseif e.event == 'up' then
    local h = st.down
    st.down = nil
    if st.scrub then st.scrub = false; seek_to_mouse(true); activity(); return end
    if h then
      if over(h) and h.fn then h.fn() end
    elseif st.menu then
      st.menu = nil
    else
      mp.commandv('cycle', 'pause') -- a click on the picture pauses and plays
    end
    activity()
  end
end, { complex = true })
mp.add_forced_key_binding('MBTN_LEFT_DBL', 'controls-dbl', function() end) -- no stray double-click full-screen toggle
mp.add_forced_key_binding('ESC', 'controls-esc', function()
  if st.menu then st.menu = nil; activity() else mp.command('quit') end
end)
mp.add_forced_key_binding('a', 'controls-audio', function() st.menu = (st.menu ~= 'audio') and 'audio' or nil; activity() end)
mp.add_forced_key_binding('s', 'controls-subs', function() st.menu = (st.menu ~= 'sub') and 'sub' or nil; activity() end)

-- sound lag from the keyboard: Ctrl and + / Ctrl and - (0.1 s), also Ctrl and = and the keypad keys
local function lagkey(d) return function()
  local v = mp.get_property_number('audio-delay', 0) or 0
  mp.set_property_number('audio-delay', clamp(math.floor((v + d) * 100 + 0.5) / 100, -5, 15))
  activity()
end end
for _, k in ipairs({ 'Ctrl++', 'Ctrl+=', 'Ctrl+KP_ADD' }) do mp.add_forced_key_binding(k, 'lag-up-' .. k, lagkey(0.1)) end
for _, k in ipairs({ 'Ctrl+-', 'Ctrl+KP_SUBTRACT' }) do mp.add_forced_key_binding(k, 'lag-down-' .. k, lagkey(-0.1)) end

mp.register_event('file-loaded', function() activity() end)

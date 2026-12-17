-- Crop for Player: cuts black bars that are baked into a film's picture, so the picture fills the screen.
-- Nothing is re-encoded: mpv just draws the inside part of each frame, enlarged. The film file is never touched.
--   off   : no crop
--   auto  : looks at the picture now and then and cuts away whatever is solid black at the edges. It only ever
--           crops LESS as the film goes on, so a scene that uses more of the frame (IMAX shots, say) is never cut.
--   2.39 / 1.85 / 1.78 / 1.33 : a fixed shape
-- "c" in the film window cycles through them.
local mp = require 'mp'
local opts = { mode = 'off' }
require('mp.options').read_options(opts, 'crop')

local ORDER = { 'off', 'auto', '2.39', '1.85', '1.78', '1.33' }
local NAME = { off = 'off', auto = 'automatic', ['2.39'] = '2.39:1', ['1.85'] = '1.85:1', ['1.78'] = '16:9', ['1.33'] = '4:3' }
local mode = NAME[opts.mode] and opts.mode or 'off'
local best = nil            -- smallest bars seen so far in auto mode: { t, b, l, r } in the film's own pixels
local seen = 0              -- how many usable (not all-black) looks
local applied = nil
local ticker, early = nil, {}

local supported = mp.get_property('video-crop') ~= nil
local function say(t) mp.osd_message(t, 2.5) end

local function even_down(n) n = math.floor(n); return n - (n % 2) end
local function even_up(n) n = math.ceil(n); return n + (n % 2) end

local function setcrop(s)
  if applied == s then return end
  applied = s
  mp.set_property('video-crop', s)
end
local function nocrop() if applied ~= '' then applied = ''; pcall(mp.set_property, 'video-crop', '') end end

local function params()
  local p = mp.get_property_native('video-params')
  if not p or not p.w or p.w == 0 or not p.h or p.h == 0 then return nil end
  return p
end

-- a fixed shape: keep the middle of the frame at that width-to-height ratio
local function fixed(r)
  local p = params(); if not p then return end
  local w, h = p.w, p.h
  local aspect = (p.dw and p.dh and p.dh > 0) and (p.dw / p.dh) or (w / h)
  if math.abs(aspect - r) < 0.01 then nocrop(); return end
  if aspect > r then                             -- the frame is wider than the shape: trim the sides
    local cw = even_down(w * r / aspect)
    setcrop(string.format('%dx%d+%d+%d', cw, h, even_down((w - cw) / 2), 0))
  else                                           -- taller than the shape: trim top and bottom
    local ch = even_down(h * aspect / r)
    setcrop(string.format('%dx%d+%d+%d', w, ch, 0, even_down((h - ch) / 2)))
  end
end

-- One look at the picture: how many rows/columns at each edge are solid black.
local function look()
  local p = params(); if not p then return nil end
  local ok, s = pcall(mp.command_native, { 'screenshot-raw', 'video' })
  if not ok or type(s) ~= 'table' or type(s.data) ~= 'string' or not s.w or s.w == 0 then return nil end
  local W, H, stride, d = s.w, s.h, s.stride, s.data
  local bpp = math.floor(stride / W); if bpp < 3 then return nil end
  local DARK = 26
  local function px(x, y)
    local i = y * stride + x * bpp + 1
    local b, g, r = d:byte(i, i + 2)
    if not r then return 0 end
    return 0.0722 * b + 0.7152 * g + 0.2126 * r
  end
  local cs = math.max(1, math.floor(W / 160))
  local rs = math.max(1, math.floor(H / 90))
  local function rowdark(y) for x = 0, W - 1, cs do if px(x, y) > DARK then return false end end return true end
  local function coldark(x) for y = 0, H - 1, rs do if px(x, y) > DARK then return false end end return true end
  local limY, limX = math.floor(H * 0.3), math.floor(W * 0.3)
  local t = 0; while t < limY and rowdark(t) do t = t + 1 end
  if t >= limY and rowdark(math.floor(H / 2)) then return nil end   -- a black (or nearly) frame says nothing
  local b = 0; while b < limY and rowdark(H - 1 - b) do b = b + 1 end
  local l = 0; while l < limX and coldark(l) do l = l + 1 end
  local r = 0; while r < limX and coldark(W - 1 - r) do r = r + 1 end
  -- the look may be of the already-cropped picture: add back what is cut, and scale to the film's own pixels
  local cw, ch, cx, cy = p.w, p.h, 0, 0
  local cur = mp.get_property('video-crop') or ''
  local a, b2, c, e = cur:match('^(%d+)x(%d+)%+(%d+)%+(%d+)$')
  if a and tonumber(a) > 0 then cw, ch, cx, cy = tonumber(a), tonumber(b2), tonumber(c), tonumber(e) end
  -- whichever shape the look matches (whole frame, or the cropped part) is what it shows
  if math.abs(W / H - p.w / p.h) < math.abs(W / H - cw / ch) then cw, ch, cx, cy = p.w, p.h, 0, 0 end
  local sx, sy = cw / W, ch / H
  return { t = cy + t * sy, b = (p.h - cy - ch) + b * sy, l = cx + l * sx, r = (p.w - cx - cw) + r * sx }
end

local function apply_best()
  local p = params(); if not p or not best then return end
  local function tidy(v, full) if v < full * 0.012 then return 0 end return even_up(v + 1) end   -- ignore hairlines, and step 1px inside the edge
  local t, b = tidy(best.t, p.h), tidy(best.b, p.h)
  local l, r = tidy(best.l, p.w), tidy(best.r, p.w)
  if t + b + l + r == 0 then nocrop(); return end
  setcrop(string.format('%dx%d+%d+%d', p.w - l - r, p.h - t - b, l, t))
end

local function sample()
  if mode ~= 'auto' or mp.get_property_bool('pause') then return end
  local m = look(); if not m then return end
  seen = seen + 1
  if not best then best = m
  else for k, v in pairs(m) do if v < best[k] then best[k] = v end end end
  if seen >= 3 then apply_best() end
end

local function stop_timers()
  if ticker then ticker:kill(); ticker = nil end
  for _, t in ipairs(early) do t:kill() end
  early = {}
end
local function start_auto()
  stop_timers()
  for _, sec in ipairs({ 2, 3, 4.5, 6, 9, 13 }) do early[#early + 1] = mp.add_timeout(sec, sample) end
  ticker = mp.add_periodic_timer(20, sample)
end

local function apply(announce)
  if not supported then if mode ~= 'off' and announce then say('Crop needs a newer mpv (0.37 or later)') end return end
  stop_timers()
  if mode == 'off' then nocrop()
  elseif mode == 'auto' then
    if best and seen >= 3 then apply_best() else nocrop() end
    start_auto()
  else fixed(tonumber(mode)) end
  if announce then say('Crop: ' .. NAME[mode]) end
end

mp.register_event('file-loaded', function() best = nil; seen = 0; applied = nil; mp.add_timeout(0.5, function() apply(false) end) end)
mp.observe_property('video-params/aspect', 'native', function() if mode ~= 'off' and mode ~= 'auto' then apply(false) end end)
mp.add_key_binding('c', 'crop-cycle', function()
  local i = 1
  for n, v in ipairs(ORDER) do if v == mode then i = n end end
  mode = ORDER[i % #ORDER + 1]
  if mode == 'auto' then best = nil; seen = 0 end
  apply(true)
end)

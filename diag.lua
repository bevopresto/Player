-- Live diagnostics drawn over the film inside mpv.
--
-- Press  d  while a film plays to cycle: full -> compact -> off.   (mpv's own stats page is  i .)
-- Green = fine, amber = worth a look, red = a problem.
--
-- It also keeps two plain files next to the app, rewritten for every film:
--   video-diag.csv     one line per second (position, dropped frames, A/V sync, buffer...) to chart or send to Claude
--   video-events.txt   one line each time something goes wrong (a dropped frame, a stall, sound out of step...)

local mp = require 'mp'

local MODE_NAMES = { [0] = 'off', [1] = 'compact', [2] = 'full' }
local mode = ({ off = 0, compact = 1, full = 2 })[mp.get_opt('diag-mode') or 'full'] or 2
local SETTLE = 15 -- seconds: a few frames always go while the window opens and the buffer fills

-- ---------- colours (ASS wants blue-green-red order) ----------
local GOOD, WARN, BAD, DIM, WHITE = '6BD66B', '30B4F5', '5555F2', 'B0B0B0', 'FFFFFF'

local function g(name) return mp.get_property_native(name) end
local function num(v) return type(v) == 'number' and v or nil end
local function esc(s)
  s = tostring(s == nil and '' or s)
  s = s:gsub('\\', '\\\239\187\191'):gsub('{', '\\{'):gsub('}', '\\}')
  return s
end
local function clock(sec)
  sec = math.max(0, math.floor(sec or 0))
  return string.format('%d:%02d:%02d', math.floor(sec / 3600), math.floor(sec % 3600 / 60), sec % 60)
end

-- ---------- files ----------
-- Where to keep the log files: the app folder, which video.js passes in (or, failing that, next to this script).
local dir = mp.get_opt('diag-dir') or ''
if dir == '' then dir = (mp.get_script_file and mp.get_script_file() or ''):match('^(.*[/\\])') or '' end
if dir ~= '' and not dir:match('[/\\]$') then dir = dir .. '/' end
local CSV_NAME, EV_NAME = 'video-diag.csv', 'video-events.txt'
local logging = false
-- Every write opens the file, adds a line and closes it again. Keeping a file open for a whole film can fail on a
-- synced drive (OneDrive) or a network share, and then nothing more gets written.
local function put(name, text, mode)
  if dir == '' then return false end
  local f = io.open(dir .. name, mode or 'a')
  if not f then return false end
  f:write(text)
  f:close()
  return true
end
local function open_files()
  local ok1 = put(CSV_NAME, 'time_s,position_s,vo_dropped,decoder_dropped,late,mistimed,avsync_ms,cache_s,net_MBps,screen_hz,film_fps,buffering\n', 'w')
  local ok2 = put(EV_NAME, 'Things that went wrong during this film (times are film positions).\n', 'w')
  logging = ok1 and ok2
  if not logging then mp.msg.warn('diagnostics: could not write the log files in ' .. dir) end
end

-- ---------- what has gone wrong so far ----------
local events = {}          -- the latest few, shown on screen
local last = { vo = 0, dec = 0, late = 0, mis = 0 }
local base = nil           -- drop total once the first SETTLE seconds have passed
local started = mp.get_time()
local stalls, worst_sync = 0, 0
local was_buffering = false

local function note(severity, text)
  local pos = num(g('time-pos')) or 0
  local line = string.format('%s  %s', clock(pos), text)
  if logging then put(EV_NAME, line .. '\n') end
  table.insert(events, { text = line, sev = severity })
  while #events > 4 do table.remove(events, 1) end
end

-- Skipping around (seeking) always costs a few frames while mpv refills its pipeline. That is normal, so drops during
-- and just after a skip are labelled as such and left out of the count.
local skipping_until = 0
local function skipping() return mp.get_time() < skipping_until end
mp.register_event('seek', function() skipping_until = mp.get_time() + 4 end)
-- HD sound (TrueHD / DTS-HD passthrough) can go silent after a skip: the sound packer inside mpv loses its place in the
-- stream, so the amp has nothing it can lock on to. Switching the sound track off and straight back on makes mpv build a
-- fresh packer, which starts cleanly from the new position.
local last_reload = -10
local toggling = false   -- true while we ourselves switch the sound track off and on
local function reselect_sound(delay, message)
  local aop = g('audio-out-params')
  if not (type(aop) == 'table' and type(aop.format) == 'string' and aop.format:sub(1, 5) == 'spdif') then return end
  if mp.get_time() - last_reload <= 6 then return end
  local aid = mp.get_property('aid')
  if not aid or aid == 'no' then return end
  last_reload = mp.get_time()
  toggling = true
  mp.add_timeout(delay, function()
    mp.set_property('aid', 'no')
    mp.add_timeout(0.3, function()
      mp.set_property('aid', aid)
      toggling = false
      note('info', message)
    end)
  end)
end
-- sound-reset mode (set with diag-sound-reset in the script options): 'warning' (default) only restarts the sound track when
-- ffmpeg reports that the HD sound packer lost its place; 'always' restarts it after every skip.
-- Newer mpv/ffmpeg builds rarely lose their place, and every restart makes the amp lock on to the sound again (a second or two).
local reset_mode = mp.get_opt('diag-sound-reset') or 'warning'
mp.register_event('playback-restart', function()
  if skipping_until > 0 then skipping_until = math.max(skipping_until, mp.get_time() + 3) end
  if skipping() and reset_mode == 'always' then
    reselect_sound(0.3, 'switched the sound track off and on after skipping (HD sound needs this)')
  end
end)
-- ffmpeg says "Unusual frame timing" when the packer loses its place (a skip, or a gap in the stream).
mp.enable_messages('warn')
mp.register_event('log-message', function(e)
  if e and e.prefix == 'ffmpeg' and type(e.text) == 'string' and e.text:find('Unusual frame timing', 1, true) then
    local after_skip = skipping()
    note('warn', after_skip and 'HD sound lost its place after the skip - restarting the sound track'
                           or 'HD sound lost its place - restarting the sound track')
    reselect_sound(after_skip and 0.4 or 0.5, 'sound track restarted (HD sound had lost its place)')
  end
end)
-- If the sound is ever silent when it should not be, Ctrl+R restarts the sound track by hand.
mp.add_forced_key_binding('ctrl+r', 'reset-sound', function()
  last_reload = -10
  reselect_sound(0.1, 'sound track restarted by hand (Ctrl+R)')
end)

-- The player's sound-track button cycles through the tracks and then "off", which leaves the film silent. Landing on "off"
-- by accident has caught us out, so when that happens (and it wasn't us) go straight on to the first sound track.
mp.observe_property('aid', 'string', function(_, v)
  if v ~= 'no' or toggling then return end
  local tracks = mp.get_property_native('track-list') or {}
  local first
  for _, t in ipairs(tracks) do if t.type == 'audio' then first = first or t.id end end
  if first then
    mp.add_timeout(0.05, function()
      if mp.get_property('aid') == 'no' and not toggling then
        mp.set_property('aid', tostring(first))
        note('info', 'sound track back on (the player skipped the "off" setting)')
      end
    end)
  end
end)

-- ---------- drawing ----------
local ov = mp.create_osd_overlay('ass-events')
ov.res_x, ov.res_y = 1920, 1080

local function pad(label)
  return (label .. string.rep(' ', math.max(0, 9 - #label))):gsub(' ', '\\h')
end
local function row(label, value, colour)
  return string.format('{\\1c&H%s&}%s{\\1c&H%s&}%s\\N', DIM, pad(label), colour or WHITE, value)
end

local function audio_device_name()
  local dev = g('audio-device')
  local list = g('audio-device-list')
  if type(list) == 'table' then
    for _, d in ipairs(list) do if d.name == dev and d.description then return d.description end end
  end
  return dev or ''
end

local function build()
  local pos, dur = num(g('time-pos')) or 0, num(g('duration')) or 0
  local vp, vo = g('video-params') or {}, g('video-out-params') or {}
  local ap, aop = g('audio-params') or {}, g('audio-out-params') or {}

  local film = num(g('container-fps')) or 0
  local screen = num(g('estimated-display-fps')) or num(g('display-fps')) or 0
  local dvo, ddec = num(g('frame-drop-count')) or 0, num(g('decoder-frame-drop-count')) or 0
  local late, mis = num(g('vo-delayed-frame-count')) or 0, num(g('mistimed-frame-count'))
  local avsync = num(g('avsync'))
  local cache = num(g('demuxer-cache-duration'))
  local speed = num(g('cache-speed'))
  local vbr, abr = num(g('video-bitrate')), num(g('audio-bitrate'))
  local buffering = g('paused-for-cache') == true

  local total = dvo + ddec
  if base == nil and pos >= SETTLE then base = total end
  local since = base and math.max(0, total - base) or nil

  local out = {}
  local n = 0
  local function add(label, value, colour) n = n + 1; out[#out + 1] = row(label, value, colour) end

  -- timing and drops
  local ratio = (film > 0 and screen > 0) and screen / film or nil
  local even = ratio and math.abs(ratio - math.floor(ratio + 0.5)) < 0.01
  local rate_txt = string.format('film %.3f  screen %.3f Hz  %s', film, screen, even and 'even match' or 'NOT even')
  local drop_col = (since == nil) and DIM or (since == 0 and GOOD or (since <= 2 and WARN or BAD))
  local drop_txt = string.format('%d total  (%s)   late %d%s', total,
    since == nil and ('settling, counted after ' .. SETTLE .. ' s') or (since .. ' since the first ' .. SETTLE .. ' s'),
    late, mis and ('   mistimed ' .. mis) or '')
  local sync_col = avsync and (math.abs(avsync) < 0.04 and GOOD or (math.abs(avsync) < 0.1 and WARN or BAD)) or DIM
  local sync_txt = avsync and string.format('%+.1f ms  (steady is good)', avsync * 1000) or 'not reported'
  local buf_txt = string.format('%s buffered   net %s%s', cache and string.format('%.0f s', cache) or '?',
    speed and string.format('%.1f MB/s', speed / 1e6) or '?', buffering and '   BUFFERING' or '')
  local buf_col = buffering and BAD or ((cache and cache < 5) and WARN or GOOD)

  add('TIME', string.format('%s / %s', clock(pos), clock(dur)), WHITE)
  if mode == 2 then
    add('PICTURE', string.format('%sx%s  %s  hw %s', vp.w or '?', vp.h or '?', esc(vp.pixelformat or ''), esc(g('hwdec-current') or 'none')),
      (g('hwdec-current') and g('hwdec-current') ~= 'no') and GOOD or WARN)
    local gm = vp.gamma or ''
    local hdr = (gm == 'pq') and 'HDR10 (PQ)' or ((gm == 'hlg') and 'HLG' or 'SDR')
    local peak = num(vp['max-luma']) and string.format('  peak %d nits', vp['max-luma']) or ''
    add('SIGNAL', string.format('%s  %s%s', hdr, esc(vp.primaries or ''), peak), WHITE)
    add('TO TV', string.format('%s / %s  (%s)', esc(vo.gamma or '?'), esc(vo.primaries or '?'), esc(vo.pixelformat or '')),
      (gm == 'pq' and vo.gamma == 'pq') and GOOD or WHITE)
  end
  add('RATE', rate_txt, even and GOOD or WARN)
  add('DROPS', drop_txt, drop_col)
  add('A/V SYNC', sync_txt, sync_col)
  add('BUFFER', buf_txt, buf_col)
  if mode == 2 then
    add('BITRATE', string.format('video %s   audio %s   sync mode %s', vbr and string.format('%.0f Mbps', vbr / 1e6) or '?',
      abr and string.format('%.0f kbps', abr / 1e3) or '?', esc(g('video-sync') or '?')), WHITE)
  end
  local pass = type(aop.format) == 'string' and aop.format:sub(1, 5) == 'spdif'
  local a_txt = string.format('%s %s  ->  %s %s Hz   %s', esc(g('audio-codec-name') or '?'), esc(ap.channels or ''),
    esc(aop.format or '?'), esc(aop.samplerate or '?'), pass and 'PASSTHROUGH (untouched)' or 'decoded by the player')
  add('AUDIO', a_txt, pass and GOOD or WHITE)
  if mode == 2 then
    add('OUTPUT', string.format('%s  %s', esc(g('current-ao') or '?'), esc(audio_device_name())), WHITE)
  end
  if not logging then add('LOG', 'not saving log files (see video-mpv-log.txt)', DIM) end
  for _, e in ipairs(events) do add('EVENT', esc(e.text), e.sev == 'bad' and BAD or (e.sev == 'info' and DIM or WARN)) end

  local width = (mode == 2) and 1180 or 1000
  local lh, size = 31, 26
  local h = n * lh + 62
  local title = string.format('{\\1c&H%s&\\b1}LIVE DIAGNOSTICS{\\b0\\1c&H%s&}   d = %s   i = mpv stats\\N', WHITE, DIM,
    mode == 2 and 'smaller' or 'hide')
  local box = string.format('{\\an7\\pos(24,128)\\bord0\\shad0\\1c&H000000&\\1a&H66&\\p1}m 0 0 l %d 0 %d %d 0 %d{\\p0}', width, width, h, h)
  local text = string.format('{\\an7\\pos(44,138)\\fnConsolas\\fs%d\\bord1\\3c&H000000&\\shad0}', size) .. title .. table.concat(out)
  return box .. '\n' .. text, {
    pos = pos, dvo = dvo, ddec = ddec, late = late, mis = mis, avsync = avsync, cache = cache, speed = speed,
    screen = screen, film = film, buffering = buffering,
  }
end

-- ---------- once per half second ----------
local tick = 0
local function update()
  if g('time-pos') == nil then return end
  local data, s = build()
  if mode > 0 then ov.data = data; ov:update() else ov:remove() end

  -- events: something got worse since the last look
  local skip = skipping()
  local function dropped(now, was, what)
    if now <= was then return was end
    local d = now - was
    if skip then
      note('info', string.format('%d frame%s lost while skipping (normal)', d, d == 1 and '' or 's'))
      if base ~= nil then base = base + d end   -- keep these out of the "since the first 15 s" count
    else
      note(s.pos < SETTLE and 'warn' or 'bad', string.format('dropped %d frame%s (%s)', d, d == 1 and '' or 's', what))
    end
    return now
  end
  last.vo = dropped(s.dvo, last.vo, 'video output')
  last.dec = dropped(s.ddec, last.dec, 'decoder: too slow')
  if skip then last.late = s.late; if s.mis then last.mis = s.mis end end
  if s.late > last.late then note('warn', string.format('%d late frame%s', s.late - last.late, s.late - last.late == 1 and '' or 's')); last.late = s.late end
  if s.mis and s.mis > last.mis then note('warn', string.format('%d mistimed frame%s', s.mis - last.mis, s.mis - last.mis == 1 and '' or 's')); last.mis = s.mis end
  if s.buffering and not was_buffering then
    if skipping() then note('info', 'paused to fill the buffer after skipping (normal)')
    else stalls = stalls + 1; note('bad', 'playback paused to buffer (network or disk too slow)') end
  end
  was_buffering = s.buffering
  if s.avsync and math.abs(s.avsync) > worst_sync then worst_sync = math.abs(s.avsync) end

  -- the per-second log
  tick = tick + 1
  if tick % 2 == 0 and logging then
    put(CSV_NAME, string.format('%.0f,%.1f,%d,%d,%d,%s,%s,%s,%s,%.3f,%.3f,%d\n', mp.get_time() - started, s.pos, s.dvo, s.ddec, s.late,
      s.mis and tostring(s.mis) or '', s.avsync and string.format('%.1f', s.avsync * 1000) or '', s.cache and string.format('%.0f', s.cache) or '',
      s.speed and string.format('%.2f', s.speed / 1e6) or '', s.screen or 0, s.film or 0, s.buffering and 1 or 0))
  end
end

mp.add_key_binding('d', 'diag-cycle', function()
  mode = (mode + 2) % 3 -- 2 -> 1 -> 0 -> 2
  mp.osd_message('Diagnostics: ' .. MODE_NAMES[mode], 1)
  update()
end)

mp.register_event('shutdown', function()
  if logging then
    put(EV_NAME, string.format('Finished. Stalls to buffer: %d. Largest A/V sync offset: %.1f ms.\n', stalls, worst_sync * 1000))
  end
end)

open_files()
mp.add_periodic_timer(0.5, update)

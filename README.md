# Player (Plex edition)

A light, album-first front end for the music in your Plex server. It is dark by default.

Player is a small website that runs on your own computer. A tiny helper program (`server.js`) serves the
website and passes its requests on to Plex at `http://192.168.1.220:32400`. Nothing leaves your home network
except the one-time sign-in with plex.tv.

This is the **first draft** of the Plex version, made by copying the Navidrome player and swapping the part that
talks to the server. Music only for now. Movies, TV and photos come later.

## Start it

1. Double-click `start.bat`. A black window opens and your browser opens Player.
   (Node.js must be installed. If it isn't, open PowerShell and type `winget install OpenJS.NodeJS.LTS`,
   then close and reopen PowerShell.)
2. The first time, click **Sign in with Plex**. A short code appears. Go to **plex.tv/link**, sign in to Plex if
   asked, and type the code. Player notices by itself and loads your albums. You never type a Plex password
   into Player.
3. Leave the black window open while you listen. Close it to stop Player.

Player keeps its Plex sign-in in `%LOCALAPPDATA%\PlexPlayer\plex-auth.json` (on purpose *not* in this folder, because this
folder lives in OneDrive and would copy your sign-in to the cloud). Each computer signs in separately.
**Sign out** (top right) forgets it.

## What should work

- Browsing all your albums in pages, filters, search, artists, the full tracks list.
- Playing an album, with the quality shown for each track.
- Exclusive / bit-perfect output through mpv (see below).
- Casting to BluOS players.

## What is not done yet

- TV shows and photos. Movies are an early test version (no resume, subtitles menu or sound-track picker yet).
- AirPlay casting of hi-res files: they are sent as they are, not converted down to CD quality, so the speaker
  may refuse them. (BluOS plays them directly.)
- Plex may group albums differently from Navidrome. That is expected. We will look at it together.

## If something goes wrong

Player keeps a diary of Plex problems in **`plex-trace.txt`** in this folder. Send it to Claude.

- **"Can't reach Plex"**: check the server PC is on and Plex is running. Try opening
  http://192.168.1.220:32400/web in your browser. If it doesn't load, Windows Firewall may be blocking port 32400.
- **Plex answers but Player says there's an error**: in Plex, go to Settings > Network and look at
  **Secure connections**. If it says **Required**, change it to **Preferred**, because Player talks to Plex over
  your home network without encryption.
- **No albums found**: Plex needs a library of type **Music**. Player reads every music library on the server.
- **Sign-in code says it ran out of time**: click **Sign in with Plex** again.
- **The Plex address changed**: open `config.json` in Notepad, edit the `plexUrl` line, then restart Player.
- **"Port 5173 is already in use"**: Player is probably already running in another window. Open
  http://localhost:5173 in your browser.
- **No sound or a track won't play**: tell Claude the track's format (shown on the album page) and what the page said.

## Dark and light

Dark is the default. To go back to the light look, open `public/index.html` in Notepad and delete
` data-theme="dark"` from the second line, then refresh the page.

## Exclusive mode (optional)

Browsers can't take over a sound device, so for exclusive or bit-perfect output Player uses a free program
called **mpv** in the background. Nothing else changes: you still use Player the same way.

This folder doesn't contain mpv. `config.json` points at the copy in the old Music Player folder
(`mpvPath`). If you run Player on a computer where that path doesn't exist, put the full path to your own
`mpv.exe` in `config.json`, or place `mpv.exe` in a folder called `mpv` next to `start.bat`.

Start any track, click the little speaker at the end of the progress bar, and under **Playback** choose:
- **Browser**: the normal way (Windows mixes the sound).
- **Exclusive**: mpv takes over the output device. Windows can't change the sound, so a 24/96 file leaves at 24/96.
- **Shared**: mpv, but through the Windows mixer.

Pick the output (for example your optical DAC) in the list under **Output**.

**BIT-PERFECT** shows only when mpv confirms the sound leaves exactly as the file stores it: exclusive, same
sample rate, whole-number samples, and **volume at 100**.

## "Show in folder"

On an album's page, the folder button opens that album's folder in Windows Explorer. Plex tells Player the real
file locations, so this should work whenever this computer can see the same drive letters as the server.
The `musicFolders` list in `config.json` is the backup plan for when it can't.

## Movies (first test)

Click **Movies** at the top. Your films appear as posters (**Black Hawk Down** is pinned first, as the test film).
Open one, pick the file if there are several (4K, 1080p), then press a Play button:

- **Play · HD sound untouched** sends TrueHD / DTS-HD / Dolby Digital Plus to your amp exactly as stored.
- **Play · sound decoded** lets the player turn the sound into plain surround. Use it to compare.

The film opens in mpv's own full-screen window (much smoother than a browser). Press **q** there to close it, or use **Stop**.
While it plays, the page shows live numbers: dropped frames, film speed against screen speed, and whether the sound is
passing through. After you close the film it keeps a summary. A plain-English diary is saved as `video-trace.txt`
(and `video-mpv-log.txt`, `video-mpv-errors.txt`) in this folder: send those to Claude after a test.

### Live diagnostics

While a film plays, a panel is drawn over the picture: picture size and HDR, film speed against screen speed, dropped
and late frames, whether picture and sound are in step, how much is buffered, and whether the sound is passing
through untouched. Green is fine, amber is worth a look, red is a problem. In the film window press **d** to
make it smaller, hide it, or bring it back (**i** shows mpv's own stats). Choose the starting size on the film's page.

Two files are rewritten for every film, so we can look back at anything that went wrong:
`video-diag.csv` (a line per second) and `video-events.txt` (a line each time something went wrong).

Smoothest results come when the screen runs at exactly the film's speed, so Player does that for you: just before
a film starts it switches your screen to the matching refresh rate (23.976 Hz for most films), and when the film
ends it puts the screen back as it was. The page tells you what it did. The TV needs a few seconds to settle, so the
film starts a moment after you press Play. If anything goes wrong the screen is left alone.

- To turn this off, add `"videoRefreshMatch": false,` to `config.json`.
- If the TV is not your main screen, add `"videoDisplayDevice": "\\\\.\\DISPLAY2",` (the name Windows gives it).
- If the screen ever gets stuck on the wrong rate, set it back in Settings > System > Display > Advanced display.
- The film's player runs at **high priority** so other programs can't slow it down. To turn that off, add `"videoPriority": "normal",` to `config.json`.
- Windows shows 23.976 Hz as "23 Hz" in its lists. That is normal.

For HD sound, the amp and the Windows sound device (the HDMI one) must both be set to accept it.

## Casting to BluOS players (Bluesound, NAD, PSB…)

A BluOS player plays the track by itself, straight from Plex, so your computer is not in the audio path.

1. Play something, then click the speaker button in the player bar.
2. Under **Play on**, pick your player. Players are found automatically. If yours isn't listed, choose
   **Add a player by its address…** and type its IP address (for example `192.168.1.50`).
3. Pick **This computer** to bring the sound back.

Things to know:
- The player must be able to reach Plex at the address in `config.json` (`plexUrl`). `localhost` won't work for
  casting; use the server's network address.
- The BluOS player is given the Plex sign-in token inside the address it plays. That stays on your home network.
- If something doesn't behave, `cast-trace.txt` in this folder records what the player said.

## Casting to AirPlay speakers

Needs a one-off setup (Python and a helper library). Install Python from https://www.python.org/downloads/
(tick "Add python.exe to PATH"), then double-click `setup-airplay.bat` once and restart Player.
See the not-done-yet list above for what is limited with Plex.

## What's in this folder

| File | What it is |
| --- | --- |
| `start.bat` | Double-click to run Player |
| `server.js` | The helper: serves the website, signs in to Plex, passes requests to Plex |
| `engine.js` | Runs mpv for exclusive mode |
| `video.js` | Plays films in mpv and writes `video-trace.txt` |
| `diag.lua` | The live diagnostics panel drawn over a film |
| `displaymode.ps1` | Switches the screen's refresh rate for a film and back again |
| `cast.js`, `airplay.js`, `airplay_bridge.py` | Casting |
| `config.json` | Your Plex address, mpv location and music folders |
| `plex-trace.txt` | Made when something goes wrong: a diary for Claude |
| `public/` | The website itself (`plex.js` talks to Plex, `styles.css` holds the design) |

## Choosing sound and subtitles, and resuming a film

On a film's page you can now pick the **Sound track**, the **Subtitles** (Off by default) and where to **Start**
(resume where you left off, or from the beginning). Only subtitles stored inside the film file are listed.

- While a film plays, the helper tells Plex where you are up to every 10 seconds, so "Resume" works here and in other Plex apps.
  A film finished past 90% gets Plex's watched tick. To turn this off, set `"videoReportProgress": false` in `config.json`.
- In the film window, the player's sound-track button can no longer land on "no sound": it skips straight to the first track.
- `Ctrl+R` in the film window restarts the sound track by hand if the HD sound is ever silent.

## Window and full screen

- `start.bat` opens Player in its own Edge (or Chrome) window with no tabs or address bar. To use a normal browser tab instead, set
  `"appWindow": false` in `config.json`; to pick the browser, set `"browser": "chrome"` or `"edge"`.
- The first click or key press goes full screen (browsers don't allow it before that). The button at the top right brings the window frame back,
  and remembers your choice. Esc and F11 work too.
- Pressing Play on a film covers the page with a black launch screen (poster, title, status line) until the film's own window is up.

## Film controls

While a film plays, moving the mouse shows Player's own controls (`osc.lua`): a back arrow (closes the film and returns to Player),
a progress bar you can click or drag, skip-back / play-pause / skip-forward buttons, and icons for the sound track and subtitle menus.
They fade after a few seconds. Esc closes a menu, or the film if no menu is open; A and S open the two menus; clicking the picture pauses.
To go back to mpv's stock controls, set `"videoControls": false` in `config.json`.

## Home page

The first button in the top bar, and the page Player opens on. A full-width banner shows the art of whichever tile you point at (a film's or show's backdrop, or a blurred album cover with the cover beside it). Rows beneath:
Continue watching (films and TV episodes you've played, anything part-way through first, with a progress bar), New movies (by date added),
New TV shows (shows with the newest episodes), and New music (by date added).
Clicking a film opens its page (Back returns to Home); clicking an album opens it.

## Editing a film

On a film's page the **Edit** button (top right) changes the film in Plex itself: title, year and summary, and you can pick a different poster or banner from the ones Plex offers, or upload your own picture.
Edited fields are locked in Plex so a library scan doesn't undo them. The banner across the top of the film page is the film's Plex "Background" picture.
(This needs the Plex account Player is signed in with to be the server owner. Changes are sent through the helper, which only allows these few kinds of change.)

## TV Shows

The **TV Shows** button lists your shows (find, sort, tile size; a pink number on a tile means that many episodes are left to watch).
Click a show for its own page: banner, poster, summary and a **play next** button (it resumes an episode you were part-way through, otherwise plays the one after the last you finished).
Underneath is every episode in one sideways row, grouped by season. The season buttons on the right jump along it. Click an episode to see its details
(picture and sound icons, sound track and subtitle choices, resume point) and play it. The Edit button works the same as on films.
Episodes play in mpv exactly like films, and Plex is told how far you got, so resume points and watched ticks stay right everywhere.
On Home, the New TV shows row and the TV items in Continue watching open the show page.

## Sending a film's sound to another speaker ("Sound to")

On a film or episode page, **Sound to** lists where the sound can go:

- **Network speakers** — your BluOS players (such as the Powernode). Player sends the film's sound to the speaker itself. This needs **ffmpeg**: double-click `setup-ffmpeg.bat` once (it downloads it into an `ffmpeg` folder next to Player).
- **Other outputs on this PC** — any other Windows speaker or sound device.

Network speakers play ordinary stereo, not "untouched" HD sound. They also start a few seconds after you press play, while they fill up, so the picture waits (paused) until the speaker is really playing. Pause, resume and skipping are copied to the speaker; after a skip, the picture waits briefly again while the speaker restarts.

**Sound lag** holds the picture back by that many seconds so lips match. It is remembered for each speaker, and you can change it while the film plays.

The first time, Windows may ask whether to let Player (node.exe) use your private network. Choose **Allow** — the speaker has to be able to fetch the sound from this PC. Only that one speaker is let in, and only while a film is playing.

## A Desktop icon

Double-click `make-shortcut.bat` once. It puts a **Player** shortcut with the Player icon on your Desktop; use that instead of `start.bat`. You can pin it to the taskbar or Start (right-click it; on Windows 11 choose **Show more options** first). The shortcut starts `start.bat` through `cmd.exe`, which is what lets Windows pin it. The icon file is `player.ico` (replace it with your own to change it).

## The installed Windows app

Player can also be installed as an ordinary Windows app, so there is no start.bat or helper window to run. The app runs
the same helper inside itself and keeps itself up to date from GitHub.

- **Installing:** download `Player-Setup-<version>.exe` from the repository's Releases page and run it. It installs for
  your Windows account only (no admin password) and adds Player to the Start menu and desktop.
- **Settings and sign-in** live in `%LOCALAPPDATA%\PlexPlayer`, so updates never touch them. The first time it opens,
  the app copies `config.json`, remembered sound lags and AirPlay pairings from the old Plex Client folder if it finds one.
- **mpv and ffmpeg come with it.** Nothing else needs installing (AirPlay speakers still need Python, as before).
- **Updates:** the app checks GitHub when it opens and every hour. When a new version has downloaded, a pink
  "Restart to update" pill appears in the bottom-right corner.
- **New version:** change `version` in `desktop/package.json` and push. GitHub builds the installer and publishes it.
- The app uses port 5180, so the start.bat version (port 5173) can still run alongside it while you switch over.

## The Mac app

The same Player, for Macs at home (macOS 15 Sequoia or later). Each release has two Mac files:
`Player-<version>-mac-arm64.dmg` for Apple-chip Macs (M1 and later) and `Player-<version>-mac-x64.dmg` for Intel Macs
(Apple menu → About This Mac shows which: "Chip: Apple M…" or "Processor: Intel").

- **Installing:** open the .dmg and drag Player into Applications.
- **The first time it opens:** the app isn't signed with a paid Apple certificate, so macOS stops it. Open Player once
  (it will refuse), then go to System Settings → Privacy & Security, scroll down and click **Open Anyway**. After that
  it opens normally.
- **Settings and sign-in** live in `~/Library/Application Support/PlexPlayer`. Each Mac signs in to Plex once.
- **Updates:** a Mac app that isn't signed can't replace itself, so Player says when a new version is out
  ("Player X is available · Download"). Click it, open the download and drag Player into Applications again.

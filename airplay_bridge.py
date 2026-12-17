"""Talks to AirPlay speakers for Player, using the pyatv library.

Player's helper (server.js) starts this and sends it one JSON command per line on standard input.
Every answer, and every event ("the track ended"), comes back as one JSON line on standard output.
Anything printed to standard error is copied into cast-trace.txt.
"""
import asyncio
import json
import os
import sys
import threading
import time
import warnings

warnings.filterwarnings("ignore", category=DeprecationWarning)

OUT_LOCK = threading.Lock()


def emit(obj):
    with OUT_LOCK:
        sys.stdout.write(json.dumps(obj) + "\n")
        sys.stdout.flush()


def log(*a):
    sys.stderr.write(" ".join(str(x) for x in a) + "\n")
    sys.stderr.flush()


try:
    import pyatv
    from pyatv.const import Protocol, PairingRequirement
    from pyatv.interface import MediaMetadata
    import pyatv.protocols.raop.audio_source as _src
    from pyatv.exceptions import AuthenticationError
except Exception as exc:  # pyatv isn't installed yet
    emit({"event": "hello", "ok": False, "code": "NO_PYATV", "error": str(exc)})
    sys.exit(0)

CREDS_FILE = sys.argv[1] if len(sys.argv) > 1 else "airplay-credentials.json"


# pyatv tries to read the track's tags before playing, which stalls for ten seconds on a live stream.
# Player sends the title and artist itself, so skip that step.
async def _no_tags(_buffer):
    return MediaMetadata(None, None, None, None)


_src.get_buffered_io_metadata = _no_tags

# Tell Player the moment audio really starts flowing (the first time the sender asks for sound).
_flow = {"token": None, "sent": None}
def _wrap(cls):
    orig = cls.readframes

    async def _read(self, nframes):
        if _flow["token"] is not None and _flow["sent"] != _flow["token"]:
            _flow["sent"] = _flow["token"]
            emit({"event": "flowing", "token": _flow["token"]})
        return await orig(self, nframes)

    cls.readframes = _read


for _c in (_src.BufferedIOBaseSource, _src.InternetSource, _src.FileSource):
    _wrap(_c)


def load_creds():
    try:
        with open(CREDS_FILE, "r", encoding="utf-8") as f:
            return json.load(f)
    except Exception:
        return {}


def save_creds(data):
    tmp = CREDS_FILE + ".tmp"
    with open(tmp, "w", encoding="utf-8") as f:
        json.dump(data, f, indent=2)
    os.replace(tmp, CREDS_FILE)


class Bridge:
    def __init__(self, loop):
        self.loop = loop
        self.configs = {}      # identifier -> pyatv config
        self.atv = None
        self.atv_id = None
        self.task = None
        self.token = 0
        self.pairing = None
        self.creds = load_creds()

    def apply_creds(self, conf):
        c = self.creds.get(conf.identifier) or {}
        if c.get("RAOP"):
            conf.set_credentials(Protocol.RAOP, c["RAOP"])
        if c.get("AirPlay"):
            conf.set_credentials(Protocol.AirPlay, c["AirPlay"])

    async def scan(self, msg):
        hosts = msg.get("hosts") or None
        found = await pyatv.scan(self.loop, timeout=int(msg.get("timeout", 4)), protocol={Protocol.RAOP}, hosts=hosts)
        out = []
        for conf in found:
            svc = conf.get_service(Protocol.RAOP)
            if svc is None:
                continue
            self.apply_creds(conf)
            self.configs[conf.identifier] = conf
            req = getattr(svc, "pairing", None)
            paired = bool(self.creds.get(conf.identifier, {}).get("RAOP"))
            out.append({
                "id": conf.identifier,
                "name": conf.name,
                "address": str(conf.address),
                "model": str(getattr(conf.device_info, "model", "") or ""),
                "pairing": req.name if isinstance(req, PairingRequirement) else "",
                "paired": paired,
            })
        return {"devices": out}

    async def add_manual(self, msg):
        """Adds a speaker whose address and port are known (used for testing)."""
        from pyatv.conf import AppleTV, ManualService
        conf = AppleTV(msg["address"], msg.get("name", "Speaker"))
        conf.add_service(ManualService(msg["dev"], Protocol.RAOP, int(msg["port"]), msg.get("properties") or {}))
        self.apply_creds(conf)
        self.configs[msg["dev"]] = conf
        return {}

    async def pair_begin(self, msg):
        conf = self.configs.get(msg["dev"])
        if conf is None:
            raise RuntimeError("That speaker isn't in the list any more. Look for players again.")
        if self.pairing:
            try:
                await self.pairing.close()
            except Exception:
                pass
        self.pairing = await pyatv.pair(conf, Protocol.RAOP, self.loop)
        await self.pairing.begin()
        res = {"device_provides_pin": bool(self.pairing.device_provides_pin)}
        if not self.pairing.device_provides_pin:
            self.pairing.pin(1234)
            res["pin"] = "1234"
        return res

    async def pair_finish(self, msg):
        if not self.pairing:
            raise RuntimeError("Pairing wasn't started.")
        p = self.pairing
        if p.device_provides_pin:
            p.pin(str(msg.get("pin", "")).strip())
        await p.finish()
        ok = bool(p.has_paired)
        if ok:
            cred = p.service.credentials
            self.creds.setdefault(msg["dev"], {})["RAOP"] = cred
            save_creds(self.creds)
            conf = self.configs.get(msg["dev"])
            if conf:
                conf.set_credentials(Protocol.RAOP, cred)
        await p.close()
        self.pairing = None
        if not ok:
            raise RuntimeError("That PIN wasn't accepted.")
        return {"paired": True}

    async def select(self, msg):
        await self.stop_stream()
        await self.close_atv()
        conf = self.configs.get(msg["dev"])
        if conf is None:
            await self.scan({"timeout": 3})
            conf = self.configs.get(msg["dev"])
        if conf is None:
            raise RuntimeError("Couldn't find that speaker on the network.")
        svc = conf.get_service(Protocol.RAOP)
        req = getattr(svc, "pairing", None)
        if req == PairingRequirement.Mandatory and not self.creds.get(msg["dev"], {}).get("RAOP"):
            return {"ok": False, "code": "needs_pairing", "error": "This speaker needs to be paired first."}
        try:
            self.atv = await pyatv.connect(conf, self.loop, protocol=Protocol.RAOP)
        except AuthenticationError:
            return {"ok": False, "code": "needs_pairing", "error": "This speaker needs to be paired first."}
        self.atv_id = msg["dev"]
        vol = None
        try:
            vol = float(self.atv.audio.volume)
        except Exception:
            pass
        return {"name": conf.name, "volume": vol if vol is not None else -1}

    async def play(self, msg):
        if self.atv is None:
            raise RuntimeError("No speaker is selected.")
        await self.stop_stream()
        self.token += 1
        token = self.token
        md = MediaMetadata(title=msg.get("title"), artist=msg.get("artist"), album=msg.get("album"),
                           duration=msg.get("duration") or None)
        url = msg["url"]
        _flow["token"] = token
        _flow["sent"] = None

        async def run():
            try:
                await self.atv.stream.stream_file(url, metadata=md)
                emit({"event": "ended", "token": token})
            except asyncio.CancelledError:
                raise
            except Exception as exc:
                log("stream error:", type(exc).__name__, exc)
                emit({"event": "error", "token": token, "message": f"{type(exc).__name__}: {exc}"})

        self.task = asyncio.ensure_future(run())
        return {"token": token}

    async def stop_stream(self, *_):
        t, self.task = self.task, None
        _flow["token"] = None
        if t and not t.done():
            t.cancel()
            try:
                await t
            except BaseException:
                pass
        return {}

    async def volume(self, msg):
        if self.atv is None:
            return {}
        await self.atv.audio.set_volume(float(msg["level"]))
        return {}

    async def close_atv(self):
        a, self.atv = self.atv, None
        if a is not None:
            try:
                await asyncio.wait_for(asyncio.ensure_future(self._close(a)), 4)
            except Exception:
                pass

    async def _close(self, a):
        res = a.close()
        for t in (res if isinstance(res, (set, list, tuple)) else []):
            try:
                await t
            except Exception:
                pass

    async def release(self, *_):
        await self.stop_stream()
        await self.close_atv()
        return {}

    async def handle(self, msg):
        cmd = msg.get("cmd")
        fn = {
            "scan": self.scan, "pair_begin": self.pair_begin, "pair_finish": self.pair_finish, "select": self.select,
            "play": self.play, "stop": self.stop_stream, "volume": self.volume, "release": self.release,
            "ping": self._ping, "add_manual": self.add_manual,
        }.get(cmd)
        if fn is None:
            raise RuntimeError(f"Unknown command {cmd}")
        return await fn(msg)

    async def _ping(self, _msg):
        return {}


async def main():
    loop = asyncio.get_running_loop()
    bridge = Bridge(loop)
    queue = asyncio.Queue()

    def reader():
        for line in sys.stdin:
            line = line.strip()
            if line:
                loop.call_soon_threadsafe(queue.put_nowait, line)
        loop.call_soon_threadsafe(queue.put_nowait, None)

    threading.Thread(target=reader, daemon=True).start()
    emit({"event": "hello", "ok": True, "pyatv": getattr(pyatv, "__version__", "")})

    async def run_one(msg):
        try:
            res = await bridge.handle(msg)
            res = dict(res or {})
            res.setdefault("ok", True)
            emit({"id": msg.get("id"), **res})
        except Exception as exc:
            log("command failed:", msg.get("cmd"), type(exc).__name__, exc)
            emit({"id": msg.get("id"), "ok": False, "error": str(exc) or type(exc).__name__})

    while True:
        line = await queue.get()
        if line is None:
            break
        try:
            msg = json.loads(line)
        except Exception:
            continue
        asyncio.ensure_future(run_one(msg))
    await bridge.release()


if __name__ == "__main__":
    if sys.platform == "win32":
        asyncio.set_event_loop_policy(asyncio.WindowsSelectorEventLoopPolicy())
    try:
        asyncio.run(main())
    except KeyboardInterrupt:
        pass

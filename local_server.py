"""Local Windows development & preview server for w4xx Cloud Portal.

Serves the full w4xx web UI and REST API using Python 3 stdlib so the portal
can be tested locally even when Node.js is not installed. Full Discord Voice
streaming (@discordjs/voice + DAVE E2EE) runs via Node.js (`server.js`) in Docker/Render.
"""

from http.server import ThreadingHTTPServer, BaseHTTPRequestHandler
import email.parser
import json
import mimetypes
import os
import re
import shutil
import subprocess
import time
import urllib.error
import urllib.parse
import urllib.request

ROOT_DIR = os.path.dirname(os.path.abspath(__file__))
WEB_DIR = os.path.join(ROOT_DIR, "web")
UPLOADS_DIR = os.path.join(ROOT_DIR, "uploads")
DATA_DIR = os.path.join(ROOT_DIR, "data")
os.makedirs(UPLOADS_DIR, exist_ok=True)
os.makedirs(DATA_DIR, exist_ok=True)

ALLOWED_EXT = {".mp3", ".wav", ".m4a", ".ogg", ".flac", ".aac", ".opus", ".webm"}
PORT = int(os.environ.get("PORT", "4848"))
HOST = os.environ.get("HOST", "127.0.0.1")

BOTS = {}
LOGS = []
DSP_CONFIG = {
    "volumePct": 180,
    "bassDb": 6,
    "echoEnabled": False,
    "echoPct": 30,
    "loudEnabled": True,
    "loudPct": 45,
    "suppressionEnabled": True,
    "suppressionPct": 50,
}


def find_ffmpeg():
    exe = shutil.which("ffmpeg")
    if exe:
        return exe
    sibling = os.path.abspath(os.path.join(ROOT_DIR, "..", "clean-mic", "dist", "ffmpeg.exe"))
    return sibling if os.path.isfile(sibling) else ""


def add_log(msg, level="info"):
    ts = time.strftime("%H:%M:%S", time.gmtime())
    LOGS.append({"time": ts, "level": level, "message": str(msg)})
    if len(LOGS) > 200:
        del LOGS[: len(LOGS) - 200]


add_log("🚀 w4xx Local Preview Server active (UI & REST mode; Node/Docker enables live Discord VC streaming).")


def mask_token(tok):
    if len(tok) <= 12:
        return "********"
    return f"{tok[:6]}...{tok[-6:]}"


def call_discord(token, path):
    req = urllib.request.Request(
        f"https://discord.com/api/v10{path}",
        headers={"Authorization": f"Bot {token}", "User-Agent": "w4xxPortal/5.0"},
    )
    try:
        with urllib.request.urlopen(req, timeout=10) as resp:
            return resp.status, resp.read().decode("utf-8", errors="replace")
    except urllib.error.HTTPError as exc:
        return exc.code, exc.read().decode("utf-8", errors="replace")


def list_audios():
    items = []
    for name in os.listdir(UPLOADS_DIR):
        full = os.path.join(UPLOADS_DIR, name)
        ext = os.path.splitext(name)[1].lower()
        if os.path.isfile(full) and ext in ALLOWED_EXT:
            st = os.stat(full)
            items.append({
                "name": name,
                "sizeBytes": st.st_size,
                "sizeMb": f"{st.st_size / (1024 * 1024):.2f}",
                "mtimeMs": st.st_mtime * 1000,
            })
    items.sort(key=lambda x: x["mtimeMs"], reverse=True)
    return items


def build_ffmpeg_filter(cfg):
    filters = []
    if cfg.get("suppressionEnabled") and cfg.get("suppressionPct", 0) > 0:
        nf = max(-80, min(-20, -round(20 + (cfg["suppressionPct"] / 100.0) * 24)))
        filters.extend(["highpass=f=80", "lowpass=f=15000", f"afftdn=nf={nf}:nt=w"])
    if cfg.get("bassDb", 0) > 0:
        filters.append(f"bass=g={cfg['bassDb']}:f=95:w=0.6")
    if cfg.get("echoEnabled") and cfg.get("echoPct", 0) > 0:
        d1 = f"{0.14 + (cfg['echoPct'] / 100.0) * 0.42:.2f}"
        d2 = f"{0.07 + (cfg['echoPct'] / 100.0) * 0.26:.2f}"
        filters.append(f"aecho=0.8:0.65:95|190:{d1}|{d2}")

    linear_gain = max(0.1, float(cfg.get("volumePct", 100)) / 100.0)
    if cfg.get("loudEnabled") and cfg.get("loudPct", 0) > 0:
        ratio = f"{2.2 + (cfg['loudPct'] / 100.0) * 5.8:.1f}"
        thresh = f"{-14 - (cfg['loudPct'] / 100.0) * 14:.1f}"
        makeup = f"{2 + (cfg['loudPct'] / 100.0) * 9:.1f}"
        dyn_max = f"{3 + (cfg['loudPct'] / 100.0) * 10:.1f}"
        filters.append(f"acompressor=threshold={thresh}dB:ratio={ratio}:attack=2:release=45:makeup={makeup}dB")
        filters.append(f"dynaudnorm=f=120:g=13:m={dyn_max}")
    elif linear_gain > 1.2:
        filters.append("acompressor=threshold=-16dB:ratio=3.5:attack=3:release=40:makeup=3dB")
    filters.append(f"volume={linear_gain:.3f}")
    filters.append("alimiter=limit=0.97:attack=2:release=25")
    return ",".join(filters)


def normalize_dsp(data):
    out = dict(DSP_CONFIG)
    if "volumePct" in data:
        out["volumePct"] = max(10, int(round(float(data["volumePct"]))))
    if "bassDb" in data:
        out["bassDb"] = max(0, min(30, int(round(float(data["bassDb"])))))
    if "echoEnabled" in data:
        out["echoEnabled"] = bool(data["echoEnabled"])
    if "echoPct" in data:
        out["echoPct"] = max(0, min(100, int(round(float(data["echoPct"])))))
    if "loudEnabled" in data:
        out["loudEnabled"] = bool(data["loudEnabled"])
    if "loudPct" in data:
        out["loudPct"] = max(0, min(100, int(round(float(data["loudPct"])))))
    if "suppressionEnabled" in data:
        out["suppressionEnabled"] = bool(data["suppressionEnabled"])
    if "suppressionPct" in data:
        out["suppressionPct"] = max(0, min(100, int(round(float(data["suppressionPct"])))))
    return out


class PortalHandler(BaseHTTPRequestHandler):
    def log_message(self, fmt, *args):
        return

    def _send_json(self, status, obj):
        raw = json.dumps(obj).encode("utf-8")
        self.send_response(status)
        self.send_header("Content-Type", "application/json; charset=utf-8")
        self.send_header("Content-Length", str(len(raw)))
        self.end_headers()
        self.wfile.write(raw)

    def _read_body(self, limit=100 * 1024 * 1024):
        length = int(self.headers.get("Content-Length", "0") or "0")
        if length > limit:
            raise ValueError("Payload exceeds limit.")
        return self.rfile.read(length) if length > 0 else b""

    def _read_json(self):
        raw = self._read_body(2 * 1024 * 1024).decode("utf-8", errors="replace").strip()
        return json.loads(raw) if raw else {}

    def _send_file_range(self, full_path):
        total = os.path.getsize(full_path)
        mime, _ = mimetypes.guess_type(full_path)
        if not mime and full_path.lower().endswith(".mp4"):
            mime = "video/mp4"
        ctype = mime or "application/octet-stream"
        rng = self.headers.get("Range")
        if rng:
            m = re.match(r"bytes=(\d+)-(\d*)", rng, re.I)
            if m:
                start = min(total - 1, max(0, int(m.group(1)))) if total > 0 else 0
                end = min(total - 1, int(m.group(2))) if m.group(2) else (total - 1)
                if start <= end and total > 0:
                    length = end - start + 1
                    self.send_response(206)
                    self.send_header("Content-Type", ctype)
                    self.send_header("Accept-Ranges", "bytes")
                    self.send_header("Content-Range", f"bytes {start}-{end}/{total}")
                    self.send_header("Content-Length", str(length))
                    self.end_headers()
                    with open(full_path, "rb") as f:
                        f.seek(start)
                        self.wfile.write(f.read(length))
                    return
        self.send_response(200)
        self.send_header("Content-Type", ctype)
        self.send_header("Accept-Ranges", "bytes")
        self.send_header("Content-Length", str(total))
        self.end_headers()
        with open(full_path, "rb") as f:
            shutil.copyfileobj(f, self.wfile, 65536)

    def do_GET(self):
        parsed = urllib.parse.urlparse(self.path)
        pathname = parsed.path

        if pathname == "/api/health":
            self._send_json(200, {
                "ok": True,
                "version": "5.0.1",
                "runtime": "python-local-preview",
                "voiceSupported": False,
                "ffmpegAvailable": bool(find_ffmpeg()),
                "nodesActive": len(BOTS),
            })
            return

        if pathname == "/api/status":
            first = next(iter(BOTS.values()), None)
            self._send_json(200, {
                "ok": True,
                "voiceSupported": False,
                "nodesActive": len(BOTS),
                "primaryBot": {
                    "id": first["id"],
                    "username": first["username"],
                    "avatar": first["avatar"],
                    "guildCount": first["guildCount"],
                } if first else None,
                "vc": {"docked": False, "guildId": "", "channelId": "", "channelName": ""},
                "stream": {"playing": False, "title": "", "source": ""},
                "dsp": DSP_CONFIG,
            })
            return

        if pathname == "/api/tokens":
            self._send_json(200, {"ok": True, "tokens": list(BOTS.values())})
            return

        if pathname == "/api/servers":
            servers = []
            seen = set()
            for b in BOTS.values():
                st, body = call_discord(b["_token"], "/users/@me/guilds?with_counts=true")
                if st != 200:
                    continue
                for g in json.loads(body or "[]"):
                    if g["id"] in seen:
                        continue
                    seen.add(g["id"])
                    cst, cbody = call_discord(b["_token"], f"/guilds/{g['id']}/channels")
                    vcs = []
                    if cst == 200:
                        chans = json.loads(cbody or "[]")
                        vcs = [{"id": c["id"], "name": c["name"]} for c in sorted(chans, key=lambda x: x.get("position", 0)) if c.get("type") in (2, 13)]
                    servers.append({
                        "id": g["id"],
                        "name": g["name"],
                        "icon": f"https://cdn.discordapp.com/icons/{g['id']}/{g['icon']}.png?size=256" if g.get("icon") else "",
                        "memberCount": g.get("approximate_member_count", 0),
                        "voiceChannels": vcs,
                    })
            self._send_json(200, {"ok": True, "servers": servers})
            return

        if pathname == "/api/audios":
            self._send_json(200, {"ok": True, "audios": list_audios()})
            return

        if pathname.startswith("/api/audios/file/"):
            safe = os.path.basename(urllib.parse.unquote(pathname[len("/api/audios/file/"):]))
            full = os.path.abspath(os.path.join(UPLOADS_DIR, safe))
            if not full.startswith(os.path.abspath(UPLOADS_DIR)) or not os.path.isfile(full):
                self.send_error(404)
                return
            self._send_file_range(full)
            return

        if pathname.startswith("/api/dsp/preview"):
            qs = urllib.parse.parse_qs(parsed.query)
            safe = os.path.basename((qs.get("name") or [""])[0])
            full = os.path.abspath(os.path.join(UPLOADS_DIR, safe))
            ff = find_ffmpeg()
            if not ff or not safe or not full.startswith(os.path.abspath(UPLOADS_DIR)) or not os.path.isfile(full):
                self._send_json(404, {"error": "FFmpeg or audio file unavailable for server preview."})
                return
            filt = build_ffmpeg_filter(DSP_CONFIG)
            proc = subprocess.run(
                [ff, "-hide_banner", "-loglevel", "error", "-t", "15", "-vn", "-i", full, "-af", filt, "-f", "mp3", "-b:a", "192k", "pipe:1"],
                capture_output=True,
                timeout=20,
            )
            if proc.returncode != 0:
                self._send_json(500, {"error": proc.stderr.decode("utf-8", errors="replace")[:200]})
                return
            self.send_response(200)
            self.send_header("Content-Type", "audio/mpeg")
            self.send_header("Content-Length", str(len(proc.stdout)))
            self.end_headers()
            self.wfile.write(proc.stdout)
            return

        if pathname == "/api/dsp":
            self._send_json(200, {"ok": True, "dsp": DSP_CONFIG, "ffmpegFilter": build_ffmpeg_filter(DSP_CONFIG)})
            return

        if pathname == "/api/logs":
            self._send_json(200, {"ok": True, "logs": LOGS})
            return

        rel = "index.html" if pathname == "/" else pathname.lstrip("/")
        full = os.path.abspath(os.path.join(WEB_DIR, rel))
        if not full.startswith(os.path.abspath(WEB_DIR)) or not os.path.isfile(full):
            self.send_error(404)
            return
        self._send_file_range(full)

    def do_POST(self):
        parsed = urllib.parse.urlparse(self.path)
        pathname = parsed.path
        try:
            if pathname == "/api/tokens":
                body = self._read_json()
                tok = re.sub(r"^Bot\s+", "", str(body.get("token", "")).strip(), flags=re.I)
                if not tok:
                    return self._send_json(400, {"error": "Enter a valid official Discord Bot token."})
                st, res_body = call_discord(tok, "/users/@me")
                if st != 200:
                    return self._send_json(400, {"error": f"Discord rejected token (HTTP {st})."})
                u = json.loads(res_body or "{}")
                if not u.get("bot"):
                    return self._send_json(403, {"error": "Only official Discord Bot tokens are allowed (user account tokens are blocked)."})
                avatar_url = f"https://cdn.discordapp.com/avatars/{u['id']}/{u['avatar']}.png?size=256" if u.get("avatar") else ""
                BOTS[u["id"]] = {
                    "id": u["id"],
                    "username": u.get("username", "Bot"),
                    "globalName": u.get("global_name") or u.get("username", "Bot"),
                    "avatar": avatar_url,
                    "gatewayState": "rest-connected",
                    "guildCount": 0,
                    "tokenPreview": mask_token(tok),
                    "oauthInviteUrl": f"https://discord.com/oauth2/authorize?client_id={u['id']}&permissions=3147776&scope=bot%20applications.commands",
                    "_token": tok,
                }
                add_log(f"✅ Connected official bot [{BOTS[u['id']]['username']}].")
                return self._send_json(200, {"ok": True, "id": u["id"], "username": u.get("username")})

            if pathname == "/api/tokens/remove":
                body = self._read_json()
                bid = str(body.get("id", "")).strip()
                if bid in BOTS:
                    name = BOTS[bid]["username"]
                    del BOTS[bid]
                    add_log(f"🔌 Removed bot node [{name}].")
                    return self._send_json(200, {"ok": True})
                return self._send_json(404, {"error": "Bot node not found."})

            if pathname == "/api/upload":
                buf = self._read_body()
                ctype = self.headers.get("Content-Type", "")
                fname = urllib.parse.unquote(self.headers.get("X-File-Name", "").strip())
                payload = buf
                if "multipart/form-data" in ctype:
                    raw_msg = b"Content-Type: " + ctype.encode("latin1") + b"\r\n\r\n" + buf
                    msg = email.parser.BytesParser().parsebytes(raw_msg)
                    for part in msg.walk():
                        if part.get_filename():
                            fname = part.get_filename()
                            payload = part.get_payload(decode=True) or b""
                            break
                clean = re.sub(r"[^a-zA-Z0-9._-]", "_", os.path.basename(fname or f"audio_{int(time.time())}.mp3"))
                ext = os.path.splitext(clean)[1].lower()
                if ext not in ALLOWED_EXT or not payload:
                    return self._send_json(400, {"error": "Upload non-empty MP3, WAV, M4A, OGG, FLAC, AAC, or OPUS audio."})
                dest = os.path.abspath(os.path.join(UPLOADS_DIR, clean))
                if not dest.startswith(os.path.abspath(UPLOADS_DIR)):
                    return self._send_json(400, {"error": "Invalid filename."})
                with open(dest, "wb") as f:
                    f.write(payload)
                add_log(f"📥 Audio Vault imported '{clean}' ({len(payload) / (1024 * 1024):.2f} MB).")
                return self._send_json(200, {"ok": True, "name": clean, "audios": list_audios()})

            if pathname == "/api/audios/delete":
                body = self._read_json()
                clean = os.path.basename(str(body.get("name", "")))
                full = os.path.abspath(os.path.join(UPLOADS_DIR, clean))
                if not clean or not full.startswith(os.path.abspath(UPLOADS_DIR)) or not os.path.isfile(full):
                    return self._send_json(404, {"error": "Track not found."})
                os.remove(full)
                add_log(f"🗑 Deleted '{clean}' from Vault.")
                return self._send_json(200, {"ok": True, "audios": list_audios()})

            if pathname == "/api/dsp":
                body = self._read_json()
                DSP_CONFIG.update(normalize_dsp(body))
                add_log(
                    f"🎚 DSP updated: Gain={DSP_CONFIG['volumePct']}%, Bass=+{DSP_CONFIG['bassDb']}dB, "
                    f"Echo={'ON '+str(DSP_CONFIG['echoPct'])+'%' if DSP_CONFIG['echoEnabled'] else 'OFF'}, "
                    f"Loud={'ON '+str(DSP_CONFIG['loudPct'])+'%' if DSP_CONFIG['loudEnabled'] else 'OFF'}, "
                    f"Suppress={'ON '+str(DSP_CONFIG['suppressionPct'])+'%' if DSP_CONFIG['suppressionEnabled'] else 'OFF'}"
                )
                return self._send_json(200, {"ok": True, "dsp": DSP_CONFIG, "ffmpegFilter": build_ffmpeg_filter(DSP_CONFIG)})

            if pathname in ("/api/vc/dock", "/api/vc/leave", "/api/play", "/api/stop"):
                return self._send_json(501, {"error": "Discord Voice streaming requires the Node.js Docker runtime (`server.js`). Use browser Audio Preview or deploy to Render."})

            if pathname == "/api/logs/clear":
                LOGS.clear()
                add_log("🧹 Logs cleared.")
                return self._send_json(200, {"ok": True, "logs": LOGS})

            self._send_json(404, {"error": "API route not found."})
        except Exception as exc:
            self._send_json(500, {"error": str(exc)})


if __name__ == "__main__":
    srv = ThreadingHTTPServer((HOST, PORT), PortalHandler)
    print(f"w4xx Local Preview Portal running on http://{HOST}:{PORT}/")
    srv.serve_forever()

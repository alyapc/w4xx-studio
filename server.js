"use strict";

const http = require("http");
const https = require("https");
const fs = require("fs");
const path = require("path");
const { spawn, execFile } = require("child_process");
const WebSocket = require("ws");

let Voice = null;
let voiceLoadError = "";
try {
  Voice = require("@discordjs/voice");
} catch (err) {
  Voice = null;
  voiceLoadError = err && err.message ? err.message : "load failed";
}

let sodium = null;
try {
  sodium = require("libsodium-wrappers");
} catch (_) {
  sodium = null;
}

const PORT = Number(process.env.PORT || 10000);
const HOST = process.env.HOST || "0.0.0.0";
const PANEL_PASSWORD = process.env.PANEL_PASSWORD || "";
const RENDER_EXTERNAL_URL = process.env.RENDER_EXTERNAL_URL || "";

const WEB_ROOT = path.join(__dirname, "web");
const UPLOADS_DIR = path.join(__dirname, "uploads");
const DATA_DIR = path.join(__dirname, "data");
const TOKENS_FILE = path.join(DATA_DIR, "tokens.json");

const SNOWFLAKE_RE = /^\d{15,22}$/;
const MAX_UPLOAD_BYTES = 100 * 1024 * 1024;
const ALLOWED_AUDIO_EXT = new Set([".mp3", ".wav", ".m4a", ".ogg", ".flac", ".aac", ".opus", ".webm"]);

fs.mkdirSync(UPLOADS_DIR, { recursive: true });
fs.mkdirSync(DATA_DIR, { recursive: true });

const MIME_TYPES = {
  ".html": "text/html; charset=utf-8",
  ".css": "text/css; charset=utf-8",
  ".js": "application/javascript; charset=utf-8",
  ".json": "application/json; charset=utf-8",
  ".svg": "image/svg+xml",
  ".png": "image/png",
  ".jpg": "image/jpeg",
  ".jpeg": "image/jpeg",
  ".ico": "image/x-icon",
  ".mp4": "video/mp4",
  ".mp3": "audio/mpeg",
  ".wav": "audio/wav",
  ".m4a": "audio/mp4",
  ".ogg": "audio/ogg",
  ".flac": "audio/flac",
  ".aac": "audio/aac",
  ".opus": "audio/opus",
  ".webm": "audio/webm"
};

const bots = new Map();
const logs = [];
const dspConfig = {
  volumePct: 180,
  bassDb: 6,
  echoEnabled: false,
  echoPct: 30,
  loudEnabled: true,
  loudPct: 45,
  suppressionEnabled: true,
  suppressionPct: 50
};
const activeStream = {
  playing: false,
  title: "",
  source: "",
  startedAt: 0
};

function addLog(message, level = "info") {
  const now = new Date();
  const hh = String(now.getUTCHours()).padStart(2, "0");
  const mm = String(now.getUTCMinutes()).padStart(2, "0");
  const ss = String(now.getUTCSeconds()).padStart(2, "0");
  logs.push({ time: `${hh}:${mm}:${ss}`, level, message: String(message || "") });
  if (logs.length > 200) logs.splice(0, logs.length - 200);
}

addLog("🚀 w4xx Cloud Bot Audio Infrastructure v5.0.1 booted.");
if (voiceLoadError) addLog(`❌ Voice module load error: ${voiceLoadError}`, "error");

function isAuthorized(req) {
  if (!PANEL_PASSWORD) return true;
  return (req.headers["x-panel-key"] || "") === PANEL_PASSWORD;
}

function sendJson(res, status, data) {
  const raw = JSON.stringify(data);
  res.writeHead(status, {
    "Content-Type": "application/json; charset=utf-8",
    "Content-Length": Buffer.byteLength(raw)
  });
  res.end(raw);
}

function readBodyBuffer(req, maxBytes) {
  return new Promise((resolve, reject) => {
    const chunks = [];
    let total = 0;
    req.on("data", (chunk) => {
      total += chunk.length;
      if (maxBytes && total > maxBytes) {
        reject(new Error("Upload exceeds maximum allowed size (100 MB)."));
        req.destroy();
        return;
      }
      chunks.push(chunk);
    });
    req.on("end", () => resolve(Buffer.concat(chunks)));
    req.on("error", reject);
  });
}

async function readJsonBody(req) {
  const buf = await readBodyBuffer(req, 2 * 1024 * 1024);
  const txt = buf.toString("utf8").trim();
  return txt ? JSON.parse(txt) : {};
}

function callDiscord(token, method, apiPath, bodyObj) {
  const bodyStr = bodyObj != null ? JSON.stringify(bodyObj) : null;
  return new Promise((resolve, reject) => {
    const opts = {
      hostname: "discord.com",
      port: 443,
      path: "/api/v10" + apiPath,
      method,
      headers: {
        Authorization: "Bot " + token,
        "User-Agent": "w4xxPortal/5.0"
      }
    };
    if (bodyStr && method !== "GET" && method !== "DELETE") {
      opts.headers["Content-Type"] = "application/json";
      opts.headers["Content-Length"] = Buffer.byteLength(bodyStr);
    }
    const req = https.request(opts, (res) => {
      const chunks = [];
      res.on("data", (c) => chunks.push(c));
      res.on("end", () => {
        resolve({
          ok: res.statusCode >= 200 && res.statusCode < 300,
          statusCode: res.statusCode,
          body: Buffer.concat(chunks).toString("utf8")
        });
      });
    });
    req.on("error", reject);
    if (bodyStr && method !== "GET" && method !== "DELETE") req.write(bodyStr);
    req.end();
  });
}

function maskToken(token) {
  const raw = String(token || "");
  if (raw.length <= 12) return "********";
  return `${raw.slice(0, 6)}...${raw.slice(-6)}`;
}

function savePersistedTokens() {
  try {
    const list = Array.from(bots.values()).map((b) => ({ id: b.id, token: b.token }));
    fs.writeFileSync(TOKENS_FILE, JSON.stringify(list, null, 2), "utf8");
  } catch (err) {
    addLog(`⚠️ Token persistence failed: ${err.message}`, "warn");
  }
}

function normalizeDspConfig(input = {}) {
  const volRaw = Number(input.volumePct != null ? input.volumePct : dspConfig.volumePct);
  const volumePct = Number.isFinite(volRaw) ? Math.max(10, Math.round(volRaw)) : dspConfig.volumePct;

  const bassRaw = Number(input.bassDb != null ? input.bassDb : dspConfig.bassDb);
  const bassDb = Number.isFinite(bassRaw) ? Math.max(0, Math.min(30, Math.round(bassRaw))) : dspConfig.bassDb;

  const echoEnabled = input.echoEnabled != null ? Boolean(input.echoEnabled) : dspConfig.echoEnabled;
  const echoRaw = Number(input.echoPct != null ? input.echoPct : dspConfig.echoPct);
  const echoPct = Number.isFinite(echoRaw) ? Math.max(0, Math.min(100, Math.round(echoRaw))) : dspConfig.echoPct;

  const loudEnabled = input.loudEnabled != null ? Boolean(input.loudEnabled) : dspConfig.loudEnabled;
  const loudRaw = Number(input.loudPct != null ? input.loudPct : dspConfig.loudPct);
  const loudPct = Number.isFinite(loudRaw) ? Math.max(0, Math.min(100, Math.round(loudRaw))) : dspConfig.loudPct;

  const suppressionEnabled = input.suppressionEnabled != null ? Boolean(input.suppressionEnabled) : dspConfig.suppressionEnabled;
  const supRaw = Number(input.suppressionPct != null ? input.suppressionPct : dspConfig.suppressionPct);
  const suppressionPct = Number.isFinite(supRaw) ? Math.max(0, Math.min(100, Math.round(supRaw))) : dspConfig.suppressionPct;

  return { volumePct, bassDb, echoEnabled, echoPct, loudEnabled, loudPct, suppressionEnabled, suppressionPct };
}

function buildAudioFilterChain(cfg = dspConfig) {
  const filters = [];

  // 1. Clean high-pass/low-pass + FFT noise suppression before gain
  if (cfg.suppressionEnabled && cfg.suppressionPct > 0) {
    const nf = Math.max(-80, Math.min(-20, -Math.round(20 + (cfg.suppressionPct / 100) * 24)));
    filters.push("highpass=f=80", "lowpass=f=15000", `afftdn=nf=${nf}:nt=w`);
  }

  // 2. Low-end Bass Boost shelf EQ
  if (cfg.bassDb > 0) {
    filters.push(`bass=g=${cfg.bassDb}:f=95:w=0.6`);
  }

  // 3. Stereo Echo with safe output gain headroom
  if (cfg.echoEnabled && cfg.echoPct > 0) {
    const d1 = (0.14 + (cfg.echoPct / 100) * 0.42).toFixed(2);
    const d2 = (0.07 + (cfg.echoPct / 100) * 0.26).toFixed(2);
    filters.push(`aecho=0.8:0.65:95|190:${d1}|${d2}`);
  }

  // 4. Loudness punch maximizer runs BEFORE master gain so volume scaling down & up both respond cleanly
  const linearGain = Math.max(0.1, cfg.volumePct / 100);
  if (cfg.loudEnabled && cfg.loudPct > 0) {
    const ratio = (2.2 + (cfg.loudPct / 100) * 5.8).toFixed(1);
    const thresh = (-14 - (cfg.loudPct / 100) * 14).toFixed(1);
    const makeup = (2 + (cfg.loudPct / 100) * 9).toFixed(1);
    const dynMax = (3 + (cfg.loudPct / 100) * 10).toFixed(1);
    filters.push(`acompressor=threshold=${thresh}dB:ratio=${ratio}:attack=2:release=45:makeup=${makeup}dB`);
    filters.push(`dynaudnorm=f=120:g=13:m=${dynMax}`);
  } else if (linearGain > 1.2) {
    filters.push("acompressor=threshold=-16dB:ratio=3.5:attack=3:release=40:makeup=3dB");
  }

  // 5. Unrestricted master gain into lookahead limiter prevents harsh digital clipping
  filters.push(`volume=${linearGain.toFixed(3)}`);
  filters.push("alimiter=limit=0.97:attack=2:release=25");
  return filters.join(",");
}

function isYouTubeUrl(url) {
  return /^https?:\/\/(?:www\.|m\.|music\.)?(?:youtube\.com|youtu\.be)\//i.test(url || "");
}

function resolveYouTubeStream(url) {
  const args = [
    "--no-playlist",
    "--force-ipv4",
    "--js-runtimes", "deno:/usr/local/bin/deno",
    "--js-runtimes", "node:" + process.execPath,
    "--extractor-args", "youtube:player_client=tv,web_safari,mweb",
    "-f", "bestaudio[ext=webm]/bestaudio[ext=m4a]/bestaudio/best",
    "--dump-single-json",
    url
  ];
  return new Promise((resolve, reject) => {
    execFile("yt-dlp", args, { timeout: 35000, maxBuffer: 4 * 1024 * 1024 }, (err, stdout, stderr) => {
      if (err) {
        reject(new Error((stderr || err.message || "yt-dlp failed").slice(0, 220)));
        return;
      }
      try {
        const line = String(stdout || "").trim().split(/\r?\n/).reverse().find((l) => l.trim().startsWith("{"));
        const info = JSON.parse(line || "{}");
        const streamUrl = info.url || (info.requested_downloads && info.requested_downloads[0] && info.requested_downloads[0].url) || "";
        if (!streamUrl) return reject(new Error("No playable YouTube audio stream found."));
        resolve({ title: String(info.title || "YouTube Audio").slice(0, 120), streamUrl, httpHeaders: info.http_headers || null });
      } catch (parseErr) {
        reject(new Error("YouTube metadata parse failed."));
      }
    });
  });
}

function killFfmpeg(bot) {
  if (bot.voice.ffmpeg) {
    try { bot.voice.ffmpeg.kill("SIGKILL"); } catch (_) {}
    bot.voice.ffmpeg = null;
  }
}

function createGatewayAdapter(bot, guildId) {
  return (methods) => {
    bot.voiceAdapters.set(guildId, methods);
    return {
      sendPayload(data) {
        if (bot.ws && bot.ws.readyState === WebSocket.OPEN) {
          bot.ws.send(JSON.stringify(data));
          return true;
        }
        return false;
      },
      destroy() {
        bot.voiceAdapters.delete(guildId);
      }
    };
  };
}

function ensureAudioPlayer(bot) {
  if (!Voice) throw new Error("Voice modules missing in current runtime.");
  if (bot.voice.player) return bot.voice.player;
  const player = Voice.createAudioPlayer({
    behaviors: { noSubscriber: Voice.NoSubscriberBehavior.Pause }
  });
  player.on(Voice.AudioPlayerStatus.Playing, () => {
    bot.voice.restartingFx = false;
    bot.voice.playerState = "playing";
  });
  player.on(Voice.AudioPlayerStatus.Paused, () => {
    bot.voice.playerState = "paused";
  });
  player.on(Voice.AudioPlayerStatus.Idle, () => {
    if (bot.voice.restartingFx) {
      bot.voice.restartingFx = false;
      return;
    }
    killFfmpeg(bot);
    bot.voice.currentTrack = null;
    bot.voice.playerState = "idle";
    syncActiveStreamState();
  });
  player.on("error", (err) => {
    addLog(`❌ Player fault [${bot.username}]: ${err.message}`, "error");
    bot.voice.restartingFx = false;
    killFfmpeg(bot);
    bot.voice.currentTrack = null;
    bot.voice.playerState = "idle";
    syncActiveStreamState();
  });
  bot.voice.player = player;
  return player;
}

function syncActiveStreamState() {
  const playingBot = Array.from(bots.values()).find((b) => b.voice.currentTrack && b.voice.playerState !== "idle");
  if (playingBot) {
    activeStream.playing = true;
    activeStream.title = playingBot.voice.currentTrack.title;
    activeStream.source = playingBot.voice.currentTrack.source;
    activeStream.startedAt = playingBot.voice.trackStartedAt;
  } else {
    activeStream.playing = false;
    activeStream.title = "";
    activeStream.source = "";
    activeStream.startedAt = 0;
  }
}

function spawnBotAudio(bot, inputSource, inputHeaders, title, seekSec = 0) {
  if (!Voice || !bot.voice.connection) return;
  const vcStatus = bot.voice.connection.state && bot.voice.connection.state.status;
  if (vcStatus === Voice.VoiceConnectionStatus.Destroyed) return;
  if (sodium && sodium.ready) sodium.ready.catch(() => {});
  const isHttp = /^https?:\/\//i.test(inputSource);
  const args = [];
  if (isHttp) {
    args.push("-reconnect", "1", "-reconnect_streamed", "1", "-reconnect_delay_max", "5");
    if (inputHeaders && typeof inputHeaders === "object") {
      const hdrs = Object.entries(inputHeaders)
        .filter(([k, v]) => k && v != null && !/[\r\n]/.test(String(k) + String(v)))
        .map(([k, v]) => `${k}: ${v}\r\n`)
        .join("");
      if (hdrs) args.push("-headers", hdrs);
    }
  }
  if (seekSec >= 1) args.push("-ss", String(Math.floor(seekSec)));
  args.push(
    "-i", inputSource,
    "-vn",
    "-loglevel", "error",
    "-af", buildAudioFilterChain(dspConfig),
    "-f", "s16le",
    "-ar", "48000",
    "-ac", "2",
    "pipe:1"
  );

  const prevFf = bot.voice.ffmpeg;
  if (prevFf) bot.voice.restartingFx = true;

  const ff = spawn("ffmpeg", args, { stdio: ["ignore", "pipe", "pipe"] });
  bot.voice.ffmpeg = ff;
  bot.voice.resolvedSource = inputSource;
  bot.voice.resolvedHeaders = inputHeaders || null;
  bot.voice.currentTrack = { title, source: inputSource };
  bot.voice.trackStartedAt = Date.now() - Math.max(0, seekSec) * 1000;

  ff.stderr.on("data", (d) => {
    if (bot.voice.ffmpeg !== ff) return;
    const msg = d.toString("utf8").trim();
    if (msg) addLog(`⚠️ FFmpeg [${bot.username}]: ${msg.slice(0, 160)}`, "warn");
  });

  const resource = Voice.createAudioResource(ff.stdout, {
    inputType: Voice.StreamType.Raw,
    inlineVolume: false
  });
  const player = ensureAudioPlayer(bot);
  bot.voice.connection.subscribe(player);
  player.play(resource);
  bot.voice.playerState = "playing";
  syncActiveStreamState();

  if (prevFf && prevFf !== ff) {
    setTimeout(() => {
      try { prevFf.kill("SIGKILL"); } catch (_) {}
      setTimeout(() => { bot.voice.restartingFx = false; }, 200);
    }, 60);
  } else {
    bot.voice.restartingFx = false;
  }
}

function disconnectVoice(bot) {
  bot.voice.restartingFx = false;
  killFfmpeg(bot);
  bot.voice.currentTrack = null;
  bot.voice.resolvedSource = "";
  bot.voice.resolvedHeaders = null;
  bot.voice.trackStartedAt = 0;
  bot.voice.playerState = "idle";
  if (bot.voice.player) {
    try { bot.voice.player.stop(true); } catch (_) {}
  }
  if (bot.voice.connection) {
    try { bot.voice.connection.destroy(); } catch (_) {}
    bot.voice.connection = null;
  }
  bot.voice.guildId = "";
  bot.voice.channelId = "";
  bot.voice.channelName = "";
  syncActiveStreamState();
}

async function resolveVoiceTarget(bot, inputId) {
  if (!SNOWFLAKE_RE.test(inputId)) throw new Error("Valid Voice Channel ID or Server ID is required.");
  const chRes = await callDiscord(bot.token, "GET", `/channels/${inputId}`);
  if (chRes.ok) {
    const ch = JSON.parse(chRes.body || "{}");
    if (ch.guild_id && (ch.type === 2 || ch.type === 13)) {
      return { guildId: ch.guild_id, channelId: ch.id, channelName: ch.name || ch.id };
    }
  }
  const gChRes = await callDiscord(bot.token, "GET", `/guilds/${inputId}/channels`);
  if (gChRes.ok) {
    const list = JSON.parse(gChRes.body || "[]");
    const vc = (Array.isArray(list) ? list : [])
      .filter((c) => c.type === 2 || c.type === 13)
      .sort((a, b) => (a.position || 0) - (b.position || 0))[0];
    if (!vc) throw new Error(`No Voice Channel found in Server ${inputId}.`);
    return { guildId: inputId, channelId: vc.id, channelName: vc.name || vc.id };
  }
  throw new Error("Could not find that Voice Channel or Server among connected bots.");
}

async function dockBotToVc(bot, target) {
  if (!Voice) throw new Error("Voice dependencies not installed in this runtime.");
  if (!bot.ws || bot.ws.readyState !== WebSocket.OPEN) throw new Error("Bot Gateway not connected.");

  disconnectVoice(bot);
  const conn = Voice.joinVoiceChannel({
    channelId: target.channelId,
    guildId: target.guildId,
    adapterCreator: createGatewayAdapter(bot, target.guildId),
    group: bot.id,
    selfDeaf: true,
    debug: true
  });
  conn.on("error", (err) => addLog(`❌ VC socket [${bot.username}]: ${err.message}`, "error"));
  conn.on("debug", (msg) => {
    if (/(error|close|4017|dave|fail|timeout|rejected|protocol)/i.test(String(msg || ""))) {
      addLog(`🛠 VC [${bot.username}]: ${String(msg).slice(0, 180)}`, "warn");
    }
  });
  conn.on("stateChange", (oldState, newState) => {
    if (oldState.status !== newState.status) {
      addLog(`🔊 VC [${bot.username}] ${oldState.status} -> ${newState.status}`);
    }
    if (newState.status === Voice.VoiceConnectionStatus.Ready && bot.voice.player) {
      try { conn.subscribe(bot.voice.player); } catch (_) {}
    }
  });
  conn.on(Voice.VoiceConnectionStatus.Disconnected, async () => {
    if (bot.voice.connection !== conn) return;
    try {
      await Promise.race([
        Voice.entersState(conn, Voice.VoiceConnectionStatus.Signalling, 5000),
        Voice.entersState(conn, Voice.VoiceConnectionStatus.Connecting, 5000)
      ]);
    } catch (_) {
      addLog(`⚠️ VC [${bot.username}] disconnected unexpectedly; cleaning up.`, "warn");
      if (bot.voice.connection === conn) {
        try { conn.destroy(); } catch (_) {}
      }
    }
  });
  conn.on(Voice.VoiceConnectionStatus.Destroyed, () => {
    if (bot.voice.connection === conn) {
      bot.voice.connection = null;
      bot.voice.guildId = "";
      bot.voice.channelId = "";
      bot.voice.channelName = "";
    }
  });
  bot.voice.connection = conn;
  bot.voice.guildId = target.guildId;
  bot.voice.channelId = target.channelId;
  bot.voice.channelName = target.channelName;
  await Voice.entersState(conn, Voice.VoiceConnectionStatus.Ready, 20000);
  addLog(`✅ Bot [${bot.username}] docked in VC '${target.channelName}' (DAVE E2EE active).`);
}

function startGateway(bot) {
  if (bot.stopped) return;
  bot.gatewayState = "connecting";
  const ws = new WebSocket("wss://gateway.discord.gg/?v=10&encoding=json");
  bot.ws = ws;
  let hbTimer = null;

  ws.on("message", (raw) => {
    let payload;
    try { payload = JSON.parse(raw.toString("utf8")); } catch (_) { return; }
    if (payload.s != null) bot.lastSeq = payload.s;

    if (payload.op === 10) {
      const interval = (payload.d && payload.d.heartbeat_interval) || 41250;
      clearInterval(hbTimer);
      hbTimer = setInterval(() => {
        if (ws.readyState === WebSocket.OPEN) ws.send(JSON.stringify({ op: 1, d: bot.lastSeq }));
      }, interval);
      ws.send(JSON.stringify({
        op: 2,
        d: {
          token: bot.token,
          intents: 641, // GUILDS + GUILD_VOICE_STATES
          properties: { os: "linux", browser: "w4xxPortal", device: "w4xxPortal" },
          presence: { status: "online", activities: [{ name: "w4xx Studio v5.0", type: 2 }], afk: false }
        }
      }));
    } else if (payload.op === 1) {
      ws.send(JSON.stringify({ op: 1, d: bot.lastSeq }));
    } else if (payload.op === 7 || payload.op === 9) {
      ws.close();
    } else if (payload.op === 0 && payload.d) {
      if (payload.t === "READY") {
        bot.gatewayState = "online";
        if (bot.voice && bot.voice.connection && bot.voice.channelId && bot.voice.guildId) {
          const restoreTarget = {
            guildId: bot.voice.guildId,
            channelId: bot.voice.channelId,
            channelName: bot.voice.channelName || bot.voice.channelId
          };
          setTimeout(() => {
            if (!bot.stopped && bot.voice && bot.voice.connection && bot.voice.channelId === restoreTarget.channelId) {
              addLog(`🔄 Gateway reset — re-docking [${bot.username}] into ${restoreTarget.channelName}...`, "warn");
              dockBotToVc(bot, restoreTarget).then(() => {
                if (bot.voice.connection && bot.voice.player && bot.voice.playerState === "playing") {
                  try { bot.voice.connection.subscribe(bot.voice.player); } catch (_) {}
                }
              }).catch((e) => addLog(`⚠️ VC re-dock failed [${bot.username}]: ${e.message}`, "warn"));
            }
          }, 1000);
        }
        const gIds = Array.isArray(payload.d.guilds) ? payload.d.guilds.map((g) => g && g.id).filter(Boolean) : [];
        bot.guildIds = gIds;
        bot.guildCount = gIds.length;
        addLog(`✅ Bot node online: [${bot.username}] (${gIds.length} servers)`);
      } else if (payload.t === "GUILD_CREATE" && payload.d.id) {
        if (!bot.guildIds.includes(payload.d.id)) bot.guildIds.push(payload.d.id);
        bot.guildCount = bot.guildIds.length;
      } else if (payload.t === "VOICE_STATE_UPDATE" && payload.d.guild_id) {
        const adapter = bot.voiceAdapters.get(payload.d.guild_id);
        if (adapter && (!payload.d.user_id || payload.d.user_id === bot.id)) adapter.onVoiceStateUpdate(payload.d);
      } else if (payload.t === "VOICE_SERVER_UPDATE" && payload.d.guild_id) {
        const adapter = bot.voiceAdapters.get(payload.d.guild_id);
        if (adapter) adapter.onVoiceServerUpdate(payload.d);
      }
    }
  });

  ws.on("close", (code) => {
    clearInterval(hbTimer);
    if (bot.stopped) {
      bot.gatewayState = "offline";
      return;
    }
    if (code === 4004) {
      bot.gatewayState = "error";
      addLog(`❌ Bot [${bot.username}] rejected: Invalid Discord Bot token.`, "error");
      return;
    }
    bot.gatewayState = "reconnecting";
    setTimeout(() => startGateway(bot), 4000);
  });
}

function stopBot(bot) {
  bot.stopped = true;
  disconnectVoice(bot);
  if (bot.ws) {
    try { bot.ws.close(1000, "Removed"); } catch (_) {}
  }
}

async function connectBotToken(rawToken, persist = true) {
  let token = String(rawToken || "").trim();
  if (/^Bot\s+/i.test(token)) token = token.slice(4).trim();
  if (!token || /^Bearer\s+/i.test(token)) {
    throw new Error("Enter a valid official Discord Bot token.");
  }

  const me = await callDiscord(token, "GET", "/users/@me");
  if (!me.ok) throw new Error(`Discord rejected token (HTTP ${me.statusCode}).`);
  const user = JSON.parse(me.body || "{}");
  if (!user.bot) {
    throw new Error("Only official Discord Bot tokens are allowed (user account tokens are blocked).");
  }

  if (bots.has(user.id)) stopBot(bots.get(user.id));

  const bot = {
    id: user.id,
    username: user.username,
    globalName: user.global_name || user.username,
    avatar: user.avatar,
    token,
    gatewayState: "connecting",
    guildCount: 0,
    guildIds: [],
    lastSeq: null,
    stopped: false,
    ws: null,
    voiceAdapters: new Map(),
    voice: {
      connection: null,
      player: null,
      ffmpeg: null,
      restartingFx: false,
      resolvedSource: "",
      resolvedHeaders: null,
      trackStartedAt: 0,
      guildId: "",
      channelId: "",
      channelName: "",
      playerState: "idle",
      currentTrack: null
    }
  };
  bots.set(bot.id, bot);
  startGateway(bot);
  if (persist) savePersistedTokens();
  return bot;
}

function parseMultipartUpload(buf, contentType) {
  const m = String(contentType || "").match(/boundary=(?:"([^"]+)"|([^;\s]+))/i);
  if (!m) return null;
  const boundary = "--" + (m[1] || m[2]);
  const rawLatin = buf.toString("latin1");
  const startHdr = rawLatin.indexOf(boundary);
  if (startHdr === -1) return null;
  const headerEnd = rawLatin.indexOf("\r\n\r\n", startHdr);
  if (headerEnd === -1) return null;
  const headersPart = rawLatin.slice(startHdr, headerEnd);
  const nameMatch = headersPart.match(/filename="([^"]+)"/i);
  const filename = nameMatch ? nameMatch[1] : `track-${Date.now()}.mp3`;
  const dataStart = headerEnd + 4;
  const nextBound = rawLatin.indexOf("\r\n" + boundary, dataStart);
  const dataEnd = nextBound !== -1 ? nextBound : buf.length;
  return { filename, data: buf.subarray(dataStart, dataEnd) };
}

function listAudios() {
  const entries = fs.readdirSync(UPLOADS_DIR, { withFileTypes: true });
  return entries
    .filter((e) => e.isFile() && ALLOWED_AUDIO_EXT.has(path.extname(e.name).toLowerCase()))
    .map((e) => {
      const full = path.join(UPLOADS_DIR, e.name);
      const stat = fs.statSync(full);
      return {
        name: e.name,
        sizeBytes: stat.size,
        sizeMb: (stat.size / (1024 * 1024)).toFixed(2),
        mtimeMs: stat.mtimeMs
      };
    })
    .sort((a, b) => b.mtimeMs - a.mtimeMs);
}

function sendFileWithRange(req, res, filePath) {
  const stat = fs.statSync(filePath);
  const total = stat.size;
  const ext = path.extname(filePath).toLowerCase();
  const contentType = MIME_TYPES[ext] || "application/octet-stream";
  const range = req.headers.range;

  if (range) {
    const match = String(range).match(/bytes=(\d+)-(\d*)/i);
    if (match) {
      const start = Math.min(total - 1, Math.max(0, Number(match[1])));
      const end = match[2] ? Math.min(total - 1, Number(match[2])) : total - 1;
      if (start <= end && start < total) {
        res.writeHead(206, {
          "Content-Range": `bytes ${start}-${end}/${total}`,
          "Accept-Ranges": "bytes",
          "Content-Length": end - start + 1,
          "Content-Type": contentType
        });
        fs.createReadStream(filePath, { start, end }).pipe(res);
        return;
      }
    }
  }
  res.writeHead(200, {
    "Content-Type": contentType,
    "Content-Length": total,
    "Accept-Ranges": "bytes"
  });
  fs.createReadStream(filePath).pipe(res);
}

function serveStatic(req, urlPath, res) {
  const rel = urlPath === "/" ? "index.html" : urlPath.replace(/^\/+/, "");
  const full = path.resolve(WEB_ROOT, rel);
  if (!full.startsWith(WEB_ROOT) || !fs.existsSync(full) || fs.statSync(full).isDirectory()) {
    res.writeHead(404);
    res.end("Not found");
    return;
  }
  sendFileWithRange(req, res, full);
}

const server = http.createServer(async (req, res) => {
  try {
    const parsedUrl = new URL(req.url, "http://localhost");
    const pathname = parsedUrl.pathname;

    if (!pathname.startsWith("/api/")) {
      serveStatic(req, pathname, res);
      return;
    }

    if (pathname === "/api/health" && req.method === "GET") {
      sendJson(res, 200, {
        ok: true,
        runtime: "node",
        voiceSupported: Boolean(Voice),
        authRequired: Boolean(PANEL_PASSWORD),
        nodesActive: bots.size
      });
      return;
    }

    if (!isAuthorized(req)) {
      sendJson(res, 401, { error: "Unauthorized: valid X-Panel-Key header required." });
      return;
    }

    if (pathname === "/api/status" && req.method === "GET") {
      const firstBot = Array.from(bots.values())[0] || null;
      const dockedBot = Array.from(bots.values()).find((b) => b.voice.connection) || null;
      syncActiveStreamState();
      sendJson(res, 200, {
        ok: true,
        voiceSupported: Boolean(Voice),
        nodesActive: bots.size,
        primaryBot: firstBot ? {
          id: firstBot.id,
          username: firstBot.globalName || firstBot.username,
          avatar: firstBot.avatar ? `https://cdn.discordapp.com/avatars/${firstBot.id}/${firstBot.avatar}.png?size=256` : "",
          guildCount: firstBot.guildCount
        } : null,
        vc: dockedBot ? {
          docked: true,
          guildId: dockedBot.voice.guildId,
          channelId: dockedBot.voice.channelId,
          channelName: dockedBot.voice.channelName
        } : { docked: false, guildId: "", channelId: "", channelName: "" },
        stream: activeStream,
        dsp: dspConfig
      });
      return;
    }

    if (pathname === "/api/tokens" && req.method === "GET") {
      const list = Array.from(bots.values()).map((b) => ({
        id: b.id,
        username: b.username,
        globalName: b.globalName,
        avatar: b.avatar ? `https://cdn.discordapp.com/avatars/${b.id}/${b.avatar}.png?size=128` : "",
        gatewayState: b.gatewayState,
        guildCount: b.guildCount,
        tokenPreview: maskToken(b.token),
        oauthInviteUrl: `https://discord.com/oauth2/authorize?client_id=${b.id}&permissions=3147776&scope=bot%20applications.commands`
      }));
      sendJson(res, 200, { ok: true, tokens: list });
      return;
    }

    if (pathname === "/api/tokens" && req.method === "POST") {
      const body = await readJsonBody(req);
      const bot = await connectBotToken(body.token, true);
      sendJson(res, 200, { ok: true, id: bot.id, username: bot.username });
      return;
    }

    if (pathname === "/api/tokens/remove" && req.method === "POST") {
      const body = await readJsonBody(req);
      const id = String(body.id || "").trim();
      const bot = bots.get(id);
      if (!bot) return sendJson(res, 404, { error: "Bot node not found." });
      stopBot(bot);
      bots.delete(id);
      savePersistedTokens();
      addLog(`🔌 Disconnected & removed bot node [${bot.username}].`);
      sendJson(res, 200, { ok: true });
      return;
    }

    if (pathname === "/api/servers" && req.method === "GET") {
      const guildMap = new Map();
      for (const b of bots.values()) {
        const gRes = await callDiscord(b.token, "GET", "/users/@me/guilds?with_counts=true");
        if (!gRes.ok) continue;
        const guilds = JSON.parse(gRes.body || "[]");
        for (const g of guilds) {
          if (guildMap.has(g.id)) continue;
          const cRes = await callDiscord(b.token, "GET", `/guilds/${g.id}/channels`);
          let vcs = [];
          if (cRes.ok) {
            const chans = JSON.parse(cRes.body || "[]");
            vcs = (Array.isArray(chans) ? chans : [])
              .filter((c) => c.type === 2 || c.type === 13)
              .sort((a, b2) => (a.position || 0) - (b2.position || 0))
              .map((c) => ({ id: c.id, name: c.name }));
          }
          guildMap.set(g.id, {
            id: g.id,
            name: g.name,
            icon: g.icon ? `https://cdn.discordapp.com/icons/${g.id}/${g.icon}.png?size=256` : "",
            memberCount: g.approximate_member_count || 0,
            voiceChannels: vcs
          });
        }
      }
      sendJson(res, 200, { ok: true, servers: Array.from(guildMap.values()) });
      return;
    }

    if (pathname === "/api/vc/dock" && req.method === "POST") {
      const body = await readJsonBody(req);
      const targetId = String(body.channelId || "").trim();
      const allBots = Array.from(bots.values());
      if (!allBots.length) return sendJson(res, 400, { error: "Connect an official Discord Bot first." });

      let target = null;
      for (const b of allBots) {
        try {
          target = await resolveVoiceTarget(b, targetId);
          break;
        } catch (_) {}
      }
      if (!target) return sendJson(res, 404, { error: "Channel or Server ID not accessible to connected bots." });

      const results = [];
      for (const b of allBots) {
        try {
          await dockBotToVc(b, target);
          results.push({ id: b.id, username: b.username, ok: true });
        } catch (err) {
          results.push({ id: b.id, username: b.username, ok: false, error: err.message });
        }
      }
      sendJson(res, 200, { ok: true, target, results });
      return;
    }

    if (pathname === "/api/vc/leave" && req.method === "POST") {
      for (const b of bots.values()) disconnectVoice(b);
      addLog("🔌 Disconnected all bot nodes from voice channels.");
      sendJson(res, 200, { ok: true });
      return;
    }

    if (pathname === "/api/audios" && req.method === "GET") {
      sendJson(res, 200, { ok: true, audios: listAudios() });
      return;
    }

    if (pathname.startsWith("/api/audios/file/") && req.method === "GET") {
      const safeName = path.basename(decodeURIComponent(pathname.slice("/api/audios/file/".length)));
      const full = path.resolve(UPLOADS_DIR, safeName);
      if (!full.startsWith(UPLOADS_DIR) || !fs.existsSync(full)) {
        res.writeHead(404);
        res.end("Not found");
        return;
      }
      sendFileWithRange(req, res, full);
      return;
    }

    if (pathname === "/api/upload" && req.method === "POST") {
      const buf = await readBodyBuffer(req, MAX_UPLOAD_BYTES);
      let fileName = String(req.headers["x-file-name"] || "").trim();
      let payload = buf;

      if (String(req.headers["content-type"] || "").includes("multipart/form-data")) {
        const parsed = parseMultipartUpload(buf, req.headers["content-type"]);
        if (!parsed) return sendJson(res, 400, { error: "Invalid multipart upload." });
        fileName = parsed.filename;
        payload = parsed.data;
      }
      try { fileName = decodeURIComponent(fileName); } catch (_) {}
      const cleanName = path.basename(fileName).replace(/[^a-zA-Z0-9._-]/g, "_") || `audio_${Date.now()}.mp3`;
      const ext = path.extname(cleanName).toLowerCase();
      if (!ALLOWED_AUDIO_EXT.has(ext)) {
        return sendJson(res, 400, { error: "Unsupported format. Use MP3, WAV, M4A, OGG, FLAC, AAC, or OPUS." });
      }
      if (!payload.length) return sendJson(res, 400, { error: "Uploaded file is empty." });

      const dest = path.resolve(UPLOADS_DIR, cleanName);
      if (!dest.startsWith(UPLOADS_DIR)) return sendJson(res, 400, { error: "Invalid filename." });
      fs.writeFileSync(dest, payload);
      addLog(`📥 Audio Vault imported '${cleanName}' (${(payload.length / (1024 * 1024)).toFixed(2)} MB).`);
      sendJson(res, 200, { ok: true, name: cleanName, audios: listAudios() });
      return;
    }

    if (pathname === "/api/audios/delete" && req.method === "POST") {
      const body = await readJsonBody(req);
      const safeName = path.basename(String(body.name || ""));
      const full = path.resolve(UPLOADS_DIR, safeName);
      if (!safeName || !full.startsWith(UPLOADS_DIR) || !fs.existsSync(full)) {
        return sendJson(res, 404, { error: "Audio track not found." });
      }
      fs.unlinkSync(full);
      addLog(`🗑 Removed '${safeName}' from Audio Vault.`);
      sendJson(res, 200, { ok: true, audios: listAudios() });
      return;
    }

    if (pathname === "/api/play" && req.method === "POST") {
      const body = await readJsonBody(req);
      const dockedBots = Array.from(bots.values()).filter((b) => b.voice.connection);
      if (!dockedBots.length) return sendJson(res, 400, { error: "Dock bots into a Voice Channel first." });

      let source = "";
      let headers = null;
      let title = "";
      if (body.name) {
        const safeName = path.basename(String(body.name));
        const full = path.resolve(UPLOADS_DIR, safeName);
        if (!full.startsWith(UPLOADS_DIR) || !fs.existsSync(full)) {
          return sendJson(res, 404, { error: "Audio track missing in Vault." });
        }
        source = full;
        title = safeName;
      } else if (body.url) {
        const url = String(body.url).trim();
        if (!/^https?:\/\//i.test(url)) return sendJson(res, 400, { error: "Valid http/https stream URL required." });
        if (isYouTubeUrl(url)) {
          const resolved = await resolveYouTubeStream(url);
          source = resolved.streamUrl;
          headers = resolved.httpHeaders;
          title = resolved.title;
        } else {
          source = url;
          title = url.slice(0, 80);
        }
      } else {
        return sendJson(res, 400, { error: "Specify track name or stream URL." });
      }

      for (const b of dockedBots) spawnBotAudio(b, source, headers, title, 0);
      addLog(`▶ Streaming '${title}' (Gain=${dspConfig.volumePct}%, Bass=+${dspConfig.bassDb}dB, Echo=${dspConfig.echoEnabled ? dspConfig.echoPct + "%" : "OFF"}, Loud=${dspConfig.loudEnabled ? dspConfig.loudPct + "%" : "OFF"}, Suppress=${dspConfig.suppressionEnabled ? dspConfig.suppressionPct + "%" : "OFF"})`);
      sendJson(res, 200, { ok: true, stream: activeStream });
      return;
    }

    if (pathname === "/api/stop" && req.method === "POST") {
      for (const b of bots.values()) {
        killFfmpeg(b);
        b.voice.currentTrack = null;
        b.voice.playerState = "idle";
        if (b.voice.player) {
          try { b.voice.player.stop(true); } catch (_) {}
        }
      }
      syncActiveStreamState();
      addLog("⏹ Halted active audio stream.");
      sendJson(res, 200, { ok: true });
      return;
    }

    if (pathname === "/api/dsp" && req.method === "GET") {
      sendJson(res, 200, { ok: true, dsp: dspConfig, ffmpegFilter: buildAudioFilterChain(dspConfig) });
      return;
    }

    if (pathname === "/api/dsp/preview" && req.method === "GET") {
      const safeName = path.basename(String(parsedUrl.searchParams.get("name") || ""));
      const full = path.resolve(UPLOADS_DIR, safeName);
      if (!safeName || !full.startsWith(UPLOADS_DIR) || !fs.existsSync(full)) {
        return sendJson(res, 404, { error: "Audio track not found for preview." });
      }
      const chunks = [];
      const errChunks = [];
      let responded = false;
      const ff = spawn("ffmpeg", [
        "-hide_banner", "-loglevel", "error",
        "-t", "15", "-vn", "-i", full,
        "-af", buildAudioFilterChain(dspConfig),
        "-f", "mp3", "-b:a", "192k", "pipe:1"
      ], { stdio: ["ignore", "pipe", "pipe"] });
      ff.stdout.on("data", (c) => chunks.push(c));
      ff.stderr.on("data", (c) => errChunks.push(c));
      ff.on("error", (err) => {
        if (responded) return;
        responded = true;
        sendJson(res, 500, { error: "FFmpeg unavailable: " + err.message });
      });
      ff.on("close", (code) => {
        if (responded) return;
        responded = true;
        if (code !== 0) {
          const errMsg = Buffer.concat(errChunks).toString("utf8").trim().slice(0, 180);
          return sendJson(res, 500, { error: "FFmpeg preview processing failed" + (errMsg ? ": " + errMsg : ".") });
        }
        const out = Buffer.concat(chunks);
        res.writeHead(200, { "Content-Type": "audio/mpeg", "Content-Length": out.length });
        res.end(out);
      });
      return;
    }

    if (pathname === "/api/dsp" && req.method === "POST") {
      const body = await readJsonBody(req);
      Object.assign(dspConfig, normalizeDspConfig(body));
      for (const b of bots.values()) {
        if (b.voice.connection && b.voice.currentTrack && b.voice.resolvedSource && b.voice.playerState === "playing") {
          const elapsed = b.voice.trackStartedAt ? Math.max(0, (Date.now() - b.voice.trackStartedAt) / 1000) : 0;
          spawnBotAudio(b, b.voice.resolvedSource, b.voice.resolvedHeaders, b.voice.currentTrack.title, elapsed);
        }
      }
      addLog(`🎚 DSP updated: Gain=${dspConfig.volumePct}%, Bass=+${dspConfig.bassDb}dB, Echo=${dspConfig.echoEnabled ? dspConfig.echoPct + "%" : "OFF"}, Loud=${dspConfig.loudEnabled ? dspConfig.loudPct + "%" : "OFF"}, Suppress=${dspConfig.suppressionEnabled ? dspConfig.suppressionPct + "%" : "OFF"}`);
      sendJson(res, 200, { ok: true, dsp: dspConfig });
      return;
    }

    if (pathname === "/api/logs" && req.method === "GET") {
      sendJson(res, 200, { ok: true, logs });
      return;
    }

    if (pathname === "/api/logs/clear" && req.method === "POST") {
      logs.length = 0;
      addLog("🧹 Log terminal cleared.");
      sendJson(res, 200, { ok: true, logs });
      return;
    }

    sendJson(res, 404, { error: "API route not found." });
  } catch (err) {
    addLog(`❌ Server error: ${err.message}`, "error");
    sendJson(res, 500, { error: err.message || "Internal server error." });
  }
});

(async () => {
  if (sodium && sodium.ready) {
    try { await sodium.ready; } catch (_) {}
  }
  if (Voice && typeof Voice.generateDependencyReport === "function") {
    try {
      const report = Voice.generateDependencyReport();
      console.log(report);
      const summaryLines = report
        .split(/\r?\n/)
        .filter((l) => /(@discordjs\/voice|@snazzah\/davey|libsodium|opusscript|ffmpeg)/i.test(l))
        .map((l) => l.replace(/^-\s*/, "").trim());
      if (summaryLines.length) addLog(`🔍 Voice Deps: ${summaryLines.join(" | ")}`);
    } catch (_) {}
  }

  if (fs.existsSync(TOKENS_FILE)) {
    try {
      const saved = JSON.parse(fs.readFileSync(TOKENS_FILE, "utf8"));
      if (Array.isArray(saved) && saved.length) {
        addLog(`Found ${saved.length} saved bot token(s). Reconnecting...`);
        for (const item of saved) {
          if (item && item.token) {
            await connectBotToken(item.token, false).catch((e) => addLog(`⚠️ Saved token reconnect failed: ${e.message}`, "warn"));
          }
        }
      }
    } catch (_) {}
  }

  server.listen(PORT, HOST, () => {
    addLog(`🌐 w4xx Cloud Portal listening on http://${HOST}:${PORT} (Voice: ${Boolean(Voice)})`);
    console.log(`w4xx Cloud Portal running at http://${HOST}:${PORT} (Voice: ${Boolean(Voice)})`);
    if (RENDER_EXTERNAL_URL) {
      const pingUrl = RENDER_EXTERNAL_URL.replace(/\/+$/, "") + "/api/health";
      setInterval(() => {
        https.get(pingUrl, (r) => r.resume()).on("error", () => {});
      }, 5 * 60 * 1000);
    }
  });
})();

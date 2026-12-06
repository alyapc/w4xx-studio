(function () {
  "use strict";

  const el = (id) => document.getElementById(id);

  const state = {
    audios: [],
    tokens: [],
    servers: [],
    dsp: {
      volumePct: 180,
      bassDb: 6,
      echoEnabled: false,
      echoPct: 30,
      loudEnabled: true,
      loudPct: 45,
      suppressionEnabled: true,
      suppressionPct: 50
    },
    bgAudioOn: false,
    bgVolume: 75,
    dspFetched: false
  };

  function showToast(msg) {
    const t = el("toast");
    t.textContent = msg;
    t.classList.remove("hidden");
    clearTimeout(showToast._timer);
    showToast._timer = setTimeout(() => t.classList.add("hidden"), 3400);
  }

  function escapeHtml(str) {
    return String(str || "")
      .replace(/&/g, "&amp;")
      .replace(/</g, "&lt;")
      .replace(/>/g, "&gt;")
      .replace(/"/g, "&quot;");
  }

  async function api(url, opts = {}) {
    const headers = Object.assign({ "Content-Type": "application/json" }, opts.headers || {});
    const res = await fetch(url, Object.assign({}, opts, { headers }));
    const txt = await res.text();
    let data = {};
    try { data = txt ? JSON.parse(txt) : {}; } catch (_) { data = { raw: txt }; }
    if (!res.ok) throw new Error(data.error || `HTTP ${res.status}`);
    return data;
  }

  /* ======================== Background Anime Video + Green/Red Audio Toggle ======================== */
  function syncBgAudioUi() {
    el("btn-bg-unmute").classList.toggle("active", state.bgAudioOn);
    el("btn-bg-mute").classList.toggle("active", !state.bgAudioOn);
    const vid = el("bg-video");
    if (vid) vid.classList.toggle("audio-active", state.bgAudioOn);
  }

  function setBgAudio(enable) {
    state.bgAudioOn = Boolean(enable);
    syncBgAudioUi();
    const vid = el("bg-video");
    if (vid) {
      vid.volume = Math.max(0, Math.min(1, state.bgVolume / 100));
      vid.muted = !state.bgAudioOn;
      if (vid.paused) vid.play().catch(() => {});
    }
    showToast(state.bgAudioOn ? `🎤 Background Audio ON (${state.bgVolume}%)` : "🔇 Background Audio Muted");
  }

  function initBackgroundVideo() {
    const vid = el("bg-video");
    if (!vid) return;
    vid.muted = true;
    vid.volume = state.bgVolume / 100;
    vid.play().catch(() => {});
  }

  /* ======================== Animated Neon Aura Canvas ======================== */
  function startAuraParticles() {
    const canvas = el("aura-canvas");
    const ctx = canvas.getContext("2d");
    if (!ctx) return;

    function resize() {
      canvas.width = window.innerWidth;
      canvas.height = window.innerHeight;
    }
    resize();
    window.addEventListener("resize", resize);

    const orbs = Array.from({ length: 48 }, () => ({
      x: Math.random() * window.innerWidth,
      y: Math.random() * window.innerHeight,
      r: 1.4 + Math.random() * 2.8,
      vx: (Math.random() - 0.5) * 0.45,
      vy: -0.25 - Math.random() * 0.65,
      hue: [345, 22, 275, 190][Math.floor(Math.random() * 4)],
      alpha: 0.25 + Math.random() * 0.55
    }));
    const ripples = [];

    window.addEventListener("click", (e) => {
      ripples.push({ x: e.clientX, y: e.clientY, r: 4, alpha: 0.7 });
    });

    function frame() {
      ctx.clearRect(0, 0, canvas.width, canvas.height);
      for (const p of orbs) {
        p.x += p.vx;
        p.y += p.vy;
        if (p.y < -12) { p.y = canvas.height + 12; p.x = Math.random() * canvas.width; }
        if (p.x < -12) p.x = canvas.width + 12;
        if (p.x > canvas.width + 12) p.x = -12;

        ctx.beginPath();
        ctx.arc(p.x, p.y, p.r, 0, Math.PI * 2);
        ctx.fillStyle = `hsla(${p.hue}, 95%, 64%, ${p.alpha})`;
        ctx.shadowBlur = 12;
        ctx.shadowColor = `hsla(${p.hue}, 95%, 60%, 0.8)`;
        ctx.fill();
      }

      for (let i = ripples.length - 1; i >= 0; i--) {
        const rp = ripples[i];
        rp.r += 3.2;
        rp.alpha -= 0.024;
        if (rp.alpha <= 0) {
          ripples.splice(i, 1);
          continue;
        }
        ctx.beginPath();
        ctx.arc(rp.x, rp.y, rp.r, 0, Math.PI * 2);
        ctx.strokeStyle = `rgba(255, 46, 85, ${rp.alpha})`;
        ctx.lineWidth = 1.6;
        ctx.shadowBlur = 10;
        ctx.shadowColor = "rgba(255, 46, 85, 0.7)";
        ctx.stroke();
      }
      ctx.shadowBlur = 0;
      requestAnimationFrame(frame);
    }
    requestAnimationFrame(frame);
  }

  /* ======================== Tab Switching ======================== */
  function switchTab(tabName) {
    document.querySelectorAll(".tab-btn").forEach((b) => {
      b.classList.toggle("active", b.dataset.tab === tabName);
    });
    document.querySelectorAll(".tab-pane").forEach((p) => {
      p.classList.toggle("active", p.id === `pane-${tabName}`);
    });
    if (tabName === "logs") fetchLogs();
    if (tabName === "servers") fetchServers();
    if (tabName === "account" || tabName === "joiner") fetchTokens();
  }

  /* ======================== DSP Rendering & Events ======================== */
  function syncDspInputsToUi() {
    const d = state.dsp;
    el("dsp-vol").value = Math.min(2000, Math.max(10, d.volumePct));
    el("dsp-vol-input").value = d.volumePct;
    el("dsp-vol-val").textContent = `${d.volumePct}%`;

    el("dsp-bass").value = d.bassDb;
    el("dsp-bass-val").textContent = `+${d.bassDb} dB`;

    el("dsp-echo").value = d.echoPct;
    el("dsp-echo-val").textContent = `${d.echoPct}%`;
    el("dsp-echo-toggle").textContent = d.echoEnabled ? "ON" : "OFF";
    el("dsp-echo-toggle").className = `fx-toggle-btn ${d.echoEnabled ? "on" : "off"}`;

    el("dsp-loud").value = d.loudPct;
    el("dsp-loud-val").textContent = `${d.loudPct}%`;
    el("dsp-loud-toggle").textContent = d.loudEnabled ? "ON" : "OFF";
    el("dsp-loud-toggle").className = `fx-toggle-btn ${d.loudEnabled ? "on" : "off"}`;

    el("dsp-sup").value = d.suppressionPct;
    el("dsp-sup-val").textContent = `${d.suppressionPct}%`;
    el("dsp-sup-toggle").textContent = d.suppressionEnabled ? "ON" : "OFF";
    el("dsp-sup-toggle").className = `fx-toggle-btn ${d.suppressionEnabled ? "on" : "off"}`;
  }

  async function commitDsp() {
    try {
      const res = await api("/api/dsp", { method: "POST", body: JSON.stringify(state.dsp) });
      if (res.dsp) state.dsp = res.dsp;
      syncDspInputsToUi();
      showToast(`🎚 DSP applied: Gain ${state.dsp.volumePct}%`);
    } catch (err) {
      showToast(`❌ DSP error: ${err.message}`);
    }
  }

  /* ======================== Status, Audios, Servers, Tokens, Logs ======================== */
  async function fetchStatus() {
    try {
      const s = await api("/api/status");
      el("hdr-status").textContent = s.voiceSupported
        ? "w4xx Cluster Online · Voice & FFmpeg Ready"
        : "w4xx Local Preview Mode · UI & FFmpeg Ready";
      el("nodes-count").textContent = `${s.nodesActive} Bot${s.nodesActive === 1 ? "" : "s"} Active`;
      el("nodes-dot").classList.toggle("online", s.nodesActive > 0);

      if (s.primaryBot) {
        el("user-name").textContent = s.primaryBot.username;
        el("user-id").textContent = `Bot ID: ${s.primaryBot.id} · ${s.primaryBot.guildCount} Servers`;
        if (s.primaryBot.avatar) el("user-avatar").src = s.primaryBot.avatar;
      } else {
        el("user-name").textContent = "No Bot Connected";
        el("user-id").textContent = "Connect an official Bot Token in Bot Nodes";
      }

      if (s.vc && s.vc.docked) {
        el("current-vc-status").textContent = s.vc.channelName || s.vc.channelId;
      } else {
        el("current-vc-status").textContent = "Not Docked";
      }

      const eq = el("spectrum-eq");
      if (s.stream && s.stream.playing) {
        el("now-playing-title").textContent = s.stream.title || "Streaming Audio";
        el("now-playing-sub").textContent = `Broadcasting live · Gain ${state.dsp.volumePct}%`;
        eq.classList.add("playing");
      } else {
        el("now-playing-title").textContent = "No Audio Currently Streaming";
        el("now-playing-sub").textContent = "Ready to broadcast DSP-enhanced audio";
        eq.classList.remove("playing");
      }

      if (s.dsp && !state.dspFetched) {
        state.dsp = s.dsp;
        state.dspFetched = true;
        syncDspInputsToUi();
      }
    } catch (err) {
      el("hdr-status").textContent = `Offline / Reconnecting (${err.message})`;
    }
  }

  function renderAudios() {
    const query = (el("audio-search").value || "").trim().toLowerCase();
    const list = state.audios.filter((a) => !query || a.name.toLowerCase().includes(query));
    el("audio-count").textContent = String(state.audios.length);

    // Quick Soundboard
    const quick = el("quick-tracks-grid");
    if (!state.audios.length) {
      quick.innerHTML = `<div class="empty-state">No tracks in Audio Vault yet. Upload audio in Audio Vault tab!</div>`;
    } else {
      quick.innerHTML = state.audios.slice(0, 9).map((a) => `
        <div class="track-mini-card">
          <div class="track-meta">
            <h4 title="${escapeHtml(a.name)}">${escapeHtml(a.name)}</h4>
            <span class="mono-hint">${escapeHtml(a.sizeMb)} MB</span>
          </div>
          <div class="input-row">
            <button type="button" class="btn-ghost" data-preview="${escapeHtml(a.name)}" title="Preview in Browser">🔊</button>
            <button type="button" class="btn-neon" data-play="${escapeHtml(a.name)}">▶ PLAY</button>
          </div>
        </div>
      `).join("");
    }

    // Full Vault list
    const vault = el("audio-vault-list");
    if (!list.length) {
      vault.innerHTML = `<div class="empty-state">${query ? "No matching tracks." : "Vault is empty."}</div>`;
    } else {
      vault.innerHTML = list.map((a, idx) => `
        <div class="vault-row">
          <div class="track-meta flex-1">
            <h4>${idx + 1}. ${escapeHtml(a.name)}</h4>
            <span class="mono-hint">${escapeHtml(a.sizeMb)} MB</span>
          </div>
          <div class="input-row">
            <button type="button" class="btn-ghost" data-preview="${escapeHtml(a.name)}">🔊 PREVIEW</button>
            <button type="button" class="btn-neon" data-play="${escapeHtml(a.name)}">▶ STREAM IN VC</button>
            <button type="button" class="btn-ghost danger-text" data-del="${escapeHtml(a.name)}">🗑</button>
          </div>
        </div>
      `).join("");
    }

    // Update DSP preview dropdown
    const sel = el("dsp-preview-select");
    const cur = sel.value;
    sel.innerHTML = `<option value="">-- Pick Vault Track for FFmpeg DSP Preview --</option>` +
      state.audios.map((a) => `<option value="${escapeHtml(a.name)}">${escapeHtml(a.name)} (${escapeHtml(a.sizeMb)} MB)</option>`).join("");
    if (cur) sel.value = cur;
  }

  async function fetchAudios() {
    try {
      const data = await api("/api/audios");
      state.audios = data.audios || [];
      renderAudios();
    } catch (_) {}
  }

  async function uploadAudioFile(file) {
    if (!file) return;
    el("upload-status").textContent = `Uploading ${file.name}...`;
    try {
      const res = await fetch("/api/upload", {
        method: "POST",
        headers: {
          "Content-Type": "application/octet-stream",
          "X-File-Name": encodeURIComponent(file.name)
        },
        body: file
      });
      const data = await res.json();
      if (!res.ok) throw new Error(data.error || "Upload failed");
      state.audios = data.audios || [];
      renderAudios();
      el("upload-status").textContent = `✅ Imported ${file.name}`;
      showToast(`📥 Uploaded ${file.name}`);
    } catch (err) {
      el("upload-status").textContent = `❌ ${err.message}`;
      showToast(`❌ ${err.message}`);
    }
  }

  async function playVaultTrack(name) {
    try {
      showToast(`⏳ Starting stream: ${name}...`);
      await api("/api/play", { method: "POST", body: JSON.stringify({ name }) });
      showToast(`▶ Streaming ${name}`);
      fetchStatus();
    } catch (err) {
      showToast(`❌ ${err.message}`);
    }
  }

  function previewLocalAudio(name) {
    const audio = el("local-preview-player");
    audio.onerror = () => showToast(`❌ Preview load failed for ${name}`);
    audio.src = `/api/audios/file/${encodeURIComponent(name)}?t=${Date.now()}`;
    audio.classList.remove("hidden");
    audio.play().catch((err) => showToast(`❌ Browser audio error: ${err.message}`));
    showToast(`🔊 Playing local preview: ${name}`);
  }

  async function fetchServers() {
    try {
      const data = await api("/api/servers");
      state.servers = data.servers || [];

      const select = el("quick-vc-select");
      let html = `<option value="">-- Choose Voice Channel from ${state.servers.length} Servers --</option>`;
      for (const s of state.servers) {
        if (!s.voiceChannels || !s.voiceChannels.length) continue;
        html += `<optgroup label="${escapeHtml(s.name)}">`;
        for (const vc of s.voiceChannels) {
          html += `<option value="${escapeHtml(vc.id)}">🔊 ${escapeHtml(vc.name)} (${escapeHtml(vc.id)})</option>`;
        }
        html += `</optgroup>`;
      }
      select.innerHTML = html;

      const grid = el("servers-grid");
      if (!state.servers.length) {
        grid.innerHTML = `<div class="empty-state">Connect a Bot Node first to list its Discord servers.</div>`;
        return;
      }
      grid.innerHTML = state.servers.map((s) => `
        <div class="server-card">
          <div class="card-head-row">
            <div>
              <h4>${escapeHtml(s.name)}</h4>
              <span class="mono-hint">ID: ${escapeHtml(s.id)}</span>
            </div>
            <button type="button" class="btn-neon-soft" data-dock="${escapeHtml(s.id)}">DOCK SERVER</button>
          </div>
          <div class="mt-sm">
            ${(s.voiceChannels || []).map((vc) => `
              <div class="vc-chip-row">
                <span>🔊 ${escapeHtml(vc.name)}</span>
                <button type="button" class="btn-neon-soft" data-dock="${escapeHtml(vc.id)}">DOCK VC</button>
              </div>
            `).join("") || `<div class="mono-hint mt-xs">No voice channels visible</div>`}
          </div>
        </div>
      `).join("");
    } catch (_) {}
  }

  async function dockVc(targetId) {
    const id = String(targetId || el("quick-vc-input").value || "").trim();
    if (!id) return showToast("Enter a Voice Channel ID or Server ID.");
    el("vc-status-msg").textContent = "Docking bots...";
    try {
      const res = await api("/api/vc/dock", { method: "POST", body: JSON.stringify({ channelId: id }) });
      el("vc-status-msg").textContent = `✅ Docked to ${res.target ? res.target.channelName : id}`;
      showToast("✅ Bots docked into VC!");
      fetchStatus();
    } catch (err) {
      el("vc-status-msg").textContent = `⚠️ ${err.message}`;
      showToast(`⚠️ ${err.message}`);
    }
  }

  function renderInvites() {
    const targetGuild = (el("joiner-server-id").value || "").trim();
    const box = el("invite-links-box");
    if (!state.tokens.length) {
      box.innerHTML = `<div class="empty-state">Connect at least one Bot Node to generate 1-click Discord OAuth2 invite links.</div>`;
      return;
    }
    box.innerHTML = state.tokens.map((t) => {
      let url = t.oauthInviteUrl;
      if (/^\d{15,22}$/.test(targetGuild)) {
        url += `&guild_id=${encodeURIComponent(targetGuild)}`;
      }
      return `
        <div class="vault-row">
          <div>
            <strong>${escapeHtml(t.globalName || t.username)}</strong>
            <div class="mono-hint">Bot ID: ${escapeHtml(t.id)}</div>
          </div>
          <div class="input-row">
            <a href="${escapeHtml(url)}" target="_blank" rel="noopener noreferrer" class="btn-neon" style="text-decoration:none">🔗 OPEN OAUTH2 INVITE</a>
            <button type="button" class="btn-ghost" data-copy="${escapeHtml(url)}">📋 COPY LINK</button>
          </div>
        </div>
      `;
    }).join("");
  }

  async function fetchTokens() {
    try {
      const data = await api("/api/tokens");
      state.tokens = data.tokens || [];
      const list = el("tokens-list");
      if (!state.tokens.length) {
        list.innerHTML = `<div class="empty-state">No bot nodes connected yet.</div>`;
      } else {
        list.innerHTML = state.tokens.map((t) => `
          <div class="vault-row">
            <div class="input-row">
              <span class="live-dot online"></span>
              <div>
                <strong>${escapeHtml(t.globalName || t.username)}</strong>
                <div class="mono-hint">Token: ${escapeHtml(t.tokenPreview)} · ${t.guildCount || 0} Servers</div>
              </div>
            </div>
            <button type="button" class="btn-ghost danger-text" data-remove-bot="${escapeHtml(t.id)}">Disconnect &amp; Remove</button>
          </div>
        `).join("");
      }
      renderInvites();
    } catch (_) {}
  }

  async function fetchLogs() {
    try {
      const data = await api("/api/logs");
      const box = el("terminal-box");
      const atBottom = box.scrollHeight - box.scrollTop - box.clientHeight < 40;
      box.innerHTML = (data.logs || []).map((l) => `
        <div class="log-line ${l.level === "error" ? "log-error" : l.level === "warn" ? "log-warn" : ""}">
          <span class="log-time">[${escapeHtml(l.time)}]</span>
          <span>${escapeHtml(l.message)}</span>
        </div>
      `).join("");
      if (atBottom) box.scrollTop = box.scrollHeight;
    } catch (_) {}
  }

  async function refreshAll() {
    await Promise.all([fetchStatus(), fetchAudios(), fetchTokens(), fetchServers(), fetchLogs()]);
  }

  /* ======================== Event Wiring ======================== */
  function bindEvents() {
    el("btn-bg-unmute").addEventListener("click", () => setBgAudio(true));
    el("btn-bg-mute").addEventListener("click", () => setBgAudio(false));
    el("bg-vol-slider").addEventListener("input", (e) => {
      state.bgVolume = Number(e.target.value) || 75;
      const vid = el("bg-video");
      if (vid) vid.volume = Math.max(0, Math.min(1, state.bgVolume / 100));
    });

    el("btn-refresh-all").addEventListener("click", () => { refreshAll(); showToast("🔄 Refreshed!"); });
    el("btn-copy-url").addEventListener("click", () => {
      navigator.clipboard?.writeText(window.location.href).catch(() => {});
      showToast("📋 Portal link copied!");
    });

    document.querySelectorAll(".tab-btn").forEach((btn) => {
      btn.addEventListener("click", () => switchTab(btn.dataset.tab));
    });

    el("quick-vc-select").addEventListener("change", (e) => {
      if (e.target.value) el("quick-vc-input").value = e.target.value;
    });
    el("btn-dock-vc").addEventListener("click", () => dockVc());
    el("btn-leave-vc").addEventListener("click", async () => {
      try { await api("/api/vc/leave", { method: "POST", body: "{}" }); fetchStatus(); showToast("🔌 Left VC"); }
      catch (err) { showToast(`ℹ️ ${err.message}`); }
    });
    el("btn-play-url").addEventListener("click", async () => {
      const url = el("quick-url-input").value.trim();
      if (!url) return showToast("Enter a YouTube or audio URL.");
      showToast("⏳ Resolving & buffering stream URL...");
      try {
        const res = await api("/api/play", { method: "POST", body: JSON.stringify({ url }) });
        showToast(`▶ Streaming ${res.title || "stream URL"}`);
        fetchStatus();
      } catch (err) {
        showToast(`❌ ${err.message}`);
      }
    });
    el("btn-stop-stream").addEventListener("click", async () => {
      try { await api("/api/stop", { method: "POST", body: "{}" }); fetchStatus(); showToast("⏹ Stream halted"); }
      catch (err) { showToast(`ℹ️ ${err.message}`); }
    });

    // Audio vault upload & drag/drop
    el("btn-pick-audio").addEventListener("click", () => el("audio-file-input").click());
    el("upload-dropzone").addEventListener("click", (e) => {
      if (e.target.tagName !== "BUTTON") el("audio-file-input").click();
    });
    el("audio-file-input").addEventListener("change", (e) => {
      if (e.target.files && e.target.files[0]) uploadAudioFile(e.target.files[0]);
      e.target.value = "";
    });
    const dz = el("upload-dropzone");
    dz.addEventListener("dragover", (e) => { e.preventDefault(); dz.classList.add("dragover"); });
    dz.addEventListener("dragleave", () => dz.classList.remove("dragover"));
    dz.addEventListener("drop", (e) => {
      e.preventDefault();
      dz.classList.remove("dragover");
      if (e.dataTransfer.files && e.dataTransfer.files[0]) uploadAudioFile(e.dataTransfer.files[0]);
    });
    el("audio-search").addEventListener("input", renderAudios);

    // Delegated clicks for tracks, servers, invites, tokens
    document.body.addEventListener("click", async (e) => {
      const target = e.target.closest("button");
      if (!target) return;
      if (target.dataset.play) return playVaultTrack(target.dataset.play);
      if (target.dataset.preview) return previewLocalAudio(target.dataset.preview);
      if (target.dataset.del) {
        try {
          const data = await api("/api/audios/delete", { method: "POST", body: JSON.stringify({ name: target.dataset.del }) });
          state.audios = data.audios || [];
          renderAudios();
          showToast("🗑 Deleted track");
        } catch (err) { showToast(`❌ ${err.message}`); }
        return;
      }
      if (target.dataset.dock) return dockVc(target.dataset.dock);
      if (target.dataset.copy) {
        navigator.clipboard?.writeText(target.dataset.copy).catch(() => {});
        return showToast("📋 Invite link copied!");
      }
      if (target.dataset.removeBot) {
        try {
          await api("/api/tokens/remove", { method: "POST", body: JSON.stringify({ id: target.dataset.removeBot }) });
          await refreshAll();
          showToast("🔌 Bot removed");
        } catch (err) { showToast(`❌ ${err.message}`); }
      }
    });

    el("btn-reload-servers").addEventListener("click", fetchServers);

    // DSP Controls
    el("dsp-vol").addEventListener("input", (e) => {
      state.dsp.volumePct = Number(e.target.value) || 100;
      syncDspInputsToUi();
    });
    el("dsp-vol-input").addEventListener("input", (e) => {
      const v = Number(e.target.value);
      if (Number.isFinite(v) && v >= 10) {
        state.dsp.volumePct = Math.round(v);
        el("dsp-vol-val").textContent = `${state.dsp.volumePct}%`;
        el("dsp-vol").value = Math.min(2000, state.dsp.volumePct);
      }
    });
    document.querySelectorAll(".chip-btn").forEach((chip) => {
      chip.addEventListener("click", () => {
        state.dsp.volumePct = Number(chip.dataset.gain) || 180;
        syncDspInputsToUi();
      });
    });
    el("dsp-bass").addEventListener("input", (e) => { state.dsp.bassDb = Number(e.target.value) || 0; syncDspInputsToUi(); });
    el("dsp-echo").addEventListener("input", (e) => { state.dsp.echoPct = Number(e.target.value) || 0; syncDspInputsToUi(); });
    el("dsp-loud").addEventListener("input", (e) => { state.dsp.loudPct = Number(e.target.value) || 0; syncDspInputsToUi(); });
    el("dsp-sup").addEventListener("input", (e) => { state.dsp.suppressionPct = Number(e.target.value) || 0; syncDspInputsToUi(); });

    el("dsp-echo-toggle").addEventListener("click", () => { state.dsp.echoEnabled = !state.dsp.echoEnabled; syncDspInputsToUi(); });
    el("dsp-loud-toggle").addEventListener("click", () => { state.dsp.loudEnabled = !state.dsp.loudEnabled; syncDspInputsToUi(); });
    el("dsp-sup-toggle").addEventListener("click", () => { state.dsp.suppressionEnabled = !state.dsp.suppressionEnabled; syncDspInputsToUi(); });

    el("btn-apply-dsp").addEventListener("click", commitDsp);
    el("btn-test-dsp").addEventListener("click", async () => {
      const track = el("dsp-preview-select").value;
      if (!track) return showToast("Select a Vault track for DSP preview.");
      await commitDsp();
      const wrap = el("dsp-preview-player-wrap");
      const audio = el("dsp-audio-el");
      audio.src = `/api/dsp/preview?name=${encodeURIComponent(track)}&t=${Date.now()}`;
      wrap.classList.remove("hidden");
      audio.play().catch(() => showToast("FFmpeg preview available on local FFmpeg/Node hosts."));
    });
    el("btn-close-preview").addEventListener("click", () => {
      el("dsp-audio-el").pause();
      el("dsp-preview-player-wrap").classList.add("hidden");
    });

    // Connect Bot Token
    el("btn-connect-token").addEventListener("click", async () => {
      const inp = el("new-token-input");
      const tok = inp.value.trim();
      if (!tok) return showToast("Paste an official Discord Bot token first.");
      try {
        const res = await api("/api/tokens", { method: "POST", body: JSON.stringify({ token: tok }) });
        inp.value = "";
        showToast(`✅ Connected bot ${res.username}`);
        await refreshAll();
      } catch (err) {
        showToast(`❌ ${err.message}`);
      }
    });

    el("btn-generate-invites").addEventListener("click", renderInvites);
    el("btn-quick-dock-id").addEventListener("click", () => dockVc(el("joiner-server-id").value));
    el("btn-refresh-logs").addEventListener("click", fetchLogs);
    el("btn-clear-logs").addEventListener("click", async () => {
      try { await api("/api/logs/clear", { method: "POST", body: "{}" }); fetchLogs(); }
      catch (_) {}
    });
  }

  /* ======================== Init ======================== */
  bindEvents();
  syncDspInputsToUi();
  syncBgAudioUi();
  initBackgroundVideo();
  startAuraParticles();
  refreshAll();
  setInterval(fetchStatus, 4000);
  setInterval(() => {
    if (el("pane-logs").classList.contains("active")) fetchLogs();
  }, 4000);
})();

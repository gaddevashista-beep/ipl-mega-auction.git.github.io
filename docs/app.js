/* IPL Mega Auction — Interactive SPA Frontend */
(() => {
  "use strict";

  const ROLE_LABEL = { BATTER: "Batter", ALL_ROUNDER: "All-Rounder", BOWLER: "Bowler" };
  const ROLE_ORDER = ["BATTER", "ALL_ROUNDER", "BOWLER"];
  const TOKEN_KEY = "ipl_auction_token_v1";
  const NAME_KEY = "ipl_auction_name_v1";
  const MUTE_KEY = "ipl_auction_muted_v1";

  const state = {
    config: null,
    teamMap: {},
    staticMode: false,
    token: getOrCreateToken(),
    name: localStorage.getItem(NAME_KEY) || "",
    muted: localStorage.getItem(MUTE_KEY) === "1",
    route: "/",
    // Setup form state
    setupTeam: null,
    setupPool: 0,
    setupShuffle: "sets",
    setupBusy: false,
    setupError: null,
    // Active room state
    roomCode: null,
    snap: null,
    roomError: null,
    serverOffset: 0,
    pollTimer: null,
    clockTimer: null,
    // Lobby state
    lobbySelected: null,
    lobbyError: null,
    lobbyBusy: false,
    // Auction UI state
    rightTab: "bids",
    openTeam: null,
    bidding: false,
    lastBidSeq: null,
    lastResultAt: null,
    lastPlayerId: null,
    lastTickSecond: null,
    resetFlashUntil: 0,
    expiredForDeadline: null,
    toastTimer: null,
  };

  function getOrCreateToken() {
    let t = localStorage.getItem(TOKEN_KEY);
    if (!t) {
      t = (crypto && crypto.randomUUID)
        ? crypto.randomUUID()
        : `tok-${Date.now()}-${Math.random().toString(36).slice(2, 12)}`;
      localStorage.setItem(TOKEN_KEY, t);
    }
    return t;
  }

  function escapeHtml(str) {
    return String(str ?? "")
      .replace(/&/g, "&amp;")
      .replace(/</g, "&lt;")
      .replace(/>/g, "&gt;")
      .replace(/"/g, "&quot;")
      .replace(/'/g, "&#39;");
  }

  function formatMoney(lakh) {
    if (lakh === null || lakh === undefined) return "—";
    if (lakh >= 100) {
      const cr = lakh / 100;
      const s = Number.isInteger(cr) ? String(cr) : cr.toFixed(2).replace(/0+$/, "").replace(/\.$/, "");
      return `₹${s} Cr`;
    }
    return `₹${lakh} L`;
  }

  function serverNow() {
    return Date.now() + state.serverOffset;
  }

  function teamBadge(code, size = "md") {
    const t = state.teamMap[code];
    if (!t) return `<span class="team-badge ${size}" style="background:#334155;color:#fff">${escapeHtml(code || "?")}</span>`;
    return `<span class="team-badge ${size}" style="background:${t.primary};color:${t.text};box-shadow:inset 0 -3px 0 ${t.secondary}">${escapeHtml(t.code)}</span>`;
  }

  function showToast(msg, kind = "info") {
    const el = document.getElementById("toast");
    if (!el) return;
    el.textContent = msg;
    el.className = `toast show ${kind}`;
    clearTimeout(state.toastTimer);
    state.toastTimer = setTimeout(() => { el.className = "toast"; }, 2600);
  }

  // ---- Synthesized Web Audio SFX -----------------------------------------
  let audioCtx = null;
  function getAudio() {
    if (state.muted) return null;
    if (!audioCtx && (window.AudioContext || window.webkitAudioContext)) {
      const Ctx = window.AudioContext || window.webkitAudioContext;
      audioCtx = new Ctx();
    }
    if (audioCtx && audioCtx.state === "suspended") {
      audioCtx.resume().catch(() => {});
    }
    return audioCtx;
  }

  function playTone(freq, dur = 0.09, type = "sine", vol = 0.08, endFreq = null) {
    const ctx = getAudio();
    if (!ctx) return;
    const now = ctx.currentTime;
    const osc = ctx.createOscillator();
    const gain = ctx.createGain();
    osc.type = type;
    osc.frequency.setValueAtTime(freq, now);
    if (endFreq !== null) osc.frequency.exponentialRampToValueAtTime(endFreq, now + dur);
    gain.gain.setValueAtTime(vol, now);
    gain.gain.exponentialRampToValueAtTime(0.001, now + dur);
    osc.connect(gain);
    gain.connect(ctx.destination);
    osc.start(now);
    osc.stop(now + dur + 0.02);
  }

  function sfxBid() {
    playTone(520, 0.07, "triangle", 0.09, 780);
  }
  function sfxTick(urgent = false) {
    playTone(urgent ? 880 : 620, 0.045, "sine", urgent ? 0.07 : 0.045);
  }
  function sfxSold() {
    playTone(150, 0.14, "square", 0.1, 65);
    setTimeout(() => playTone(523, 0.15, "triangle", 0.08), 110);
    setTimeout(() => playTone(659, 0.22, "triangle", 0.09), 210);
    setTimeout(() => playTone(784, 0.34, "triangle", 0.08), 320);
  }
  function sfxUnsold() {
    playTone(260, 0.18, "sawtooth", 0.06, 180);
    setTimeout(() => playTone(190, 0.24, "sawtooth", 0.05, 130), 140);
  }
  function sfxShuffle() {
    playTone(240, 0.09, "sine", 0.05, 480);
    setTimeout(() => playTone(380, 0.08, "sine", 0.045, 620), 70);
  }

  function updateSoundBtn() {
    const btn = document.getElementById("soundToggle");
    if (btn) btn.textContent = state.muted ? "🔇" : "🔊";
  }

  // ---- API helper (automatically uses LocalAuctionEngine on GitHub Pages) -
  async function api(path, opts = {}) {
    if (state.staticMode && window.LocalAuctionEngine) {
      const eng = window.LocalAuctionEngine;
      const body = opts.body ? JSON.parse(opts.body) : {};
      if (path === "/api/config") return eng.getConfig();
      if (path === "/api/rooms" && opts.method === "POST") return eng.createRoom(body);
      const mState = path.match(/^\/api\/rooms\/([^/]+)\/state\?token=(.*)$/);
      if (mState) return eng.getState(decodeURIComponent(mState[1]), decodeURIComponent(mState[2]));
      const mAct = path.match(/^\/api\/rooms\/([^/]+)\/([^/?]+)$/);
      if (mAct && opts.method === "POST") {
        return eng.action(decodeURIComponent(mAct[1]), mAct[2], body);
      }
      throw new Error("Unsupported static endpoint: " + path);
    }
    const res = await fetch(path, {
      ...opts,
      headers: { "Content-Type": "application/json", ...(opts.headers || {}) },
    });
    const data = await res.json().catch(() => ({}));
    if (!res.ok) throw new Error(data.error || `Request failed (${res.status})`);
    return data;
  }

  // ---- Router (History API on server, Hash routing on GitHub Pages) ------
  function readCurrentRoute() {
    if (state.staticMode) {
      const h = window.location.hash.replace(/^#/, "");
      return h.startsWith("/") ? h : "/";
    }
    return window.location.pathname || "/";
  }

  function makeInviteUrl(code) {
    if (state.staticMode) {
      const base = window.location.href.split("#")[0];
      return `${base}#/room/${code}`;
    }
    return `${window.location.origin}/room/${code}`;
  }

  function navigate(path, replace = false) {
    if (state.staticMode) {
      const target = `#${path}`;
      if (replace) history.replaceState({}, "", target);
      else window.location.hash = target;
      handleRoute(path);
      return;
    }
    if (replace) history.replaceState({}, "", path);
    else history.pushState({}, "", path);
    handleRoute(path);
  }

  function stopRoomTimers() {
    clearInterval(state.pollTimer);
    clearInterval(state.clockTimer);
    state.pollTimer = null;
    state.clockTimer = null;
  }

  function handleRoute(path) {
    stopRoomTimers();
    state.route = path;
    state.setupError = null;
    state.roomError = null;
    state.lobbyError = null;

    if (path.startsWith("/room/")) {
      const code = path.split("/")[2]?.toUpperCase().trim();
      state.roomCode = code;
      state.snap = null;
      state.lobbySelected = null;
      state.lastBidSeq = null;
      state.lastResultAt = null;
      state.lastPlayerId = null;
      state.expiredForDeadline = null;
      render();
      fetchSnapshot();
      state.pollTimer = setInterval(fetchSnapshot, 650);
      state.clockTimer = setInterval(updateLiveClock, 100);
      return;
    }

    state.roomCode = null;
    state.snap = null;
    render();
  }

  // ---- Snapshot Sync & Side Effects --------------------------------------
  async function fetchSnapshot() {
    if (!state.roomCode) return;
    try {
      const snap = await api(`/api/rooms/${encodeURIComponent(state.roomCode)}/state?token=${encodeURIComponent(state.token)}`);
      applySnapshot(snap);
    } catch (err) {
      if (!state.snap) {
        state.roomError = err.message;
        render();
      }
    }
  }

  function applySnapshot(snap) {
    const prev = state.snap;
    state.serverOffset = snap.serverTime - Date.now();
    state.snap = snap;
    state.roomError = null;

    // Auto-select your team in lobby if already joined
    if (snap.status === "lobby" && snap.yourTeam && !state.lobbySelected) {
      state.lobbySelected = snap.yourTeam;
    }

    // Detect bid reset -> flash 20s timer ring & sound
    if (prev && snap.bidResetSeq > state.lastBidSeq) {
      state.resetFlashUntil = Date.now() + 900;
      sfxBid();
    }
    state.lastBidSeq = snap.bidResetSeq;

    // Detect SOLD / UNSOLD result -> play gavel audio
    if (snap.lastResult && snap.lastResult.at !== state.lastResultAt) {
      const hadPrev = state.lastResultAt !== null;
      state.lastResultAt = snap.lastResult.at;
      if (hadPrev) {
        if (snap.lastResult.teamCode) sfxSold();
        else sfxUnsold();
      }
    }

    // Detect new player reveal -> play shuffle sound
    const curPid = snap.currentPlayer ? snap.currentPlayer.id : null;
    if (curPid && curPid !== state.lastPlayerId) {
      if (state.lastPlayerId !== null) sfxShuffle();
      state.lastPlayerId = curPid;
      state.lastTickSecond = null;
    }

    // Smart re-render: avoid destroying focused lobby name input
    if (prev && prev.status === "lobby" && snap.status === "lobby") {
      const active = document.activeElement;
      if (active && active.id === "lobbyNameInput") {
        updateLobbyOwnersOnly(snap);
        return;
      }
    }

    // Skip full re-render on identical auction tick to keep buttons rock-steady
    if (
      prev &&
      prev.status === "auction" &&
      snap.status === "auction" &&
      prev.currentIndex === snap.currentIndex &&
      prev.bidResetSeq === snap.bidResetSeq &&
      prev.inIntermission === snap.inIntermission &&
      prev.paused === snap.paused &&
      (prev.currentPlayer?.id ?? null) === (snap.currentPlayer?.id ?? null) &&
      prev.sold.length === snap.sold.length &&
      prev.currentBid === snap.currentBid &&
      prev.currentBidderTeam === snap.currentBidderTeam
    ) {
      updateLiveClock();
      return;
    }

    render();
    if (snap.status === "auction") updateLiveClock();
  }

  function updateLobbyOwnersOnly(snap) {
    const list = document.getElementById("lobbyOwnerList");
    if (list) list.innerHTML = renderLobbyOwnerRows(snap);
    const picker = document.getElementById("lobbyTeamPicker");
    if (picker) {
      picker.innerHTML = renderTeamPickerHtml(state.lobbySelected, buildAvailability(snap), "lobby-team");
    }
  }

  // ---- High-frequency 100ms Clock Update ---------------------------------
  function updateLiveClock() {
    const snap = state.snap;
    if (!snap || snap.status !== "auction") return;
    const timerMs = snap.timerMs || 20000;
    const now = serverNow();
    const rawRemaining = snap.paused
      ? (snap.pausedRemainingMs ?? timerMs)
      : (snap.deadline ? snap.deadline - now : 0);
    const inIntermission = !snap.paused && rawRemaining > timerMs;
    const displayMs = Math.max(0, Math.min(timerMs, rawRemaining));
    const seconds = Math.ceil(displayMs / 1000);
    const fraction = displayMs / timerMs;

    const ring = document.getElementById("timerArc");
    const num = document.getElementById("timerNum");
    const lbl = document.getElementById("timerLbl");
    const wrap = document.getElementById("timerWrap");
    const resetPill = document.getElementById("resetBadge");

    if (ring && num && lbl && wrap) {
      const r = 54;
      const c = 2 * Math.PI * r;
      const color = snap.paused || inIntermission
        ? "#64748b"
        : fraction > 0.5
          ? "#34d399"
          : fraction > 0.25
            ? "#fbbf24"
            : "#fb7185";
      ring.setAttribute("stroke", color);
      ring.setAttribute("stroke-dashoffset", String(c * (1 - (inIntermission ? 1 : fraction))));
      num.style.color = color;
      num.textContent = snap.paused ? "II" : inIntermission ? "…" : String(seconds);
      lbl.textContent = snap.paused ? "paused" : inIntermission ? "shuffling" : "seconds";

      wrap.classList.toggle("danger", !snap.paused && !inIntermission && fraction <= 0.25 && displayMs > 0);
      wrap.classList.toggle("reset-flash", Date.now() < state.resetFlashUntil);
    }

    if (resetPill) {
      resetPill.style.display = Date.now() < state.resetFlashUntil ? "inline-flex" : "none";
    }

    // Countdown tick audio in last 5 seconds
    if (!snap.paused && !inIntermission && seconds > 0 && seconds <= 5 && seconds !== state.lastTickSecond) {
      state.lastTickSecond = seconds;
      sfxTick(seconds <= 3);
    }

    // Trigger immediate server refresh when intermission ends OR clock hits 0
    if (!snap.paused && snap.deadline) {
      if (snap.inIntermission && rawRemaining <= timerMs) {
        fetchSnapshot();
      } else if (rawRemaining <= 0 && state.expiredForDeadline !== snap.deadline) {
        state.expiredForDeadline = snap.deadline;
        fetchSnapshot();
      }
    }
  }

  // ---- Shared UI Builders ------------------------------------------------
  function buildAvailability(snap) {
    const out = {};
    for (const t of snap.teams) {
      out[t.code] = { takenBy: t.isAi ? null : (t.participantName || "Owner"), isYou: t.isYou };
    }
    return out;
  }

  function renderTeamPickerHtml(selectedCode, availability, attrName) {
    return state.config.teams.map((t) => {
      const info = availability?.[t.code];
      const taken = !!(info && info.takenBy && !info.isYou);
      const selected = selectedCode === t.code;
      const meta = info?.takenBy
        ? `<span class="team-pick-meta ${info.isYou ? "you" : "taken"}">${escapeHtml(info.isYou ? "Your Team" : info.takenBy)}</span>`
        : `<span class="team-pick-meta">${availability ? "Open (AI fills)" : t.short}</span>`;
      return `
        <button type="button" class="team-pick-card ${selected ? "selected" : ""}" ${taken ? "disabled" : ""} data-${attrName}="${t.code}">
          ${teamBadge(t.code, "md")}
          <span class="team-pick-name">${escapeHtml(t.name)}</span>
          ${meta}
        </button>
      `;
    }).join("");
  }

  function renderSquadHtml(teamCode, sold, purse, compact = false) {
    const mine = sold.filter((s) => s.teamCode === teamCode);
    const spent = state.config.purseLakh - purse;
    const overseas = mine.filter((s) => s.isOverseas).length;
    if (mine.length === 0) {
      return `<div class="empty-note">No players bought yet.</div>`;
    }
    let html = "";
    if (!compact) {
      html += `
        <div class="squad-stats">
          <div class="squad-stat"><div class="squad-stat-lbl">Players</div><div class="squad-stat-val tabular">${mine.length}</div></div>
          <div class="squad-stat"><div class="squad-stat-lbl">Spent</div><div class="squad-stat-val tabular">${formatMoney(spent)}</div></div>
          <div class="squad-stat"><div class="squad-stat-lbl">Overseas</div><div class="squad-stat-val tabular">${overseas}</div></div>
        </div>
      `;
    }
    for (const role of ROLE_ORDER) {
      const grp = mine.filter((s) => s.role === role).sort((a, b) => (b.price || 0) - (a.price || 0));
      if (!grp.length) continue;
      html += `<div class="role-heading">${ROLE_LABEL[role]}s · ${grp.length}</div><ul class="squad-list">`;
      for (const s of grp) {
        html += `
          <li class="squad-row">
            <span style="overflow:hidden;text-overflow:ellipsis;white-space:nowrap">
              ${escapeHtml(s.playerName)}
              ${s.isWicketkeeper ? `<span style="color:#7dd3fc;font-size:0.7rem"> (WK)</span>` : ""}
              ${s.isOverseas ? `<span style="color:#d8b4fe;font-size:0.72rem"> ✈</span>` : ""}
            </span>
            <span class="squad-price tabular">${formatMoney(s.price)}</span>
          </li>
        `;
      }
      html += `</ul>`;
    }
    return html;
  }

  // ---- View: Home --------------------------------------------------------
  function renderHome() {
    const cfg = state.config;
    return `
      <main class="container anim-slide">
        <section class="hero">
          <span class="eyebrow-pill">₹120 Cr Purse · 10 IPL Franchises · 20s Hammer Reset</span>
          <h1 class="hero-title">Build your dream XI at the <span class="text-shimmer">Mega Auction</span></h1>
          <p class="hero-sub">
            ${cfg.totalPlayers} IPL stars shuffled blind — the next player's name stays hidden until the hammer drops.
            Every bid resets the 20-second clock. Outbid 9 ruthless AI owners or host a live room with your friends!
          </p>

          <div class="mode-grid">
            <a href="/play/ai" class="mode-card ai" data-nav="/play/ai">
              <div class="mode-watermark" aria-hidden="true">🤖</div>
              <span class="mode-tag">Solo Mode</span>
              <h2>Play with AI</h2>
              <p>Enter your name, pick one of the 10 IPL teams, and battle 9 smart AI franchise owners who value form, wicketkeepers, and squad balance.</p>
              <span class="mode-cta">Start AI Auction →</span>
            </a>

            <a href="/play/friends" class="mode-card friends" data-nav="/play/friends">
              <div class="mode-watermark" aria-hidden="true">👥</div>
              <span class="mode-tag">Multiplayer Rooms</span>
              <h2>Play with Friends</h2>
              <p>Create a private room, share the 6-character code or link, and let up to 10 friends pick teams. AI takes control of any unclaimed franchise.</p>
              <span class="mode-cta">Create Private Room →</span>
            </a>
          </div>

          <form id="joinCodeForm" class="join-bar" autocomplete="off">
            <input id="joinCodeInput" class="join-input" maxlength="8" placeholder="Have a room code? e.g. X7K9P2" />
            <button type="submit" class="btn btn-sky">Join Room</button>
          </form>
        </section>

        <div class="section-label">The Ten IPL Franchises</div>
        <div class="teams-strip">
          ${cfg.teams.map((t) => `
            <div class="team-chip">
              ${teamBadge(t.code, "md")}
              <span class="team-chip-name">${escapeHtml(t.name)}</span>
            </div>
          `).join("")}
        </div>

        <div class="features-grid">
          <div class="feature-card">
            <div class="feature-icon">🔀</div>
            <h4>Shuffled Mystery Pool</h4>
            <p>Players are shuffled in smart IPL sets or full random order. Next player names stay hidden until they hit the block.</p>
          </div>
          <div class="feature-card">
            <div class="feature-icon">⏱️</div>
            <h4>20s Hammer Reset</h4>
            <p>Every player gets 20 seconds. Whenever any team bids — human or AI — the clock flashes and resets back to 20s.</p>
          </div>
          <div class="feature-card">
            <div class="feature-icon">💰</div>
            <h4>Live Purse Deduction</h4>
            <p>₹120 Cr budget per team. Winning a player instantly deducts the price from the franchise purse with squad & overseas caps.</p>
          </div>
          <div class="feature-card">
            <div class="feature-icon">🧠</div>
            <h4>Smart AI Owners</h4>
            <p>AI teams manage reserves, chase marquee talent, jump-bid aggressively, and bid dramatically right before the hammer falls.</p>
          </div>
        </div>
      </main>
    `;
  }

  // ---- View: Setup (Play with AI / Play with Friends) --------------------
  function renderSetup(mode) {
    const isAi = mode === "ai";
    const pools = [
      { size: 0, title: "Mega Auction", sub: `All ${state.config.totalPlayers} players` },
      { size: 100, title: "Standard", sub: "Top 100 players" },
      { size: 50, title: "Quick Fire", sub: "Top 50 players" },
      { size: 25, title: "Blitz", sub: "Top 25 stars" },
    ];
    return `
      <main class="container-narrow anim-slide">
        <a href="/" class="back-link" data-nav="/">← Back to home</a>
        <span class="eyebrow-pill" style="${isAi ? "" : "border-color:rgba(56,189,248,0.4);background:rgba(56,189,248,0.12);color:#bae6fd"}">
          ${isAi ? "Solo Mode · 1 Human vs 9 AI" : "Multiplayer · Private Room"}
        </span>
        <h1 class="page-title">${isAi ? "Play with AI" : "Create a Room for Friends"}</h1>
        <p class="page-sub">
          ${isAi
            ? "Enter your name and pick your IPL franchise. The other 9 teams are run by smart AI owners — bidding starts instantly."
            : "Enter your name and claim your franchise. You'll get a 6-character room code to invite friends (AI fills unclaimed teams)."}
        </p>

        <div class="panel">
          <div class="field-group">
            <label class="field-label" for="setupNameInput">Your Name</label>
            <input id="setupNameInput" class="text-input" maxlength="24" value="${escapeHtml(state.name)}" placeholder="e.g. Rohit, Virat, Dhoni..." />
          </div>

          <div class="field-group">
            <label class="field-label">Select Your IPL Franchise (10 Teams)</label>
            <div class="team-picker-grid" id="setupTeamPicker">
              ${renderTeamPickerHtml(state.setupTeam, null, "setup-team")}
            </div>
          </div>

          <div class="field-group">
            <label class="field-label">Shuffle Order</label>
            <div class="option-grid-2">
              <button type="button" class="option-card ${state.setupShuffle === "sets" ? "selected" : ""}" data-shuffle="sets">
                <div class="option-title">🎯 Smart IPL Set Shuffle</div>
                <div class="option-sub">Shuffled marquee stars first, then shuffled batter, all-rounder & bowler sets</div>
              </button>
              <button type="button" class="option-card ${state.setupShuffle === "random" ? "selected" : ""}" data-shuffle="random">
                <div class="option-title">🎲 Full Random Shuffle</div>
                <div class="option-sub">Every player completely randomized in one mystery deck — pure chaos!</div>
              </button>
            </div>
          </div>

          <div class="field-group">
            <label class="field-label">Player Pool Size</label>
            <div class="option-grid-4">
              ${pools.map((p) => `
                <button type="button" class="option-card ${state.setupPool === p.size ? "selected" : ""}" data-pool="${p.size}">
                  <div class="option-title">${p.title}</div>
                  <div class="option-sub">${p.sub}</div>
                </button>
              `).join("")}
            </div>
          </div>

          ${state.setupError ? `<div class="error-box">${escapeHtml(state.setupError)}</div>` : ""}

          <button type="button" id="setupSubmitBtn" class="btn btn-gold btn-lg" ${state.setupBusy ? "disabled" : ""}>
            ${state.setupBusy
              ? "Setting up auction room…"
              : isAi
                ? "Enter Auction Room →"
                : "Create Room & Get Code →"}
          </button>
        </div>
      </main>
    `;
  }

  // ---- View: Lobby -------------------------------------------------------
  function renderLobbyOwnerRows(snap) {
    return snap.teams.map((t) => {
      const meta = state.teamMap[t.code];
      const tags = [];
      if (t.isHost) tags.push("Host");
      if (t.isYou) tags.push("You");
      return `
        <li class="owner-row ${t.isAi ? "" : "human"}">
          ${teamBadge(t.code, "sm")}
          <div style="flex:1;min-width:0">
            <div style="font-size:0.84rem;font-weight:800;white-space:nowrap;overflow:hidden;text-overflow:ellipsis">${escapeHtml(meta?.short || t.code)}</div>
            <div style="font-size:0.72rem;color:#94a3b8;white-space:nowrap;overflow:hidden;text-overflow:ellipsis">
              ${t.isAi ? "AI Owner" : escapeHtml(t.participantName || "Owner")}${tags.length ? " · " + tags.join(" · ") : ""}
            </div>
          </div>
          <span class="dot ${t.isAi ? "dot-ai" : "dot-live"}"></span>
        </li>
      `;
    }).join("");
  }

  function renderLobby(snap) {
    const humans = snap.teams.filter((t) => !t.isAi).length;
    const needsJoin = !snap.yourTeam || (state.lobbySelected && snap.yourTeam !== state.lobbySelected);
    return `
      <main class="container anim-slide">
        <a href="/" class="back-link" data-nav="/">← Leave lobby</a>
        <div class="lobby-layout">
          <div>
            <span class="eyebrow-pill" style="border-color:rgba(56,189,248,0.4);background:rgba(56,189,248,0.12);color:#bae6fd">
              Friends Lobby · Waiting to Start
            </span>
            <h1 class="page-title">Share the room code with friends</h1>
            <p class="page-sub">Each friend enters their name and picks an open franchise. Unclaimed teams are controlled by AI when the host starts.</p>

            <div class="room-code-banner">
              <div>
                <div style="font-size:0.68rem;font-weight:800;letter-spacing:0.2em;text-transform:uppercase;color:#94a3b8">Room Code</div>
                <div class="room-code-value">${escapeHtml(snap.code)}</div>
              </div>
              <div class="lobby-actions">
                <button type="button" class="btn btn-ghost" id="copyCodeBtn">Copy Code</button>
                <button type="button" class="btn btn-sky" id="copyLinkBtn">Copy Invite Link</button>
              </div>
            </div>

            <div class="panel">
              <div class="field-group">
                <label class="field-label" for="lobbyNameInput">Your Name</label>
                <input id="lobbyNameInput" class="text-input" style="max-width:380px" maxlength="24" value="${escapeHtml(state.name)}" placeholder="e.g. Virat" />
              </div>

              <div class="field-group">
                <label class="field-label">Pick Your Franchise</label>
                <div class="team-picker-grid" id="lobbyTeamPicker">
                  ${renderTeamPickerHtml(state.lobbySelected || snap.yourTeam, buildAvailability(snap), "lobby-team")}
                </div>
              </div>

              ${state.lobbyError ? `<div class="error-box">${escapeHtml(state.lobbyError)}</div>` : ""}

              <div style="display:flex;flex-wrap:wrap;gap:10px">
                ${needsJoin ? `
                  <button type="button" class="btn btn-gold" id="lobbyJoinBtn" ${state.lobbyBusy ? "disabled" : ""}>
                    ${snap.yourTeam ? "Switch Franchise" : "Join Room as Owner"}
                  </button>
                ` : ""}
                ${snap.isHost ? `
                  <button type="button" class="btn btn-emerald" id="lobbyStartBtn" ${state.lobbyBusy || !snap.yourTeam ? "disabled" : ""}>
                    Start Auction (${humans} ${humans === 1 ? "Owner" : "Owners"} + ${10 - humans} AI)
                  </button>
                ` : `
                  <div style="display:inline-flex;align-items:center;gap:8px;padding:10px 14px;font-size:0.88rem;color:#94a3b8">
                    <span class="dot dot-live"></span> Waiting for the host to start the auction…
                  </div>
                `}
              </div>
            </div>
          </div>

          <aside class="sidebar-card">
            <div class="sidebar-heading"><span>Franchise Owners</span><span>${humans}/10 Human</span></div>
            <ul class="owner-list" id="lobbyOwnerList">
              ${renderLobbyOwnerRows(snap)}
            </ul>
            <div class="rules-box">
              <strong style="color:#e2e8f0">Auction Rules</strong>
              <ul>
                <li>₹120 Cr starting purse per team</li>
                <li><strong>20-second clock</strong> — resets on every bid</li>
                <li>Next player's name is <strong>hidden</strong> until reveal</li>
                <li>Purse reduces instantly when bought</li>
                <li>Max 25 players · Max 8 overseas</li>
              </ul>
            </div>
          </aside>
        </div>
      </main>
    `;
  }

  // ---- View: Live Auction Board ------------------------------------------
  function renderAuctionBoard(snap) {
    const cfg = state.config;
    const you = snap.teams.find((t) => t.isYou) || null;
    const leader = snap.currentBidderTeam ? snap.teams.find((t) => t.code === snap.currentBidderTeam) : null;
    const player = snap.currentPlayer;
    const youLead = !!(you && snap.currentBidderTeam === you.code);
    const inIntermission = snap.inIntermission;
    const progress = snap.totalPlayers ? (snap.currentIndex / snap.totalPlayers) * 100 : 0;

    let disabledReason = null;
    if (!you) disabledReason = "You are spectating this auction";
    else if (snap.paused) disabledReason = "Auction is paused by host";
    else if (inIntermission || !player) disabledReason = "Next mystery player coming up…";
    else if (youLead) disabledReason = "You hold the highest bid";
    else if (snap.nextBid !== null && you.purse < snap.nextBid) disabledReason = "Not enough purse for next bid";
    else if (you.squadCount >= cfg.maxSquad) disabledReason = `Squad full (${cfg.maxSquad})`;
    else if (player.isOverseas && you.overseasCount >= cfg.maxOverseas) disabledReason = `Overseas limit reached (${cfg.maxOverseas})`;

    const purseRank = [...snap.teams].sort((a, b) => b.purse - a.purse);
    const lastResult = snap.lastResult;
    const lastTeam = lastResult?.teamCode ? state.teamMap[lastResult.teamCode] : null;
    const r = 54;
    const circumference = 2 * Math.PI * r;

    // Jump bid chips
    let jumpHtml = "";
    if (you && player && !disabledReason && snap.nextBid !== null) {
      const base = snap.currentBid ?? player.basePrice;
      const btns = cfg.jumpOptions.map((delta) => {
        const amt = base + delta;
        if (amt <= snap.nextBid || amt > you.purse || amt > snap.nextBid + cfg.maxJumpLakh) return "";
        return `<button type="button" class="jump-btn" data-bid-amt="${amt}">+${formatMoney(delta)} → ${formatMoney(amt)}</button>`;
      }).filter(Boolean);
      if (btns.length) {
        jumpHtml = `<div class="jump-row"><span class="jump-label">Jump bid</span>${btns.join("")}</div>`;
      }
    }

    // Center stage overlay (intermission SOLD/UNSOLD or PAUSED)
    let overlayHtml = "";
    if (inIntermission && lastResult) {
      overlayHtml = `
        <div class="stage-overlay">
          <div class="anim-pop">
            ${lastResult.teamCode ? `
              <div class="stamp-sold">SOLD!</div>
              <div class="overlay-player">${escapeHtml(lastResult.playerName)}</div>
              <div class="overlay-team">
                ${teamBadge(lastResult.teamCode, "lg")}
                <span>${escapeHtml(lastTeam?.name || lastResult.teamCode)}</span>
              </div>
              <div class="overlay-price tabular">${formatMoney(lastResult.price)}</div>
              ${lastResult.previousPurse !== null && lastResult.newPurse !== null ? `
                <div class="overlay-purse-drop tabular">
                  Purse: ${formatMoney(lastResult.previousPurse)} → <strong style="color:#6ee7b7">${formatMoney(lastResult.newPurse)}</strong>
                </div>
              ` : ""}
            ` : `
              <div class="stamp-unsold">UNSOLD</div>
              <div class="overlay-player">${escapeHtml(lastResult.playerName)}</div>
              <div style="color:#94a3b8;margin-top:8px">No franchise raised a paddle</div>
            `}
            <div class="overlay-hint">Shuffling next hidden player…</div>
          </div>
        </div>
      `;
    } else if (snap.paused) {
      overlayHtml = `
        <div class="stage-overlay">
          <div class="anim-pop">
            <div style="font-size:2.6rem;font-weight:900;color:#fbbf24">PAUSED</div>
            <p style="color:#cbd5e1;margin-top:8px">The host paused the 20-second auction clock.</p>
            ${snap.isHost ? `<button type="button" class="btn btn-emerald" id="overlayResumeBtn" style="margin-top:12px">▶ Resume Auction</button>` : ""}
          </div>
        </div>
      `;
    }

    // Right sidebar content
    let rightBody = "";
    if (state.rightTab === "bids") {
      if (!snap.recentBids.length) {
        rightBody = `<div class="empty-note">Waiting for the first paddle…</div>`;
      } else {
        rightBody = `<ul class="bid-feed">` + snap.recentBids.map((b, i) => {
          const t = snap.teams.find((x) => x.code === b.teamCode);
          const ownerLabel = t?.isAi ? (state.teamMap[b.teamCode]?.short || b.teamCode) : (t?.participantName || b.teamCode);
          return `
            <li class="bid-feed-item ${i === 0 ? "top anim-slide" : ""}">
              ${teamBadge(b.teamCode, "sm")}
              <span class="bid-feed-owner">${escapeHtml(ownerLabel)}</span>
              <span class="bid-feed-amt tabular">${formatMoney(b.amount)}</span>
            </li>
          `;
        }).join("") + `</ul>`;
      }
    } else if (state.rightTab === "squad") {
      rightBody = you
        ? renderSquadHtml(you.code, snap.sold, you.purse, false)
        : `<div class="empty-note">You are spectating.</div>`;
    } else {
      rightBody = snap.teams.map((t) => {
        const isOpen = state.openTeam === t.code;
        return `
          <div class="accordion-item">
            <button type="button" class="accordion-btn" data-acc-team="${t.code}">
              ${teamBadge(t.code, "sm")}
              <span style="flex:1;font-weight:800">${escapeHtml(state.teamMap[t.code]?.short || t.code)}</span>
              <span class="tabular" style="color:#94a3b8;font-size:0.72rem">${t.squadCount} · ${formatMoney(t.purse)}</span>
              <span style="color:#64748b">${isOpen ? "▾" : "▸"}</span>
            </button>
            ${isOpen ? `<div class="accordion-body">${renderSquadHtml(t.code, snap.sold, t.purse, true)}</div>` : ""}
          </div>
        `;
      }).join("");
    }

    return `
      <main class="container">
        <div class="auction-topbar">
          <div style="display:flex;align-items:center;gap:8px">
            <span style="color:#94a3b8">Room</span>
            <span style="font-family:ui-monospace,monospace;font-weight:900;letter-spacing:0.2em;color:#fbbf24">${escapeHtml(snap.code)}</span>
            <span class="pill-badge">${snap.mode === "ai" ? "vs AI" : "Friends"}</span>
            <span class="pill-badge">${snap.shuffleMode === "random" ? "🎲 Random Shuffle" : "🎯 Set Shuffle"}</span>
          </div>
          <div style="display:flex;align-items:center;gap:8px">
            <span style="color:#94a3b8">Player</span>
            <strong class="tabular">${Math.min(snap.currentIndex + 1, snap.totalPlayers)} / ${snap.totalPlayers}</strong>
          </div>
          <div class="progress-track"><div class="progress-fill" style="width:${progress}%"></div></div>
          ${you ? `
            <div style="display:flex;align-items:center;gap:8px">
              <span style="color:#94a3b8">Your Purse</span>
              ${teamBadge(you.code, "sm")}
              <strong class="tabular" style="color:#6ee7b7">${formatMoney(you.purse)}</strong>
            </div>
          ` : `<span class="pill-badge pill-wk">Spectating</span>`}
        </div>

        <div class="auction-grid">
          <!-- Left: Franchise Purses -->
          <aside class="sidebar-card left-col">
            <div class="sidebar-heading"><span>Franchise Purses</span><span>₹120 Cr Start</span></div>
            <ul class="purse-list">
              ${purseRank.map((t) => {
                const info = state.teamMap[t.code];
                const leading = snap.currentBidderTeam === t.code;
                const pct = Math.max(0, Math.min(100, (t.purse / cfg.purseLakh) * 100));
                return `
                  <li class="purse-item ${leading ? "leading" : t.isYou ? "you" : ""}">
                    <div class="purse-row">
                      ${teamBadge(t.code, "sm")}
                      <div class="purse-info">
                        <div class="purse-name">
                          ${escapeHtml(info?.short || t.code)}
                          ${t.isYou ? `<span class="you-tag">YOU</span>` : ""}
                        </div>
                        <div class="purse-owner">${t.isAi ? "AI Owner" : escapeHtml(t.participantName || "Owner")}</div>
                      </div>
                      <div class="purse-right">
                        <div class="purse-amount tabular">${formatMoney(t.purse)}</div>
                        <div class="purse-squad tabular">${t.squadCount}/${cfg.maxSquad} · ✈ ${t.overseasCount}</div>
                      </div>
                    </div>
                    <div class="purse-bar-track">
                      <div class="purse-bar-fill" style="width:${pct}%;background:${info?.primary || "#fbbf24"}"></div>
                    </div>
                  </li>
                `;
              }).join("")}
            </ul>
          </aside>

          <!-- Center: Current Player & Mystery Vault -->
          <section class="stage-col">
            <div class="stage-card">
              ${overlayHtml}

              ${player ? `
                <div class="anim-shuffle" key="${player.id}">
                  <div class="stage-header">
                    <div style="flex:1;min-width:0">
                      <div class="stage-pills">
                        <span class="pill-badge">${ROLE_LABEL[player.role]}</span>
                        ${player.isWicketkeeper ? `<span class="pill-badge pill-wk">🧤 Wicketkeeper</span>` : ""}
                        ${player.isOverseas ? `<span class="pill-badge pill-os">✈ Overseas</span>` : ""}
                        ${player.rating >= 94 ? `<span class="pill-badge pill-marquee">★ Marquee</span>` : ""}
                        <span id="resetBadge" class="pill-badge pill-reset" style="display:none">↻ Timer Reset 20s!</span>
                      </div>
                      <h1 class="player-name">${escapeHtml(player.name)}</h1>
                      <div class="player-meta">
                        <span>Base price <strong class="tabular">${formatMoney(player.basePrice)}</strong></span>
                        <span class="rating-chip">
                          Form <strong class="tabular">${player.rating}</strong>
                          <span class="rating-dots"><span class="rating-fill" style="width:${player.rating}%"></span></span>
                        </span>
                      </div>
                    </div>

                    <div id="timerWrap" class="timer-wrap">
                      <svg class="timer-svg" viewBox="0 0 120 120">
                        <circle cx="60" cy="60" r="${r}" fill="none" stroke="rgba(255,255,255,0.09)" stroke-width="10"></circle>
                        <circle id="timerArc" cx="60" cy="60" r="${r}" fill="none" stroke="#34d399" stroke-width="10"
                          stroke-linecap="round" stroke-dasharray="${circumference}" stroke-dashoffset="0"
                          style="transition:stroke-dashoffset 0.1s linear, stroke 0.25s"></circle>
                      </svg>
                      <div class="timer-center">
                        <span id="timerNum" class="timer-num tabular" style="color:#34d399">20</span>
                        <span id="timerLbl" class="timer-lbl">seconds</span>
                      </div>
                    </div>
                  </div>

                  <div class="bid-boxes">
                    <div class="bid-box">
                      <div class="bid-box-label">Current Bid</div>
                      <div class="bid-amount tabular">${snap.currentBid !== null ? formatMoney(snap.currentBid) : "—"}</div>
                      <div class="bid-sub tabular">
                        ${snap.currentBid === null ? `Opens at ${formatMoney(player.basePrice)}` : `Next bid ${formatMoney(snap.nextBid)}`}
                      </div>
                    </div>
                    <div class="bid-box">
                      <div class="bid-box-label">Highest Bidder</div>
                      ${leader ? `
                        <div class="leader-box">
                          ${teamBadge(leader.code, "lg")}
                          <div>
                            <div class="leader-team">${escapeHtml(state.teamMap[leader.code]?.name || leader.code)}</div>
                            <div class="leader-owner">
                              ${leader.isAi ? "AI Owner" : escapeHtml(leader.participantName || "Owner")}
                              ${leader.isYou ? ` <span class="you-tag">YOU</span>` : ""}
                            </div>
                          </div>
                        </div>
                      ` : `<div style="margin-top:14px;font-size:1.05rem;font-weight:700;color:#64748b">No bids yet — open the bidding!</div>`}
                    </div>
                  </div>

                  <div class="bid-action-area">
                    <button type="button" id="mainBidBtn" class="bid-btn ${youLead ? "leading-state" : ""}" ${disabledReason || state.bidding ? "disabled" : ""}>
                      ${youLead ? "You're Leading ✓" : state.bidding ? "Placing Bid…" : `Raise Paddle · Bid ${formatMoney(snap.nextBid)}`}
                    </button>
                    ${jumpHtml}
                    <div class="bid-footer">
                      <span>${disabledReason ? escapeHtml(disabledReason) : "Press Space or B to bid · Every bid resets clock to 20s"}</span>
                      ${you ? `<span class="tabular">Purse ${formatMoney(you.purse)} · Squad ${you.squadCount}/${cfg.maxSquad} · ✈ ${you.overseasCount}/${cfg.maxOverseas}</span>` : ""}
                    </div>
                  </div>
                </div>
              ` : `
                <div style="min-height:360px;display:flex;flex-direction:column;align-items:center;justify-content:center;text-align:center">
                  <div style="font-size:2.6rem">🔒</div>
                  <h2 style="margin:12px 0 0;font-size:1.6rem;font-weight:900">Next Player Hidden</h2>
                  <p style="color:#94a3b8;margin-top:6px">Shuffling the deck… revealing in a moment.</p>
                </div>
              `}
            </div>

            ${snap.isHost ? `
              <div class="controls-strip">
                <button type="button" class="btn btn-ghost btn-sm" id="pauseToggleBtn">
                  ${snap.paused ? "▶ Resume" : "⏸ Pause"}
                </button>
                <button type="button" class="btn btn-ghost btn-sm" id="dropHammerBtn" title="Skip remaining 20s timer and sell/unsell current player">
                  🔨 Drop Hammer Now
                </button>
                <button type="button" class="btn btn-danger btn-sm" id="finishEarlyBtn">
                  End Auction & Results
                </button>
              </div>
            ` : ""}

            <!-- Mystery Next Players (STRICTLY HIDDEN) -->
            ${snap.remainingHidden > 0 ? `
              <div class="mystery-card">
                <div class="mystery-header">
                  <div class="mystery-title">🔒 Upcoming Players — Names Hidden</div>
                  <span class="pill-badge pill-hidden tabular">${snap.remainingHidden} left in deck</span>
                </div>
                <div class="mystery-grid">
                  ${snap.upcomingHidden.map((slot) => `
                    <div class="mystery-slot">
                      <div class="mystery-slot-num tabular">#${slot.slot}</div>
                      <div class="mystery-slot-lock" aria-hidden="true">🔒</div>
                      <div class="mystery-slot-blurred"></div>
                      <div class="mystery-slot-label">Hidden</div>
                    </div>
                  `).join("")}
                </div>
              </div>
            ` : ""}
          </section>

          <!-- Right: Live Bids & Squads -->
          <aside class="sidebar-card right-col">
            <div class="tabs">
              <button type="button" class="tab-btn ${state.rightTab === "bids" ? "active" : ""}" data-tab="bids">Live Bids</button>
              <button type="button" class="tab-btn ${state.rightTab === "squad" ? "active" : ""}" data-tab="squad">My Squad</button>
              <button type="button" class="tab-btn ${state.rightTab === "all" ? "active" : ""}" data-tab="all">All Squads</button>
            </div>
            <div class="tab-body">${rightBody}</div>
          </aside>
        </div>
      </main>
    `;
  }

  // ---- View: Results -----------------------------------------------------
  function renderResults(snap) {
    const soldOnly = snap.sold.filter((s) => s.teamCode && s.price);
    const unsold = snap.sold.filter((s) => !s.teamCode);
    const top = [...soldOnly].sort((a, b) => (b.price || 0) - (a.price || 0)).slice(0, 5);
    const totalSpent = soldOnly.reduce((acc, s) => acc + (s.price || 0), 0);

    const byStrength = [...snap.teams].map((t) => {
      const sq = snap.sold.filter((s) => s.teamCode === t.code);
      const strength = sq.reduce((acc, s) => acc + (s.rating || 0), 0);
      return { ...t, strength, count: sq.length };
    }).sort((a, b) => b.strength - a.strength);

    const you = snap.teams.find((t) => t.isYou);
    const yourRank = you ? byStrength.findIndex((t) => t.code === you.code) + 1 : null;

    return `
      <main class="container anim-slide">
        <section class="results-hero">
          <span class="eyebrow-pill">Auction Complete</span>
          <h1 class="page-title">The hammer has fallen for the last time</h1>
          <p class="page-sub tabular">${soldOnly.length} players sold · ${formatMoney(totalSpent)} spent · ${unsold.length} unsold</p>
          ${you && yourRank ? `
            <div class="rank-banner">
              ${teamBadge(you.code, "lg")}
              <div style="text-align:left">
                <div style="font-size:0.82rem;color:#cbd5e1">Your squad strength ranks</div>
                <div style="font-size:1.7rem;font-weight:900;color:#fbbf24">#${yourRank} of 10</div>
              </div>
            </div>
          ` : ""}
        </section>

        ${top.length ? `
          <div class="section-label" style="text-align:left;margin-top:26px">Most Expensive Buys</div>
          <div class="top-buys-grid">
            ${top.map((s, i) => `
              <div class="top-buy-card">
                <div style="font-size:0.7rem;font-weight:800;color:#64748b">#${i + 1}</div>
                <div style="margin-top:4px;font-weight:800;white-space:nowrap;overflow:hidden;text-overflow:ellipsis">${escapeHtml(s.playerName)}</div>
                <div style="margin-top:12px;display:flex;align-items:center;justify-content:space-between;gap:8px">
                  ${teamBadge(s.teamCode, "sm")}
                  <span class="tabular" style="font-weight:900;color:#fbbf24">${formatMoney(s.price)}</span>
                </div>
              </div>
            `).join("")}
          </div>
        ` : ""}

        <div class="section-label" style="text-align:left;margin-top:34px">Final Squads (Ranked by Strength)</div>
        <div class="squads-results-grid">
          ${byStrength.map((t, i) => {
            const info = state.teamMap[t.code];
            return `
              <div class="result-team-card ${t.isYou ? "you" : ""}">
                <div class="result-team-head" style="background:${info?.primary || "#334155"}2e">
                  <span style="font-size:1.35rem;font-weight:900;color:#94a3b8">#${i + 1}</span>
                  ${teamBadge(t.code, "md")}
                  <div style="flex:1;min-width:0">
                    <div style="font-weight:800;white-space:nowrap;overflow:hidden;text-overflow:ellipsis">${escapeHtml(info?.name || t.code)}</div>
                    <div style="font-size:0.74rem;color:#94a3b8">
                      ${t.isAi ? "AI Owner" : escapeHtml(t.participantName || "Owner")}${t.isYou ? " (You)" : ""} · ${t.count} players
                    </div>
                  </div>
                  <div style="text-align:right;font-size:0.74rem" class="tabular">
                    <div style="font-weight:800;color:#6ee7b7">${formatMoney(t.purse)} left</div>
                    <div style="color:#94a3b8">spent ${formatMoney(t.spent)}</div>
                  </div>
                </div>
                <div style="padding:12px">
                  ${renderSquadHtml(t.code, snap.sold, t.purse, true)}
                </div>
              </div>
            `;
          }).join("")}
        </div>

        ${unsold.length ? `
          <div class="section-label" style="text-align:left;margin-top:30px">Unsold Players (${unsold.length})</div>
          <div class="unsold-wrap">
            ${unsold.map((s) => `<span class="unsold-pill">${escapeHtml(s.playerName)}</span>`).join("")}
          </div>
        ` : ""}

        <div style="margin-top:38px;display:flex;flex-wrap:wrap;justify-content:center;gap:12px">
          <a href="/play/ai" class="btn btn-gold" data-nav="/play/ai">Play Again vs AI</a>
          <a href="/play/friends" class="btn btn-sky" data-nav="/play/friends">New Room with Friends</a>
          <a href="/" class="btn btn-ghost" data-nav="/">Home</a>
        </div>
      </main>
    `;
  }

  // ---- Main Render -------------------------------------------------------
  function render() {
    const root = document.getElementById("app");
    if (!root || !state.config) return;

    if (state.route === "/play/ai") {
      root.innerHTML = renderSetup("ai");
    } else if (state.route === "/play/friends") {
      root.innerHTML = renderSetup("friends");
    } else if (state.route.startsWith("/room/")) {
      if (state.roomError) {
        root.innerHTML = `
          <main class="container-narrow anim-slide" style="text-align:center;padding-top:64px">
            <div style="font-size:3rem">🏟️</div>
            <h1 class="page-title">Room Not Found</h1>
            <p class="page-sub">${escapeHtml(state.roomError)}</p>
            <div style="margin-top:24px"><a href="/" class="btn btn-gold" data-nav="/">Back to Home</a></div>
          </main>
        `;
      } else if (!state.snap) {
        root.innerHTML = `
          <main class="container-narrow" style="text-align:center;padding-top:80px">
            <p style="color:#94a3b8;font-size:1rem">Connecting to auction room <strong style="color:#fbbf24">${escapeHtml(state.roomCode)}</strong>…</p>
          </main>
        `;
      } else if (state.snap.status === "lobby") {
        root.innerHTML = renderLobby(state.snap);
      } else if (state.snap.status === "auction") {
        root.innerHTML = renderAuctionBoard(state.snap);
      } else {
        root.innerHTML = renderResults(state.snap);
      }
    } else {
      root.innerHTML = renderHome();
    }

    bindEvents();
  }

  // ---- Event Bindings ----------------------------------------------------
  async function placeBid(amount = null) {
    if (!state.snap || state.bidding) return;
    state.bidding = true;
    try {
      const body = amount !== null ? { token: state.token, amount } : { token: state.token };
      const snap = await api(`/api/rooms/${encodeURIComponent(state.snap.code)}/bid`, {
        method: "POST",
        body: JSON.stringify(body),
      });
      state.bidding = false;
      applySnapshot(snap);
    } catch (err) {
      state.bidding = false;
      showToast(err.message, "error");
      fetchSnapshot();
    }
  }

  function bindEvents() {
    // Join by code form on home
    const joinForm = document.getElementById("joinCodeForm");
    if (joinForm) {
      joinForm.onsubmit = (e) => {
        e.preventDefault();
        const code = (document.getElementById("joinCodeInput")?.value || "").trim().toUpperCase().replace(/[^A-Z0-9]/g, "");
        if (code.length < 4) {
          showToast("Enter a valid room code", "error");
          return;
        }
        navigate(`/room/${code}`);
      };
    }

    // Setup inputs
    const setupName = document.getElementById("setupNameInput");
    if (setupName) {
      setupName.oninput = (e) => {
        state.name = e.target.value;
        localStorage.setItem(NAME_KEY, state.name);
      };
    }
    document.querySelectorAll("[data-setup-team]").forEach((btn) => {
      btn.onclick = () => {
        state.setupTeam = btn.getAttribute("data-setup-team");
        state.setupError = null;
        render();
      };
    });
    document.querySelectorAll("[data-shuffle]").forEach((btn) => {
      btn.onclick = () => {
        state.setupShuffle = btn.getAttribute("data-shuffle");
        render();
      };
    });
    document.querySelectorAll("[data-pool]").forEach((btn) => {
      btn.onclick = () => {
        state.setupPool = Number(btn.getAttribute("data-pool"));
        render();
      };
    });
    const setupBtn = document.getElementById("setupSubmitBtn");
    if (setupBtn) {
      setupBtn.onclick = async () => {
        const mode = state.route === "/play/friends" ? "friends" : "ai";
        if (!state.name.trim()) {
          state.setupError = "Please enter your name first.";
          return render();
        }
        if (!state.setupTeam) {
          state.setupError = "Please select one of the 10 IPL teams.";
          return render();
        }
        state.setupBusy = true;
        state.setupError = null;
        render();
        try {
          const res = await api("/api/rooms", {
            method: "POST",
            body: JSON.stringify({
              mode,
              name: state.name.trim(),
              teamCode: state.setupTeam,
              token: state.token,
              poolSize: state.setupPool,
              shuffleMode: state.setupShuffle,
            }),
          });
          state.setupBusy = false;
          getAudio(); // unlock audio on user gesture
          navigate(`/room/${res.code}`);
        } catch (err) {
          state.setupBusy = false;
          state.setupError = err.message;
          render();
        }
      };
    }

    // Lobby controls
    const lobbyName = document.getElementById("lobbyNameInput");
    if (lobbyName) {
      lobbyName.oninput = (e) => {
        state.name = e.target.value;
        localStorage.setItem(NAME_KEY, state.name);
      };
    }
    document.querySelectorAll("[data-lobby-team]").forEach((btn) => {
      btn.onclick = () => {
        state.lobbySelected = btn.getAttribute("data-lobby-team");
        state.lobbyError = null;
        render();
      };
    });
    const copyCodeBtn = document.getElementById("copyCodeBtn");
    if (copyCodeBtn && state.snap) {
      copyCodeBtn.onclick = () => {
        navigator.clipboard?.writeText(state.snap.code);
        showToast(`Room code ${state.snap.code} copied!`, "success");
      };
    }
    const copyLinkBtn = document.getElementById("copyLinkBtn");
    if (copyLinkBtn && state.snap) {
      copyLinkBtn.onclick = () => {
        const url = makeInviteUrl(state.snap.code);
        navigator.clipboard?.writeText(url);
        showToast("Invite link copied!", "success");
      };
    }
    const lobbyJoinBtn = document.getElementById("lobbyJoinBtn");
    if (lobbyJoinBtn && state.snap) {
      lobbyJoinBtn.onclick = async () => {
        if (!state.name.trim()) { state.lobbyError = "Enter your name"; return render(); }
        if (!state.lobbySelected) { state.lobbyError = "Select an open franchise"; return render(); }
        state.lobbyBusy = true;
        state.lobbyError = null;
        render();
        try {
          const snap = await api(`/api/rooms/${encodeURIComponent(state.snap.code)}/join`, {
            method: "POST",
            body: JSON.stringify({ name: state.name.trim(), teamCode: state.lobbySelected, token: state.token }),
          });
          state.lobbyBusy = false;
          getAudio();
          showToast(`Joined as ${state.lobbySelected}!`, "success");
          applySnapshot(snap);
        } catch (err) {
          state.lobbyBusy = false;
          state.lobbyError = err.message;
          render();
        }
      };
    }
    const lobbyStartBtn = document.getElementById("lobbyStartBtn");
    if (lobbyStartBtn && state.snap) {
      lobbyStartBtn.onclick = async () => {
        state.lobbyBusy = true;
        render();
        try {
          const snap = await api(`/api/rooms/${encodeURIComponent(state.snap.code)}/start`, {
            method: "POST",
            body: JSON.stringify({ token: state.token }),
          });
          state.lobbyBusy = false;
          getAudio();
          applySnapshot(snap);
        } catch (err) {
          state.lobbyBusy = false;
          state.lobbyError = err.message;
          render();
        }
      };
    }

    // Auction controls
    const mainBidBtn = document.getElementById("mainBidBtn");
    if (mainBidBtn) mainBidBtn.onclick = () => placeBid(null);

    document.querySelectorAll("[data-bid-amt]").forEach((btn) => {
      btn.onclick = () => placeBid(Number(btn.getAttribute("data-bid-amt")));
    });
    document.querySelectorAll("[data-tab]").forEach((btn) => {
      btn.onclick = () => {
        state.rightTab = btn.getAttribute("data-tab");
        render();
      };
    });
    document.querySelectorAll("[data-acc-team]").forEach((btn) => {
      btn.onclick = () => {
        const code = btn.getAttribute("data-acc-team");
        state.openTeam = state.openTeam === code ? null : code;
        render();
      };
    });
    const pauseAction = async () => {
      try {
        const snap = await api(`/api/rooms/${encodeURIComponent(state.snap.code)}/pause`, {
          method: "POST",
          body: JSON.stringify({ token: state.token }),
        });
        applySnapshot(snap);
      } catch (err) { showToast(err.message, "error"); }
    };
    const pauseBtn = document.getElementById("pauseToggleBtn");
    if (pauseBtn) pauseBtn.onclick = pauseAction;
    const overlayResume = document.getElementById("overlayResumeBtn");
    if (overlayResume) overlayResume.onclick = pauseAction;

    const dropBtn = document.getElementById("dropHammerBtn");
    if (dropBtn && state.snap) {
      dropBtn.onclick = async () => {
        try {
          const snap = await api(`/api/rooms/${encodeURIComponent(state.snap.code)}/drop`, {
            method: "POST",
            body: JSON.stringify({ token: state.token }),
          });
          applySnapshot(snap);
        } catch (err) { showToast(err.message, "error"); }
      };
    }
    const finishBtn = document.getElementById("finishEarlyBtn");
    if (finishBtn && state.snap) {
      finishBtn.onclick = async () => {
        if (!confirm("End the auction now and jump to final squad results?")) return;
        try {
          const snap = await api(`/api/rooms/${encodeURIComponent(state.snap.code)}/finish`, {
            method: "POST",
            body: JSON.stringify({ token: state.token }),
          });
          applySnapshot(snap);
        } catch (err) { showToast(err.message, "error"); }
      };
    }
  }

  // Global navigation links
  document.addEventListener("click", (e) => {
    const a = e.target.closest("a[data-nav]");
    if (a) {
      e.preventDefault();
      navigate(a.getAttribute("data-nav"));
    }
  });

  // Sound toggle
  document.getElementById("soundToggle")?.addEventListener("click", () => {
    state.muted = !state.muted;
    localStorage.setItem(MUTE_KEY, state.muted ? "1" : "0");
    updateSoundBtn();
    if (!state.muted) sfxBid();
  });

  // Keyboard shortcuts: B or Space to bid
  window.addEventListener("keydown", (e) => {
    if (!state.snap || state.snap.status !== "auction") return;
    if (e.target instanceof HTMLInputElement || e.target instanceof HTMLTextAreaElement) return;
    if (e.key === "b" || e.key === "B" || e.key === " ") {
      const btn = document.getElementById("mainBidBtn");
      if (btn && !btn.disabled) {
        e.preventDefault();
        placeBid(null);
      }
    }
  });

  window.addEventListener("popstate", () => handleRoute(readCurrentRoute()));
  window.addEventListener("hashchange", () => {
    if (state.staticMode) handleRoute(readCurrentRoute());
  });

  // ---- Boot --------------------------------------------------------------
  async function boot() {
    updateSoundBtn();
    const forceStatic = window.location.hostname.endsWith("github.io") || window.location.protocol === "file:";
    try {
      let cfg;
      if (forceStatic && window.LocalAuctionEngine) {
        state.staticMode = true;
        cfg = window.LocalAuctionEngine.getConfig();
      } else {
        try {
          cfg = await api("/api/config");
        } catch (err) {
          if (!window.LocalAuctionEngine) throw err;
          state.staticMode = true;
          cfg = window.LocalAuctionEngine.getConfig();
        }
      }
      state.config = cfg;
      state.teamMap = Object.fromEntries(cfg.teams.map((t) => [t.code, t]));
      handleRoute(readCurrentRoute());
    } catch (err) {
      document.getElementById("app").innerHTML = `
        <main class="container-narrow" style="text-align:center;padding-top:80px">
          <h1>Could not connect to server</h1>
          <p class="page-sub">${escapeHtml(err.message)}</p>
        </main>
      `;
    }
  }

  boot();
})();

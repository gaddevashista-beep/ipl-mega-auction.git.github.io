/* Standalone Browser Auction Engine for GitHub Pages (zero backend required).
 * Mirrors auction.py exactly:
 * - 10 IPL franchises: GT, CSK, RCB, MI, KKR, RR, LSG, DC, PBKS, SRH
 * - 215 players from window.IPL_SEED_PLAYERS
 * - ₹120 Cr starting purse, max 25 squad, max 8 overseas
 * - 20-second timer per player (resets to 20s on every bid)
 * - Strictly hides next player names until revealed
 * - Smart AI bidding engine + Pause/Resume + Drop Hammer + Finish Early
 * - Play with Friends across devices via PeerJS WebRTC (lazy-loaded on demand)
 */
(() => {
  "use strict";

  const TEAMS = [
    { code: "GT", name: "Gujarat Titans", short: "Gujarat", primary: "#1B2133", secondary: "#C9A95C", text: "#ffffff" },
    { code: "CSK", name: "Chennai Super Kings", short: "Chennai", primary: "#F9CD05", secondary: "#0081E9", text: "#1a1a1a" },
    { code: "RCB", name: "Royal Challengers Bengaluru", short: "Bengaluru", primary: "#D5152C", secondary: "#2B2A29", text: "#ffffff" },
    { code: "MI", name: "Mumbai Indians", short: "Mumbai", primary: "#004BA0", secondary: "#D1AB3E", text: "#ffffff" },
    { code: "KKR", name: "Kolkata Knight Riders", short: "Kolkata", primary: "#3A225D", secondary: "#B3A123", text: "#ffffff" },
    { code: "RR", name: "Rajasthan Royals", short: "Rajasthan", primary: "#EA1A85", secondary: "#254AA5", text: "#ffffff" },
    { code: "LSG", name: "Lucknow Super Giants", short: "Lucknow", primary: "#00A8E0", secondary: "#A72056", text: "#ffffff" },
    { code: "DC", name: "Delhi Capitals", short: "Delhi", primary: "#0078BC", secondary: "#EF1B23", text: "#ffffff" },
    { code: "PBKS", name: "Punjab Kings", short: "Punjab", primary: "#DD1F2D", secondary: "#A7A9AC", text: "#ffffff" },
    { code: "SRH", name: "Sunrisers Hyderabad", short: "Hyderabad", primary: "#F26522", secondary: "#000000", text: "#ffffff" },
  ];

  const TEAM_MAP = Object.fromEntries(TEAMS.map((t) => [t.code, t]));
  const PURSE_LAKH = 12000;
  const TIMER_SECONDS = 20;
  const TIMER_MS = TIMER_SECONDS * 1000;
  const INTERMISSION_MS = 3200;
  const MAX_SQUAD = 25;
  const MIN_SQUAD = 18;
  const MAX_OVERSEAS = 8;
  const MAX_JUMP_LAKH = 500;
  const JUMP_OPTIONS = [25, 50, 100, 200];
  const ROLE_ORDER = ["BATTER", "ALL_ROUNDER", "BOWLER"];
  const ROLE_TARGET = { BATTER: 8, ALL_ROUNDER: 7, BOWLER: 8 };
  const CODE_ALPHABET = "ABCDEFGHJKLMNPQRSTUVWXYZ23456789";

  const PRICE_CURVE = [
    [40, 20], [50, 40], [60, 90], [65, 140], [70, 230], [75, 380],
    [80, 600], [85, 900], [88, 1150], [90, 1400], [92, 1650],
    [94, 1900], [96, 2200], [98, 2500], [100, 2800],
  ];

  const PEER_PREFIX = "ipl-mega-auc-v1-";
  const PEERJS_CDN = "https://unpkg.com/peerjs@1.5.4/dist/peerjs.min.js";

  function playersList() {
    return Array.isArray(window.IPL_SEED_PLAYERS) ? window.IPL_SEED_PLAYERS : [];
  }
  function playersById() {
    const map = {};
    for (const p of playersList()) map[p.id] = p;
    return map;
  }

  function rand(min, max) { return min + Math.random() * (max - min); }
  function shuffle(arr) {
    const a = [...arr];
    for (let i = a.length - 1; i > 0; i--) {
      const j = Math.floor(Math.random() * (i + 1));
      [a[i], a[j]] = [a[j], a[i]];
    }
    return a;
  }
  function randomCode(len = 6) {
    let s = "";
    for (let i = 0; i < len; i++) s += CODE_ALPHABET[Math.floor(Math.random() * CODE_ALPHABET.length)];
    return s;
  }
  function sanitizeName(name) {
    return String(name || "").trim().slice(0, 24) || "Owner";
  }
  function bidIncrement(currentBid) {
    if (currentBid < 100) return 10;
    if (currentBid < 200) return 20;
    if (currentBid < 500) return 25;
    if (currentBid < 1000) return 50;
    return 100;
  }
  function nextBidAmount(currentBid, basePrice) {
    if (currentBid === null || currentBid === undefined) return basePrice;
    return currentBid + bidIncrement(currentBid);
  }
  function expectedPrice(rating) {
    if (rating <= PRICE_CURVE[0][0]) return PRICE_CURVE[0][1];
    for (let i = 1; i < PRICE_CURVE.length; i++) {
      const [r1, p1] = PRICE_CURVE[i];
      if (rating <= r1) {
        const [r0, p0] = PRICE_CURVE[i - 1];
        return p0 + ((rating - r0) / (r1 - r0)) * (p1 - p0);
      }
    }
    return PRICE_CURVE[PRICE_CURVE.length - 1][1];
  }
  function emptySquad() {
    return { count: 0, overseas: 0, wk: 0, roles: { BATTER: 0, ALL_ROUNDER: 0, BOWLER: 0 } };
  }
  function computeSquads(room, byId) {
    const squads = {};
    for (const t of TEAMS) squads[t.code] = emptySquad();
    for (const rec of room.sold) {
      if (rec.teamCode && squads[rec.teamCode]) {
        const p = byId[rec.playerId];
        if (!p) continue;
        const s = squads[rec.teamCode];
        s.count += 1;
        if (p.isOverseas) s.overseas += 1;
        if (p.isWicketkeeper) s.wk += 1;
        s.roles[p.role] += 1;
      }
    }
    return squads;
  }
  function canTeamBuy(team, squad, player, amount) {
    if (team.purse < amount) return "Not enough purse left";
    if (squad.count >= MAX_SQUAD) return `Squad is full (${MAX_SQUAD} players)`;
    if (player.isOverseas && squad.overseas >= MAX_OVERSEAS) return `Overseas limit reached (${MAX_OVERSEAS})`;
    return null;
  }
  function computeAiCaps(player, teams, squads, remainingPlayers) {
    const caps = {};
    const vals = Object.values(teams);
    const avgPurse = Math.max(1, vals.reduce((s, t) => s + t.purse, 0) / Math.max(1, vals.length));
    for (const team of vals) {
      if (!team.isAi) continue;
      const squad = squads[team.code] || emptySquad();
      if (squad.count >= MAX_SQUAD) continue;
      if (player.isOverseas && squad.overseas >= MAX_OVERSEAS) continue;
      const needed = Math.max(0, MIN_SQUAD - squad.count);
      const reserve = Math.max(0, needed - 1) * 20;
      const available = team.purse - reserve;
      if (available < player.basePrice) continue;
      const desperate = needed > 0 && remainingPlayers <= needed * 3;
      const r = player.rating;
      const interestP = r >= 85 ? 0.92 : r >= 75 ? 0.72 : r >= 65 ? 0.5 : 0.36;
      const roleCount = squad.roles[player.role];
      const target = ROLE_TARGET[player.role];
      if (!desperate) {
        if (roleCount >= target + 2) continue;
        if (Math.random() > interestP) continue;
      }
      let need = 1;
      if (roleCount >= target) need = 0.6;
      else if (roleCount <= target / 2) need = 1.15;
      if (player.isWicketkeeper && squad.wk < 2) need *= 1.15;
      if (player.isOverseas && squad.overseas >= MAX_OVERSEAS - 1) need *= 0.8;
      const purseFactor = Math.min(1.35, Math.max(0.5, 0.55 + 0.45 * (team.purse / avgPurse)));
      let cap = Math.round(expectedPrice(player.rating) * need * purseFactor * rand(0.65, 1.28));
      if (desperate) cap = Math.max(cap, Math.min(available, player.basePrice * 2));
      cap = Math.min(cap, available);
      if (cap >= player.basePrice) caps[team.code] = cap;
    }
    return caps;
  }
  function aiDelayAfterBid() {
    return Math.random() < 0.12 ? Math.floor(rand(6000, 10500)) : Math.floor(rand(900, 3200));
  }
  function aiBidAmount(minAmount, cap) {
    const inc = bidIncrement(minAmount);
    const headroom = cap - minAmount;
    if (headroom >= inc * 6 && Math.random() < 0.55) {
      return Math.min(cap, minAmount + inc * (1 + Math.floor(Math.random() * 4)));
    }
    if (headroom >= inc * 3 && Math.random() < 0.35) {
      return Math.min(cap, minAmount + inc * (1 + Math.floor(Math.random() * 2)));
    }
    return minAmount;
  }
  function toPlayerDto(p) {
    return {
      id: p.id, name: p.name, role: p.role,
      isWicketkeeper: p.isWicketkeeper, isOverseas: p.isOverseas,
      basePrice: p.basePrice, rating: p.rating,
    };
  }
  function buildShuffledOrder(poolSize, shuffleMode) {
    let all = [...playersList()];
    if (poolSize > 0 && poolSize < all.length) {
      all = shuffle(all).sort((a, b) => b.rating - a.rating).slice(0, poolSize);
    }
    if (shuffleMode === "random") return shuffle(all).map((p) => p.id);
    const marquee = shuffle(all.filter((p) => p.rating >= 94));
    const rest = all.filter((p) => p.rating < 94);
    const groups = [];
    for (const role of ROLE_ORDER) groups.push(shuffle(rest.filter((p) => p.role === role && p.basePrice >= 100)));
    for (const role of ROLE_ORDER) groups.push(shuffle(rest.filter((p) => p.role === role && p.basePrice < 100)));
    return [...marquee, ...groups.flat()].map((p) => p.id);
  }

  // ---- Lazy PeerJS loader (only needed for online Friends rooms on GH Pages) ----
  let peerJsPromise = null;
  function loadPeerJs() {
    if (window.Peer) return Promise.resolve(window.Peer);
    if (!peerJsPromise) {
      peerJsPromise = new Promise((resolve, reject) => {
        const s = document.createElement("script");
        s.src = PEERJS_CDN;
        s.async = true;
        s.onload = () => resolve(window.Peer);
        s.onerror = () => {
          peerJsPromise = null;
          reject(new Error("Could not load multiplayer connector (PeerJS). Check your internet connection."));
        };
        document.head.appendChild(s);
      });
    }
    return peerJsPromise;
  }

  // ---- Local + P2P Engine -------------------------------------------------
  const rooms = {};
  const hostPeers = {};   // code -> { peer, conns: Set<DataConnection> }
  const guestConns = {};  // code -> { peer, conn, latestSnap, waiters }
  let bidSeq = 1;
  let soldSeq = 1;

  function loadPersistedAiRoom(code) {
    try {
      const raw = sessionStorage.getItem("ipl_local_room_" + code);
      if (!raw) return null;
      const room = JSON.parse(raw);
      rooms[code] = room;
      return room;
    } catch { return null; }
  }
  function persistRoom(room) {
    if (room.mode === "ai") {
      try { sessionStorage.setItem("ipl_local_room_" + room.code, JSON.stringify(room)); } catch {}
    }
  }

  function tickRoom(room, ts = Date.now()) {
    if (room.status !== "auction" || room.paused) return false;
    const byId = playersById();
    if (room.currentIndex >= room.playerOrder.length) {
      room.status = "finished";
      room.deadline = null;
      room.nextAiBidAt = null;
      room.updatedAt = ts;
      return true;
    }
    const currentId = room.playerOrder[room.currentIndex];
    const deadline = room.deadline || 0;

    if (ts >= deadline) {
      const soldTo = room.currentBidderTeam;
      const price = soldTo ? room.currentBid : null;
      const player = byId[currentId];
      let prevPurse = null, newPurse = null;
      if (soldTo && price !== null) {
        prevPurse = room.teams[soldTo].purse;
        newPurse = Math.max(0, prevPurse - price);
        room.teams[soldTo].purse = newPurse;
      }
      room.sold.push({
        id: soldSeq++,
        playerId: currentId, playerName: player.name, role: player.role,
        isOverseas: player.isOverseas, isWicketkeeper: player.isWicketkeeper,
        rating: player.rating, teamCode: soldTo, price, soldAt: ts,
      });
      room.lastResult = {
        playerId: currentId, playerName: player.name, teamCode: soldTo,
        price, previousPurse: prevPurse, newPurse, at: ts,
      };
      const nextIndex = room.currentIndex + 1;
      if (nextIndex >= room.playerOrder.length) {
        room.status = "finished";
        room.currentIndex = nextIndex;
        room.currentBid = null;
        room.currentBidderTeam = null;
        room.deadline = null;
        room.nextAiBidAt = null;
        room.aiCaps = {};
        room.bids = [];
        room.updatedAt = ts;
        persistRoom(room);
        return true;
      }
      const nextPlayer = byId[room.playerOrder[nextIndex]];
      const squads = computeSquads(room, byId);
      const caps = computeAiCaps(nextPlayer, room.teams, squads, room.playerOrder.length - nextIndex);
      room.currentIndex = nextIndex;
      room.currentBid = null;
      room.currentBidderTeam = null;
      room.bids = [];
      room.deadline = ts + INTERMISSION_MS + TIMER_MS;
      room.aiCaps = caps;
      room.nextAiBidAt = Object.keys(caps).length ? ts + INTERMISSION_MS + Math.floor(rand(1100, 3600)) : null;
      room.updatedAt = ts;
      persistRoom(room);
      return true;
    }

    if (deadline - ts > TIMER_MS) return false;

    if (room.nextAiBidAt !== null && ts >= room.nextAiBidAt) {
      const player = byId[currentId];
      const amount = nextBidAmount(room.currentBid, player.basePrice);
      const squads = computeSquads(room, byId);
      const candidates = Object.values(room.teams).filter((t) => {
        if (!t.isAi || t.code === room.currentBidderTeam) return false;
        const cap = room.aiCaps[t.code];
        if (!cap || cap < amount) return false;
        return canTeamBuy(t, squads[t.code], player, amount) === null;
      });
      if (!candidates.length) {
        room.nextAiBidAt = null;
        return false;
      }
      const weights = candidates.map((t) => room.aiCaps[t.code] - amount + 50);
      let roll = Math.random() * weights.reduce((a, b) => a + b, 0);
      let chosen = candidates[0];
      for (let i = 0; i < candidates.length; i++) {
        roll -= weights[i];
        if (roll <= 0) { chosen = candidates[i]; break; }
      }
      const finalAmt = aiBidAmount(amount, Math.min(room.aiCaps[chosen.code], chosen.purse));
      room.bids.unshift({ id: bidSeq++, playerId: currentId, teamCode: chosen.code, amount: finalAmt, createdAt: ts });
      room.bids = room.bids.slice(0, 16);
      room.currentBid = finalAmt;
      room.currentBidderTeam = chosen.code;
      room.deadline = ts + TIMER_MS; // RESET 20s TIMER
      room.bidResetSeq += 1;
      room.nextAiBidAt = ts + aiDelayAfterBid();
      room.updatedAt = ts;
      persistRoom(room);
      return true;
    }
    return false;
  }

  function buildSnapshot(room, token, ts = Date.now()) {
    const byId = playersById();
    const squads = computeSquads(room, byId);
    const currentPlayer =
      room.status === "auction" && room.currentIndex < room.playerOrder.length
        ? toPlayerDto(byId[room.playerOrder[room.currentIndex]])
        : null;
    const inIntermission = Boolean(room.deadline && !room.paused && (room.deadline - ts) > TIMER_MS);
    const remainingHidden =
      room.status === "auction" ? Math.max(0, room.playerOrder.length - room.currentIndex - 1) : 0;
    const upcomingHidden = Array.from({ length: Math.min(5, remainingHidden) }, (_, i) => ({
      slot: room.currentIndex + i + 2,
      hidden: true,
    }));
    const yourTeam = Object.values(room.teams).find((t) => t.participantToken === token && !t.isAi)?.code || null;

    return {
      code: room.code,
      mode: room.mode,
      status: room.status,
      shuffleMode: room.shuffleMode,
      poolSize: room.poolSize,
      isHost: Boolean(token && room.hostToken === token),
      yourTeam,
      serverTime: ts,
      deadline: room.deadline,
      paused: room.paused,
      pausedRemainingMs: room.pausedRemainingMs,
      timerSeconds: TIMER_SECONDS,
      timerMs: TIMER_MS,
      bidResetSeq: room.bidResetSeq,
      currentIndex: room.currentIndex,
      totalPlayers: room.playerOrder.length,
      remainingHidden,
      upcomingHidden,
      inIntermission,
      currentPlayer: inIntermission ? null : currentPlayer,
      currentBid: room.currentBid,
      currentBidderTeam: room.currentBidderTeam,
      nextBid: currentPlayer ? nextBidAmount(room.currentBid, currentPlayer.basePrice) : null,
      lastResult: room.lastResult,
      teams: TEAMS.map((m) => {
        const t = room.teams[m.code];
        const sq = squads[m.code];
        return {
          code: t.code, isAi: t.isAi, participantName: t.participantName,
          purse: t.purse, spent: PURSE_LAKH - t.purse,
          squadCount: sq.count, overseasCount: sq.overseas, wkCount: sq.wk,
          isYou: yourTeam === t.code,
          isHost: Boolean(t.participantToken && t.participantToken === room.hostToken),
        };
      }),
      sold: room.sold,
      recentBids: room.bids,
    };
  }

  function beginAuction(room, ts = Date.now()) {
    const byId = playersById();
    const order = buildShuffledOrder(room.poolSize, room.shuffleMode);
    room.playerOrder = order;
    room.currentIndex = 0;
    room.currentBid = null;
    room.currentBidderTeam = null;
    room.bids = [];
    room.status = "auction";
    room.paused = false;
    room.pausedRemainingMs = null;
    room.lastResult = null;
    room.bidResetSeq = 0;
    if (!order.length) {
      room.status = "finished";
      room.deadline = null;
      room.nextAiBidAt = null;
      room.aiCaps = {};
      return;
    }
    const first = byId[order[0]];
    const squads = computeSquads(room, byId);
    const caps = computeAiCaps(first, room.teams, squads, order.length);
    room.aiCaps = caps;
    room.deadline = ts + 1800 + TIMER_MS;
    room.nextAiBidAt = Object.keys(caps).length ? ts + 1800 + Math.floor(rand(1200, 3800)) : null;
    room.updatedAt = ts;
    persistRoom(room);
  }

  function handleLocalAction(room, action, payload) {
    const ts = Date.now();
    const byId = playersById();
    tickRoom(room, ts);

    if (action === "join") {
      if (room.status !== "lobby") throw new Error("The auction has already started");
      const tc = String(payload.teamCode || "").toUpperCase();
      if (!TEAM_MAP[tc]) throw new Error("Unknown team");
      const target = room.teams[tc];
      if (!target.isAi && target.participantToken !== payload.token) {
        throw new Error("That franchise is already taken by another player");
      }
      for (const t of Object.values(room.teams)) {
        if (t.participantToken === payload.token && t.code !== tc) {
          t.isAi = true; t.participantToken = null; t.participantName = null;
        }
      }
      target.isAi = false;
      target.participantToken = payload.token;
      target.participantName = sanitizeName(payload.name);
      room.updatedAt = ts;
      return buildSnapshot(room, payload.token, ts);
    }

    if (action === "start") {
      if (room.hostToken !== payload.token) throw new Error("Only the host can start the auction");
      if (room.status === "lobby") beginAuction(room, ts);
      return buildSnapshot(room, payload.token, ts);
    }

    if (action === "pause") {
      if (room.hostToken !== payload.token) throw new Error("Only the host can pause or resume");
      if (room.status !== "auction") throw new Error("Auction is not active");
      if (!room.paused) {
        room.pausedRemainingMs = Math.max(1000, (room.deadline || ts) - ts);
        room.paused = true;
        room.deadline = null;
      } else {
        room.deadline = ts + (room.pausedRemainingMs || TIMER_MS);
        room.paused = false;
        room.pausedRemainingMs = null;
        if (Object.keys(room.aiCaps).length) room.nextAiBidAt = ts + Math.floor(rand(900, 2600));
      }
      room.updatedAt = ts;
      persistRoom(room);
      return buildSnapshot(room, payload.token, ts);
    }

    if (action === "drop") {
      if (room.hostToken !== payload.token) throw new Error("Only the host can drop the hammer early");
      if (room.status !== "auction") throw new Error("Auction is not live");
      room.paused = false;
      room.pausedRemainingMs = null;
      room.deadline = ts;
      tickRoom(room, ts);
      return buildSnapshot(room, payload.token, ts);
    }

    if (action === "finish") {
      if (room.hostToken !== payload.token) throw new Error("Only the host can end the auction");
      room.status = "finished";
      room.deadline = null;
      room.paused = false;
      room.nextAiBidAt = null;
      room.updatedAt = ts;
      persistRoom(room);
      return buildSnapshot(room, payload.token, ts);
    }

    if (action === "bid") {
      if (room.status !== "auction") throw new Error("The auction is not live");
      if (room.paused) throw new Error("Auction is paused");
      if (!room.deadline || ts >= room.deadline) throw new Error("Too late — the hammer has fallen");
      if (room.deadline - ts > TIMER_MS) throw new Error("Next player is still entering the block");
      const team = Object.values(room.teams).find((t) => t.participantToken === payload.token && !t.isAi);
      if (!team) throw new Error("You are not registered as a team owner in this room");
      if (team.code === room.currentBidderTeam) throw new Error("You already hold the highest bid");
      const currentId = room.playerOrder[room.currentIndex];
      const player = byId[currentId];
      const minAmount = nextBidAmount(room.currentBid, player.basePrice);
      let amount = minAmount;
      if (payload.amount !== undefined && payload.amount !== null) {
        const req = Number(payload.amount);
        if (!Number.isInteger(req) || req % 5 !== 0) throw new Error("Bids must be in multiples of ₹5 L");
        if (req < minAmount) throw new Error("Bid is below the minimum next bid");
        if (req > minAmount + MAX_JUMP_LAKH) throw new Error("You can jump by at most ₹5 Cr in one bid");
        amount = req;
      }
      const squads = computeSquads(room, byId);
      const err = canTeamBuy(team, squads[team.code], player, amount);
      if (err) throw new Error(err);
      room.bids.unshift({ id: bidSeq++, playerId: currentId, teamCode: team.code, amount, createdAt: ts });
      room.bids = room.bids.slice(0, 16);
      room.currentBid = amount;
      room.currentBidderTeam = team.code;
      room.deadline = ts + TIMER_MS; // RESET 20s TIMER
      room.bidResetSeq += 1;
      room.nextAiBidAt = Object.keys(room.aiCaps).length ? ts + Math.floor(rand(950, 3800)) : null;
      room.updatedAt = ts;
      persistRoom(room);
      return buildSnapshot(room, payload.token, ts);
    }

    throw new Error("Unknown action");
  }

  // ---- P2P Hosting (Friends mode on GitHub Pages) -------------------------
  function broadcastRoom(room) {
    const entry = hostPeers[room.code];
    if (!entry) return;
    for (const c of entry.conns) {
      if (c.open) {
        const tok = c._iplToken || null;
        try { c.send({ type: "snap", snap: buildSnapshot(room, tok) }); } catch {}
      }
    }
  }

  async function openHostPeer(room) {
    const Peer = await loadPeerJs();
    return new Promise((resolve) => {
      const peer = new Peer(PEER_PREFIX + room.code);
      const conns = new Set();
      hostPeers[room.code] = { peer, conns };
      const timer = setTimeout(() => resolve(false), 6000);
      peer.on("open", () => { clearTimeout(timer); resolve(true); });
      peer.on("error", () => { clearTimeout(timer); resolve(false); });
      peer.on("connection", (conn) => {
        conns.add(conn);
        conn.on("data", (msg) => {
          if (!msg || typeof msg !== "object") return;
          if (msg.token) conn._iplToken = msg.token;
          if (msg.type === "state") {
            tickRoom(room);
            try { conn.send({ type: "snap", reqId: msg.reqId, snap: buildSnapshot(room, msg.token) }); } catch {}
          } else if (msg.type === "action") {
            try {
              const snap = handleLocalAction(room, msg.action, msg.payload || {});
              conn.send({ type: "snap", reqId: msg.reqId, snap });
              broadcastRoom(room);
            } catch (err) {
              conn.send({ type: "error", reqId: msg.reqId, error: err.message });
            }
          }
        });
        conn.on("close", () => conns.delete(conn));
      });
    });
  }

  async function ensureGuestConn(code) {
    const existing = guestConns[code];
    if (existing && existing.conn && existing.conn.open) return existing;
    const Peer = await loadPeerJs();
    return new Promise((resolve, reject) => {
      const peer = new Peer();
      const timeout = setTimeout(() => {
        try { peer.destroy(); } catch {}
        reject(new Error("Could not connect to room " + code + ". Make sure the host still has the room tab open."));
      }, 9000);
      peer.on("error", (e) => {
        clearTimeout(timeout);
        reject(new Error("Room connection failed: " + (e?.type || e?.message || "offline")));
      });
      peer.on("open", () => {
        const conn = peer.connect(PEER_PREFIX + code, { reliable: true });
        const rec = { peer, conn, waiters: new Map(), latestSnap: null };
        guestConns[code] = rec;
        conn.on("open", () => { clearTimeout(timeout); resolve(rec); });
        conn.on("error", () => { clearTimeout(timeout); reject(new Error("Could not reach host room " + code)); });
        conn.on("data", (msg) => {
          if (!msg) return;
          if (msg.type === "snap") rec.latestSnap = msg.snap;
          if (msg.reqId && rec.waiters.has(msg.reqId)) {
            const w = rec.waiters.get(msg.reqId);
            rec.waiters.delete(msg.reqId);
            clearTimeout(w.t);
            if (msg.type === "error") w.reject(new Error(msg.error));
            else w.resolve(msg.snap);
          }
        });
      });
    });
  }

  function guestRpc(code, msg) {
    return ensureGuestConn(code).then((rec) => new Promise((resolve, reject) => {
      const reqId = "r" + Math.random().toString(36).slice(2, 10);
      const t = setTimeout(() => {
        rec.waiters.delete(reqId);
        reject(new Error("Room request timed out"));
      }, 6000);
      rec.waiters.set(reqId, { resolve, reject, t });
      rec.conn.send({ ...msg, reqId });
    }));
  }

  // Background ticker inside host browser tab (every 200ms)
  setInterval(() => {
    const ts = Date.now();
    for (const room of Object.values(rooms)) {
      if (room.status === "auction" && !room.paused) {
        const changed = tickRoom(room, ts);
        if (changed && hostPeers[room.code]) broadcastRoom(room);
      }
    }
  }, 200);

  // ---- Public Adapter matching server.py HTTP routes ----------------------
  window.LocalAuctionEngine = {
    getConfig() {
      return {
        teams: TEAMS,
        purseLakh: PURSE_LAKH,
        timerSeconds: TIMER_SECONDS,
        maxSquad: MAX_SQUAD,
        minSquad: MIN_SQUAD,
        maxOverseas: MAX_OVERSEAS,
        maxJumpLakh: MAX_JUMP_LAKH,
        jumpOptions: JUMP_OPTIONS,
        totalPlayers: playersList().length,
        staticMode: true,
      };
    },
    async createRoom({ mode, name, teamCode, token, poolSize = 0, shuffleMode = "sets" }) {
      const tc = String(teamCode || "").toUpperCase();
      if (!TEAM_MAP[tc]) throw new Error("Please select a valid IPL team");
      const code = randomCode(6);
      const ts = Date.now();
      const teams = {};
      for (const t of TEAMS) {
        const isOwner = t.code === tc;
        teams[t.code] = {
          code: t.code, isAi: !isOwner,
          participantToken: isOwner ? token : null,
          participantName: isOwner ? sanitizeName(name) : null,
          purse: PURSE_LAKH,
        };
      }
      const room = {
        code, mode: mode === "friends" ? "friends" : "ai", status: "lobby",
        hostToken: token, poolSize: Number(poolSize) || 0,
        shuffleMode: shuffleMode === "random" ? "random" : "sets",
        playerOrder: [], currentIndex: 0, currentBid: null, currentBidderTeam: null,
        deadline: null, paused: false, pausedRemainingMs: null, nextAiBidAt: null,
        aiCaps: {}, lastResult: null, teams, sold: [], bids: [], bidResetSeq: 0,
        createdAt: ts, updatedAt: ts,
      };
      rooms[code] = room;
      if (room.mode === "ai") beginAuction(room, ts);
      else await openHostPeer(room);
      return { code, snapshot: buildSnapshot(room, token, ts) };
    },
    async getState(code, token) {
      const c = code.toUpperCase();
      const room = rooms[c] || loadPersistedAiRoom(c);
      if (room) {
        tickRoom(room);
        return buildSnapshot(room, token);
      }
      return guestRpc(c, { type: "state", token });
    },
    async action(code, actionName, payload) {
      const c = code.toUpperCase();
      const room = rooms[c] || loadPersistedAiRoom(c);
      if (room) {
        const snap = handleLocalAction(room, actionName, payload);
        if (hostPeers[c]) broadcastRoom(room);
        return snap;
      }
      return guestRpc(c, { type: "action", action: actionName, payload });
    },
  };
})();

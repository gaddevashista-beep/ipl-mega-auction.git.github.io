"""Thread-safe IPL Mega Auction engine ported from the uploaded Next.js source.

Key rules implemented:
- 10 IPL franchises: GT, CSK, RCB, MI, KKR, RR, LSG, DC, PBKS, SRH
- ₹120 Cr (12,000 lakh) starting purse per franchise
- 20-second countdown timer per player (resets to 20s on every human or AI bid)
- Player shuffling (smart set shuffle or full random shuffle)
- Next player name is strictly HIDDEN server-side until that player enters the block
- When a team buys a player, its purse is reduced by the final bid price
- Play with AI mode (solo vs 9 AI owners) & Play with Friends mode (room code lobby)
"""

from __future__ import annotations

import random
import threading
import time
from typing import Any

from players_data import SEED_PLAYERS

# ---- Constants ------------------------------------------------------------
TEAMS: list[dict[str, str]] = [
    {"code": "GT", "name": "Gujarat Titans", "short": "Gujarat", "primary": "#1B2133", "secondary": "#C9A95C", "text": "#ffffff"},
    {"code": "CSK", "name": "Chennai Super Kings", "short": "Chennai", "primary": "#F9CD05", "secondary": "#0081E9", "text": "#1a1a1a"},
    {"code": "RCB", "name": "Royal Challengers Bengaluru", "short": "Bengaluru", "primary": "#D5152C", "secondary": "#2B2A29", "text": "#ffffff"},
    {"code": "MI", "name": "Mumbai Indians", "short": "Mumbai", "primary": "#004BA0", "secondary": "#D1AB3E", "text": "#ffffff"},
    {"code": "KKR", "name": "Kolkata Knight Riders", "short": "Kolkata", "primary": "#3A225D", "secondary": "#B3A123", "text": "#ffffff"},
    {"code": "RR", "name": "Rajasthan Royals", "short": "Rajasthan", "primary": "#EA1A85", "secondary": "#254AA5", "text": "#ffffff"},
    {"code": "LSG", "name": "Lucknow Super Giants", "short": "Lucknow", "primary": "#00A8E0", "secondary": "#A72056", "text": "#ffffff"},
    {"code": "DC", "name": "Delhi Capitals", "short": "Delhi", "primary": "#0078BC", "secondary": "#EF1B23", "text": "#ffffff"},
    {"code": "PBKS", "name": "Punjab Kings", "short": "Punjab", "primary": "#DD1F2D", "secondary": "#A7A9AC", "text": "#ffffff"},
    {"code": "SRH", "name": "Sunrisers Hyderabad", "short": "Hyderabad", "primary": "#F26522", "secondary": "#000000", "text": "#ffffff"},
]

TEAM_MAP: dict[str, dict[str, str]] = {t["code"]: t for t in TEAMS}

PURSE_LAKH = 12000        # ₹120 Cr
TIMER_SECONDS = 20        # 20 seconds per player (resets on every bid)
TIMER_MS = TIMER_SECONDS * 1000
INTERMISSION_MS = 3200    # Pause after SOLD/UNSOLD to celebrate before next shuffle reveal
MAX_SQUAD = 25
MIN_SQUAD = 18
MAX_OVERSEAS = 8
MAX_JUMP_LAKH = 500       # Max ₹5 Cr above minimum next bid
JUMP_OPTIONS = [25, 50, 100, 200]
POOL_SIZES = (0, 100, 50, 25)
SHUFFLE_MODES = ("sets", "random")
ROLE_ORDER = ("BATTER", "ALL_ROUNDER", "BOWLER")
ROLE_TARGET = {"BATTER": 8, "ALL_ROUNDER": 7, "BOWLER": 8}

CODE_ALPHABET = "ABCDEFGHJKLMNPQRSTUVWXYZ23456789"

PLAYERS_BY_ID: dict[int, dict[str, Any]] = {p["id"]: p for p in SEED_PLAYERS}

PRICE_CURVE: list[tuple[int, int]] = [
    (40, 20),
    (50, 40),
    (60, 90),
    (65, 140),
    (70, 230),
    (75, 380),
    (80, 600),
    (85, 900),
    (88, 1150),
    (90, 1400),
    (92, 1650),
    (94, 1900),
    (96, 2200),
    (98, 2500),
    (100, 2800),
]


class AuctionError(Exception):
    def __init__(self, message: str, status: int = 400):
        super().__init__(message)
        self.message = message
        self.status = status


def now_ms() -> int:
    return int(time.time() * 1000)


def bid_increment(current_bid: int) -> int:
    if current_bid < 100:
        return 10
    if current_bid < 200:
        return 20
    if current_bid < 500:
        return 25
    if current_bid < 1000:
        return 50
    return 100


def next_bid_amount(current_bid: int | None, base_price: int) -> int:
    if current_bid is None:
        return base_price
    return current_bid + bid_increment(current_bid)


def expected_price(rating: int) -> float:
    if rating <= PRICE_CURVE[0][0]:
        return float(PRICE_CURVE[0][1])
    for i in range(1, len(PRICE_CURVE)):
        r1, p1 = PRICE_CURVE[i]
        if rating <= r1:
            r0, p0 = PRICE_CURVE[i - 1]
            t = (rating - r0) / (r1 - r0)
            return p0 + t * (p1 - p0)
    return float(PRICE_CURVE[-1][1])


def shuffle_list(items: list[Any]) -> list[Any]:
    out = list(items)
    random.shuffle(out)
    return out


def random_code(length: int = 6) -> str:
    return "".join(random.choice(CODE_ALPHABET) for _ in range(length))


def empty_squad() -> dict[str, Any]:
    return {
        "count": 0,
        "overseas": 0,
        "wk": 0,
        "roles": {"BATTER": 0, "ALL_ROUNDER": 0, "BOWLER": 0},
    }


def can_team_buy(team: dict[str, Any], squad: dict[str, Any], player: dict[str, Any], amount: int) -> str | None:
    if team["purse"] < amount:
        return "Not enough purse left"
    if squad["count"] >= MAX_SQUAD:
        return f"Squad is full ({MAX_SQUAD} players)"
    if player["isOverseas"] and squad["overseas"] >= MAX_OVERSEAS:
        return f"Overseas limit reached ({MAX_OVERSEAS})"
    return None


def compute_squads(room: dict[str, Any]) -> dict[str, dict[str, Any]]:
    squads = {t["code"]: empty_squad() for t in TEAMS}
    for rec in room["sold"]:
        code = rec["teamCode"]
        if code and code in squads:
            p = PLAYERS_BY_ID.get(rec["playerId"])
            if not p:
                continue
            s = squads[code]
            s["count"] += 1
            if p["isOverseas"]:
                s["overseas"] += 1
            if p["isWicketkeeper"]:
                s["wk"] += 1
            s["roles"][p["role"]] += 1
    return squads


def compute_ai_caps(
    player: dict[str, Any],
    teams: dict[str, dict[str, Any]],
    squads: dict[str, dict[str, Any]],
    remaining_players: int,
) -> dict[str, int]:
    caps: dict[str, int] = {}
    avg_purse = max(1.0, sum(t["purse"] for t in teams.values()) / max(1, len(teams)))

    for code, team in teams.items():
        if not team["isAi"]:
            continue
        squad = squads.get(code, empty_squad())
        if squad["count"] >= MAX_SQUAD:
            continue
        if player["isOverseas"] and squad["overseas"] >= MAX_OVERSEAS:
            continue

        needed = max(0, MIN_SQUAD - squad["count"])
        reserve = max(0, needed - 1) * 20
        available = team["purse"] - reserve
        if available < player["basePrice"]:
            continue

        desperate = needed > 0 and remaining_players <= needed * 3
        r = player["rating"]
        interest_p = 0.92 if r >= 85 else 0.72 if r >= 75 else 0.50 if r >= 65 else 0.36
        role_count = squad["roles"][player["role"]]
        target = ROLE_TARGET[player["role"]]
        if not desperate:
            if role_count >= target + 2:
                continue
            if random.random() > interest_p:
                continue

        need = 1.0
        if role_count >= target:
            need = 0.6
        elif role_count <= target / 2:
            need = 1.15
        if player["isWicketkeeper"] and squad["wk"] < 2:
            need *= 1.15
        if player["isOverseas"] and squad["overseas"] >= MAX_OVERSEAS - 1:
            need *= 0.8

        ratio = team["purse"] / avg_purse
        purse_factor = min(1.35, max(0.5, 0.55 + 0.45 * ratio))
        rnd = random.uniform(0.65, 1.28)

        cap = int(round(expected_price(player["rating"]) * need * purse_factor * rnd))
        if desperate:
            cap = max(cap, min(available, player["basePrice"] * 2))
        cap = min(cap, available)
        if cap >= player["basePrice"]:
            caps[code] = cap
    return caps


def ai_delay_after_bid() -> int:
    # Realistic quick paddles with occasional dramatic late bids within the 20s window.
    if random.random() < 0.12:
        return int(random.uniform(6000, 10500))
    return int(random.uniform(900, 3200))


def ai_bid_amount(min_amount: int, cap: int) -> int:
    inc = bid_increment(min_amount)
    headroom = cap - min_amount
    if headroom >= inc * 6 and random.random() < 0.55:
        steps = random.randint(1, 4)
        return min(cap, min_amount + inc * steps)
    if headroom >= inc * 3 and random.random() < 0.35:
        steps = random.randint(1, 2)
        return min(cap, min_amount + inc * steps)
    return min_amount


def to_player_dto(p: dict[str, Any]) -> dict[str, Any]:
    return {
        "id": p["id"],
        "name": p["name"],
        "role": p["role"],
        "isWicketkeeper": p["isWicketkeeper"],
        "isOverseas": p["isOverseas"],
        "basePrice": p["basePrice"],
        "rating": p["rating"],
    }


def sanitize_name(name: str) -> str:
    cleaned = (name or "").strip()[:24]
    return cleaned if cleaned else "Owner"


class AuctionManager:
    def __init__(self) -> None:
        self._lock = threading.RLock()
        self._rooms: dict[str, dict[str, Any]] = {}
        self._bid_seq = 1
        self._sold_seq = 1
        self._stop_event = threading.Event()
        self._ticker = threading.Thread(target=self._run_ticker, daemon=True)
        self._ticker.start()

    def _run_ticker(self) -> None:
        while not self._stop_event.wait(0.2):
            try:
                with self._lock:
                    ts = now_ms()
                    for room in list(self._rooms.values()):
                        if room["status"] == "auction" and not room["paused"]:
                            self._tick_locked(room, ts)
                    # Clean up very old finished/idle rooms (> 6 hours)
                    cutoff = ts - 6 * 3600 * 1000
                    stale = [code for code, r in self._rooms.items() if r["updatedAt"] < cutoff]
                    for code in stale:
                        del self._rooms[code]
            except Exception:
                # Keep ticker alive even on unexpected runtime issues.
                pass

    def get_public_config(self) -> dict[str, Any]:
        return {
            "teams": TEAMS,
            "purseLakh": PURSE_LAKH,
            "timerSeconds": TIMER_SECONDS,
            "maxSquad": MAX_SQUAD,
            "minSquad": MIN_SQUAD,
            "maxOverseas": MAX_OVERSEAS,
            "maxJumpLakh": MAX_JUMP_LAKH,
            "jumpOptions": JUMP_OPTIONS,
            "totalPlayers": len(SEED_PLAYERS),
        }

    def get_all_players_by_id(self, room_code: str | None = None) -> list[dict[str, Any]]:
        """Return player details ONLY for players that have ALREADY been revealed or sold.
        If room_code is omitted (e.g. for squad lookup after/during auction), we return
        empty/minimal unless used via revealed ids so next player names are never leaked!
        """
        if not room_code:
            return []
        code = room_code.upper().strip()
        with self._lock:
            room = self._rooms.get(code)
            if not room:
                raise AuctionError("Room not found", 404)
            if room["status"] == "finished":
                return [to_player_dto(PLAYERS_BY_ID[pid]) for pid in room["playerOrder"]]
            revealed_ids: list[int] = []
            if room["status"] == "auction":
                end_idx = min(room["currentIndex"] + 1, len(room["playerOrder"]))
                revealed_ids = room["playerOrder"][:end_idx]
            return [to_player_dto(PLAYERS_BY_ID[pid]) for pid in revealed_ids]

    def create_room(
        self,
        mode: str,
        name: str,
        team_code: str,
        token: str,
        pool_size: int = 0,
        shuffle_mode: str = "sets",
    ) -> dict[str, Any]:
        if mode not in ("ai", "friends"):
            raise AuctionError("Invalid game mode")
        team_code = (team_code or "").upper().strip()
        if team_code not in TEAM_MAP:
            raise AuctionError("Please select a valid IPL team")
        if not token:
            raise AuctionError("Missing session token")
        owner_name = sanitize_name(name)
        pool = pool_size if pool_size in POOL_SIZES else 0
        shuf = shuffle_mode if shuffle_mode in SHUFFLE_MODES else "sets"

        with self._lock:
            code = None
            for _ in range(16):
                cand = random_code(6)
                if cand not in self._rooms:
                    code = cand
                    break
            if not code:
                raise AuctionError("Could not allocate a room code", 500)

            ts = now_ms()
            teams: dict[str, dict[str, Any]] = {}
            for t in TEAMS:
                is_owner = t["code"] == team_code
                teams[t["code"]] = {
                    "code": t["code"],
                    "isAi": not is_owner,
                    "participantToken": token if is_owner else None,
                    "participantName": owner_name if is_owner else None,
                    "purse": PURSE_LAKH,
                }

            room: dict[str, Any] = {
                "code": code,
                "mode": mode,
                "status": "lobby",
                "hostToken": token,
                "poolSize": pool,
                "shuffleMode": shuf,
                "playerOrder": [],
                "currentIndex": 0,
                "currentBid": None,
                "currentBidderTeam": None,
                "deadline": None,
                "paused": False,
                "pausedRemainingMs": None,
                "nextAiBidAt": None,
                "aiCaps": {},
                "lastResult": None,
                "teams": teams,
                "sold": [],
                "bids": [],  # recent bids for current player
                "allBids": [],
                "bidResetSeq": 0,
                "createdAt": ts,
                "updatedAt": ts,
            }
            self._rooms[code] = room

            if mode == "ai":
                self._begin_auction_locked(room, ts)

            return {"code": code, "snapshot": self._build_snapshot_locked(room, token, ts)}

    def join_room(self, code: str, name: str, team_code: str, token: str) -> dict[str, Any]:
        code = (code or "").upper().strip()
        team_code = (team_code or "").upper().strip()
        if team_code not in TEAM_MAP:
            raise AuctionError("Unknown team")
        if not token:
            raise AuctionError("Missing session token")
        owner_name = sanitize_name(name)

        with self._lock:
            room = self._rooms.get(code)
            if not room:
                raise AuctionError("Room not found. Check the 6-character code.", 404)
            if room["status"] != "lobby":
                raise AuctionError("The auction has already started")
            target = room["teams"][team_code]
            if not target["isAi"] and target["participantToken"] != token:
                raise AuctionError("That franchise is already taken by another player")

            # Release any previous team held by this participant.
            for t in room["teams"].values():
                if t["participantToken"] == token and t["code"] != team_code:
                    t["isAi"] = True
                    t["participantToken"] = None
                    t["participantName"] = None

            target["isAi"] = False
            target["participantToken"] = token
            target["participantName"] = owner_name
            ts = now_ms()
            room["updatedAt"] = ts
            return self._build_snapshot_locked(room, token, ts)

    def start_room(self, code: str, token: str) -> dict[str, Any]:
        code = (code or "").upper().strip()
        with self._lock:
            room = self._rooms.get(code)
            if not room:
                raise AuctionError("Room not found", 404)
            if room["hostToken"] != token:
                raise AuctionError("Only the host can start the auction", 403)
            ts = now_ms()
            if room["status"] == "lobby":
                self._begin_auction_locked(room, ts)
            return self._build_snapshot_locked(room, token, ts)

    def _build_shuffled_order(self, pool_size: int, shuffle_mode: str) -> list[int]:
        all_players = list(SEED_PLAYERS)
        if pool_size > 0 and pool_size < len(all_players):
            shuffled_all = shuffle_list(all_players)
            shuffled_all.sort(key=lambda p: p["rating"], reverse=True)
            all_players = shuffled_all[:pool_size]

        if shuffle_mode == "random":
            return [p["id"] for p in shuffle_list(all_players)]

        # Smart IPL mega-auction sets: Marquee first (shuffled), then role + price tier sets (shuffled).
        marquee = shuffle_list([p for p in all_players if p["rating"] >= 94])
        rest = [p for p in all_players if p["rating"] < 94]
        groups: list[list[dict[str, Any]]] = []
        for role in ROLE_ORDER:
            groups.append(shuffle_list([p for p in rest if p["role"] == role and p["basePrice"] >= 100]))
        for role in ROLE_ORDER:
            groups.append(shuffle_list([p for p in rest if p["role"] == role and p["basePrice"] < 100]))
        ordered = marquee + [p for grp in groups for p in grp]
        return [p["id"] for p in ordered]

    def _begin_auction_locked(self, room: dict[str, Any], ts: int) -> None:
        order = self._build_shuffled_order(room["poolSize"], room["shuffleMode"])
        room["playerOrder"] = order
        room["currentIndex"] = 0
        room["currentBid"] = None
        room["currentBidderTeam"] = None
        room["bids"] = []
        room["status"] = "auction"
        room["paused"] = False
        room["pausedRemainingMs"] = None
        room["lastResult"] = None
        room["bidResetSeq"] = 0

        if not order:
            room["status"] = "finished"
            room["deadline"] = None
            room["nextAiBidAt"] = None
            room["aiCaps"] = {}
            room["updatedAt"] = ts
            return

        first = PLAYERS_BY_ID[order[0]]
        squads = compute_squads(room)
        caps = compute_ai_caps(first, room["teams"], squads, len(order))
        room["aiCaps"] = caps
        room["deadline"] = ts + 1800 + TIMER_MS  # brief opening shuffle reveal then 20s clock
        room["nextAiBidAt"] = (ts + 1800 + int(random.uniform(1200, 3800))) if caps else None
        room["updatedAt"] = ts

    def reshuffle_remaining_player(self, code: str, token: str) -> dict[str, Any]:
        """Allow host to pause/resume or drop the hammer early (e.g. pass on unwanted player)."""
        raise AuctionError("Unsupported action")

    def toggle_pause(self, code: str, token: str) -> dict[str, Any]:
        code = (code or "").upper().strip()
        with self._lock:
            room = self._rooms.get(code)
            if not room:
                raise AuctionError("Room not found", 404)
            if room["hostToken"] != token:
                raise AuctionError("Only the host can pause or resume", 403)
            if room["status"] != "auction":
                raise AuctionError("Auction is not currently active")
            ts = now_ms()
            if not room["paused"]:
                rem = max(1000, (room["deadline"] or ts) - ts)
                room["paused"] = True
                room["pausedRemainingMs"] = rem
                room["deadline"] = None
            else:
                rem = room["pausedRemainingMs"] or TIMER_MS
                room["paused"] = False
                room["deadline"] = ts + rem
                room["pausedRemainingMs"] = None
                if room["aiCaps"]:
                    room["nextAiBidAt"] = ts + int(random.uniform(900, 2600))
            room["updatedAt"] = ts
            return self._build_snapshot_locked(room, token, ts)

    def drop_hammer_now(self, code: str, token: str) -> dict[str, Any]:
        """Let the host (or solo AI player) skip the remaining timer to sell/unsell immediately."""
        code = (code or "").upper().strip()
        with self._lock:
            room = self._rooms.get(code)
            if not room:
                raise AuctionError("Room not found", 404)
            if room["hostToken"] != token:
                raise AuctionError("Only the host can drop the hammer early", 403)
            if room["status"] != "auction":
                raise AuctionError("Auction is not live")
            ts = now_ms()
            if room["paused"]:
                room["paused"] = False
                room["pausedRemainingMs"] = None
            room["deadline"] = ts
            self._tick_locked(room, ts)
            return self._build_snapshot_locked(room, token, ts)

    def finish_auction_early(self, code: str, token: str) -> dict[str, Any]:
        code = (code or "").upper().strip()
        with self._lock:
            room = self._rooms.get(code)
            if not room:
                raise AuctionError("Room not found", 404)
            if room["hostToken"] != token:
                raise AuctionError("Only the host can end the auction", 403)
            ts = now_ms()
            room["status"] = "finished"
            room["deadline"] = None
            room["paused"] = False
            room["nextAiBidAt"] = None
            room["updatedAt"] = ts
            return self._build_snapshot_locked(room, token, ts)

    def place_bid(self, code: str, token: str, requested_amount: int | None = None) -> dict[str, Any]:
        code = (code or "").upper().strip()
        with self._lock:
            room = self._rooms.get(code)
            if not room:
                raise AuctionError("Room not found", 404)
            ts = now_ms()
            self._tick_locked(room, ts)
            if room["status"] != "auction":
                raise AuctionError("The auction is not live")
            if room["paused"]:
                raise AuctionError("Auction is paused")
            if not room["deadline"] or ts >= room["deadline"]:
                raise AuctionError("Too late — the hammer has fallen")
            if room["deadline"] - ts > TIMER_MS:
                raise AuctionError("Next player is still entering the block")

            team = next(
                (t for t in room["teams"].values() if t["participantToken"] == token and not t["isAi"]),
                None,
            )
            if not team:
                raise AuctionError("You are not registered as a team owner in this room", 403)
            if team["code"] == room["currentBidderTeam"]:
                raise AuctionError("You already hold the highest bid")

            current_id = room["playerOrder"][room["currentIndex"]]
            player = PLAYERS_BY_ID[current_id]
            min_amount = next_bid_amount(room["currentBid"], player["basePrice"])
            amount = min_amount

            if requested_amount is not None:
                if not isinstance(requested_amount, int) or requested_amount % 5 != 0:
                    raise AuctionError("Bids must be in multiples of ₹5 L")
                if requested_amount < min_amount:
                    raise AuctionError("Bid is below the minimum next bid")
                if requested_amount > min_amount + MAX_JUMP_LAKH:
                    raise AuctionError("You can jump by at most ₹5 Cr in one bid")
                amount = requested_amount

            squads = compute_squads(room)
            problem = can_team_buy(team, squads[team["code"]], player, amount)
            if problem:
                raise AuctionError(problem)

            bid_rec = {
                "id": self._bid_seq,
                "playerId": current_id,
                "teamCode": team["code"],
                "amount": amount,
                "createdAt": ts,
            }
            self._bid_seq += 1
            room["bids"].insert(0, bid_rec)
            room["bids"] = room["bids"][:16]
            room["currentBid"] = amount
            room["currentBidderTeam"] = team["code"]
            # RESET THE 20-SECOND TIMER ON EVERY BID!
            room["deadline"] = ts + TIMER_MS
            room["bidResetSeq"] += 1
            room["nextAiBidAt"] = ts + int(random.uniform(950, 3800)) if room["aiCaps"] else None
            room["updatedAt"] = ts
            return self._build_snapshot_locked(room, token, ts)

    def _tick_locked(self, room: dict[str, Any], ts: int) -> None:
        if room["status"] != "auction" or room["paused"]:
            return
        if room["currentIndex"] >= len(room["playerOrder"]):
            room["status"] = "finished"
            room["deadline"] = None
            room["nextAiBidAt"] = None
            room["updatedAt"] = ts
            return

        current_id = room["playerOrder"][room["currentIndex"]]
        deadline = room["deadline"] or 0

        # 1. Hammer falls (20 seconds expired without a new bid)
        if ts >= deadline:
            sold_to = room["currentBidderTeam"]
            price = room["currentBid"] if sold_to else None
            player = PLAYERS_BY_ID[current_id]

            previous_purse = None
            new_purse = None
            if sold_to and price is not None:
                previous_purse = room["teams"][sold_to]["purse"]
                new_purse = max(0, previous_purse - price)
                # REDUCE THE TEAM'S PURSE WHEN IT BUYS THE PLAYER
                room["teams"][sold_to]["purse"] = new_purse

            sold_rec = {
                "id": self._sold_seq,
                "playerId": current_id,
                "playerName": player["name"],
                "role": player["role"],
                "isOverseas": player["isOverseas"],
                "isWicketkeeper": player["isWicketkeeper"],
                "rating": player["rating"],
                "teamCode": sold_to,
                "price": price,
                "soldAt": ts,
            }
            self._sold_seq += 1
            room["sold"].append(sold_rec)
            room["lastResult"] = {
                "playerId": current_id,
                "playerName": player["name"],
                "teamCode": sold_to,
                "price": price,
                "previousPurse": previous_purse,
                "newPurse": new_purse,
                "at": ts,
            }

            next_index = room["currentIndex"] + 1
            if next_index >= len(room["playerOrder"]):
                room["status"] = "finished"
                room["currentIndex"] = next_index
                room["currentBid"] = None
                room["currentBidderTeam"] = None
                room["deadline"] = None
                room["nextAiBidAt"] = None
                room["aiCaps"] = {}
                room["bids"] = []
                room["updatedAt"] = ts
                return

            next_player = PLAYERS_BY_ID[room["playerOrder"][next_index]]
            squads = compute_squads(room)
            caps = compute_ai_caps(next_player, room["teams"], squads, len(room["playerOrder"]) - next_index)

            room["currentIndex"] = next_index
            room["currentBid"] = None
            room["currentBidderTeam"] = None
            room["bids"] = []
            room["deadline"] = ts + INTERMISSION_MS + TIMER_MS
            room["aiCaps"] = caps
            room["nextAiBidAt"] = (ts + INTERMISSION_MS + int(random.uniform(1100, 3600))) if caps else None
            room["updatedAt"] = ts
            return

        # Do not let AI bid during intermission before the next player appears
        if deadline - ts > TIMER_MS:
            return

        # 2. AI bidding
        next_ai = room["nextAiBidAt"]
        if next_ai is not None and ts >= next_ai:
            player = PLAYERS_BY_ID[current_id]
            amount = next_bid_amount(room["currentBid"], player["basePrice"])
            squads = compute_squads(room)
            candidates = []
            for code, team in room["teams"].items():
                if not team["isAi"] or code == room["currentBidderTeam"]:
                    continue
                cap = room["aiCaps"].get(code)
                if not cap or cap < amount:
                    continue
                if can_team_buy(team, squads[code], player, amount) is None:
                    candidates.append(team)

            if not candidates:
                room["nextAiBidAt"] = None
                return

            weights = [room["aiCaps"][t["code"]] - amount + 50 for t in candidates]
            chosen = random.choices(candidates, weights=weights, k=1)[0]
            final_amount = ai_bid_amount(amount, min(room["aiCaps"][chosen["code"]], chosen["purse"]))

            bid_rec = {
                "id": self._bid_seq,
                "playerId": current_id,
                "teamCode": chosen["code"],
                "amount": final_amount,
                "createdAt": ts,
            }
            self._bid_seq += 1
            room["bids"].insert(0, bid_rec)
            room["bids"] = room["bids"][:16]
            room["currentBid"] = final_amount
            room["currentBidderTeam"] = chosen["code"]
            # RESET THE 20-SECOND TIMER ON AI BID TOO!
            room["deadline"] = ts + TIMER_MS
            room["bidResetSeq"] += 1
            room["nextAiBidAt"] = ts + ai_delay_after_bid()
            room["updatedAt"] = ts

    def get_snapshot(self, code: str, token: str | None) -> dict[str, Any]:
        code = (code or "").upper().strip()
        with self._lock:
            room = self._rooms.get(code)
            if not room:
                raise AuctionError("Room not found", 404)
            ts = now_ms()
            self._tick_locked(room, ts)
            return self._build_snapshot_locked(room, token, ts)

    def _build_snapshot_locked(self, room: dict[str, Any], token: str | None, ts: int) -> dict[str, Any]:
        squads = compute_squads(room)
        current_player = None
        if room["status"] == "auction" and room["currentIndex"] < len(room["playerOrder"]):
            pid = room["playerOrder"][room["currentIndex"]]
            current_player = to_player_dto(PLAYERS_BY_ID[pid])

        # STRICTLY HIDE NEXT PLAYER NAMES!
        # Only reveal how many hidden mystery players remain — NEVER send upcoming names/ratings/roles.
        remaining_after_current = (
            max(0, len(room["playerOrder"]) - room["currentIndex"] - 1)
            if room["status"] == "auction"
            else 0
        )
        hidden_upcoming = [
            {"slot": room["currentIndex"] + i + 2, "hidden": True}
            for i in range(min(5, remaining_after_current))
        ]

        your_team = None
        if token:
            for t in room["teams"].values():
                if t["participantToken"] == token and not t["isAi"]:
                    your_team = t["code"]
                    break

        teams_out = []
        for meta in TEAMS:
            t = room["teams"][meta["code"]]
            sq = squads[meta["code"]]
            teams_out.append({
                "code": t["code"],
                "isAi": t["isAi"],
                "participantName": t["participantName"],
                "purse": t["purse"],
                "spent": PURSE_LAKH - t["purse"],
                "squadCount": sq["count"],
                "overseasCount": sq["overseas"],
                "wkCount": sq["wk"],
                "isYou": your_team == t["code"],
                "isHost": bool(t["participantToken"] and t["participantToken"] == room["hostToken"]),
            })

        return {
            "code": room["code"],
            "mode": room["mode"],
            "status": room["status"],
            "shuffleMode": room["shuffleMode"],
            "poolSize": room["poolSize"],
            "isHost": bool(token and room["hostToken"] == token),
            "yourTeam": your_team,
            "serverTime": ts,
            "deadline": room["deadline"],
            "paused": room["paused"],
            "pausedRemainingMs": room["pausedRemainingMs"],
            "timerSeconds": TIMER_SECONDS,
            "timerMs": TIMER_MS,
            "bidResetSeq": room["bidResetSeq"],
            "currentIndex": room["currentIndex"],
            "totalPlayers": len(room["playerOrder"]),
            "remainingHidden": remaining_after_current,
            "upcomingHidden": hidden_upcoming,
            # While intermission plays, keep currentPlayer present ONLY once intermission ends on client;
            # ALSO hide its name during intermission? Wait: returning null or keeping masked prevents peeking!
            "inIntermission": bool(room["deadline"] and not room["paused"] and (room["deadline"] - ts) > TIMER_MS),
            "currentPlayer": (
                None
                if (room["deadline"] and not room["paused"] and (room["deadline"] - ts) > TIMER_MS)
                else current_player
            ),
            "currentBid": room["currentBid"],
            "currentBidderTeam": room["currentBidderTeam"],
            "nextBid": next_bid_amount(room["currentBid"], current_player["basePrice"]) if current_player else None,
            "lastResult": room["lastResult"],
            "teams": teams_out,
            "sold": room["sold"],
            "recentBids": room["bids"],
        }


manager = AuctionManager()

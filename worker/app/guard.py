"""Persistent SQLite abuse guard, quota manager, and daily AI spend circuit breaker.

Survives Fly.io 5-minute scale-to-zero restarts by storing sliding-window hits,
per-client hashed AI quotas, optional cached RevenueCat entitlement lookups, and
a global daily Gemini USD circuit breaker in WAL-mode SQLite under RIDERLENS_JOB_DIR.
"""

from __future__ import annotations

import hashlib
import hmac
import ipaddress
import json
import os
import sqlite3
import ssl
import tempfile
import threading
import time
import urllib.error
import urllib.parse
import urllib.request
from datetime import datetime, timezone
from pathlib import Path

from fastapi import HTTPException, Request

try:
    import certifi
except ImportError:  # pragma: no cover
    certifi = None


REVENUECAT_API_BASE = "https://api.revenuecat.com/v1"
DEFAULT_PRO_ENTITLEMENT_ID = "RiderLens Pro"

# Conservative per-million-token pricing defaults for gemini-3.8-flash.
# Output/thoughts tokens are 5x input tokens. Override via env if Google changes pricing.
DEFAULT_INPUT_USD_PER_M = 0.75
DEFAULT_OUTPUT_USD_PER_M = 3.75


def normalize_client_ip(request: Request) -> str:
    """Return Fly-Client-IP (overwritten by Fly Proxy) or socket host.
    Normalizes IPv6 addresses to /64 so rotating interface IDs share one bucket."""
    raw = (request.headers.get("fly-client-ip") or (request.client.host if request.client else "") or "unknown").strip()
    if not raw or raw == "unknown":
        return "unknown"
    try:
        addr = ipaddress.ip_address(raw)
        if isinstance(addr, ipaddress.IPv6Address):
            return str(ipaddress.ip_network(f"{addr}/64", strict=False))
        return str(addr)
    except ValueError:
        return raw[:64]


def hash_client_id(raw_client_id: str | None) -> str | None:
    """Hash X-RiderLens-Client-Id with a server-side salt so raw RevenueCat IDs
    are never persisted in SQLite or logs."""
    cleaned = (raw_client_id or "").strip()
    if not cleaned:
        return None
    salt = (os.getenv("RIDERLENS_GUARD_SALT") or os.getenv("RIDERLENS_CLIENT_KEY") or "riderlens-guard-v1").encode("utf-8")
    return hmac.new(salt, cleaned.encode("utf-8"), hashlib.sha256).hexdigest()[:32]


def estimate_gemini_cost_usd(prompt_tokens: int, output_tokens: int) -> float:
    in_rate = float(os.getenv("RIDERLENS_GEMINI_INPUT_USD_PER_M", str(DEFAULT_INPUT_USD_PER_M)))
    out_rate = float(os.getenv("RIDERLENS_GEMINI_OUTPUT_USD_PER_M", str(DEFAULT_OUTPUT_USD_PER_M)))
    return (max(0, prompt_tokens) * in_rate + max(0, output_tokens) * out_rate) / 1_000_000.0


def _utc_day(now: float) -> str:
    return datetime.fromtimestamp(now, tz=timezone.utc).strftime("%Y-%m-%d")


def _utc_month(now: float) -> str:
    return datetime.fromtimestamp(now, tz=timezone.utc).strftime("%Y-%m")


def _parse_revenuecat_tier(payload: dict, entitlement_id: str) -> str:
    """Classify a RevenueCat subscriber JSON payload into 'paid', 'trial', or 'free'."""
    subscriber = payload.get("subscriber") if isinstance(payload, dict) else None
    if not isinstance(subscriber, dict):
        return "free"
    entitlements = subscriber.get("entitlements")
    if not isinstance(entitlements, dict):
        return "free"
    ent = entitlements.get(entitlement_id)
    if not isinstance(ent, dict):
        return "free"
    expires_raw = ent.get("expires_date")
    if isinstance(expires_raw, str) and expires_raw.strip():
        try:
            expires_dt = datetime.fromisoformat(expires_raw.replace("Z", "+00:00"))
            if expires_dt <= datetime.now(timezone.utc):
                return "free"
        except ValueError:
            pass

    # Check matching subscription record to distinguish 7-day free trial from paid Pro.
    product_id = ent.get("product_identifier")
    subscriptions = subscriber.get("subscriptions")
    if isinstance(product_id, str) and isinstance(subscriptions, dict):
        sub = subscriptions.get(product_id)
        if isinstance(sub, dict):
            period_type = str(sub.get("period_type") or "").lower()
            if period_type == "trial":
                return "trial"
    return "paid"


def _fetch_revenuecat_tier(raw_client_id: str, secret_key: str, entitlement_id: str) -> str | None:
    """Query RevenueCat REST API v1 for a subscriber's entitlement status.
    Returns None on transient network/5xx errors so callers can fail gracefully."""
    url = f"{REVENUECAT_API_BASE}/subscribers/{urllib.parse.quote(raw_client_id, safe='')}"
    req = urllib.request.Request(
        url,
        method="GET",
        headers={
            "Authorization": f"Bearer {secret_key}",
            "Accept": "application/json",
        },
    )
    ssl_context = ssl.create_default_context(cafile=certifi.where()) if certifi is not None else None
    try:
        with urllib.request.urlopen(req, timeout=8, context=ssl_context) as resp:
            data = json.loads(resp.read().decode("utf-8"))
        return _parse_revenuecat_tier(data, entitlement_id)
    except urllib.error.HTTPError as err:
        if err.code == 404:
            return "free"
        return None
    except Exception:
        return None


class PersistentGuard:
    """SQLite-backed rate limiter, AI fair-use enforcer, and daily spend circuit breaker."""

    def __init__(self, db_path: Path | None = None):
        self._explicit_path = db_path
        self._lock = threading.Lock()
        self._initialized_path: Path | None = None
        self._last_prune = 0.0

    def _resolve_db_path(self) -> Path:
        if self._explicit_path is not None:
            return self._explicit_path
        override = os.getenv("RIDERLENS_GUARD_DB_PATH", "").strip()
        if override:
            return Path(override)
        job_dir = os.getenv("RIDERLENS_JOB_DIR", "").strip()
        base = Path(job_dir) if job_dir else Path(tempfile.gettempdir()) / "riderlens-guard"
        return base / "guard.sqlite3"

    def _connect(self) -> sqlite3.Connection:
        path = self._resolve_db_path()
        path.parent.mkdir(parents=True, exist_ok=True)
        conn = sqlite3.connect(str(path), timeout=5.0, isolation_level=None)
        if self._initialized_path != path:
            conn.execute("PRAGMA journal_mode=WAL")
            conn.execute("PRAGMA synchronous=NORMAL")
            conn.execute(
                """
                CREATE TABLE IF NOT EXISTS rate_events (
                    scope TEXT NOT NULL,
                    bucket_key TEXT NOT NULL,
                    ts REAL NOT NULL
                )
                """
            )
            conn.execute(
                "CREATE INDEX IF NOT EXISTS idx_rate_events_lookup ON rate_events (scope, bucket_key, ts)"
            )
            conn.execute(
                """
                CREATE TABLE IF NOT EXISTS ai_usage (
                    id INTEGER PRIMARY KEY AUTOINCREMENT,
                    day_utc TEXT NOT NULL,
                    month_utc TEXT NOT NULL,
                    client_hash TEXT NOT NULL,
                    endpoint TEXT NOT NULL,
                    prompt_tokens INTEGER NOT NULL DEFAULT 0,
                    output_tokens INTEGER NOT NULL DEFAULT 0,
                    estimated_usd REAL NOT NULL DEFAULT 0.0,
                    ts REAL NOT NULL
                )
                """
            )
            conn.execute("CREATE INDEX IF NOT EXISTS idx_ai_usage_day ON ai_usage (day_utc)")
            conn.execute("CREATE INDEX IF NOT EXISTS idx_ai_usage_client_month ON ai_usage (client_hash, month_utc)")
            conn.execute("CREATE INDEX IF NOT EXISTS idx_ai_usage_client_ep ON ai_usage (client_hash, endpoint, ts)")
            conn.execute(
                """
                CREATE TABLE IF NOT EXISTS entitlement_cache (
                    client_hash TEXT PRIMARY KEY,
                    tier TEXT NOT NULL,
                    expires_at REAL NOT NULL
                )
                """
            )
            self._initialized_path = path
        return conn

    def clear(self) -> None:
        """Reset all persisted buckets/usage (used by tests)."""
        with self._lock:
            conn = self._connect()
            try:
                conn.execute("DELETE FROM rate_events")
                conn.execute("DELETE FROM ai_usage")
                conn.execute("DELETE FROM entitlement_cache")
            finally:
                conn.close()

    def _maybe_prune(self, conn: sqlite3.Connection, now: float) -> None:
        if now - self._last_prune < 300:
            return
        self._last_prune = now
        # Retain rate events up to 24h and entitlement cache until expired.
        conn.execute("DELETE FROM rate_events WHERE ts < ?", (now - 86400,))
        conn.execute("DELETE FROM entitlement_cache WHERE expires_at < ?", (now,))

    def check_sliding_limit(
        self,
        *,
        scope: str,
        bucket_key: str,
        max_requests: int,
        window_seconds: float,
        detail: str,
        now: float | None = None,
        record_hit: bool = True,
    ) -> None:
        ts = time.time() if now is None else now
        cutoff = ts - window_seconds
        with self._lock:
            conn = self._connect()
            try:
                self._maybe_prune(conn, ts)
                conn.execute("BEGIN IMMEDIATE")
                row = conn.execute(
                    "SELECT COUNT(*), MIN(ts) FROM rate_events WHERE scope = ? AND bucket_key = ? AND ts >= ?",
                    (scope, bucket_key, cutoff),
                ).fetchone()
                count = int(row[0] or 0)
                oldest = float(row[1]) if row[1] is not None else ts
                if count >= max_requests:
                    conn.execute("ROLLBACK")
                    retry_after = max(1, int(window_seconds - (ts - oldest)))
                    raise HTTPException(
                        status_code=429,
                        detail=detail,
                        headers={"Retry-After": str(retry_after)},
                    )
                if record_hit:
                    conn.execute(
                        "INSERT INTO rate_events (scope, bucket_key, ts) VALUES (?, ?, ?)",
                        (scope, bucket_key, ts),
                    )
                conn.execute("COMMIT")
            except HTTPException:
                raise
            except Exception:
                conn.execute("ROLLBACK")
                raise
            finally:
                conn.close()

    def _get_cached_or_verify_tier(self, raw_client_id: str, client_hash: str, now: float) -> str | None:
        secret = os.getenv("REVENUECAT_SECRET_API_KEY", "").strip()
        if not secret:
            return None
        entitlement_id = (
            os.getenv("RIDERLENS_REVENUECAT_ENTITLEMENT_ID") or DEFAULT_PRO_ENTITLEMENT_ID
        ).strip()
        cache_ttl = float(os.getenv("RIDERLENS_ENTITLEMENT_CACHE_SECONDS", "1800"))

        with self._lock:
            conn = self._connect()
            try:
                row = conn.execute(
                    "SELECT tier, expires_at FROM entitlement_cache WHERE client_hash = ?",
                    (client_hash,),
                ).fetchone()
                if row and float(row[1]) > now:
                    return str(row[0])
            finally:
                conn.close()

        tier = _fetch_revenuecat_tier(raw_client_id, secret, entitlement_id)
        if tier is None:
            return None

        with self._lock:
            conn = self._connect()
            try:
                conn.execute(
                    "INSERT OR REPLACE INTO entitlement_cache (client_hash, tier, expires_at) VALUES (?, ?, ?)",
                    (client_hash, tier, now + cache_ttl),
                )
            finally:
                conn.close()
        return tier

    def check_ai_access(
        self,
        *,
        request: Request,
        endpoint: str,
        raw_client_id: str | None = None,
        now: float | None = None,
    ) -> str:
        """Enforce global daily AI spend circuit breaker, per-IP SQLite limits, and
        per-client hashed quotas (with optional RevenueCat paid/trial/free tiering).
        Returns the hashed client key used for subsequent usage accounting."""
        ts = time.time() if now is None else now
        day = _utc_day(ts)
        month = _utc_month(ts)
        client_ip = normalize_client_ip(request)
        client_hash = hash_client_id(raw_client_id) or f"ip:{client_ip}"

        # 1. Global daily spend + call circuit breaker (protects bill in <1 second, recovers at midnight UTC).
        daily_budget = float(os.getenv("RIDERLENS_DAILY_AI_BUDGET_USD", "2.50"))
        daily_call_cap = int(os.getenv("RIDERLENS_DAILY_AI_CALL_LIMIT", "400"))
        with self._lock:
            conn = self._connect()
            try:
                self._maybe_prune(conn, ts)
                row = conn.execute(
                    "SELECT COUNT(*), COALESCE(SUM(estimated_usd), 0.0) FROM ai_usage WHERE day_utc = ?",
                    (day,),
                ).fetchone()
                global_calls = int(row[0] or 0)
                global_usd = float(row[1] or 0.0)
            finally:
                conn.close()
        if global_calls >= daily_call_cap or global_usd >= daily_budget:
            raise HTTPException(
                status_code=503,
                detail="AI Coach has reached today's safety capacity. Please try again tomorrow.",
            )

        # 2. Per-IP sliding-window ceiling (generous for bike-park Wi-Fi / CGNAT groups).
        ip_hourly = int(os.getenv("RIDERLENS_AI_IP_HOURLY", "60"))
        ip_daily = int(os.getenv("RIDERLENS_AI_IP_DAILY", "150"))
        self.check_sliding_limit(
            scope="ai_ip_1h",
            bucket_key=client_ip,
            max_requests=ip_hourly,
            window_seconds=3600,
            detail="Too many AI Coach requests from this connection right now. Try again shortly.",
            now=ts,
            record_hit=False,
        )
        self.check_sliding_limit(
            scope="ai_ip_24h",
            bucket_key=client_ip,
            max_requests=ip_daily,
            window_seconds=86400,
            detail="Daily AI Coach connection limit reached. Try again tomorrow.",
            now=ts,
            record_hit=False,
        )

        # 3. Per-client velocity + monthly / tier quotas.
        client_hourly = int(os.getenv("RIDERLENS_AI_CLIENT_HOURLY", "15"))
        client_daily = int(os.getenv("RIDERLENS_AI_CLIENT_DAILY", "30"))
        pro_monthly_cap = int(os.getenv("RIDERLENS_AI_PRO_MONTHLY", "100"))
        free_jump_lifetime_cap = int(os.getenv("RIDERLENS_AI_FREE_JUMP_LIFETIME", "6"))
        trial_jump_cap = int(os.getenv("RIDERLENS_AI_TRIAL_JUMP_CAP", "15"))
        trial_evo_cap = int(os.getenv("RIDERLENS_AI_TRIAL_EVOLUTION_CAP", "5"))

        self.check_sliding_limit(
            scope="ai_client_1h",
            bucket_key=client_hash,
            max_requests=client_hourly,
            window_seconds=3600,
            detail="Please wait a few minutes before running another AI review.",
            now=ts,
            record_hit=False,
        )
        self.check_sliding_limit(
            scope="ai_client_24h",
            bucket_key=client_hash,
            max_requests=client_daily,
            window_seconds=86400,
            detail="You have reached today's AI Coach fair-use limit. Try again tomorrow.",
            now=ts,
            record_hit=False,
        )

        with self._lock:
            conn = self._connect()
            try:
                month_count = int(
                    conn.execute(
                        "SELECT COUNT(*) FROM ai_usage WHERE client_hash = ? AND month_utc = ?",
                        (client_hash, month),
                    ).fetchone()[0]
                    or 0
                )
                lifetime_jump_count = int(
                    conn.execute(
                        "SELECT COUNT(*) FROM ai_usage WHERE client_hash = ? AND endpoint = 'jump'",
                        (client_hash,),
                    ).fetchone()[0]
                    or 0
                )
                trial_window_cutoff = ts - (14 * 86400)
                trial_jump_count = int(
                    conn.execute(
                        "SELECT COUNT(*) FROM ai_usage WHERE client_hash = ? AND endpoint = 'jump' AND ts >= ?",
                        (client_hash, trial_window_cutoff),
                    ).fetchone()[0]
                    or 0
                )
                trial_evo_count = int(
                    conn.execute(
                        "SELECT COUNT(*) FROM ai_usage WHERE client_hash = ? AND endpoint = 'evolution' AND ts >= ?",
                        (client_hash, trial_window_cutoff),
                    ).fetchone()[0]
                    or 0
                )
            finally:
                conn.close()

        # Verify RevenueCat entitlement only when needed (Evolution or > free lifetime allowance).
        needs_entitlement_check = bool(raw_client_id) and (
            endpoint == "evolution" or lifetime_jump_count >= free_jump_lifetime_cap
        )
        tier = (
            self._get_cached_or_verify_tier(raw_client_id, client_hash, ts)
            if (needs_entitlement_check and raw_client_id)
            else None
        )

        if tier == "free":
            if endpoint == "evolution":
                raise HTTPException(
                    status_code=403,
                    detail="Evolution reports require RiderLens Pro.",
                )
            if lifetime_jump_count >= free_jump_lifetime_cap:
                raise HTTPException(
                    status_code=403,
                    detail="Free AI Jump Coach limit reached. Upgrade to RiderLens Pro to continue.",
                )
        elif tier == "trial":
            if endpoint == "jump" and trial_jump_count >= trial_jump_cap:
                raise HTTPException(
                    status_code=429,
                    detail="Free trial AI Coach limit reached. Full Pro access unlocks when your subscription starts.",
                )
            if endpoint == "evolution" and trial_evo_count >= trial_evo_cap:
                raise HTTPException(
                    status_code=429,
                    detail="Free trial Evolution limit reached. Full Pro access unlocks when your subscription starts.",
                )

        if month_count >= pro_monthly_cap:
            raise HTTPException(
                status_code=429,
                detail="Monthly AI Coach fair-use limit reached — resets on the 1st of next month.",
            )

        # Record sliding-window hits once all checks pass.
        with self._lock:
            conn = self._connect()
            try:
                conn.execute("BEGIN IMMEDIATE")
                conn.execute("INSERT INTO rate_events (scope, bucket_key, ts) VALUES (?, ?, ?)", ("ai_ip_1h", client_ip, ts))
                conn.execute("INSERT INTO rate_events (scope, bucket_key, ts) VALUES (?, ?, ?)", ("ai_ip_24h", client_ip, ts))
                conn.execute("INSERT INTO rate_events (scope, bucket_key, ts) VALUES (?, ?, ?)", ("ai_client_1h", client_hash, ts))
                conn.execute("INSERT INTO rate_events (scope, bucket_key, ts) VALUES (?, ?, ?)", ("ai_client_24h", client_hash, ts))
                conn.execute("COMMIT")
            except Exception:
                conn.execute("ROLLBACK")
                raise
            finally:
                conn.close()

        return client_hash

    def record_ai_usage(
        self,
        *,
        client_hash: str,
        endpoint: str,
        prompt_tokens: int = 0,
        output_tokens: int = 0,
        now: float | None = None,
    ) -> float:
        ts = time.time() if now is None else now
        usd = estimate_gemini_cost_usd(prompt_tokens, output_tokens)
        with self._lock:
            conn = self._connect()
            try:
                conn.execute(
                    """
                    INSERT INTO ai_usage (day_utc, month_utc, client_hash, endpoint, prompt_tokens, output_tokens, estimated_usd, ts)
                    VALUES (?, ?, ?, ?, ?, ?, ?, ?)
                    """,
                    (
                        _utc_day(ts),
                        _utc_month(ts),
                        client_hash,
                        endpoint,
                        max(0, int(prompt_tokens)),
                        max(0, int(output_tokens)),
                        usd,
                        ts,
                    ),
                )
            finally:
                conn.close()
        return usd


AI_GUARD = PersistentGuard()

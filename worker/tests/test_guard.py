"""Unit tests for persistent SQLite abuse guard, IPv6 normalization, RevenueCat tiering, and daily budget circuit breaker."""

from __future__ import annotations

from types import SimpleNamespace

import pytest
from fastapi import HTTPException

from app import guard


def _fake_request(ip: str = "203.0.113.10"):
    return SimpleNamespace(headers={"fly-client-ip": ip}, client=SimpleNamespace(host="127.0.0.1"))


def test_ipv6_addresses_normalize_to_64_prefix():
    r1 = _fake_request("2001:db8:abcd:12::1")
    r2 = _fake_request("2001:db8:abcd:12:ffff:ffff:ffff:9999")
    assert guard.normalize_client_ip(r1) == guard.normalize_client_ip(r2) == "2001:db8:abcd:12::/64"


def test_guard_persists_counters_across_instance_restarts(tmp_path, monkeypatch):
    db = tmp_path / "guard.sqlite3"
    monkeypatch.setenv("RIDERLENS_AI_CLIENT_HOURLY", "2")
    monkeypatch.delenv("REVENUECAT_SECRET_API_KEY", raising=False)

    g1 = guard.PersistentGuard(db_path=db)
    g1.check_ai_access(request=_fake_request(), endpoint="jump", raw_client_id="rc-user-1", now=1_700_000_000)
    g1.check_ai_access(request=_fake_request(), endpoint="jump", raw_client_id="rc-user-1", now=1_700_000_010)

    # Simulate scale-to-zero process restart with a brand-new PersistentGuard instance on the same volume.
    g2 = guard.PersistentGuard(db_path=db)
    with pytest.raises(HTTPException) as exc:
        g2.check_ai_access(request=_fake_request(), endpoint="jump", raw_client_id="rc-user-1", now=1_700_000_020)
    assert exc.value.status_code == 429


def test_daily_global_budget_circuit_breaker_trips_and_recovers_next_day(tmp_path, monkeypatch):
    db = tmp_path / "guard.sqlite3"
    monkeypatch.setenv("RIDERLENS_DAILY_AI_BUDGET_USD", "0.02")
    monkeypatch.delenv("REVENUECAT_SECRET_API_KEY", raising=False)

    g = guard.PersistentGuard(db_path=db)
    day1 = 1_700_000_000.0
    h = g.check_ai_access(request=_fake_request(), endpoint="jump", raw_client_id="rc-user-a", now=day1)
    # Record usage exceeding $0.02 daily budget.
    g.record_ai_usage(client_hash=h, endpoint="jump", prompt_tokens=20_000, output_tokens=5_000, now=day1)

    with pytest.raises(HTTPException) as exc:
        g.check_ai_access(request=_fake_request("198.51.100.7"), endpoint="jump", raw_client_id="rc-user-b", now=day1 + 60)
    assert exc.value.status_code == 503

    # Next UTC day automatically recovers.
    next_day = day1 + 86400
    g.check_ai_access(request=_fake_request("198.51.100.7"), endpoint="jump", raw_client_id="rc-user-b", now=next_day)


def test_revenuecat_tier_enforcement_blocks_free_evolution_and_caps_trial(tmp_path, monkeypatch):
    db = tmp_path / "guard.sqlite3"
    monkeypatch.setenv("REVENUECAT_SECRET_API_KEY", "sk_test_secret")
    monkeypatch.setenv("RIDERLENS_AI_TRIAL_JUMP_CAP", "2")
    monkeypatch.setenv("RIDERLENS_AI_FREE_JUMP_LIFETIME", "1")

    tiers = {"free-user": "free", "trial-user": "trial", "paid-user": "paid"}
    monkeypatch.setattr(guard, "_fetch_revenuecat_tier", lambda cid, _sec, _ent: tiers.get(cid, "free"))

    g = guard.PersistentGuard(db_path=db)
    now = 1_700_000_000.0

    # Free user blocked from Evolution immediately.
    with pytest.raises(HTTPException) as exc:
        g.check_ai_access(request=_fake_request(), endpoint="evolution", raw_client_id="free-user", now=now)
    assert exc.value.status_code == 403

    # Free user gets 1 lifetime jump review, blocked on the 2nd.
    h_free = g.check_ai_access(request=_fake_request(), endpoint="jump", raw_client_id="free-user", now=now)
    g.record_ai_usage(client_hash=h_free, endpoint="jump", prompt_tokens=5000, output_tokens=250, now=now)
    with pytest.raises(HTTPException) as exc2:
        g.check_ai_access(request=_fake_request(), endpoint="jump", raw_client_id="free-user", now=now + 10)
    assert exc2.value.status_code == 403

    # Trial user gets up to trial cap (2), then 429.
    for i in range(2):
        h_trial = g.check_ai_access(request=_fake_request(), endpoint="jump", raw_client_id="trial-user", now=now + i)
        g.record_ai_usage(client_hash=h_trial, endpoint="jump", prompt_tokens=5000, output_tokens=250, now=now + i)
    with pytest.raises(HTTPException) as exc3:
        g.check_ai_access(request=_fake_request(), endpoint="jump", raw_client_id="trial-user", now=now + 10)
    assert exc3.value.status_code == 429

    # Paid user passes Evolution cleanly.
    h_paid = g.check_ai_access(request=_fake_request(), endpoint="evolution", raw_client_id="paid-user", now=now)
    assert h_paid


def test_parse_revenuecat_tier_handles_trial_paid_and_expired():
    paid = {
        "subscriber": {
            "entitlements": {"RiderLens Pro": {"expires_date": "2099-01-01T00:00:00Z", "product_identifier": "annual"}},
            "subscriptions": {"annual": {"period_type": "normal"}},
        }
    }
    trial = {
        "subscriber": {
            "entitlements": {"RiderLens Pro": {"expires_date": "2099-01-01T00:00:00Z", "product_identifier": "annual"}},
            "subscriptions": {"annual": {"period_type": "trial"}},
        }
    }
    expired = {
        "subscriber": {
            "entitlements": {"RiderLens Pro": {"expires_date": "2020-01-01T00:00:00Z", "product_identifier": "annual"}},
            "subscriptions": {"annual": {"period_type": "normal"}},
        }
    }
    assert guard._parse_revenuecat_tier(paid, "RiderLens Pro") == "paid"
    assert guard._parse_revenuecat_tier(trial, "RiderLens Pro") == "trial"
    assert guard._parse_revenuecat_tier(expired, "RiderLens Pro") == "free"

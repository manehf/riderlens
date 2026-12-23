import logging
from concurrent.futures import ThreadPoolExecutor
from threading import Barrier

import pytest

from app.performance import capture_profile, profiled, stage, timed


def test_nested_profiles_aggregate_and_log_once_even_on_failure(caplog):
    @profiled
    @timed("work")
    def work():
        raise ValueError("private input must not appear in timing logs")

    with caplog.at_level(logging.INFO, logger="uvicorn.error"):
        with capture_profile() as profile:
            for _ in range(2):
                with pytest.raises(ValueError):
                    work()
    assert profile["work"]["calls"] == 2
    assert profile["total"]["seconds"] >= profile["work"]["seconds"] >= 0
    assert len(caplog.records) == 1
    assert "private input" not in caplog.text
    with capture_profile() as next_profile:
        assert next_profile == {}


def test_concurrent_requests_have_independent_profiles():
    barrier = Barrier(2)

    def request(name):
        with capture_profile() as profile:
            with stage(name):
                barrier.wait(timeout=5)
        return profile

    with ThreadPoolExecutor(max_workers=2) as pool:
        results = list(pool.map(request, ["first", "second"]))
    assert set(results[0]) == {"first", "total"}
    assert set(results[1]) == {"second", "total"}

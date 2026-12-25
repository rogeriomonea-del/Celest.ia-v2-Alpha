"""Cobertura do transporte, validação e isolamento de consultas ao vivo."""

import asyncio
from dataclasses import replace
from unittest.mock import AsyncMock

import httpx
import pytest

from celestia_engine import live_travel
from celestia_engine.api import create_app
from celestia_engine.providers import firecrawl_guard, live_catalog
from celestia_engine.providers.base import ProviderError

PATH = "/api/jobs/live"
REF = "/api/jobs/references"
HEADERS = {"X-Celestia-User": "a" * 64, "Authorization": "Bearer test"}
TRIP = dict(kind="flights", origin="GRU", destination="MCO", depart="2030-02-10", returnDate="2030-02-17",
            cabin="business", adults=1, children=0, infants=0, direct=False, sort="best")
STAY = dict(kind="hotels", place="Orlando", country="US", checkIn="2030-02-10", checkOut="2030-02-17",
            adults=1, rooms=1)


@pytest.fixture
def configured(settings, monkeypatch):
    monkeypatch.setenv("ENGINE_API_KEY", "test")
    monkeypatch.setenv("ENGINE_SOURCES", "booking,google_flights")
    monkeypatch.setenv("ENGINE_DAILY_QUOTA", "6")
    monkeypatch.setattr(firecrawl_guard, "_pauses", {})
    return replace(settings, firecrawl_api_key="test", mock_mode=False)


def client(settings):
    return httpx.AsyncClient(transport=httpx.ASGITransport(app=create_app(settings)),
                             base_url="http://local", headers=HEADERS, trust_env=False)


def test_invalid_and_disabled_sources_never_run(configured, monkeypatch):
    run = AsyncMock()
    monkeypatch.setattr(live_travel, "search", run)

    async def test():
        async with client(configured) as c:
            assert (await c.post(PATH, json=TRIP, headers={"Authorization": ""})).status_code == 401
            for body in [
                dict(TRIP, infants=2), dict(TRIP, adults=True), dict(TRIP, sort="other"),
                dict(TRIP, direct="true"), dict(TRIP, children=8, infants=1),
                dict(TRIP, returnDate="2029-01-10"), dict(TRIP, destination="GRU"),
                dict(STAY, checkIn="2030-02-30"), dict(STAY, checkOut=STAY["checkIn"]),
                dict(STAY, checkOut="2030-10-15"), dict(STAY, country="USA"),
                dict(STAY, rooms=2), dict(STAY, place="https://invalid.test"), dict(STAY, debug=True),
            ]:
                assert (await c.post(PATH, json=body)).status_code == 422
            monkeypatch.setenv("ENGINE_SOURCES", "copa")
            assert (await c.post(PATH, json=STAY)).status_code == 503
            assert (await c.post(PATH, json=TRIP)).status_code == 503
        monkeypatch.setenv("ENGINE_SOURCES", "booking,google_flights")
        for field in [{"mock_mode": True}, {"firecrawl_api_key": ""}, {"firecrawl_credits_per_day": 0}]:
            async with client(replace(configured, **field)) as c:
                assert (await c.post(PATH, json=TRIP)).status_code == 503
    asyncio.run(test())
    run.assert_not_awaited()


def test_isolation_cancellation_and_shared_daily_budget(configured, monkeypatch):
    monkeypatch.setenv("ENGINE_DAILY_QUOTA", "1")

    async def pending(*_):
        await asyncio.sleep(30)

    monkeypatch.setattr(live_travel, "search", pending)

    async def test():
        async with client(configured) as c:
            start = await c.post(PATH, json=STAY)
            assert start.status_code == 202
            suffix = "/" + start.json()["jobId"]
            for action in (c.get, c.delete):
                assert (await action(PATH + suffix, headers={"X-Celestia-User": "b"*64})).status_code == 404
                assert (await action(REF + suffix)).status_code == 404
            assert (await c.post(PATH, json=TRIP)).status_code == 429
            assert (await c.delete(PATH + suffix)).status_code == 204
            state = await c.get(PATH + suffix)
            assert state.json()["status"] == "cancelled" and state.json()["request"] == STAY
            assert state.headers["cache-control"] == "no-store"
            ref = {k: TRIP[k] for k in ("origin", "destination", "depart", "cabin")}
            assert (await c.post(REF, json=ref)).status_code == 429
    asyncio.run(test())


def test_job_dispatch_no_raw_errors(configured, monkeypatch):
    monkeypatch.setattr(live_travel.live_flights, "search", AsyncMock(return_value=[{"total": 123}]))
    monkeypatch.setattr(live_travel.live_hotels, "search", AsyncMock(side_effect=ProviderError("sensitive")))

    async def test():
        async with client(configured) as c:
            for request in [TRIP, STAY]:
                start = await c.post(PATH, json=request)
                assert start.status_code == 202
                for _ in range(20):
                    res = await c.get(PATH + "/" + start.json()["jobId"])
                    job = res.json()
                    if job["status"] not in ("queued", "running"):
                        break
                    await asyncio.sleep(0.005)
                assert "sensitive" not in res.text and job["request"] == request
                assert job["hotels"] == []
                if request == TRIP:
                    assert job["flights"] == [{"total": 123}] and job["status"] == "done"
                else:
                    assert job["flights"] == [] and job["status"] == "failed"
    asyncio.run(test())


def test_catalog_checks_address_and_counts_credits(configured, monkeypatch):
    provider, capability = "booking-com", "hotels/search"
    match = dict(provider=provider, capability=capability, data={"results": []})
    calls = [[match], [dict(match, provider="wrong")], [dict(match, error="sensitive")], []]
    send = AsyncMock(side_effect=[{"success": True, "data": {"alexandria": row, "creditsCost": 5}} for row in calls])
    monkeypatch.setattr(live_catalog, "post_json", send)

    async def test():
        with firecrawl_guard.search_usage() as usage:
            args = (configured, provider, capability, {"query": "Orlando"})
            assert await live_catalog.read(*args) == {"results": []}
            for _ in range(4):
                with pytest.raises(ProviderError):
                    await live_catalog.read(*args)
            assert usage.credits == 20
            assert send.await_count == 4
            assert send.call_args.kwargs["retries"] == 1
            with pytest.raises(ProviderError):
                await live_catalog.read(configured, provider, "invalid", {})
            assert send.await_count == 4
    asyncio.run(test())

"""Ponte de referências em ASGI local. A autenticação global é testada em api.py."""

import asyncio
from dataclasses import replace
from datetime import date, datetime
from unittest.mock import AsyncMock

import httpx
import pytest
from fastapi import FastAPI

from celestia_engine import reference_jobs as jobs
from celestia_engine.models import Cabin, FareQuote, FlightOffer, Route, Source
from celestia_engine.providers import firecrawl_guard

PATH = "/api/jobs/references"
OWNER = {"X-Celestia-User": "a" * 64}
OTHER = {"X-Celestia-User": "b" * 64}
BODY = dict(origin="GRU", destination="MCO", depart="2030-03-02", cabin="economy")
DAY = date.fromisoformat(BODY["depart"])
SKY = FareQuote(Route("GRU", "MCO", "*"), DAY, Cabin.ECONOMY,
                1900, Source.SKYSCANNER, datetime(2030, 1, 2, 17))
FARE = FlightOffer(
    "CM", ("CM 702",), "GRU", "MCO", DAY, Cabin.ECONOMY, price_cash_brl=1950,
    source=Source.COPA, raw={"currency": "BRL", "fetched_at": "2030-01-02T17:00:00+00:00",
                             "source_url": "https://www.copaair.com/pt-br/"},
)


@pytest.fixture
def configured(settings, monkeypatch):
    monkeypatch.setenv("ENGINE_SOURCES", "skyscanner, copa")
    monkeypatch.setenv("ENGINE_DAILY_QUOTA", "6")
    monkeypatch.setattr(jobs, "_today", lambda: date(2030, 1, 2))
    monkeypatch.setattr(firecrawl_guard, "_pauses", {})
    monkeypatch.setattr(jobs.skyscanner, "quote", AsyncMock(return_value=[SKY]))
    monkeypatch.setattr(jobs.firecrawl, "scrape", AsyncMock(return_value=[FARE]))
    return replace(settings, skyscanner_api_key="test", firecrawl_api_key="test")


def client(settings):
    app = FastAPI()
    app.state.settings = settings
    jobs.install_reference_jobs(app)
    return httpx.AsyncClient(transport=httpx.ASGITransport(app=app), base_url="http://test",
                             headers=OWNER)


async def start(c, body=BODY, **kwargs):
    res = await c.post(PATH, json=body, **kwargs)
    assert res.status_code == 202 and res.json()["status"] in ("queued", "running")
    assert set(res.json()) == {"status", "jobId"}
    return PATH + "/" + res.json()["jobId"]


async def result(c, path):
    for _ in range(100):
        res = await c.get(path)
        assert res.status_code == 200 and "no-store" in res.headers["cache-control"]
        data = res.json()
        if data["status"] not in ("queued", "running"):
            return data
        await asyncio.sleep(0.002)
    pytest.fail("A busca não foi encerrada")


def test_price_contract_owned_and_exact(configured):
    jobs.skyscanner.quote.return_value = [SKY, replace(SKY, price_brl=1901)]
    jobs.firecrawl.scrape.return_value = [
        replace(FARE, price_cash_brl=50, destination="SFB"),
        replace(FARE, price_cash_brl=51, depart=date(2030, 3, 5)),
        replace(FARE, price_cash_brl=52, cabin=Cabin.BUSINESS),
        replace(FARE, price_cash_brl=None, price_miles=50000),
        replace(FARE, price_cash_brl=54, raw={**FARE.raw, "currency": "USD"}),
        replace(FARE, price_cash_brl=float("nan")), FARE,
    ]

    async def run():
        async with client(configured) as c:
            path = await start(c)
            assert (await c.get(path, headers=OTHER)).status_code == 404
            assert (await c.delete(path, headers=OTHER)).status_code == 404
            assert (await c.get(path, headers={"X-Celestia-User": "z"*64})).status_code == 400
            data = await result(c, path)
            assert data["status"] == "done" and not data["blocked"]
            assert set(data) == {"jobId", "status", "rows", "blocked"}
            assert sorted(data["rows"], key=lambda row: row["priceBrl"]) == [
                {**BODY, "source": "skyscanner", "priceBrl": 1900,
                 "sourceUrl": "https://www.skyscanner.com.br/",
                 "fetchedAt": "2030-01-02T17:00:00+00:00"},
                {**BODY, "source": "copa", "priceBrl": 1950,
                 "sourceUrl": FARE.raw["source_url"], "fetchedAt": FARE.raw["fetched_at"]},
            ]
    asyncio.run(run())


def test_disabled_invalid_and_no_rapidapi(configured, monkeypatch):
    async def run():
        cfg = replace(configured, skyscanner_api_key="", rapidapi_key="test", firecrawl_api_key="")
        async with client(cfg) as c:
            assert (await c.post(PATH, json=BODY)).status_code == 503
            for change in [dict(depart="2030-02-30"), dict(depart="1999-01-01"),
                           dict(depart="20300302"), dict(cabin="first"), dict(origin="GR1"),
                           dict(destination="GRU"), dict(passengers=2), dict(url="https://test")]:
                assert (await c.post(PATH, json={**BODY, **change})).status_code == 422
        async with client(replace(configured, mock_mode=True)) as c:
            assert (await c.post(PATH, json=BODY)).status_code == 503
        async with client(configured) as c:
            c.headers.clear()
            assert (await c.post(PATH, json=BODY)).status_code == 400
            c.headers.update(OWNER)
            monkeypatch.setenv("ENGINE_SOURCES", "skyscanner")
            assert (await c.post(PATH, json={**BODY, "cabin": "business"})).status_code == 503
            monkeypatch.delenv("ENGINE_SOURCES")
            assert (await c.post(PATH, json=BODY)).status_code == 503
    asyncio.run(run())
    jobs.skyscanner.quote.assert_not_awaited()
    jobs.firecrawl.scrape.assert_not_awaited()


def test_block_and_partial_results_hide_failures(configured, monkeypatch):
    jobs.firecrawl.scrape.side_effect = jobs.Blocked("sensitive")
    async def run():
        async with client(configured) as c:
            first = await result(c, await start(c))
            assert first["status"] == "done" and first["blocked"] == ["copa"]
            assert [r["source"] for r in first["rows"]] == ["skyscanner"]
            assert "sensitive" not in str(first)
            monkeypatch.setenv("ENGINE_SOURCES", "copa")
            assert (await c.post(PATH, json=BODY)).status_code == 503
            monkeypatch.setenv("ENGINE_SOURCES", "skyscanner")
            jobs.skyscanner.quote.side_effect = ValueError("sensitive")
            failed = await result(c, await start(c))
            assert failed["status"] == "failed" and "sensitive" not in str(failed)
    asyncio.run(run())


def test_quota_survives_app_restart_and_resets_next_day(configured, monkeypatch):
    monkeypatch.setenv("ENGINE_DAILY_QUOTA", "1")
    async def run():
        async with client(configured) as c:
            await result(c, await start(c))
        async with client(configured) as c:
            assert (await c.post(PATH, json=BODY)).status_code == 429
            async with client(configured) as other:
                other.headers.update(OTHER)
                await result(other, await start(other))
            monkeypatch.setattr(jobs, "_today", lambda: date(2030, 1, 3))
            await result(c, await start(c))
    asyncio.run(run())
    assert jobs.skyscanner.quote.await_count == 3


def test_cancel_limits_timeout_and_expiration(configured, monkeypatch):
    monkeypatch.setenv("ENGINE_SOURCES", "skyscanner")
    started, stopped = asyncio.Event(), asyncio.Event()

    async def wait(*args):
        started.set()
        try:
            await asyncio.Event().wait()
        finally:
            stopped.set()

    monkeypatch.setattr(jobs.skyscanner, "quote", wait)
    async def run():
        async with client(configured) as c:
            path = await start(c)
            await asyncio.wait_for(started.wait(), timeout=1)
            assert (await c.post(PATH, json=BODY)).status_code == 429
            monkeypatch.setattr(jobs, "_MAX_ACTIVE", 1)
            assert (await c.post(PATH, json=BODY, headers=OTHER)).status_code == 429
            assert (await c.delete(path)).status_code == 204
            assert stopped.is_set() and (await result(c, path))["status"] == "cancelled"
            monkeypatch.setattr(jobs, "_MAX_JOBS", 1)
            assert (await c.post(PATH, json=BODY)).status_code == 429
            now = jobs.monotonic()
            monkeypatch.setattr(jobs, "monotonic", lambda: now + jobs._TTL + 1)
            assert (await c.get(path)).status_code == 404
            monkeypatch.setattr(jobs, "_TIMEOUT", 0.005)
            assert (await result(c, await start(c)))["status"] == "failed"
    asyncio.run(run())


def test_real_app_to_provider_adapters_without_network(settings, monkeypatch):
    from celestia_engine.api import create_app

    monkeypatch.setenv("ENGINE_API_KEY", "internal-fixture")
    monkeypatch.setenv("ENGINE_SOURCES", "latam,skyscanner")
    monkeypatch.setenv("ENGINE_DAILY_QUOTA", "1")
    monkeypatch.setattr(firecrawl_guard, "_pauses", {})
    monkeypatch.setattr(jobs, "_today", lambda: date(2030, 1, 2))
    cfg = replace(settings, firecrawl_api_key="fire-test", skyscanner_api_key="sky-test")
    sky_post = AsyncMock(return_value={"status": "RESULT_STATUS_COMPLETE", "content": {
        "results": {"places": {"1": {"iata": "GRU"}, "2": {"iata": "MCO"}}, "quotes": {
            "test": {"minPrice": {"amount": "190000", "unit": "PRICE_UNIT_CENTI"},
                     "outboundLeg": {"originPlaceId": "1", "destinationPlaceId": "2",
                                     "departureDateTime": {"year": 2030, "month": 3, "day": 2}}},
        }},
    }})
    fire_post = AsyncMock(return_value={"success": True, "data": {
        "metadata": {"creditsUsed": 1, "statusCode": 200},
        "markdown": "GRU MCO 02/03/2030 R$ 1.950,00",
        "json": {"offers": [{"origin": "GRU", "destination": "MCO", "date": BODY["depart"],
                             "cabin": "economy", "currency": "BRL", "price_cash_brl": 1950}]},
    }})
    monkeypatch.setattr(jobs.skyscanner, "post_json", sky_post)
    monkeypatch.setattr(jobs.firecrawl, "post_json", fire_post)

    async def run():
        async with httpx.AsyncClient(transport=httpx.ASGITransport(app=create_app(cfg)),
                                    base_url="http://test", headers=OWNER) as c:
            assert (await c.post(PATH, json=BODY)).status_code == 401
            c.headers["Authorization"] = "Bearer internal-fixture"
            data = await result(c, await start(c))
            assert data["status"] == "done"
            assert {r["source"]: r["priceBrl"] for r in data["rows"]} == {
                "skyscanner": 1900, "latam": 1950,
            }
            assert not any(k in str(data) for k in ("internal-fixture", "fire-test", "sky-test"))
    asyncio.run(run())
    sky_post.assert_awaited_once()
    fire_post.assert_awaited_once()

"""Contratos Firecrawl v2, sem chamadas pagas e sem dados de clientes."""

import asyncio
import csv
import json
from dataclasses import replace
from datetime import date

import pytest

from celestia_engine.agents.base import AgentContext
from celestia_engine.agents.orchestrator import Orchestrator
from celestia_engine.agents.scrapers import LatamScraperAgent, STRATEGY_FUNCS
from celestia_engine.config import load_settings
from celestia_engine.models import Cabin, Route, SearchReport, SearchRequest, SearchStats, Source
from celestia_engine.pricing.calculator import PurchaseCalculator
from celestia_engine.providers import firecrawl as fc, firecrawl_guard as guard
from celestia_engine.providers import firecrawl_interact as interact, firecrawl_scripts as scripts
from celestia_engine.providers.base import ProviderError
from celestia_engine.storage.history import SearchHistoryStore

ROUTE = Route("GRU", "LIS", "LA")
DEPART = date(2030, 3, 14)
OPTIONS = dict(route=ROUTE, depart=DEPART, cabin=Cabin.BUSINESS)
PARSE = dict(**OPTIONS, carrier="LA", program="latampass", source=Source.LATAM)
TRIP = dict(origin="GRU", destination="LIS", date=DEPART.isoformat())
ITEM = dict(**TRIP, price_cash_brl=1226.5, currency="BRL", flight_numbers=["8084"], cabin="business")


def response(*, status=200, text="**R$** 1.226,50", credits=2, items=None):
    return {
        "success": True,
        "data": {
            "metadata": {"statusCode": status, "creditsUsed": credits, "scrapeId": "abc"},
            "markdown": "GRU → LIS 14/03/2030 " + text if text else text,
            "json": {"offers": [ITEM] if items is None else items},
        },
    }


@pytest.fixture(autouse=True)
def isolate(monkeypatch):
    monkeypatch.setattr(guard, "_pauses", {})


def test_brazilian_v2_contract(settings, monkeypatch):
    monkeypatch.setenv("FIRECRAWL_API_URL", "https://api.firecrawl.dev/v1/scrape")
    assert load_settings().firecrawl_api_url == "https://api.firecrawl.dev/v2/scrape"

    async def post(url, *, json_body, retries, **kwargs):
        assert url == "https://api.firecrawl.dev/v2/scrape"
        assert retries == 1
        assert json_body["location"] == {"country": "BR", "languages": ["pt-BR"]}
        assert json_body["proxy"] == "basic" and json_body["maxAge"] == 0
        assert "jsonOptions" not in json_body
        md, structured = json_body["formats"]
        assert md == "markdown" and structured["type"] == "json"
        assert structured["schema"]["properties"]["offers"]
        return response()

    cfg = replace(settings, firecrawl_api_key="test")
    monkeypatch.setattr(fc, "post_json", post)
    [offer] = asyncio.run(fc.scrape(cfg, site="latam", **OPTIONS))
    assert offer.flight_numbers == ("LA 8084",)
    assert offer.price_cash_brl == 1226.50 and offer.taxes_brl is None
    assert offer.raw["source_url"].startswith("https://www.latamairlines.com/")
    assert offer.raw["fetched_at"].endswith("+00:00")


@pytest.mark.parametrize("text", ["", None, "US$ 1.226,50", "R$ 11.226,50", "R$ 1.226,58",
                                  "LA 1226 50", "R$ 1226,5000"])
def test_reject_without_full_price_and_brl_mark(text):
    with guard.search_usage() as counts:
        assert fc.parse_firecrawl_payload(response(text=text), **PARSE) == []
        assert counts.rejected == 1


@pytest.mark.parametrize("change", [
    {"currency": "USD"}, {"currency": None}, {"cabin": "economy"}, {"cabin": None},
    {"price_cash_brl": True}, {"price_cash_brl": float("nan")}, {"price_cash_brl": "US$1226.50"},
])
def test_bad_items_cannot_taint_other_fares(change):
    rows = [None, dict(ITEM, **change), ITEM]
    [offer] = fc.parse_firecrawl_payload(response(items=rows), **PARSE)
    assert offer.price_cash_brl == 1226.50


def test_tax_must_be_present_even_for_award_zero(settings):
    item = dict(ITEM, price_miles=50000, taxes_brl=0)
    text = "50.000 milhas"
    [offer] = fc.parse_firecrawl_payload(response(text=text, items=[item]), **PARSE)
    calc = PurchaseCalculator(settings.milheiro_for, "latampass")
    assert offer.price_cash_brl is None and offer.price_miles == 50000
    assert offer.taxes_brl is None and calc.full_miles(offer) is None
    report = SearchReport(
        request=SearchRequest("GRU", "LIS", DEPART), offers=[offer],
        quotes=[], options=[], stats=SearchStats(), agent_log=[],
    )
    path = SearchHistoryStore(settings.history_dir).record(report)
    with path.open(encoding="utf-8") as handle:
        assert next(csv.DictReader(handle))["taxes_brl"] == ""
    [free] = fc.parse_firecrawl_payload(response(text=text + " + R$ 0,00", items=[item]), **PARSE)
    assert free.taxes_brl == 0 and calc.full_miles(free).cash_brl == 0
    Orchestrator._merge_offer(free, replace(offer, price_cash_brl=950, taxes_brl=100))
    assert free.taxes_brl == 0


@pytest.mark.parametrize("case", [dict(status=403), dict(status=410), dict(text="CAPTCHA"),
                                   dict(text="Access Denied"), dict(text="Página não encontrada")])
def test_page_block_aborts_entire_ladder(settings, monkeypatch, case):
    calls = []

    async def post(*args, **kwargs):
        calls.append("scrape")
        return response(**case)

    async def local(*args, **kwargs):
        calls.append("local")

    cfg = replace(settings, firecrawl_api_key="test",
                  scrape_strategies="firecrawl_scrape,playwright_local")
    monkeypatch.setattr(fc, "post_json", post)
    monkeypatch.setitem(STRATEGY_FUNCS, "playwright_local", local)
    agent = LatamScraperAgent(AgentContext(settings=cfg))
    for _ in range(2):
        with pytest.raises(guard.Blocked):
            asyncio.run(agent.fetch_offers(ROUTE, DEPART))
    assert calls == ["scrape"]


def test_repeated_block_increases_delay(monkeypatch):
    monkeypatch.setattr(guard, "monotonic", lambda: 0)
    with pytest.raises(guard.Blocked), guard.source_guard("latam"):
        guard.check_text("Access denied")
    monkeypatch.setattr(guard, "monotonic", lambda: 61)
    with pytest.raises(guard.Blocked), guard.source_guard("latam"):
        guard.check_text("captcha")
    monkeypatch.setattr(guard, "monotonic", lambda: 122)
    with pytest.raises(guard.Blocked):
        guard.check_pause("latam")


def test_credit_limits_survive_another_search(settings, monkeypatch):
    calls = []

    async def post(*args, **kwargs):
        calls.append(1)
        return response(credits=3)

    monkeypatch.setattr(fc, "post_json", post)
    cfg = replace(settings, firecrawl_api_key="test",
                  firecrawl_credits_per_search=3, firecrawl_credits_per_day=5)
    with guard.search_usage() as usage:
        asyncio.run(fc.scrape(cfg, site="latam", **OPTIONS))
        with pytest.raises(ProviderError, match="limite"):
            asyncio.run(fc.scrape(cfg, site="latam", **OPTIONS))
        assert usage.credits == 3
    with guard.search_usage(), pytest.raises(ProviderError, match="ultrapassado"):
        asyncio.run(fc.scrape(cfg, site="latam", **OPTIONS))
    with guard.search_usage(), pytest.raises(ProviderError, match="atingido"):
        asyncio.run(fc.scrape(cfg, site="latam", **OPTIONS))
    assert len(calls) == 2


def test_cancel_during_open_still_closes_session(settings, monkeypatch):
    started = asyncio.Event()
    finish = asyncio.Event()
    closed = []

    async def post(*args, **kwargs):
        assert kwargs["json_body"]["location"]["country"] == "BR"
        started.set()
        await finish.wait()
        return response()

    async def close(cfg, scrape_id):
        closed.append(scrape_id)

    async def run():
        task = asyncio.create_task(interact.open_session(settings, "https://example.test"))
        await started.wait()
        task.cancel()
        finish.set()
        with pytest.raises(asyncio.CancelledError):
            await task

    monkeypatch.setattr(interact, "post_json", post)
    monkeypatch.setattr(interact, "close_session", close)
    asyncio.run(asyncio.wait_for(run(), timeout=3))
    assert closed == ["abc"]


def test_interact_snapshot_not_the_agent_output_is_evidence(settings, monkeypatch):
    async def post(*args, **kwargs):
        return {"success": True, "result": "GRU LIS 2030-03-14 R$ 1.226,50",
                "output": json.dumps({"offers": [
                    {**TRIP, "price": 1226.50, "currency": "BRL"}, {**TRIP, "price": 10, "currency": "BRL"},
                ]})}

    monkeypatch.setattr(interact, "post_json", post)
    parsed = json.loads(asyncio.run(interact.interact(settings, "abc", "passo")))
    assert [row["price"] for row in parsed["offers"]] == [1226.50]


def test_interact_block_prevents_next_action_and_closes(settings, monkeypatch):
    seen = []

    async def post(url, **kwargs):
        seen.append(url.rsplit("/", 1)[-1])
        return response() if len(seen) == 1 else {"output": "Access Denied"}

    async def close(*args):
        seen.append("delete")

    monkeypatch.setattr(interact, "post_json", post)
    monkeypatch.setattr(scripts, "close_session", close)
    with pytest.raises(guard.Blocked):
        asyncio.run(scripts._run_steps(settings, "https://example.test", ["p1", "p2"]))
    assert seen == ["scrape", "interact", "delete"]


def test_queued_cancel_does_not_open_or_spend(settings, monkeypatch):
    calls = []

    async def post(*args, **kwargs):
        calls.append("scrape")
        return response()

    async def run():
        lock = asyncio.Lock()
        guard._locks[asyncio.get_running_loop()] = lock
        async with lock:
            task = asyncio.create_task(interact.open_session(settings, "https://example.test"))
            await asyncio.sleep(0)
            await asyncio.sleep(0)
            task.cancel()
            with pytest.raises(asyncio.CancelledError):
                await task

    monkeypatch.setattr(interact, "post_json", post)
    asyncio.run(asyncio.wait_for(run(), timeout=3))
    assert not calls


def test_missing_cost_stops_subsequent_scrape_without_fabricating_credit_usage(settings, monkeypatch):
    async def post(*args, **kwargs):
        return response(credits=None)

    cfg = replace(settings, firecrawl_api_key="test")
    monkeypatch.setattr(fc, "post_json", post)
    with guard.search_usage() as usage:
        asyncio.run(fc.scrape(cfg, site="latam", **OPTIONS))
        assert usage.credits == 0 and usage.incomplete
        with pytest.raises(ProviderError, match="limite"):
            asyncio.run(fc.scrape(cfg, site="latam", **OPTIONS))


@pytest.mark.parametrize("change", [
    {"origin": "CGH"}, {"destination": "OPO"}, {"date": "2030-03-15"},
    {"origin": None}, {"destination": None}, {"date": None},
])
def test_mismatching_or_missing_route_and_day_are_rejected(change):
    item = dict(ITEM, price=1226.5, **change)
    assert not fc.parse_firecrawl_payload(response(items=[item]), **PARSE)
    assert not interact.parse_interact_output(
        json.dumps({"offers": [item]}), carrier="LA", program="latampass", route=ROUTE,
        depart=DEPART, source=Source.LATAM, usd_brl_rate=5.4,
    )


def test_mismatching_snapshot_cannot_confirm_json():
    payload = response()
    payload["data"]["markdown"] = "GRU OPO 2030-03-14 R$ 1.226,50"
    assert not fc.parse_firecrawl_payload(payload, **PARSE)
    output = json.dumps({"offers": [dict(ITEM, price=1226.50)]})
    assert not json.loads(interact._confirmed_output(output, payload["data"]["markdown"]))["offers"]


def test_calendar_checks_route_cabin_and_window():
    row = dict(TRIP, price=500, currency="BRL", cabin="business")
    data = json.dumps({"calendar": [
        row, dict(row, date="2030-03-15"), dict(row, destination="OPO"), dict(row, cabin="economy"),
    ]})
    [price] = interact.parse_calendar_output(
        data, usd_brl_rate=5.4, origin="GRU", destination="LIS", start=DEPART, end=DEPART,
        cabin=Cabin.BUSINESS,
    )
    assert price.price_brl == 500 and price.date == DEPART


@pytest.mark.parametrize("message,raised", [
    ("HTTP 403. Resposta do servidor: TOKEN_PRIVADO", guard.Blocked),
    ("Access Denied TOKEN_PRIVADO", guard.Blocked),
    ("Falha de conexão TOKEN_PRIVADO", ProviderError),
])
def test_transport_error_never_leaks_session_or_body(settings, monkeypatch, message, raised):
    async def post(url, **kwargs):
        raise ProviderError(f"POST {url} → {message}")

    monkeypatch.setattr(fc, "post_json", post)
    monkeypatch.setattr(interact, "post_json", post)
    cfg = replace(settings, firecrawl_api_key="test")
    for coro in (fc.scrape(cfg, site="latam", **OPTIONS),
                 interact.open_session(cfg, "https://example.test"),
                 interact.interact(cfg, "SESSION_PRIVADA", "passo")):
        with pytest.raises(raised) as exc:
            asyncio.run(coro)
        assert "SESSION_PRIVADA" not in str(exc.value)
        assert "TOKEN_PRIVADO" not in str(exc.value)
        assert "https://" not in str(exc.value)


def test_no_first_airport_fallback():
    for script in scripts.SCRIPTS.values():
        steps = script.build_steps(
            route=ROUTE, depart=DEPART, origin="GRU", destination="LIS",
            cabin=Cabin.BUSINESS, start=DEPART, end=DEPART,
        )
        assert "primeira sugestão" not in steps[0]
        assert "AIRPORT_MISMATCH" in steps[0]
        assert all(key in steps[-1] for key in ('"origin"', '"destination"', '"date"'))

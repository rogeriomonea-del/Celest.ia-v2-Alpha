"""Contrato documentado da API Indicative v3, sem consultar uma conta real."""

import asyncio
from dataclasses import replace
from datetime import date
from unittest.mock import AsyncMock

import pytest

from celestia_engine.agents.base import AgentContext
from celestia_engine.agents.prefilter import PriceScoutAgent
from celestia_engine.models import Cabin, Route, Source
from celestia_engine.providers import skyscanner as sky
from celestia_engine.providers.base import ProviderError

ROUTE = Route("GRU", "MCO", "*")
DAY = date(2030, 2, 19)


@pytest.fixture
def payload():
    return {
        "status": "RESULT_STATUS_COMPLETE",
        "content": {"results": {
            "places": {
                "11": {"entityId": "11", "iata": "GRU"},
                "22": {"entityId": "22", "iata": "MCO"},
                "33": {"entityId": "33", "iata": "SFB"},
            },
            "quotes": {"a": {
                "minPrice": {"amount": "125099", "unit": "PRICE_UNIT_CENTI"},
                "outboundLeg": {
                    "originPlaceId": "11",
                    "destinationPlaceId": "22",
                    "departureDateTime": {"year": 2030, "month": 2, "day": 19},
                },
            }},
        }},
    }


def test_request_is_fixed_one_way_in_brl(settings, monkeypatch, payload):
    post = AsyncMock(return_value=payload)
    monkeypatch.setattr(sky, "post_json", post)
    cfg = replace(settings, skyscanner_api_key="test-only", http_timeout_s=5)
    quotes = asyncio.run(sky.quote(cfg, ROUTE, DAY, Cabin.ECONOMY))
    post.assert_awaited_once_with(
        "https://partners.api.skyscanner.net/apiservices/v3/flights/indicative/search",
        json_body={"query": {
            "market": "BR", "locale": "pt-BR", "currency": "BRL",
            "queryLegs": [{
                "originPlace": {"queryPlace": {"iata": "GRU"}},
                "destinationPlace": {"queryPlace": {"iata": "MCO"}},
                "fixedDate": {"year": 2030, "month": 2, "day": 19},
            }],
        }},
        headers={"x-api-key": "test-only"},
        timeout_s=5,
    )
    assert len(quotes) == 1
    quote = quotes[0]
    assert quote.route == ROUTE and quote.depart == DAY and quote.price_brl == 1250.99
    assert quote.cabin == Cabin.ECONOMY and quote.source == Source.SKYSCANNER


@pytest.mark.parametrize("cabin", [Cabin.BUSINESS, Cabin.PREMIUM])
def test_no_economy_substitution_or_hidden_calls(settings, monkeypatch, payload, cabin):
    cfg = replace(settings, skyscanner_api_key="test-only")
    post = AsyncMock(return_value=payload)
    monkeypatch.setattr(sky, "post_json", post)
    ctx = AgentContext(settings=cfg)
    assert asyncio.run(PriceScoutAgent(ctx).prefilter([(ROUTE, DAY)], cabin)) == {}
    assert ctx.subagents_spawned == 0
    assert asyncio.run(sky.quote(cfg, ROUTE, DAY, cabin)) == []
    assert sky.parse_partners_payload(payload, ROUTE, DAY, cabin) == []
    post.assert_not_awaited()


@pytest.mark.parametrize("unit,amount", [
    ("WHOLE", "1234"), ("CENTI", "123400"),
    ("MILLI", "1234000"), ("MICRO", "1234000000"),
])
def test_price_units(payload, unit, amount):
    row = payload["content"]["results"]["quotes"]["a"]
    row["minPrice"] = {"amount": amount, "unit": "PRICE_UNIT_" + unit}
    assert [q.price_brl for q in sky.parse_partners_payload(
        payload, ROUTE, DAY, Cabin.ECONOMY
    )] == [1234]


@pytest.mark.parametrize("changes", [
    {"currency": "EUR"}, {"currencyCode": "USD"}, {"unit": "PRICE_UNIT_UNSPECIFIED"},
    {"unit": None}, {"amount": "NaN"}, {"amount": "-100"}, {"amount": 0},
    {"amount": "Infinity"}, {"amount": True}, {"amount": None},
])
def test_reject_bad_prices_without_losing_siblings(payload, changes):
    rows = payload["content"]["results"]["quotes"]
    rows["bad"] = dict(rows["a"], minPrice={**rows["a"]["minPrice"], **changes})
    rows["malformed"] = None
    assert [q.price_brl for q in sky.parse_partners_payload(
        payload, ROUTE, DAY, Cabin.ECONOMY
    )] == [1250.99]


@pytest.mark.parametrize("leg", [
    {"originPlaceId": "unknown"}, {"destinationPlaceId": "33"},
    {"departureDateTime": {"year": 2030, "month": 2, "day": 20}},
    {"departureDateTime": None},
])
def test_reject_nearby_airports_unknown_ids_other_dates_and_return_fares(payload, leg):
    rows = payload["content"]["results"]["quotes"]
    rows["roundtrip"] = dict(rows["a"], inboundLeg={"originPlaceId": "22"})
    rows["a"]["outboundLeg"].update(leg)
    assert sky.parse_partners_payload(payload, ROUTE, DAY, Cabin.ECONOMY) == []


def test_no_reflected_secret_in_logs(settings, monkeypatch):
    cfg = replace(settings, skyscanner_api_key="test-secret")
    monkeypatch.setattr(sky, "post_json", AsyncMock(side_effect=ProviderError("test-secret")))
    ctx = AgentContext(settings=cfg)
    assert asyncio.run(PriceScoutAgent(ctx).prefilter([(ROUTE, DAY)], Cabin.ECONOMY)) == {}
    assert "test-secret" not in str(ctx.log_lines)
    assert "1 adulto" in str(ctx.log_lines)
    assert "Falha ao consultar" in str(ctx.log_lines)


def test_rapid_only_still_supports_business(settings, monkeypatch):
    cfg = replace(settings, rapidapi_key="test-only", rapidapi_sky_enabled=True)
    fetch = AsyncMock(return_value=[])
    monkeypatch.setattr(sky, "_quote_rapidapi", fetch)
    asyncio.run(sky.quote(cfg, ROUTE, DAY, Cabin.BUSINESS))
    fetch.assert_awaited_once_with(cfg, ROUTE, DAY, Cabin.BUSINESS)

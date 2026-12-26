"""Amostra sintética do contrato flights-google-com, sem pesquisar na rede."""

import asyncio
from dataclasses import replace
from datetime import date
from unittest.mock import AsyncMock
from uuid import UUID

import pytest

from celestia_engine.models import Cabin
from celestia_engine.providers import alexandria_flights as google
from celestia_engine.providers.base import ProviderError
from celestia_engine.providers.firecrawl_guard import Blocked, search_usage
from celestia_engine.reference_jobs import ReferenceRequest, _fetch, _sources

DAY = date(2030, 5, 10)
REQUEST = ReferenceRequest(origin="GRU", destination="MCO", depart=DAY.isoformat(), cabin="business")


@pytest.fixture
def result():
    return {
        "query": {"origin": "GRU", "destination": "MCO", "departure_date": DAY.isoformat(),
                  "currency": "BRL", "market": "BR", "cabin_class": "business"},
        "observed_at_ms": 1893456000000, "stage": "one_way", "price_scope": "one_way_total",
        "priced_passengers": {"adults": 1, "children": 0, "infants_in_seat": 0, "infants_on_lap": 0},
        "search_url": "https://www.google.com/travel/flights?tfs=example",
        "flights": [{
            "origin": "GRU", "destination": "MCO", "airport_change": False,
            "cabin_matches_request": True, "price": {"amount": 2300, "currency": "BRL"},
            "segments": [
                {"origin": "GRU", "destination": "PTY", "cabin_class": "business",
                 "departure_local": "2030-05-10T22:00:00"},
                {"origin": "PTY", "destination": "MCO", "cabin_class": "business",
                 "departure_local": "2030-05-11T08:00:00"},
            ],
        }],
    }


def envelope(result, **override):
    call = {"provider": "flights-google-com", "capability": "flights/search_flights",
            "upstreamStatus": 200, "data": result, **override}
    return {"success": True, "data": {"alexandria": [call], "creditsCost": 5}}


def parse(result, **overrides):
    return google.parse(envelope(result, **overrides), "GRU", "MCO", DAY, Cabin.BUSINESS)


def test_source_uses_typed_one_way_search_and_real_cost(result, settings, monkeypatch):
    request = AsyncMock(return_value=envelope(result))
    monkeypatch.setattr(google, "post_json", request)
    monkeypatch.setenv("ENGINE_SOURCES", "google_flights")
    cfg = replace(settings, firecrawl_api_key="fixture", firecrawl_credits_per_day=5)
    assert _sources(cfg, Cabin.BUSINESS) == (["google_flights"], [])
    with search_usage() as usage:
        row = asyncio.run(_fetch(cfg, REQUEST, "google_flights"))
        assert usage.credits == 5 and not usage.incomplete
    assert row["priceBrl"] == 2300 and row["sourceUrl"] == result["search_url"]
    assert row["fetchedAt"] == "2030-01-01T00:00:00+00:00"
    assert row["cabin"] == "business" and row["source"] == "google_flights"
    body = request.await_args.kwargs["json_body"]
    assert set(body) == {"alexandria"}
    assert body["alexandria"]["options"]["cabin_class"] == "business"
    assert request.await_args.kwargs["retries"] == 1
    assert UUID(request.await_args.kwargs["headers"]["x-request-id"]).version == 4
    with pytest.raises(ProviderError, match="limite"):
        asyncio.run(_fetch(cfg, REQUEST, "google_flights"))
    assert request.await_count == 1


@pytest.mark.parametrize("case", ["arrival", "mixed", "date", "airport", "disconnected", "price", "scope"])
def test_wrong_ticket_dropped(result, case):
    flight = result["flights"][0]
    if case == "arrival":
        flight["destination"] = "SFB"
    elif case == "mixed":
        flight["segments"][1]["cabin_class"] = "economy"
    elif case == "date":
        flight["segments"][0]["departure_local"] = "2030-05-11T01:00:00"
    elif case == "airport":
        flight["airport_change"] = True
    elif case == "disconnected":
        flight["segments"][1]["origin"] = "BOG"
    elif case == "price":
        flight["price"]["currency"] = "EUR"
    else:
        flight["cabin_matches_request"] = False
    assert parse(result) is None


def test_no_round_trip_from_or_other_group_or_failure(result):
    with pytest.raises(Blocked):
        parse(result, upstreamStatus=403)
    with pytest.raises(ProviderError):
        parse(result, error={"message": "not available"})
    with pytest.raises(ProviderError):
        parse({**result, "price_scope": "round_trip_from"})
    with pytest.raises(ProviderError):
        parse({**result, "priced_passengers": {"adults": 2}})
    assert parse({**result, "search_url": "https://www.google.com/url?q=test"})["sourceUrl"] is None

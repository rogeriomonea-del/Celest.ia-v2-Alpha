"""Referências de preço e metadados que podem ficar ausentes."""

from datetime import date, datetime

import pytest

from celestia_engine.api import _flight_json, _report_json
from celestia_engine.models import (
    Cabin, FareQuote, FlightOffer, Route, SearchReport, SearchRequest, SearchStats, Source,
)


@pytest.mark.parametrize("source", [Source.SKYSCANNER, Source.GOOGLE_FLIGHTS])
def test_reference_never_becomes_flight_or_group_price(settings, source):
    depart = date(2030, 3, 10)
    quote = FareQuote(
        Route("GRU", "MCO", "CM", False, "PTY"), depart, Cabin.ECONOMY, 1900,
        source, datetime(2030, 1, 1, 14),
    )
    req = SearchRequest("GRU", "MCO", depart, date(2030, 3, 17), passengers=2)
    body = _report_json(SearchReport(req, [quote], [], [], SearchStats(), []), settings)
    assert body["flights"] == body["options"] == []
    assert body["lastResort"]["bookingUrl"]
    ref, = body["quotes"]
    assert ref["priceScope"] == "one_way_one_adult"
    assert ref["priceBrl"] == 1900 and ref["cabin"] == "economy"
    assert ref["indicative"] and ref["fetchedAt"] == "2030-01-01T14:00:00+00:00"
    if source == Source.SKYSCANNER:
        assert ref["route"] == "GRU-MCO"  # o pré-filtro não confirma CM nem PTY


def test_clock_times_cannot_fabricate_duration_or_connection(settings):
    offer = FlightOffer(
        "CM", ("CM 702",), "GRU", "PTY", date(2030, 3, 10), Cabin.BUSINESS,
        raw={"departure_time": "8:05 PM", "arrival_time": "23:20",
             "layovers": [{"airport": "PTY"}]},
    )
    card = _flight_json(offer, settings, 30)
    assert card["departureTime"] == "20:05" and card["arrivalTime"] == "23:20"
    assert card["arrivalDayOffset"] is card["durationMin"] is None
    assert card["stops"][0]["layoverMin"] is None
    offer.raw = {"duration_min": 315, "route_via": "XYZ"}
    card = _flight_json(offer, settings, 30)
    assert card["durationMin"] == 315
    assert card["departureTime"] is card["arrivalTime"] is None
    assert card["stops"] == [] and card["scheduleEstimated"] is False


def test_real_engine_refuses_without_secret_and_ignores_loopback(settings, monkeypatch):
    from fastapi.testclient import TestClient
    from celestia_engine.api import create_app

    monkeypatch.delenv("ENGINE_API_KEY", raising=False)
    with TestClient(create_app(settings)) as client:
        assert client.get("/api/health").status_code == 200
        assert client.get("/api/status").status_code == 401
        assert client.post("/api/jobs/references").status_code == 401
    monkeypatch.setenv("ENGINE_API_KEY", "fixture-only")
    with TestClient(create_app(settings)) as client:
        assert client.post("/api/search", headers={"Authorization": "Bearer wrong"}).status_code == 401
        assert client.get("/api/scripts").status_code == 401
        res = client.get("/api/status", headers={"Authorization": "Bearer fixture-only", "Origin": "https://example.org"})
        assert res.status_code == 200 and res.headers["cache-control"] == "no-store"
        assert "access-control-allow-origin" not in res.headers
        assert "fixture-only" not in res.text

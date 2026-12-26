"""Contrato offline do comparador de voos, inclusive a continuação de ida e volta."""

import asyncio
from copy import deepcopy
from types import SimpleNamespace
from unittest.mock import AsyncMock

import pytest

from celestia_engine.models import Cabin
from celestia_engine.providers import live_flights
from celestia_engine.providers.base import ProviderError

PARTY = {"adults": 2, "children": 0, "infants_in_seat": 0, "infants_on_lap": 0}
OUT, BACK = "2030-05-10", "2030-05-17"


@pytest.fixture
def trip():
    return SimpleNamespace(origin="GRU", destination="MCO", depart=OUT, returnDate=None,
                           cabin=Cabin.BUSINESS, adults=2, children=0, infants=0, sort="best", direct=False)


def flight(number="100", total=6000, duration=540, back=False):
    origin, destination, day = ("MCO", "GRU", BACK) if back else ("GRU", "MCO", OUT)
    segment = {
        "origin": origin, "destination": destination, "airline": "LA", "airline_name": "LATAM",
        "flight_number": number, "departure_local": day + "T11:20:00", "arrival_local": day + "T20:20:00",
        "cabin_class": "business",
    }
    return {
        "origin": origin, "destination": destination, "cabin_matches_request": True, "airport_change": False,
        "duration_minutes": duration, "stops": 0, "segments": [segment], "bags_included": {"carry_on": 2},
        "selection": [{"airline": "LA", "flight_number": number, "origin": origin,
                       "destination": destination, "departure_date": day}],
        "price": {"amount": total, "currency": "BRL"},
    }


def page(rows, stage="one_way", selection=None):
    confirmed = flight(selection[0]["flight_number"]) if selection else None
    return {
        "stage": stage, "price_scope": {"one_way": "one_way_total", "outbound": "round_trip_from",
                                        "return": "round_trip_total"}[stage],
        "query": {
            **PARTY, "currency": "BRL", "market": "BR", "origin": "GRU", "destination": "MCO",
            "cabin_class": "business", "departure_date": OUT, "return_date": None if stage == "one_way" else BACK,
            "selected_outbound": selection or [],
        },
        "priced_passengers": PARTY.copy(), "flights": rows, "observed_at_ms": 1893456000000,
        "selected_outbound": confirmed,
        "search_url": "https://www.google.com/travel/flights?tfs=test",
    }


def run(monkeypatch, trip, *responses):
    reader = AsyncMock(side_effect=responses)
    monkeypatch.setattr(live_flights, "read", reader)
    rows = asyncio.run(live_flights.search(None, trip))
    return rows, [call.args[3] for call in reader.await_args_list]


@pytest.mark.parametrize(("sort", "first"), [("best", "100"), ("fastest", "101"), ("cheapest", "102")])
def test_only_the_selected_pair_total_is_used(monkeypatch, trip, sort, first):
    trip.returnDate, trip.sort = BACK, sort
    out = [flight(), flight("101", 7000, 510), flight("102", 5900, 590)]
    selection = next(item["selection"] for item in out if item["selection"][0]["flight_number"] == first)
    back = [flight("200", 9100, back=True), flight("201", 8200, back=True)]
    rows, calls = run(monkeypatch, trip, page(out, "outbound"), page(back, "return", selection))
    assert calls[1] == {**calls[0], "selected_outbound": selection}
    assert len(calls) == 2 and "selected_outbound" not in calls[0]
    assert sorted(row["total"] for row in rows) == [8200, 9100]
    for row in rows:
        assert row["adults"] == 2 and row["cabin"] == "business" and row["currency"] == "BRL"
        assert row["legs"][0]["segments"][0]["flightNumber"] == first
        assert row["legs"][1]["segments"][0]["departLocal"].startswith(BACK)
        assert row["legs"][1]["segments"][0]["origin"] == "MCO"
        assert row["legs"][0]["carryOn"] == 2 and row["legs"][0]["checked"] is None


def test_direct_flag_and_untrusted_link(monkeypatch, trip):
    trip.direct = True
    connection = flight()
    connection["stops"] = 1
    connection["segments"] = [
        {**connection["segments"][0], "destination": "PTY", "arrival_local": OUT + "T15:00:00"},
        {**connection["segments"][0], "origin": "PTY", "departure_local": OUT + "T16:00:00"},
    ]
    payload = page([connection, flight("201")])
    payload["query"]["max_stops"] = 0
    payload["search_url"] = "https://www.google.com.evil.example/travel/flights"
    rows, calls = run(monkeypatch, trip, payload)
    assert len(calls) == 1 and calls[0]["max_stops"] == 0
    assert "return_date" not in calls[0]
    assert len(rows) == 1 and rows[0]["sourceUrl"] is None
    assert len(rows[0]["legs"]) == 1 and rows[0]["legs"][0]["stops"] == 0
    assert rows[0]["fetchedAt"] == "2030-01-01T00:00:00+00:00"
    trip.direct = False
    rows, _ = run(monkeypatch, trip, page([connection]))
    assert rows[0]["legs"][0]["stops"] == 1


def test_group_with_child_and_lap_infant(monkeypatch, trip):
    trip.children = trip.infants = 1
    payload = page([flight()])
    for key in ("query", "priced_passengers"):
        payload[key].update(children=1, infants_on_lap=1)
    rows, calls = run(monkeypatch, trip, payload)
    assert calls[0]["children"] == 1 and calls[0]["infants_on_lap"] == 1
    assert calls[0]["infants_in_seat"] == 0
    assert rows[0]["children"] == 1 and rows[0]["infants"] == 1 and rows[0]["total"] == 6000
    payload["priced_passengers"]["infants_on_lap"] = 0
    with pytest.raises(ProviderError):
        run(monkeypatch, trip, payload)


def test_direct_filter_applies_to_both_directions(monkeypatch, trip):
    trip.direct, trip.returnDate = True, BACK
    out = flight()
    outbound = page([out], "outbound")
    inbound = page([flight(back=True)], "return", out["selection"])
    for response in (outbound, inbound):
        response["query"]["max_stops"] = 0
    rows, calls = run(monkeypatch, trip, outbound, inbound)
    assert len(rows) == 1 and [o["max_stops"] for o in calls] == [0, 0]
    inbound["query"]["max_stops"] = 1
    with pytest.raises(ProviderError):
        run(monkeypatch, trip, outbound, inbound)


def test_bad_outbound_rows_do_not_trigger_second_call(monkeypatch, trip):
    trip.returnDate = BACK
    bad = [flight() for _ in range(8)]
    bad[0]["segments"][0]["cabin_class"] = "economy"
    bad[1]["airport_change"] = True
    bad[2]["segments"][0]["departure_local"] = BACK + "T10:00:00"
    bad[3]["selection"][0]["flight_number"] = "999"
    bad[4]["price"]["amount"] = float("nan")
    bad[5]["price"]["currency"] = "USD"
    bad[6]["cabin_matches_request"] = False
    bad[7]["destination"] = "SFB"
    rows, calls = run(monkeypatch, trip, page(bad, "outbound"))
    assert not rows and len(calls) == 1


@pytest.mark.parametrize("case", ["scope", "selection", "party", "date", "origin", "cabin", "downgrade"])
def test_reject_other_pair_or_one_way_fallback(monkeypatch, trip, case):
    trip.returnDate = BACK
    out = flight()
    inbound = page([flight(back=True)], "return", deepcopy(out["selection"]))
    if case == "scope":
        inbound["price_scope"] = "one_way_total"
    elif case == "selection":
        inbound["query"]["selected_outbound"][0]["flight_number"] = "999"
    elif case == "party":
        inbound["priced_passengers"]["adults"] = 1
    elif case == "downgrade":
        inbound["selected_outbound"]["segments"][0]["cabin_class"] = "economy"
    else:
        key = {"date": "return_date", "origin": "origin", "cabin": "cabin_class"}[case]
        inbound["query"][key] = "other"
    with pytest.raises(ProviderError):
        run(monkeypatch, trip, page([out], "outbound"), inbound)

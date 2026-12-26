"""Contrato sintético de hotéis. Nenhuma consulta externa ou reserva."""

import asyncio
from unittest.mock import AsyncMock, call

import pytest

from celestia_engine.live_travel import HotelRequest
from celestia_engine.providers import live_hotels as hotels
from celestia_engine.providers.base import ProviderError


def money(value):
    return {"amount": value, "currency": "BRL"}


def room(base, fee, free):
    return {
        "block_id": str(base), "fits_party": True, "fits_party_units": 1, "rooms_left": 1,
        "room_name": f"Quarto {base}", "price": {
            "price_type": "public", "total": money(base), "excluded_charges": money(fee),
            "total_including_excluded_charges": money(base + fee),
        },
        "cancellation": {"free_cancellation": free, "free_before_date": "2035-02-01" if free else None},
    }


@pytest.fixture
def query():
    return HotelRequest(kind="hotels", place="Orlando", country="US", checkIn="2035-02-10",
                        checkOut="2035-02-17", adults=2, rooms=1)


@pytest.fixture
def responses():
    stay = {"adults": 2, "rooms": 1, "children_ages": [], "checkin": "2035-02-10", "nights": 7,
            "checkout": "2035-02-17", "currency": "BRL", "lang": "pt-br"}
    card = {
        "hotel_id": 101, "name": "Hotel A", "country_code": "us", "display_location": "Orlando",
        "is_sold_out": False, "is_sponsored": False, "review_score": 9.1, "review_count": 123,
        "star_rating_type": "stars", "star_rating": 4, "accommodation_type_id": 204,
        "recommended_units": [{"quantity": 1, "occupancy": 2, "room_name": "Quarto da busca"}],
        "free_cancellation": True, "price_type": "public", "price": money(900),
        "excluded_charges": money(100), "price_including_excluded_charges": money(1000),
        "excluded_charges_all_priced": True,
        "url": "https://www.booking.com/hotel/us/example.html?sid=discard&checkin=2020-01-01",
    }
    other = {**card, "hotel_id": 202, "name": "Hotel B", "is_sponsored": True,
             "url": "https://www.booking.com.invalid/hotel/us/b.html", "star_rating_type": "squares"}
    page = {**stay, "observed_at_ms": 1893456000000, "query": "Orlando", "name_match": True,
            "results": [card, other]}
    details = {**stay, "hotel_id": 101, "is_sold_out": False, "observed_at_ms": 1893456010000,
               "offers": [room(800, 400, True), room(950, 150, False)]}
    return page, details


def run(monkeypatch, settings, query, responses):
    read = AsyncMock(side_effect=responses)
    monkeypatch.setattr(hotels, "read", read)
    return asyncio.run(hotels.search(settings, query)), read


def test_same_stay_and_one_follow_up_lowest_inclusive_price_keeps_own_terms(monkeypatch, settings, query, responses):
    (a, b), read = run(monkeypatch, settings, query, responses)
    stay = {"checkin": query.checkIn, "checkout": query.checkOut, "adults": 2, "rooms": 1,
            "currency": "BRL", "lang": "pt-br"}
    assert read.await_args_list == [
        call(settings, "booking-com", "hotels/search", {
            **stay, "query": "Orlando", "country_code": "us", "sort": "review_score_and_price",
            "filters": "ht_id=204", "rows": 10,
        }),
        call(settings, "booking-com", "hotels/availability", {**stay, "hotel_id": 101}),
    ]
    assert a["verified"] and not a["sponsored"] and a["stars"] == 4
    assert a["total"] == 1100 and a["nightly"] == 157.14 and a["fees"] == 150
    assert a["room"] == "Quarto 950" and a["freeCancellation"] is False and a["cancelBefore"] is None
    assert a["fetchedAt"] == "2030-01-01T00:00:10+00:00"
    assert a["sourceUrl"] == (
        "https://www.booking.com/hotel/us/example.html?checkin=2035-02-10&checkout=2035-02-17"
        "&group_adults=2&group_children=0&no_rooms=1&selected_currency=BRL"
    )
    assert not b["verified"] and b["sponsored"] and b["stars"] is None and b["sourceUrl"] is None
    assert b["total"] == 1000 and b["freeCancellation"] and b["room"] == "Quarto da busca"


@pytest.mark.parametrize("change", [
    {"name_match": False}, {"query": "Paris"}, {"checkin": "2035-03-10"}, {"checkout": "2035-02-16"},
    {"adults": 1}, {"children_ages": [5]}, {"currency": "USD"}, {"rooms": 2}, {"nights": 2},
])
def test_no_wrong_destination_or_stay(monkeypatch, settings, query, responses, change):
    responses[0].update(change)
    with pytest.raises(ProviderError):
        run(monkeypatch, settings, query, responses)


def test_no_availability_request_for_invalid_or_ambiguous_rows(monkeypatch, settings, query, responses):
    page, _ = responses
    page["results"] = [{**page["results"][0], **override} for override in [
        {"accommodation_type_id": 220}, {"is_sold_out": True}, {"is_closed": True}, {"country_code": "ca"},
        {"price": money(float("nan"))}, {"price_type": "genius"}, {"genius_discount": money(20)},
        {"price_including_excluded_charges": money(900)}, {"excluded_charges_all_priced": False},
        {"excluded_charge_items": [{"priced": False}]}, {"excluded_charges": {"amount": 100, "currency": "USD"}},
        {"recommended_units": [{"occupancy": 2, "quantity": 2}]},
        {"recommended_units": [{"occupancy": None, "quantity": 1}]},
        {"recommended_units": [{"occupancy": 1, "quantity": 1}]},
    ]]
    rows, read = run(monkeypatch, settings, query, responses)
    assert rows == [] and read.await_count == 1


def test_named_property_does_not_substitute_a_nearby_hotel(monkeypatch, settings, query, responses):
    page, details = responses
    query.place = page["query"] = "Hotel B"
    page.update(dest_type="HOTEL", matched_hotel_id=202)
    details["hotel_id"] = 202
    (row,), read = run(monkeypatch, settings, query, responses)
    assert row["name"] == "Hotel B" and row["verified"]
    assert read.await_args.args[3]["hotel_id"] == 202


@pytest.mark.parametrize("change", [{"is_sold_out": True}, {"excluded_charge_items": [{"priced": False}]},
                                    {"party_covered": False}, {"offers": []},
                                    {"offers": [{**room(100, 20, True), "fits_party": False}]}])
def test_unavailable_property_removed(monkeypatch, settings, query, responses, change):
    responses[1].update(change)
    rows, _ = run(monkeypatch, settings, query, responses)
    assert [r["name"] for r in rows] == ["Hotel B"]


@pytest.mark.parametrize("change", [None, {"hotel_id": 202}, {"checkin": "2035-02-11"}, {"adults": 3}])
def test_failed_or_mismatched_verification_never_confirms_a_price(monkeypatch, settings, query, responses, change):
    page, details = responses
    details = {**details, **change} if change else ProviderError("Exemplo")
    (row, _), read = run(monkeypatch, settings, query, [page, details])
    assert read.await_count == 2 and not row["verified"] and row["total"] == 1000


def test_cross_check_units_and_party_subtotal_before_multiplying(monkeypatch, settings, query, responses):
    page, details = responses
    query.rooms = page["rooms"] = details["rooms"] = 2
    page["results"][0]["recommended_units"][0]["quantity"] = 2
    details["offers"][0].update(rooms_left=3, fits_party_units=2)
    details["allocation"] = {
        "covers_party": True, "unit_count": 2, "total": money(1600),
        "units": [{"quantity": 2, "price_basis": "offer_total", "block_id": "800"}],
    }
    (a, b), _ = run(monkeypatch, settings, query, responses)
    assert a["verified"] and a["total"] == 2400 and a["fees"] == 800
    assert a["freeCancellation"] and a["cancelBefore"] == "2035-02-01"
    assert not b["verified"] and b["total"] == 1000
    details["allocation"]["total"] = money(800)
    rows, _ = run(monkeypatch, settings, query, responses)
    assert not any(r["verified"] for r in rows)

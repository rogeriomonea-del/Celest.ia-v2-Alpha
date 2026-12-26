"""Estadias Booking.com via Firecrawl. Só comparamos totais da estadia inteira."""

from __future__ import annotations

import re
from datetime import date, datetime, timezone
from decimal import Decimal, ROUND_HALF_UP
from urllib.parse import urlencode

from ..config import Settings
from .base import ProviderError
from .firecrawl_guard import rejected
from .live_catalog import read

PROVIDER = "booking-com"


def _stamp(data, stay) -> str:
    """As datas e o grupo da resposta precisam ser os consultados."""
    timestamp = data.get("observed_at_ms")
    nights = (date.fromisoformat(stay["checkout"]) - date.fromisoformat(stay["checkin"])).days
    expected = {**stay, "nights": nights, "children_ages": []}
    if (not 1 <= nights <= 90 or type(timestamp) is not int or not 0 < timestamp < 253402300800000
            or any(type(data.get(k)) is not type(v) or data[k] != v for k, v in expected.items())):
        raise ProviderError("Estadia diferente da consulta")
    return datetime.fromtimestamp(timestamp / 1000, timezone.utc).isoformat()


def _text(value):
    return value.strip()[:180] if isinstance(value, str) else ""


def _url(card, stay, country):
    # Nunca repassar cookies, rastreamento ou parâmetros de outra busca.
    path = re.fullmatch(r"https://www\.booking\.com(/hotel/[a-z]{2}/[\w.-]+\.html)(?:[?#].*)?",
                        _text(card.get("url")), re.ASCII)
    if not path or not path[1].startswith(f"/hotel/{country}/"):
        return None
    return "https://www.booking.com" + path[1] + "?" + urlencode({
        "checkin": stay["checkin"], "checkout": stay["checkout"], "group_adults": stay["adults"],
        "group_children": 0, "no_rooms": stay["rooms"], "selected_currency": stay["currency"],
    })


def _amount(money):
    if isinstance(money, dict) and money.get("currency") == "BRL":
        value = money.get("amount")
        if type(value) in (int, float) and 0 <= value <= 10**12:
            return Decimal(str(value))
    return None


def _rounded(value):
    return float(value.quantize(Decimal("0.01"), rounding=ROUND_HALF_UP))


def _priced(items):
    return items is None or (isinstance(items, list) and all(
        isinstance(item, dict) and item.get("priced") is True for item in items
    ))


def _price(data, nights, *, units=1, offer=False):
    """Somar só os adicionais cobrados à parte, uma vez, usando a mesma tarifa."""
    key = "total" if offer else "price"
    base = _amount(data.get(key))
    total = _amount(data.get(key + "_including_excluded_charges"))
    fees = _amount(data.get("excluded_charges")) if data.get("excluded_charges") is not None else Decimal(0)
    if (not base or not total or fees is None or fees > total or abs(base + fees - total) > Decimal("0.02")
            or not Decimal("0.01") * nights <= total * units <= 10**12
            or data.get("price_type") != "public" or data.get("genius_discount")
            or data.get("excluded_charges_all_priced") is False or not _priced(data.get("excluded_charge_items"))):
        return None
    return {"total": _rounded(total * units), "nightly": _rounded(total * units / nights),
            "fees": _rounded(fees * units)}


def _flag(value):
    return value if type(value) is bool else None


def _card(card, stay, country, stamp, nights):
    if (not isinstance(card, dict) or not _text(card.get("name"))
            or card.get("accommodation_type_id") != 204
            or type(card.get("hotel_id")) is not int or card["hotel_id"] < 1
            or _text(card.get("country_code")).lower() != country
            or card.get("is_sold_out") is not False or card.get("is_closed")
            or type(card.get("is_sponsored")) is not bool):
        return None
    units = card.get("recommended_units")
    if (not isinstance(units, list) or not units
            or any(not isinstance(u, dict) or type(u.get("quantity")) is not int or u["quantity"] < 1
                   or type(u.get("occupancy")) is not int or u["occupancy"] < 1 for u in units)
            or sum(u["quantity"] for u in units) != stay["rooms"]
            or sum(u["quantity"] * u["occupancy"] for u in units) < stay["adults"]):
        return None
    price = _price(card, nights)
    if not price:
        return None
    rating, reviews = card.get("review_score"), card.get("review_count")
    stars = card.get("star_rating") if card.get("star_rating_type") == "stars" else None
    return {
        **price, "name": _text(card["name"]), "source": "booking", "currency": "BRL", "nights": nights,
        "area": _text(card.get("display_location")) or _text(card.get("city")),
        "stars": stars if type(stars) in (float, int) and 0 < stars <= 5 else None,
        "rating": rating if type(rating) in (float, int) and 0 < rating <= 10 else None,
        "reviews": reviews if type(reviews) is int and 0 <= reviews <= 10**9 else None,
        "sponsored": card["is_sponsored"], "verified": False, "fetchedAt": stamp,
        "sourceUrl": _url(card, stay, country), "freeCancellation": _flag(card.get("free_cancellation")),
        "cancelBefore": None, "room": (_text(units[0].get("room_name")) or None) if len(units) == 1 else None,
    }


def _same_units(details, offer, rooms):
    # Em buscas de vários quartos, só multiplicar um preço unitário quando a
    # própria alocação confirmar o bloco, a quantidade e o subtotal do grupo.
    allocation = details.get("exact_rooms_allocation") or details.get("allocation")
    if (not isinstance(allocation, dict) or allocation.get("covers_party") is not True
            or allocation.get("unit_count") != rooms):
        return False
    units = allocation.get("units")
    if not isinstance(units, list) or len(units) != 1 or not isinstance(units[0], dict):
        return False
    unit, subtotal = units[0], _amount(allocation.get("total"))
    rate = _amount(offer["price"].get("total"))
    return bool(unit.get("quantity") == rooms and unit.get("price_basis") == "offer_total"
                and unit.get("block_id") and unit["block_id"] == offer.get("block_id")
                and rate and subtotal and abs(subtotal - rate * rooms) <= Decimal("0.02"))


def _verified(row, details, hotel_id, stay):
    stamp = _stamp(details, stay)
    if type(details.get("hotel_id")) is not int or details["hotel_id"] != hotel_id:
        raise ProviderError("Disponibilidade de outro hotel")
    if (details.get("is_sold_out") is True or details.get("party_covered") is False
            or not _priced(details.get("excluded_charge_items"))):
        return None
    if details.get("is_sold_out") is not False or not isinstance(details.get("offers"), list):
        raise ProviderError("Disponibilidade desconhecida")
    rooms = stay["rooms"]
    choices = []
    for offer in details["offers"]:
        if (not isinstance(offer, dict) or offer.get("fits_party") is not True
                or type(offer.get("fits_party_units")) is not int or offer["fits_party_units"] != rooms
                or not isinstance(offer.get("price"), dict)
                or (rooms > 1 and not _same_units(details, offer, rooms))):
            continue
        left = offer.get("rooms_left")
        if left is not None and (type(left) is not int or left < rooms):
            continue
        price = _price(offer["price"], row["nights"], units=rooms, offer=True)
        if price:
            choices.append((price, offer))
    if not choices:
        return None
    price, offer = min(choices, key=lambda item: item[0]["total"])
    policy = offer.get("cancellation")
    policy = policy if isinstance(policy, dict) else {}
    free = _flag(policy.get("free_cancellation"))
    try:
        deadline = date.fromisoformat(policy.get("free_before_date")).isoformat()
    except (ValueError, TypeError):
        deadline = None
    return {
        **row, **price, "verified": True, "fetchedAt": stamp, "room": _text(offer.get("room_name")) or None,
        "freeCancellation": free, "cancelBefore": deadline if free and deadline and deadline <= stay["checkin"] else None,
    }


async def search(settings: Settings, body) -> list[dict]:
    """Até dez hotéis. Uma única verificação de disponibilidade, sem reservar."""
    stay = {"checkin": body.checkIn, "checkout": body.checkOut, "adults": body.adults,
            "rooms": body.rooms, "currency": "BRL", "lang": "pt-br"}
    country = body.country.lower()
    data = await read(settings, PROVIDER, "hotels/search", {
        **stay, "query": body.place, "country_code": country, "rows": 10, "sort": "review_score_and_price",
        "filters": "ht_id=204",
    })
    stamp = _stamp(data, stay)
    if (data.get("name_match") is not True or data.get("query") != body.place
            or not isinstance(data.get("results"), list)):
        raise ProviderError("Destino não confirmado pela Booking.com")
    # Se a busca nomeava uma propriedade, os demais cartões são alternativas próximas.
    target = data.get("matched_hotel_id")
    if data.get("dest_type") == "HOTEL" and type(target) is not int:
        raise ProviderError("Hotel não confirmado pela Booking.com")
    rows = {}
    for card in data["results"]:
        row = _card(card, stay, country, stamp, data["nights"])
        if row and (target is None or target == card["hotel_id"]):
            rows.setdefault(card["hotel_id"], row)
        else:
            rejected()
        if len(rows) >= 10:
            break
    if not rows:
        return []
    hotel_id = next(iter(rows))
    try:
        details = await read(settings, PROVIDER, "hotels/availability", {**stay, "hotel_id": hotel_id})
        verified = _verified(rows[hotel_id], details, hotel_id, stay)
        if verified:
            rows[hotel_id] = verified
        else:
            del rows[hotel_id]
    except ProviderError:
        # A busca já trouxe uma cotação. A falha na segunda chamada não a confirma.
        pass
    return list(rows.values())

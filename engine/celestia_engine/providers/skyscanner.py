"""Skyscanner como pré-filtro de preços indicativos.

Caminhos suportados (o primeiro configurado é usado):
1. Skyscanner Partners v3 "indicative prices" — SKYSCANNER_API_KEY
   (https://developers.skyscanner.net, requer aprovação de parceiro).
2. Fallback comunitário via RapidAPI — RAPIDAPI_KEY
   (ex.: hub "sky-scrapper" / equivalentes; endpoint configurável).
"""

from __future__ import annotations

import math
import re
from datetime import date, datetime, timezone
from decimal import Decimal

from ..config import Settings
from ..models import Cabin, FareQuote, Route, Source
from .base import ProviderError, ProviderNotConfigured, get_json, post_json

PARTNERS_URL = (
    "https://partners.api.skyscanner.net/apiservices/v3/flights/indicative/search"
)

# https://developers.skyscanner.net/docs/getting-started/enums#priceunit
_PRICE_DIVISORS = {
    "PRICE_UNIT_WHOLE": 1,
    "PRICE_UNIT_CENTI": 100,
    "PRICE_UNIT_MILLI": 1_000,
    "PRICE_UNIT_MICRO": 1_000_000,
}


async def quote(
    settings: Settings, route: Route, depart: date, cabin: Cabin
) -> list[FareQuote]:
    if settings.skyscanner_api_key:
        return await _quote_partners(settings, route, depart, cabin)
    if settings.rapidapi_key and settings.rapidapi_sky_enabled:
        return await _quote_rapidapi(settings, route, depart, cabin)
    raise ProviderNotConfigured(
        "SKYSCANNER_API_KEY/RAPIDAPI_KEY ausentes — Skyscanner desativado"
    )


async def _quote_partners(
    settings: Settings, route: Route, depart: date, cabin: Cabin
) -> list[FareQuote]:
    """Referência de ida para 1 adulto em econômica, com cache de até 4 dias."""
    if cabin != Cabin.ECONOMY:
        return []
    query = {
        "market": "BR",
        "locale": "pt-BR",
        "currency": "BRL",
        "queryLegs": [{
            "originPlace": {"queryPlace": {"iata": route.origin}},
            "destinationPlace": {"queryPlace": {"iata": route.destination}},
            "fixedDate": {"year": depart.year, "month": depart.month, "day": depart.day},
        }],
    }
    try:
        payload = await post_json(
            PARTNERS_URL,
            json_body={"query": query},
            headers={"x-api-key": settings.skyscanner_api_key},
            timeout_s=settings.http_timeout_s,
        )
    except ProviderError:
        # O cliente comum inclui o corpo de erro, que pode ecoar credenciais.
        raise ProviderError("Falha ao consultar Skyscanner Indicative") from None
    if not isinstance(payload, dict) or payload.get("status") == "RESULT_STATUS_FAILED":
        raise ProviderError("Skyscanner Indicative não concluiu a consulta")
    return parse_partners_payload(payload, route, depart, cabin)


def _rapid_headers(settings: Settings) -> dict:
    return {
        "X-RapidAPI-Key": settings.rapidapi_key,
        "X-RapidAPI-Host": settings.rapidapi_sky_host,
    }


#: (host, IATA) -> (skyId, entityId) — resolvidos via searchAirport, 1x por processo.
_PLACE_CACHE: dict[tuple[str, str], tuple[str, str]] = {}

_CABIN_TO_RAPID = {
    Cabin.ECONOMY: "economy",
    Cabin.PREMIUM: "premium_economy",
    Cabin.BUSINESS: "business",
}


async def _resolve_place(settings: Settings, iata: str) -> tuple[str, str]:
    """sky-scrapper exige skyId + entityId numérico (via /searchAirport)."""
    host = settings.rapidapi_sky_host
    cached = _PLACE_CACHE.get((host, iata))
    if cached:
        return cached
    payload = await get_json(
        f"https://{host}/api/v1/flights/searchAirport",
        params={"query": iata, "locale": "pt-BR"},
        headers=_rapid_headers(settings),
        timeout_s=settings.http_timeout_s,
    )
    items = payload.get("data") or []
    chosen: tuple[str, str] | None = None
    for item in items:
        if not isinstance(item, dict):
            continue
        sky = item.get("skyId") or (item.get("navigation") or {}).get(
            "relevantFlightParams", {}
        ).get("skyId")
        entity = item.get("entityId") or (item.get("navigation") or {}).get("entityId")
        if sky and entity:
            if str(sky).upper() == iata:
                chosen = (str(sky), str(entity))
                break
            if chosen is None:
                chosen = (str(sky), str(entity))
    if not chosen:
        raise ProviderError(f"searchAirport não encontrou '{iata}' em {host}")
    _PLACE_CACHE[(host, iata)] = chosen
    return chosen


async def _quote_rapidapi(
    settings: Settings, route: Route, depart: date, cabin: Cabin
) -> list[FareQuote]:
    """Adaptador por host (RAPIDAPI_SKY_HOST) — cada wrapper tem contrato próprio."""
    host = settings.rapidapi_sky_host
    if "flights-sky" in host:
        # ntd119/flights-sky: 1 chamada, aceita IATA direto
        params = {
            "fromEntityId": route.origin,
            "toEntityId": route.destination,
            "departDate": depart.isoformat(),
            "cabinClass": _CABIN_TO_RAPID[cabin],
            "currency": "BRL",
            "market": "pt-BR",
        }
        payload = await get_json(
            f"https://{host}/flights/search-one-way",
            params=params,
            headers=_rapid_headers(settings),
            timeout_s=settings.http_timeout_s,
        )
        return parse_rapidapi_payload(payload, route, depart, cabin)

    # apiheya/sky-scrapper: 2 etapas — resolve skyId/entityId e busca
    origin_sky, origin_entity = await _resolve_place(settings, route.origin)
    dest_sky, dest_entity = await _resolve_place(settings, route.destination)
    params = {
        "originSkyId": origin_sky,
        "destinationSkyId": dest_sky,
        "originEntityId": origin_entity,
        "destinationEntityId": dest_entity,
        "date": depart.isoformat(),
        "cabinClass": _CABIN_TO_RAPID[cabin],
        "adults": "1",
        "sortBy": "best",
        "currency": "BRL",
        "market": "pt-BR",
        "countryCode": "BR",
    }
    payload = await get_json(
        f"https://{host}{settings.rapidapi_sky_endpoint}",
        params=params,
        headers=_rapid_headers(settings),
        timeout_s=settings.http_timeout_s,
    )
    return parse_rapidapi_payload(payload, route, depart, cabin)


def _mk_quote(route: Route, depart: date, cabin: Cabin, price: float) -> FareQuote:
    return FareQuote(
        route=route,
        depart=depart,
        cabin=cabin,
        price_brl=float(price),
        source=Source.SKYSCANNER,
        fetched_at=datetime.now(timezone.utc),
    )


def _brl_price(price: dict) -> float | None:
    unit = price.get("unit")
    divisor = _PRICE_DIVISORS.get(unit) if isinstance(unit, str) else None
    raw = str(price.get("amount"))
    if not divisor or not re.fullmatch(r"[0-9]{1,20}(?:\.[0-9]{1,8})?", raw):
        return None
    value = float(Decimal(raw) / divisor)
    return value if math.isfinite(value) and value > 0 else None


def _matches_place(places: dict, place_id: object, iata: str) -> bool:
    if not isinstance(place_id, (int, str)) or isinstance(place_id, bool):
        return False
    place = places.get(str(place_id))
    return (isinstance(place, dict) and place.get("iata") == iata
            and str(place.get("entityId", place_id)) == str(place_id))


def parse_partners_payload(
    payload: dict, route: Route, depart: date, cabin: Cabin
) -> list[FareQuote]:
    """Só pares e datas exatos. Uma referência não garante companhia ou escalas."""
    if cabin != Cabin.ECONOMY or not isinstance(payload, dict):
        return []
    content = payload.get("content")
    results = content.get("results") if isinstance(content, dict) else None
    if not isinstance(results, dict):
        return []
    places, items = results.get("places"), results.get("quotes")
    if not isinstance(places, dict) or not isinstance(items, dict):
        return []
    quotes: list[FareQuote] = []
    for item in items.values():
        if not isinstance(item, dict) or item.get("inboundLeg") is not None:
            continue
        leg, minimum = item.get("outboundLeg"), item.get("minPrice")
        if not isinstance(leg, dict) or not isinstance(minimum, dict):
            continue
        # Na API v3 a moeda normalmente é definida apenas pela consulta.
        if any(obj.get(key, "BRL") != "BRL"
               for obj in (payload, content, results, item, minimum)
               for key in ("currency", "currencyCode")):
            continue
        if not (_matches_place(places, leg.get("originPlaceId"), route.origin)
                and _matches_place(places, leg.get("destinationPlaceId"), route.destination)):
            continue
        when = leg.get("departureDateTime")
        if not isinstance(when, dict) or (
            when.get("year"), when.get("month"), when.get("day")
        ) != (depart.year, depart.month, depart.day):
            continue
        price = _brl_price(minimum)
        if price is not None:
            quotes.append(_mk_quote(route, depart, cabin, price))
    return quotes


def parse_rapidapi_payload(
    payload: dict, route: Route, depart: date, cabin: Cabin
) -> list[FareQuote]:
    quotes: list[FareQuote] = []
    itineraries = (payload.get("data") or {}).get("itineraries") or []
    for item in itineraries:
        raw = (item.get("price") or {}).get("raw")
        try:
            price = float(raw)
        except (TypeError, ValueError):
            continue
        if price > 0:
            quotes.append(_mk_quote(route, depart, cabin, price))
    return quotes

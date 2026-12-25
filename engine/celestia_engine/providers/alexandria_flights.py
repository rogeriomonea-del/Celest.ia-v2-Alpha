"""Firecrawl Alexandria · Google Flights, referência de ida para um adulto.

O catálogo entrega dados estruturados. A requisição não leva URL, prompts ou
opções de navegação e não abre uma sessão do Interact.
"""

from __future__ import annotations

import math
from datetime import date, datetime, timezone
from urllib.parse import urlsplit
from uuid import uuid4

from ..config import Settings
from ..models import Cabin
from .base import ProviderError, ProviderNotConfigured, post_json
from .firecrawl_guard import Blocked, metered_scrape, rejected, source_guard

PROVIDER = "flights-google-com"
CAPABILITY = "flights/search_flights"
_CABINS = {Cabin.ECONOMY: "economy", Cabin.PREMIUM: "premium_economy", Cabin.BUSINESS: "business"}
_GROUP = {"adults": 1, "children": 0, "infants_in_seat": 0, "infants_on_lap": 0}


def _valid_segments(row: dict, origin: str, destination: str, day: date, cabin: str) -> bool:
    legs = row.get("segments")
    if (row.get("origin") != origin or row.get("destination") != destination
            or row.get("airport_change") is not False or row.get("cabin_matches_request") is not True
            or not isinstance(legs, list) or not legs):
        return False
    expected = origin
    for index, leg in enumerate(legs):
        if (not isinstance(leg, dict) or leg.get("cabin_class") != cabin
                or leg.get("origin") != expected or not isinstance(leg.get("destination"), str)
                or len(leg["destination"]) != 3):
            return False
        if index == 0:
            try:
                if datetime.fromisoformat(leg.get("departure_local")).date() != day:
                    return False
            except (TypeError, ValueError):
                return False
        expected = leg["destination"]
    return expected == destination


def _url(value) -> str | None:
    if not isinstance(value, str) or len(value) > 8192:
        return None
    try:
        parsed = urlsplit(value)
        if (parsed.scheme == "https" and parsed.netloc == "www.google.com"
                and parsed.path.rstrip("/") == "/travel/flights"):
            return value
    except ValueError:
        pass
    return None


def parse(payload: dict, origin: str, destination: str, depart: date, cabin: Cabin) -> dict | None:
    """Não tratar preço inicial de ida e volta como total nem misturar classes."""
    data = payload.get("data")
    calls = data.get("alexandria") if isinstance(data, dict) else None
    if not isinstance(calls, list) or len(calls) != 1 or not isinstance(calls[0], dict):
        raise ProviderError("Alexandria sem resultado válido")
    call = calls[0]
    if call.get("provider") != PROVIDER or call.get("capability") != CAPABILITY:
        raise ProviderError("Alexandria retornou uma fonte diferente")
    if str(call.get("upstreamStatus")) in {"401", "403", "429"}:
        raise Blocked("Google Flights temporariamente indisponível")
    result = call.get("data")
    if (call.get("error") or str(call.get("upstreamStatus", 200)) != "200"
            or not isinstance(result, dict)):
        raise ProviderError("Alexandria não concluiu a consulta")
    query = result.get("query")
    contract = {
        "origin": origin, "destination": destination, "departure_date": depart.isoformat(),
        "return_date": None, "currency": "BRL", "cabin_class": _CABINS[cabin], "market": "BR",
    }
    if (not isinstance(query, dict) or any(query.get(k) != v for k, v in contract.items())
            or result.get("price_scope") != "one_way_total" or result.get("stage") != "one_way"
            or result.get("priced_passengers") != _GROUP or not isinstance(result.get("flights"), list)):
        raise ProviderError("Escopo da tarifa diferente da busca")
    stamp = result.get("observed_at_ms")
    if type(stamp) is not int or not 0 < stamp < 253402300800000:
        raise ProviderError("Tarifa sem horário de coleta válido")
    fetched = datetime.fromtimestamp(stamp / 1000, timezone.utc)
    prices = []
    for row in result["flights"]:
        if not isinstance(row, dict) or not _valid_segments(row, origin, destination, depart, _CABINS[cabin]):
            rejected()
            continue
        price = row.get("price")
        value = price.get("amount") if isinstance(price, dict) else None
        if (type(value) not in (int, float) or not 0 < value <= 10**12
                or not math.isfinite(value) or price.get("currency") != "BRL"):
            rejected()
            continue
        prices.append(value)
    if not prices:
        return None
    return {
        "source": "google_flights", "origin": origin, "destination": destination, "depart": depart.isoformat(),
        "cabin": cabin.value, "priceBrl": min(prices), "fetchedAt": fetched.isoformat(),
        "sourceUrl": _url(result.get("search_url")),
    }


async def reference(settings: Settings, origin: str, destination: str, day: date, cabin: Cabin):
    if not settings.has_firecrawl():
        raise ProviderNotConfigured("Alexandria indisponível")
    options = {**_GROUP, "origin": origin, "destination": destination, "departure_date": day.isoformat(),
               "cabin_class": _CABINS[cabin], "market": "BR", "currency": "BRL", "limit": 10}
    body = {"alexandria": {"provider": PROVIDER, "capability": CAPABILITY, "options": options}}

    async def request():
        return await post_json(
            settings.firecrawl_api_url, json_body=body, timeout_s=45, retries=1,
            headers={"Authorization": f"Bearer {settings.firecrawl_api_key}", "x-request-id": str(uuid4())},
        )

    with source_guard("google_flights"):
        payload = await metered_scrape(settings, "google_flights", request)
        return parse(payload, origin, destination, day, cabin)

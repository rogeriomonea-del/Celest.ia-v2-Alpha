"""Tarifas do grupo no Google Flights. Uma ida escolhida por busca de ida e volta."""

from __future__ import annotations

import re
from dataclasses import dataclass
from datetime import date, datetime, timezone

from ..config import Settings
from .alexandria_flights import CAPABILITY, PROVIDER, _CABINS, _url, _valid_segments
from .base import ProviderError
from .firecrawl_guard import amount as money, rejected
from .live_catalog import read


@dataclass
class _Flight:
    leg: dict
    amount: float
    selection: list[dict]


def _local(value: str) -> str:
    # A fonte fornece horários locais, sem fuso. Não converter para UTC.
    if not re.fullmatch(r"\d{4}-\d{2}-\d{2}T\d{2}:\d{2}(:\d{2})?", value):
        raise ValueError
    return datetime.fromisoformat(value).isoformat()


def _flight(row: dict, origin: str, destination: str, day: date, cabin: str, direct: bool) -> _Flight:
    if not isinstance(row, dict) or not _valid_segments(row, origin, destination, day, cabin):
        raise ValueError
    amount = row["price"]["amount"]
    stops, duration = row["stops"], row["duration_minutes"]
    if (type(amount) not in (int, float) or not money(amount) or row["price"]["currency"] != "BRL"
            or type(stops) is not int or stops != len(row["segments"]) - 1 or stops > 3
            or (direct and stops != 0) or type(duration) is not int or duration <= 0):
        raise ValueError

    segments, selection = [], []
    for s in row["segments"]:
        depart, arrive = _local(s["departure_local"]), _local(s["arrival_local"])
        if (not re.fullmatch("[A-Z]{3}", s["destination"]) or s["origin"] == s["destination"]
                or not re.fullmatch("[A-Z0-9]{2,3}", s["airline"])
                or not re.fullmatch("[A-Z0-9]{1,8}", s["flight_number"])
                or (segments and segments[-1]["arriveLocal"] >= depart)):
            raise ValueError
        name = s.get("airline_name")
        segments.append({
            "origin": s["origin"], "destination": s["destination"], "departLocal": depart,
            "arriveLocal": arrive, "airline": s["airline"], "flightNumber": s["flight_number"],
            "airlineName": name.strip() if isinstance(name, str) and 0 < len(name.strip()) <= 100 else s["airline"],
        })
        selection.append({
            "origin": s["origin"], "destination": s["destination"], "departure_date": depart[:10],
            "airline": s["airline"], "flight_number": s["flight_number"],
        })

    def bags(key):
        included = row.get("bags_included")
        count = included.get(key) if isinstance(included, dict) else None
        return count if type(count) is int and count >= 0 else None

    return _Flight({"durationMinutes": duration, "stops": stops, "segments": segments,
                    "carryOn": bags("carry_on"), "checked": bags("checked")}, amount, selection)


def _confirmed(row: dict, chosen: _Flight, cabin: str) -> bool:
    """Na volta, conferir a ida efetivamente precificada, não só o pedido ecoado."""
    if (not isinstance(row, dict) or row.get("airport_change") is not False
            or row.get("selection") != chosen.selection or not isinstance(row.get("segments"), list)
            or len(row["segments"]) != len(chosen.selection)):
        return False
    for segment, expected in zip(row["segments"], chosen.leg["segments"]):
        fields = {
            "cabin_class": cabin, "origin": expected["origin"], "destination": expected["destination"],
            "airline": expected["airline"], "flight_number": expected["flightNumber"],
            "departure_local": expected["departLocal"], "arrival_local": expected["arriveLocal"],
        }
        if not isinstance(segment, dict) or any(segment.get(k) != v for k, v in fields.items()):
            return False
    return True


def _page(data: dict, options: dict, sort: str) -> tuple[list[_Flight], str]:
    returning = "selected_outbound" in options
    outbound = bool(options.get("return_date")) and not returning
    stage, scope = ("one_way", "one_way_total")
    if outbound:
        stage, scope = "outbound", "round_trip_from"
    elif returning:
        stage, scope = "return", "round_trip_total"

    query = data.get("query")
    party = {key: options[key] for key in ("adults", "children", "infants_in_seat", "infants_on_lap")}
    priced = data.get("priced_passengers")
    if (data.get("price_scope") != scope or data.get("stage") != stage
            or priced != party or any(type(v) is not int for v in priced.values())
            or not isinstance(query, dict)
            or query.get("return_date") != options.get("return_date")
            or any(type(query.get(k)) is not type(v) or query.get(k) != v
                   for k, v in options.items() if k != "limit")
            or (not returning and query.get("selected_outbound"))
            or not isinstance(data.get("flights"), list)):
        raise ProviderError("Google Flights não confirmou a viagem e o total solicitados")

    stamp = data.get("observed_at_ms")
    if type(stamp) is not int or not 0 < stamp < 253402300800000:
        raise ProviderError("Tarifas sem horário de coleta válido")
    fetched = datetime.fromtimestamp(stamp / 1000, timezone.utc).isoformat()
    origin, destination = options["origin"], options["destination"]
    if returning:
        origin, destination = destination, origin
    day = date.fromisoformat(options["return_date" if returning else "departure_date"])
    flights = []
    for row in data["flights"][:options["limit"]]:
        try:
            flight = _flight(row, origin, destination, day, options["cabin_class"], options.get("max_stops") == 0)
            if outbound and row.get("selection") != flight.selection:
                raise ValueError
            flights.append(flight)
        except (TypeError, ValueError, KeyError):
            rejected()
    # A ordem original é a recomendação do Google para a primeira página.
    if sort == "fastest":
        flights.sort(key=lambda f: (f.leg["durationMinutes"], f.amount))
    elif sort == "cheapest":
        flights.sort(key=lambda f: (f.amount, f.leg["durationMinutes"]))
    return flights, fetched


async def search(settings: Settings, body) -> list[dict]:
    options = {
        "origin": body.origin, "destination": body.destination, "departure_date": body.depart,
        "cabin_class": _CABINS[body.cabin], "adults": body.adults, "children": body.children,
        "infants_in_seat": 0, "infants_on_lap": body.infants, "currency": "BRL",
        "market": "BR", "limit": 12,
    }
    if body.returnDate:
        options["return_date"] = body.returnDate
    if body.direct:
        options["max_stops"] = 0
    data = await read(settings, PROVIDER, CAPABILITY, options)
    flights, fetched = _page(data, options, body.sort)
    outbound = []
    if body.returnDate and flights:
        # O preço da primeira etapa é apenas um piso. A segunda já inclui a ida.
        chosen = flights[0]
        options = {**options, "selected_outbound": chosen.selection}
        data = await read(settings, PROVIDER, CAPABILITY, options)
        flights, fetched = _page(data, options, body.sort)
        if flights and not _confirmed(data.get("selected_outbound"), chosen, options["cabin_class"]):
            raise ProviderError("Google Flights não confirmou a ida selecionada")
        outbound = [chosen.leg]
        arrival = chosen.leg["segments"][-1]["arriveLocal"]
        flights = [f for f in flights if f.leg["segments"][0]["departLocal"] > arrival]
    url = _url(data.get("search_url"))
    return [{
        "source": "google_flights", "sourceUrl": url, "fetchedAt": fetched,
        "cabin": body.cabin.value, "adults": body.adults, "children": body.children,
        "infants": body.infants, "currency": "BRL",
        "total": flight.amount, "legs": [*outbound, flight.leg],
    } for flight in flights]

"""Pedidos de viagem datados. O cliente não escolhe provedores nem URLs."""

from __future__ import annotations

import os
from datetime import date, datetime
from typing import Annotated, Literal
from zoneinfo import ZoneInfo

from fastapi import HTTPException
from pydantic import BaseModel, ConfigDict, Field, model_validator

from .config import Settings
from .models import Cabin
from .providers import live_flights, live_hotels
from .providers.firecrawl_guard import Blocked, check_pause

Day = Annotated[str, Field(pattern=r"^[0-9]{4}-[0-9]{2}-[0-9]{2}$")]
Count = Annotated[int, Field(strict=True, ge=1, le=9)]
Airport = Annotated[str, Field(pattern=r"^[A-Z]{3}$")]


def _today() -> date:
    return datetime.now(ZoneInfo("America/Sao_Paulo")).date()


class FlightRequest(BaseModel):
    model_config = ConfigDict(extra="forbid")
    kind: Literal["flights"]
    origin: Airport
    destination: Airport
    depart: Day
    returnDate: Day | None
    cabin: Cabin
    adults: Count
    children: int = Field(strict=True, ge=0, le=8)
    infants: int = Field(strict=True, ge=0, le=8)
    direct: bool = Field(strict=True)
    sort: Literal["best", "cheapest", "fastest"]

    @model_validator(mode="after")
    def validate_trip(self):
        if self.adults + self.children + self.infants > 9 or self.infants > self.adults:
            raise ValueError("Grupo inválido")
        outbound = date.fromisoformat(self.depart)
        if (self.origin == self.destination or outbound < _today()
                or self.returnDate and date.fromisoformat(self.returnDate) < outbound):
            raise ValueError("Rota ou data inválida")
        return self


class HotelRequest(BaseModel):
    model_config = ConfigDict(extra="forbid")
    kind: Literal["hotels"]
    place: str = Field(min_length=2, max_length=100, pattern=r"^[\p{L}\p{M}0-9 .,'’()\-]+$")
    country: str = Field(pattern="^[A-Z]{2}$")
    checkIn: Day
    checkOut: Day
    adults: Count
    rooms: Count

    @model_validator(mode="after")
    def validate_stay(self):
        start = date.fromisoformat(self.checkIn)
        if (self.rooms > self.adults or self.place.strip() != self.place
                or not any(ch.isalpha() for ch in self.place) or start < _today()
                or not 1 <= (date.fromisoformat(self.checkOut) - start).days <= 90):
            raise ValueError("Destino, ocupação ou datas inválidos")
        return self


LiveRequest = Annotated[FlightRequest | HotelRequest, Field(discriminator="kind")]


def require_live(settings: Settings, body: LiveRequest) -> None:
    site = "google_flights" if isinstance(body, FlightRequest) else "booking"
    sources = {s.strip().lower() for s in os.getenv("ENGINE_SOURCES", "").split(",")}
    strategies = {s.strip() for s in settings.scrape_strategies.split(",")}
    if (settings.mock_mode or site not in sources or not settings.firecrawl_api_key.strip()
            or settings.firecrawl_credits_per_search <= 0 or settings.firecrawl_credits_per_day <= 0
            or "firecrawl_scrape" not in strategies):
        raise HTTPException(503, "Fonte indisponível")
    try:
        check_pause(site)
    except Blocked:
        raise HTTPException(503, "Fonte em pausa") from None


async def search(settings: Settings, body: LiveRequest) -> list[dict]:
    if isinstance(body, FlightRequest):
        return await live_flights.search(settings, body)
    return await live_hotels.search(settings, body)

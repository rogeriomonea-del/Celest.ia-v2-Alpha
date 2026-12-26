"""API HTTP do celest.ia — a ponte entre o site e o motor multi-agente.

Expõe o ``Orchestrator`` (busca real: pré-filtro, scraping, milhas) como uma
API web que o front-end (``celestia_dashboard``) consome:

    POST /api/jobs/references — referências de um adulto na ida, sob cota
    POST /api/search    — busca completa; devolve voos + estratégias de compra
    GET  /api/scripts   — playbooks do Firecrawl Interact registrados
    GET  /api/status    — estado das fontes autorizadas
    GET  /api/quota     — cota diária de uma pessoa
    GET  /api/health    — liveness (para monitoração/load balancer)

Como rodar (na raiz do projeto, com o ``.env`` preenchido):

    python -m celestia_engine serve            # http://127.0.0.1:8000
    CELESTIA_MOCK=1 python -m celestia_engine serve   # demo offline

As rotas, exceto a saúde, exigem Bearer ENGINE_API_KEY quando configurada.
Sem chave só funciona o modo simulado.
O site usa sua função de servidor /api/engine/references como intermediária.
"""

from __future__ import annotations

import hmac
import os
import re
from contextlib import asynccontextmanager
from datetime import date, timezone

from fastapi import FastAPI, HTTPException, Request
from fastapi.responses import JSONResponse
from pydantic import BaseModel, Field, field_validator

from .agents.orchestrator import Orchestrator
from .airlines import airline_name, booking_url_for, google_flights_url
from .storage import load_discovered
from .config import Settings, load_settings
from .reference_jobs import install_reference_jobs, source_status
from .models import (
    Cabin,
    FareQuote,
    Source,
    FlightOffer,
    Flexibility,
    PurchaseOption,
    SearchReport,
    SearchRequest,
    offer_identity,
)

_PRESETS = {"1w", "2w", "3w", "1m", "custom"}


# ------------------------------------------------------------- request models
class FlexibilityIn(BaseModel):
    enabled: bool = False
    preset: str = "2w"
    window_start: str | None = Field(default=None, alias="windowStart")
    window_end: str | None = Field(default=None, alias="windowEnd")

    model_config = {"populate_by_name": True}

    @field_validator("preset")
    @classmethod
    def _preset_known(cls, value: str) -> str:
        if value not in _PRESETS:
            raise ValueError(f"preset deve ser um de {sorted(_PRESETS)}")
        return value


class SearchIn(BaseModel):
    origin: str
    destination: str
    depart: str  # YYYY-MM-DD
    return_date: str | None = Field(default=None, alias="returnDate")
    cabin: str = "economy"
    passengers: int = 1
    flex_days: int = Field(default=0, alias="flexDays", ge=0, le=3)
    flexibility: FlexibilityIn | None = None
    flex_max_dates: int = Field(default=5, alias="flexMaxDates", ge=1, le=15)
    miles_balance: int = Field(default=0, alias="milesBalance", ge=0)
    program: str = "connectmiles"

    model_config = {"populate_by_name": True}

    @field_validator("origin", "destination")
    @classmethod
    def _iata(cls, value: str) -> str:
        code = value.strip().upper()
        if len(code) != 3 or not code.isalpha():
            raise ValueError("informe um código IATA de 3 letras (ex.: GRU)")
        return code

    @field_validator("cabin")
    @classmethod
    def _cabin_known(cls, value: str) -> str:
        if value not in {c.value for c in Cabin}:
            raise ValueError("cabin deve ser economy, premium ou business")
        return value


def _parse_iso(value: str, field: str) -> date:
    try:
        return date.fromisoformat(value)
    except ValueError as error:
        raise HTTPException(422, f"{field} inválida ({value!r}): use YYYY-MM-DD") from error


def _to_request(body: SearchIn) -> SearchRequest:
    flexibility = None
    if body.flexibility and body.flexibility.enabled:
        flex = body.flexibility
        flexibility = Flexibility(
            enabled=True,
            preset=flex.preset,
            window_start=_parse_iso(flex.window_start, "windowStart") if flex.window_start else None,
            window_end=_parse_iso(flex.window_end, "windowEnd") if flex.window_end else None,
        )
    return SearchRequest(
        origin=body.origin,
        destination=body.destination,
        depart=_parse_iso(body.depart, "depart"),
        return_date=_parse_iso(body.return_date, "returnDate") if body.return_date else None,
        cabin_target=Cabin(body.cabin),
        passengers=max(1, body.passengers),
        flex_days=body.flex_days,
        flexibility=flexibility,
        flex_max_dates=body.flex_max_dates,
        miles_balance=body.miles_balance,
        program=body.program.lower().strip() or "connectmiles",
    )


# --------------------------------------------------------------- serialization
def _parse_clock(value) -> tuple[int, int] | None:
    """"8:05 PM"/"20:05"/"08:05" → (hora, minuto) em 24h; None se não for
    horário. Os scrapers gravam o que o site exibe — a Copa mostra 12h AM/PM."""
    match = re.search(r"(\d{1,2}):(\d{2})(?:\s*(AM|PM))?", str(value or ""), re.IGNORECASE)
    if not match:
        return None
    hour, minute = int(match.group(1)), int(match.group(2))
    meridian = (match.group(3) or "").upper()
    if meridian == "PM" and hour < 12:
        hour += 12
    if meridian == "AM" and hour == 12:
        hour = 0
    if hour > 23 or minute > 59:
        return None
    return hour, minute


def _schedule_of(offer: FlightOffer) -> dict:
    """Horários locais. Sem datas e fusos, só a duração da fonte é confiável."""
    raw = offer.raw or {}
    dep = _parse_clock(raw.get("departure_time"))
    arr = _parse_clock(raw.get("arrival_time"))
    duration = raw.get("duration_min")
    offset = raw.get("arrival_day_offset")
    return {
        "departureTime": "%02d:%02d" % dep if dep else None,
        "arrivalTime": "%02d:%02d" % arr if arr else None,
        "arrivalDayOffset": offset if type(offset) is int else None,
        "durationMin": _minutes(duration),
        "scheduleEstimated": False,
    }


def _minutes(value) -> int | None:
    if type(value) is int:
        return value if value > 0 else None
    if isinstance(value, str) and re.fullmatch(r"[0-9]{1,5}", value):
        return int(value) or None
    return None


def _stops_of(offer: FlightOffer) -> list[dict]:
    # Uma conexão planejada pelo motor não comprova a escala de uma oferta.
    legs = (offer.raw or {}).get("layovers")
    return [
        {"airport": leg.get("airport"), "layoverMin": _minutes(leg.get("minutes"))}
        for leg in legs if isinstance(leg, dict)
    ] if isinstance(legs, list) else []


def _booking_url(offer: FlightOffer, settings: Settings) -> str:
    """Link do botão "Ver oferta": o capturado pelo scraper, senão o deep-link
    da companhia (registro da malha), senão a busca no Google Flights."""
    raw_url = str((offer.raw or {}).get("booking_url") or "").strip()
    if raw_url.startswith(("http://", "https://")):
        return raw_url
    return booking_url_for(
        settings,
        carrier=offer.carrier,
        origin=offer.origin,
        destination=offer.destination,
        depart=offer.depart,
        cabin=offer.cabin.value,
    )


def _miles_equivalent(price_brl: float | None, milheiro: float) -> int | None:
    """Quantas milhas (ao milheiro do programa do usuário) equivalem ao preço
    em dinheiro — o módulo de milhas visível em TODO resultado."""
    if price_brl is None or price_brl <= 0 or milheiro <= 0:
        return None
    return int(round(price_brl / milheiro * 1000))


def _airline_label(offer: FlightOffer, settings: Settings) -> str:
    """Nome da companhia para o card: rótulo do metasearch, senão o registro
    curado, senão o que o aprendizado gravou em airlines_discovered.csv —
    fecha o ciclo: companhias descobertas em buscas passadas ganham nome."""
    label = str((offer.raw or {}).get("airline_label") or "").strip()
    if label:
        return label
    curated = airline_name(offer.carrier, fallback="\x00")
    if curated != "\x00":
        return curated
    discovered = load_discovered(settings).get(offer.carrier)
    if discovered:
        return str(discovered.get("label") or "").strip()
    return ""


def _flight_json(offer: FlightOffer, settings: Settings, milheiro: float) -> dict:
    raw = offer.raw or {}
    return {
        # mesma chave da auditoria: placeholders ("CM ?") não geram ids repetidos
        "id": f"{offer_identity(offer)}:{offer.cabin.value}",
        "carrier": offer.carrier,
        "airlineLabel": _airline_label(offer, settings),
        "flightNumbers": list(offer.flight_numbers),
        "origin": offer.origin,
        "destination": offer.destination,
        "depart": offer.depart.isoformat(),
        "cabin": offer.cabin.value,
        "priceBrl": offer.price_cash_brl,
        "taxesBrl": offer.taxes_brl,
        "priceMiles": offer.price_miles,
        "milesProgram": offer.miles_program,
        "seatsLeft": offer.seats_left,
        "source": offer.source.value,
        "sourceUrl": raw.get("source_url"),
        "fetchedAt": raw.get("fetched_at"),
        "strategy": raw.get("strategy"),
        "fareBrand": raw.get("fare_brand"),
        "baggageInfo": raw.get("baggage"),
        "stopCount": raw.get("stops"),
        "aircraft": raw.get("aircraft"),
        "stops": _stops_of(offer),
        **_schedule_of(offer),
        "indicative": bool(raw.get("indicative")),
        "bookingUrl": _booking_url(offer, settings),
        "milesEquivalent": _miles_equivalent(offer.price_cash_brl, milheiro),
    }


def _option_json(option: PurchaseOption) -> dict:
    return {
        "strategy": option.strategy.value,
        "label": option.label,
        "cabinFinal": option.cabin_final.value,
        "cashBrl": option.cash_brl,
        "miles": option.miles,
        "milheiroBrl": option.milheiro_brl,
        "effectiveTotalBrl": option.effective_total_brl,
        "breakevenMilheiroBrl": option.breakeven_milheiro_brl,
        "offerKey": option.offer_key,
        "notes": option.notes,
    }


def _quote_json(quote: FareQuote) -> dict:
    """O pré-filtro consulta um trecho por adulto, inclusive em viagens de volta."""
    fetched = quote.fetched_at
    if fetched.tzinfo is None:  # provedores antigos usam datetime.utcnow()
        fetched = fetched.replace(tzinfo=timezone.utc)
    route = quote.route
    return {
        "route": route.key() if quote.source == Source.SKYSCANNER else route.slug(),
        "origin": route.origin,
        "destination": route.destination,
        "depart": quote.depart.isoformat(),
        "priceBrl": quote.price_brl,
        "source": quote.source.value,
        "cabin": quote.cabin.value,
        "priceScope": "one_way_one_adult",
        "indicative": True,
        "fetchedAt": fetched.isoformat(),
    }


def _report_json(report: SearchReport, settings: Settings) -> dict:
    """Sem itinerário, mantenha o preço somente em quotes e ofereça outra busca."""
    stats = report.stats
    request = report.request
    milheiro = settings.milheiro_for(request.program)
    flights = [_flight_json(offer, settings, milheiro) for offer in report.offers]

    def _has_cash(cards: list[dict]) -> bool:
        return any((card.get("priceBrl") or 0) > 0 for card in cards)

    last_resort = None
    if not _has_cash(flights):
        last_resort = {
            "bookingUrl": google_flights_url(
                request.origin, request.destination, request.depart
            ),
            "reason": "nenhuma oferta em dinheiro com itinerário para esta busca",
        }
    return {
        "mode": "mock" if settings.mock_mode else "real",
        "flights": flights,
        "lastResort": last_resort,
        "options": [_option_json(option) for option in report.options],
        "quotes": [_quote_json(quote) for quote in report.quotes[:20]],
        "stats": {
            "candidatesTotal": stats.candidates_total,
            "candidatesScraped": stats.candidates_scraped,
            "scrapesSavedByPrefilter": stats.scrapes_saved_by_prefilter,
            "subagentsSpawned": stats.subagents_spawned,
            "durationSeconds": stats.duration_seconds,
        },
        "agentLog": report.agent_log,
    }


# ------------------------------------------------------------------------ app
def create_app(settings: Settings | None = None) -> FastAPI:
    @asynccontextmanager
    async def lifespan(_app: FastAPI):
        try:
            yield
        finally:
            await shutdown_jobs()

    app = FastAPI(title="celest.ia API", version="1.0", lifespan=lifespan,
                  docs_url=None, redoc_url=None, openapi_url=None)
    app.state.settings = settings or load_settings()

    secret = os.environ.get("ENGINE_API_KEY", "").strip()

    @app.middleware("http")
    async def authenticate(request: Request, call_next):
        # Nunca confie no endereço de origem atrás do proxy do VPS.
        if (secret or not app.state.settings.mock_mode) and request.scope["path"] != "/api/health":
            tokens = request.headers.getlist("authorization")
            if (not secret or len(tokens) != 1
                    or not hmac.compare_digest(tokens[0].encode(), f"Bearer {secret}".encode())):
                return JSONResponse({"detail": "Acesso restrito"}, status_code=401,
                                    headers={"Cache-Control": "no-store"})
        response = await call_next(request)
        response.headers["Cache-Control"] = "no-store"
        return response

    shutdown_jobs = install_reference_jobs(app, allow_mock=os.getenv("APP_ENV") == "test")

    @app.get("/api/health")
    async def health() -> dict:
        return {"ok": True}

    @app.get("/api/status")
    async def status() -> dict:
        s: Settings = app.state.settings
        return {"mockMode": s.mock_mode, "sources": source_status(s)}

    @app.get("/api/scripts")
    async def scripts() -> dict:
        from .providers.firecrawl_scripts import SCRIPTS

        s: Settings = app.state.settings
        return {
            "scripts": [
                {
                    "name": script.name,
                    "kind": script.kind,
                    "description": script.description,
                    "targetUrl": script.url(s),
                }
                for script in SCRIPTS.values()
            ]
        }

    @app.post("/api/search")
    async def search(body: SearchIn) -> dict:
        import asyncio

        s: Settings = app.state.settings
        request = _to_request(body)
        orchestrator = Orchestrator(s)
        try:
            report = await asyncio.wait_for(
                orchestrator.search(request), timeout=s.api_search_timeout_s
            )
        except asyncio.TimeoutError as error:
            raise HTTPException(
                504,
                f"busca excedeu {s.api_search_timeout_s:.0f}s — scraping real pode "
                "demorar; aumente API_SEARCH_TIMEOUT_S no .env ou tente de novo",
            ) from error
        except Exception as error:  # noqa: BLE001 - erro do motor vira 502 legível
            raise HTTPException(502, "Falha ao consultar as fontes") from error
        return _report_json(report, s)

    return app


app = create_app()

"""Referências, voos e hospedagens. Um processo, cota persistente, resultados efêmeros."""

from __future__ import annotations

import asyncio
import math
import os
import re
import secrets
import sqlite3
from collections.abc import Awaitable, Callable
from contextlib import closing
from dataclasses import dataclass, field
from datetime import date, datetime, time, timedelta, timezone
from pathlib import Path
from time import monotonic
from urllib.parse import urlsplit
from zoneinfo import ZoneInfo

from fastapi import FastAPI, HTTPException, Request, Response
from pydantic import BaseModel, ConfigDict, Field, model_validator

from . import live_travel
from .config import Settings
from .models import Cabin, Route, Source
from .providers import alexandria_flights, firecrawl, skyscanner
from .providers.firecrawl_guard import Blocked, check_pause, search_usage, source_guard

_PATH = "/api/jobs/references"
_LIVE = "/api/jobs/live"
_MAX_ACTIVE, _MAX_JOBS, _TTL, _TIMEOUT = 4, 256, 600, 90
_SITES = {
    "copa": ("CM", "copaair.com"), "latam": ("LA", "latamairlines.com"),
    "gol": ("G3", "voegol.com.br"), "azul": ("AD", "voeazul.com.br"),
}


def _today() -> date:
    return datetime.now(ZoneInfo("America/Sao_Paulo")).date()


class ReferenceRequest(BaseModel):
    model_config = ConfigDict(extra="forbid")
    origin: str = Field(pattern="^[A-Z]{3}$")
    destination: str = Field(pattern="^[A-Z]{3}$")
    depart: str = Field(pattern="^[0-9]{4}-[0-9]{2}-[0-9]{2}$")
    cabin: Cabin

    @model_validator(mode="after")
    def valid_trip(self):
        if self.origin == self.destination or date.fromisoformat(self.depart) < _today():
            raise ValueError("Rota ou data inválida")
        return self


@dataclass
class _Job:
    owner: str
    live: live_travel.LiveRequest | None = None
    status: str = "queued"
    rows: list[dict] = field(default_factory=list)
    blocked: list[str] = field(default_factory=list)
    task: asyncio.Task | None = None
    expires: float = math.inf


def _quota(settings: Settings, owner: str, *, reserve: bool) -> dict:
    today = _today()
    day = today.isoformat()
    try:
        limit = max(0, int(os.getenv("ENGINE_DAILY_QUOTA", "6")))
        path = Path(settings.history_dir) / "references.sqlite3"
        path.parent.mkdir(parents=True, exist_ok=True)
        with closing(sqlite3.connect(path, timeout=0.1)) as db, db:
            db.execute("CREATE TABLE IF NOT EXISTS quota (day TEXT, owner TEXT, used INTEGER, "
                       "PRIMARY KEY (day, owner))")
            db.execute("DELETE FROM quota WHERE day < ?", ((today - timedelta(days=30)).isoformat(),))
            if reserve:
                if limit <= 0 or not db.execute(
                    "INSERT INTO quota VALUES (?, ?, 1) ON CONFLICT(day, owner) "
                    "DO UPDATE SET used = used + 1 WHERE used < ?", (day, owner, limit)
                ).rowcount:
                    raise HTTPException(429, "Cota diária atingida")
            row = db.execute("SELECT used FROM quota WHERE day=? AND owner=?", (day, owner)).fetchone()
        reset = datetime.combine(today + timedelta(days=1), time.min, ZoneInfo("America/Sao_Paulo"))
        return {"used": row[0] if row else 0, "limit": limit, "resetsAt": reset.isoformat()}
    except (OSError, sqlite3.Error, ValueError, OverflowError):
        raise HTTPException(503, "Cota indisponível") from None


def source_status(settings: Settings) -> list[dict[str, str]]:
    """Somente fontes autorizadas, sem nomes de chaves ou detalhes das credenciais."""
    if settings.mock_mode:
        return []
    enabled = {s.strip().lower() for s in os.getenv("ENGINE_SOURCES", "").split(",")}
    firecrawl_ready = (settings.firecrawl_api_key.strip() and settings.firecrawl_credits_per_day > 0
                       and settings.firecrawl_credits_per_search > 0
                       and "firecrawl_scrape" in {s.strip() for s in settings.scrape_strategies.split(",")})
    states = []
    for site in ("skyscanner", "google_flights", "booking", *_SITES):
        if site not in enabled:
            continue
        ready = settings.skyscanner_api_key.strip() if site == "skyscanner" else firecrawl_ready
        state = "available" if ready else "unavailable"
        if ready and site != "skyscanner":
            try:
                check_pause(site)
            except Blocked:
                state = "paused"
        states.append({"source": site, "state": state})
    return states


def _sources(settings: Settings, cabin: Cabin) -> tuple[list[str], list[str]]:
    available, blocked = [], []
    for item in source_status(settings):
        site = item["source"]
        if site == "booking" or (site == "skyscanner" and cabin != Cabin.ECONOMY):
            continue
        if item["state"] == "available":
            available.append(site)
        elif item["state"] == "paused":
            blocked.append(site)
    if not available:
        raise HTTPException(503, "Nenhuma fonte disponível para esta busca")
    return available, blocked


def _public_url(site: str, value: object) -> str | None:
    if not isinstance(value, str) or len(value) > 2048:
        return None
    try:
        url = urlsplit(value)
        domain = _SITES[site][1]
        if (url.scheme == "https" and url.username is None and url.port in (None, 443)
                and (url.hostname == domain or (url.hostname or "").endswith("." + domain))):
            return value
    except ValueError:
        pass
    return None


async def _fetch(settings: Settings, body: ReferenceRequest, site: str) -> dict | None:
    day = date.fromisoformat(body.depart)
    if site == "google_flights":
        return await alexandria_flights.reference(settings, body.origin, body.destination, day, body.cabin)
    sky = site == "skyscanner"
    route = Route(body.origin, body.destination, "*" if sky else _SITES[site][0])
    if sky:
        offers = await skyscanner.quote(settings, route, day, body.cabin)
    else:
        with source_guard(site):
            offers = await firecrawl.scrape(
                settings, site=site, route=route, depart=day, cabin=body.cabin
            )
    best = None
    for offer in offers:
        pair = offer.route if sky else offer
        price = offer.price_brl if sky else offer.price_cash_brl
        if (offer.source != Source(site) or offer.cabin != body.cabin or offer.depart != day
                or (pair.origin, pair.destination) != (body.origin, body.destination)
                or type(price) not in (int, float) or not math.isfinite(price) or price <= 0
                or (best and price >= best["priceBrl"])):
            continue
        if sky:
            fetched = offer.fetched_at
            if fetched.tzinfo is None:
                fetched = fetched.replace(tzinfo=timezone.utc)
            url = "https://www.skyscanner.com.br/"
        else:
            if offer.raw.get("currency") != "BRL":
                continue
            try:
                fetched = datetime.fromisoformat(offer.raw["fetched_at"].replace("Z", "+00:00"))
            except (KeyError, ValueError, AttributeError, TypeError):
                continue
            if fetched.tzinfo is None:
                continue
            url = _public_url(site, offer.raw.get("source_url"))
        best = {**body.model_dump(mode="json"), "source": site, "priceBrl": price,
                "fetchedAt": fetched.isoformat(), "sourceUrl": url}
    return best


async def _run(job: _Job, settings: Settings, body: ReferenceRequest, sources: list[str]):
    async def collect(site):
        try:
            row = await _fetch(settings, body, site)
            if row:
                job.rows.append(row)
            return True
        except Blocked:
            job.blocked.append(site)
            return True
        except Exception:
            return False  # Uma fonte não pode expor a resposta bruta nem derrubar as outras.

    job.status = "running"
    try:
        if settings.mock_mode:
            job.status = "done"
            return
        with search_usage():
            results = await asyncio.wait_for(
                asyncio.gather(*(collect(site) for site in sources)), timeout=_TIMEOUT
            )
        job.status = "done" if any(results) else "failed"
    except asyncio.CancelledError:
        job.status = "cancelled"
        raise
    except asyncio.TimeoutError:
        job.status = "done" if job.rows else "failed"
    finally:
        job.expires = monotonic() + _TTL


async def _run_live(job: _Job, settings: Settings):
    job.status = "running"
    try:
        with search_usage():
            job.rows = await asyncio.wait_for(live_travel.search(settings, job.live), timeout=110)
        job.status = "done"
    except asyncio.CancelledError:
        job.status = "cancelled"
        raise
    except Exception:
        # Erros HTTP e dados privados do fornecedor nunca chegam ao cliente.
        job.status = "failed"
    finally:
        job.expires = monotonic() + _TTL


def install_reference_jobs(app: FastAPI, *, allow_mock: bool = False) -> Callable[[], Awaitable[None]]:
    """A autenticação Bearer é feita pelo middleware do motor antes destas rotas."""
    jobs: dict[str, _Job] = {}

    async def shutdown() -> None:
        active = [j.task for j in jobs.values() if j.task and not j.task.done()]
        for task in active:
            task.cancel()
        await asyncio.gather(*active, return_exceptions=True)
        jobs.clear()

    def owner(request: Request) -> str:
        ids = request.headers.getlist("X-Celestia-User")
        if len(ids) != 1 or not re.fullmatch("[0-9a-fA-F]{64}", ids[0]):
            raise HTTPException(400, "Identidade inválida")
        now = monotonic()
        for key in [key for key, job in jobs.items() if job.expires <= now]:
            del jobs[key]
        return ids[0].lower()

    def lookup(request: Request, key: str) -> _Job:
        user = owner(request)
        job = jobs.get(key)
        if (not job or job.owner != user
                or (job.live is not None) != request.url.path.startswith(_LIVE + "/")):
            raise HTTPException(404, "Tarefa não encontrada")
        return job

    def reserve(user: str, settings: Settings, job: _Job) -> str:
        # Sem await entre verificar, reservar e registrar no loop do processo único.
        active = [j for j in jobs.values() if j.status in ("queued", "running")]
        if len(jobs) >= _MAX_JOBS or len(active) >= _MAX_ACTIVE or any(
            j.owner == user for j in active
        ):
            raise HTTPException(429, "Aguarde a busca em curso", headers={"Retry-After": "5"})
        _quota(settings, user, reserve=True)
        key = secrets.token_urlsafe(24)
        jobs[key] = job
        return key

    @app.get("/api/quota")
    async def quota(request: Request):
        return _quota(app.state.settings, owner(request), reserve=False)

    @app.post(_PATH, status_code=202)
    async def create(request: Request, body: ReferenceRequest):
        user = owner(request)
        settings = app.state.settings
        # O modo de teste exercita a cota sem chamar fornecedores nem simular preços.
        sources, blocked = ([], []) if settings.mock_mode and allow_mock else _sources(settings, body.cabin)
        job = _Job(user, blocked=blocked)
        key = reserve(user, settings, job)
        job.task = asyncio.create_task(_run(job, settings, body, sources))
        return {"jobId": key, "status": job.status}

    @app.post(_LIVE, status_code=202)
    async def create_live(request: Request, body: live_travel.LiveRequest):
        user = owner(request)
        settings = app.state.settings
        live_travel.require_live(settings, body)
        job = _Job(user, live=body)
        key = reserve(user, settings, job)
        job.task = asyncio.create_task(_run_live(job, settings))
        return {"jobId": key, "status": job.status}

    @app.get(_LIVE + "/{job_id}")
    async def live_status(request: Request, job_id: str, response: Response):
        job = lookup(request, job_id)
        response.headers["Cache-Control"] = "private, no-store"
        return {"jobId": job_id, "status": job.status, "request": job.live.model_dump(mode="json"),
                "flights": job.rows if job.live.kind == "flights" else [],
                "hotels": job.rows if job.live.kind == "hotels" else []}

    @app.get(_PATH + "/{job_id}")
    async def status(request: Request, job_id: str, response: Response):
        job = lookup(request, job_id)
        response.headers["Cache-Control"] = "private, no-store"
        return {"jobId": job_id, "status": job.status, "rows": job.rows, "blocked": job.blocked}

    @app.delete(_LIVE + "/{job_id}", status_code=204)
    @app.delete(_PATH + "/{job_id}", status_code=204)
    async def cancel(request: Request, job_id: str):
        job = lookup(request, job_id)
        if job.task and not job.task.done():
            job.task.cancel()
            await asyncio.gather(job.task, return_exceptions=True)
            job.status = "cancelled"
            job.expires = monotonic() + _TTL
        return Response(status_code=204)

    return shutdown

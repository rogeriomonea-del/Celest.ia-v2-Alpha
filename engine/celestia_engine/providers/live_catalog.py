"""Consultas de viagem no catálogo do Firecrawl. A seleção de fonte fica no servidor."""

from __future__ import annotations

from uuid import uuid4

from ..config import Settings
from .base import ProviderError, ProviderNotConfigured, post_json
from .firecrawl_guard import Blocked, metered_scrape, source_guard

_SITES = {
    ("flights-google-com", "flights/search_flights"): "google_flights",
    ("booking-com", "hotels/search"): "booking",
    ("booking-com", "hotels/availability"): "booking",
}


async def read(settings: Settings, provider: str, capability: str, options: dict) -> dict:
    site = _SITES.get((provider, capability))
    if not site or not settings.has_firecrawl():
        raise ProviderNotConfigured("Fonte indisponível")

    # Repetir um POST cobrado após timeout pode duplicar a cobrança.
    async def request():
        return await post_json(
            settings.firecrawl_api_url,
            json_body={"alexandria": {"provider": provider, "capability": capability, "options": options}},
            headers={"Authorization": f"Bearer {settings.firecrawl_api_key}", "x-request-id": str(uuid4())},
            timeout_s=45, retries=1,
        )

    with source_guard(site):
        payload = await metered_scrape(settings, site, request)
        calls = payload["data"].get("alexandria")
        if not isinstance(calls, list) or len(calls) != 1 or not isinstance(calls[0], dict):
            raise ProviderError("Catálogo sem resposta válida")
        item = calls[0]
        if item.get("provider") != provider or item.get("capability") != capability:
            raise ProviderError("Fonte diferente da solicitada")
        status = str(item.get("upstreamStatus", 200))
        if status in {"401", "403", "429"}:
            raise Blocked("Fonte temporariamente indisponível")
        if status != "200" or item.get("error") or not isinstance(item.get("data"), dict):
            raise ProviderError("Fonte sem resposta válida")
        return item["data"]

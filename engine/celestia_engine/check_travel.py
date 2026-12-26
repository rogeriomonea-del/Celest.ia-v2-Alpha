"""Opt-in, paid smoke test of the actual job path. No booking or payment."""

import asyncio
import os
import secrets
from datetime import datetime, timedelta
from pathlib import Path
from tempfile import TemporaryDirectory
from zoneinfo import ZoneInfo

import httpx

from celestia_engine.api import create_app
from celestia_engine.config import Settings


async def _run(folder, first, key):
    url = "/api/jobs/live"
    checkin = first.isoformat()
    checkout = (first + timedelta(days=7)).isoformat()
    flights = dict(kind="flights", origin="GRU", destination="MCO", depart=checkin, returnDate=checkout,
                   cabin="business", direct=False, adults=1, children=0, infants=0, sort="best")
    hotels = dict(kind="hotels", place="Orlando", country="US", checkIn=checkin,
                  checkOut=checkout, adults=1, rooms=1)
    settings = Settings(history_dir=str(folder), firecrawl_api_key=key)
    app = create_app(settings)
    headers = {"Authorization": "Bearer " + os.environ["ENGINE_API_KEY"], "X-Celestia-User": secrets.token_hex(32)}
    results = []
    async with httpx.AsyncClient(transport=httpx.ASGITransport(app=app), base_url="http://local",
                                 headers=headers, trust_env=False) as client:
        for body in [flights, hotels]:
            created = await client.post(url, json=body)
            assert created.status_code == 202
            for _ in range(120):
                await asyncio.sleep(1)
                res = await client.get(url + "/" + created.json()["jobId"])
                assert res.status_code == 200
                job = res.json()
                if job["status"] not in {"queued", "running"}:
                    break
            assert job["status"] == "done" and job["request"] == body
            assert job[body["kind"]], "No eligible offers for the dates selected"
            results.append(job)
    return results


def main():
    if os.getenv("CELESTIA_LIVE_TEST") != "1" or not os.getenv("FIRECRAWL_API_KEY"):
        raise SystemExit("Teste pago. Defina CELESTIA_LIVE_TEST=1 e FIRECRAWL_API_KEY para executar.")
    os.environ["ENGINE_API_KEY"] = secrets.token_hex(32)
    os.environ["ENGINE_SOURCES"] = "google_flights,booking"
    first = datetime.now(ZoneInfo("America/Sao_Paulo")).date() + timedelta(days=47)
    with TemporaryDirectory() as folder:
        flights, hotels = asyncio.run(_run(Path(folder), first, os.environ["FIRECRAWL_API_KEY"]))
    assert all(f["total"] > 0 and len(f["legs"]) == 2 for f in flights["flights"])
    assert all(h["nights"] == 7 and h["total"] > 0 for h in hotels["hotels"])
    checked = sum(h["verified"] for h in hotels["hotels"])
    print(f"GRU – MCO · {first} · {len(flights['flights'])} itinerários · "
          f"{len(hotels['hotels'])} hotéis · {checked} com disponibilidade consultada")
    if not checked:
        raise SystemExit("O primeiro hotel não teve disponibilidade confirmada.")


if __name__ == "__main__":
    main()

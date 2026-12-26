"""Contrato do motor privado com o site e com o armazenamento do contêiner."""

import asyncio
from dataclasses import replace
from datetime import date
from threading import Event

import pytest
from fastapi.testclient import TestClient

from celestia_engine import cli, reference_jobs
from celestia_engine.api import create_app

AUTH = {"Authorization": "Bearer teste-interno"}
USER = {**AUTH, "X-Celestia-User": "a" * 64}
BODY = {"origin": "GRU", "destination": "MCO", "depart": "2099-01-01", "cabin": "economy"}


def test_volume_is_required_writable_and_used_for_all_storage(settings, tmp_path, monkeypatch):
    monkeypatch.setattr(cli.os.path, "ismount", lambda path: False)
    with pytest.raises(RuntimeError, match="volume persistente"):
        cli._prepare_volume(settings, tmp_path)
    monkeypatch.setattr(cli.os.path, "ismount", lambda path: True)
    with pytest.raises(RuntimeError, match="gravar"):
        cli._prepare_volume(settings, tmp_path / "missing")
    cli._prepare_volume(settings, tmp_path)
    assert list(tmp_path.iterdir()) == []
    assert settings.history_dir == str(tmp_path)
    assert settings.mesh_csv == str(tmp_path / "routes_live.csv")
    assert settings.strategy_csv == str(tmp_path / "strategy_performance.csv")


def test_vps_cannot_boot_with_mock_in_production(monkeypatch, capsys):
    monkeypatch.setenv("APP_ENV", "production")
    monkeypatch.setenv("CELESTIA_MOCK", "1")
    with pytest.raises(SystemExit) as error:
        cli.main(["serve", "--vps"])
    assert error.value.code == 2
    assert "APP_ENV=test" in capsys.readouterr().err


def test_status_hides_credentials_and_internal_settings(settings, monkeypatch):
    monkeypatch.setenv("ENGINE_API_KEY", "teste-interno")
    monkeypatch.setenv("ENGINE_SOURCES", "booking,google_flights,skyscanner,indefinida")
    with TestClient(create_app(replace(settings, firecrawl_api_key="valor-privado"))) as client:
        response = client.get("/api/status", headers=AUTH)
        assert response.json() == {
            "mockMode": False, "sources": [
                {"source": "skyscanner", "state": "unavailable"},
                {"source": "google_flights", "state": "available"},
                {"source": "booking", "state": "available"},
            ],
        }
        assert client.get("/api/status", headers=list(AUTH.items()) * 2).status_code == 401


def test_mock_in_ci_is_private_and_uses_the_persistent_quota(settings, monkeypatch):
    monkeypatch.setenv("APP_ENV", "test")
    monkeypatch.setenv("ENGINE_API_KEY", "teste-interno")
    monkeypatch.setenv("ENGINE_DAILY_QUOTA", "1")
    monkeypatch.setattr(reference_jobs, "_today", lambda: date(2030, 1, 2))
    cfg = replace(settings, mock_mode=True)
    with TestClient(create_app(cfg)) as client:
        assert client.get("/api/health").json() == {"ok": True}
        for path in ["/api/status", "/api/quota", "/api/jobs/references"]:
            denied = client.get(path)
            assert denied.status_code == 401 and denied.headers["cache-control"] == "no-store"
        assert client.get("/api/status", headers=AUTH).json() == {"mockMode": True, "sources": []}
        assert client.get("/api/quota", headers=AUTH).status_code == 400
        assert client.get("/api/quota", headers=USER).json()["used"] == 0
        created = client.post("/api/jobs/references", headers=USER, json=BODY)
        assert created.status_code == 202
        result = client.get("/api/jobs/references/" + created.json()["jobId"], headers=USER)
        assert result.json()["rows"] == []
    with TestClient(create_app(cfg)) as client:
        assert client.get("/api/quota", headers=USER).json() == {
            "used": 1, "limit": 1, "resetsAt": "2030-01-03T00:00:00-03:00",
        }
        assert client.post("/api/jobs/references", headers=USER, json=BODY).status_code == 429
        other = {**AUTH, "X-Celestia-User": "b" * 64}
        assert client.get("/api/quota", headers=other).json()["used"] == 0


def test_shutdown_cancels_and_waits_for_jobs(settings, monkeypatch):
    monkeypatch.setenv("ENGINE_API_KEY", "teste-interno")
    monkeypatch.setenv("ENGINE_SOURCES", "skyscanner")
    running, stopped = Event(), Event()

    async def pending(*_):
        running.set()
        try:
            await asyncio.Event().wait()
        finally:
            stopped.set()

    monkeypatch.setattr(reference_jobs.skyscanner, "quote", pending)
    with TestClient(create_app(replace(settings, skyscanner_api_key="teste"))) as client:
        assert client.post("/api/jobs/references", headers=USER, json=BODY).status_code == 202
        assert running.wait(timeout=2)
    assert stopped.is_set()

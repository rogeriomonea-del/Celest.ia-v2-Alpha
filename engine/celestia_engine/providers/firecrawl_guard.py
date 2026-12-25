"""Validação compartilhada pelos adaptadores Firecrawl. Não guarda conteúdo de páginas."""

from __future__ import annotations

import asyncio
import logging
import re
import sqlite3
from contextlib import closing, contextmanager
from contextvars import ContextVar
from dataclasses import dataclass
from datetime import date, datetime
from decimal import Decimal, InvalidOperation
from pathlib import Path
from time import monotonic
from weakref import WeakKeyDictionary
from zoneinfo import ZoneInfo

from ..config import Settings
from .base import ProviderError

PAGE_OPTIONS = {"proxy": "basic", "location": {"country": "BR", "languages": ["pt-BR"]},
                "maxAge": 0, "storeInCache": False}
_BLOCKED = re.compile(
    r"\bcaptcha\b|access denied|acesso (?:negado|bloqueado)|verify you are human|"
    r"não foi possível processar sua busca|página não encontrada|page not found|"
    r"request (?:rejected|blocked)|não sou um robô|just a moment\.\.\.",
    re.I,
)


class Blocked(ProviderError):
    """Interrompe a cadeia inteira, incluindo outra cabine ou navegador local."""


def clean_failure(error: ProviderError) -> ProviderError:
    """Não propagar URL, id de sessão, tokens, parâmetros ou corpo do provedor."""
    text = str(error)
    status = re.search(r"HTTP (\d{3})\b", text)
    if status:
        return Blocked(f"firecrawl: acesso interrompido (HTTP {status[1]})")
    if _BLOCKED.search(text) or re.search(r"\b(?:401|403|410|429|forbidden)\b", text, re.I):
        return Blocked("firecrawl: acesso recusado")
    timeout = re.search(r"ReadTimeout após (\d{1,4})s\b", text)
    if timeout:
        return ProviderError(f"firecrawl: ReadTimeout após {timeout[1]}s")
    return ProviderError("firecrawl: falha de comunicação")


def matches_trip(item: dict, origin: str, destination: str, depart: date) -> bool:
    return (item.get("origin") == origin and item.get("destination") == destination
            and item.get("date") == depart.isoformat())


def check_text(text: str) -> None:
    if _BLOCKED.search(text):
        raise Blocked("firecrawl: fonte bloqueada ou página de erro")


def page_data(payload: dict) -> tuple[dict, dict]:
    if not isinstance(payload, dict) or payload.get("success") is False:
        if isinstance(payload, dict):
            raise clean_failure(ProviderError(str(payload.get("error") or "")))
        raise ProviderError("firecrawl: falha na API")
    data = payload.get("data")
    if not isinstance(data, dict):
        raise ProviderError("firecrawl: resposta sem dados")
    meta = data.get("metadata") or {}
    if not isinstance(meta, dict):
        raise ProviderError("firecrawl: metadados inválidos")
    status = meta.get("statusCode")
    if status is not None and not re.fullmatch(r"2\d\d", str(status)):
        code = str(status) if re.fullmatch(r"\d{3}", str(status)) else "inválido"
        raise Blocked(f"firecrawl: fonte bloqueada (HTTP {code})")
    if meta.get("error"):
        raise Blocked("firecrawl: página de erro")
    check_text(str(meta.get("title", "")) + "\n" + str(data.get("markdown") or ""))
    return data, meta


# Pausa por fonte no processo do motor. Uma resposta concorrente antiga não
# pode apagar uma pausa iniciada depois que ela foi enviada.
_pauses: dict[str, tuple[float, int]] = {}


def check_pause(site: str) -> None:
    if _pauses.get(site, (0, 0))[0] > monotonic():
        raise Blocked("firecrawl: fonte temporariamente pausada")


@contextmanager
def source_guard(site: str):
    check_pause(site)
    try:
        yield
    except Blocked:
        until, delay = _pauses.get(site, (0, 30))
        if until <= monotonic():
            delay = min(delay * 2, 3600)
            _pauses[site] = (monotonic() + delay, delay)
        raise
    else:
        if _pauses.get(site, (0, 0))[0] <= monotonic():
            _pauses.pop(site, None)


@dataclass
class SearchUsage:
    credits: int = 0
    rejected: int = 0
    incomplete: bool = False


_usage: ContextVar[SearchUsage | None] = ContextVar("firecrawl_usage", default=None)
_locks: WeakKeyDictionary = WeakKeyDictionary()


@contextmanager
def search_usage():
    usage = SearchUsage()
    token = _usage.set(usage)
    try:
        yield usage
    finally:
        _usage.reset(token)


def rejected() -> None:
    usage = _usage.get()
    if usage is not None:
        usage.rejected += 1


async def metered_scrape(settings: Settings, site: str, request):
    """Limites de /scrape com cobrança conhecida após cada resposta.

    Serializa as requisições no loop do motor para não disparar um lote
    paralelo antes de medir o custo. O banco diário é comum a todos os usuários.
    Não é um teto de faturamento da conta nem inclui os minutos de /interact.
    """
    usage = _usage.get() or SearchUsage()
    lock = _locks.setdefault(asyncio.get_running_loop(), asyncio.Lock())
    async with lock:
        check_pause(site)
        day = datetime.now(ZoneInfo("America/Sao_Paulo")).date().isoformat()
        path = Path(settings.history_dir) / "firecrawl.sqlite3"
        path.parent.mkdir(parents=True, exist_ok=True)
        with closing(sqlite3.connect(path)) as db:
            db.execute("CREATE TABLE IF NOT EXISTS usage(day TEXT PRIMARY KEY, credits INTEGER)")
            row = db.execute("SELECT credits FROM usage WHERE day=?", (day,)).fetchone()
            used = row[0] if row else 0
            remaining = min(settings.firecrawl_credits_per_search - usage.credits,
                            settings.firecrawl_credits_per_day - used)
            if remaining <= 0 or usage.incomplete:
                raise ProviderError("firecrawl: limite de créditos atingido")
            try:
                payload = await request()
            except ProviderError as exc:
                raise clean_failure(exc) from None
            data = payload.get("data") if isinstance(payload, dict) else None
            meta = data.get("metadata") if isinstance(data, dict) else None
            credits = meta.get("creditsUsed") if isinstance(meta, dict) else None
            if isinstance(data, dict) and "alexandria" in data:
                credits = data.get("creditsCost")
            if type(credits) is int and 0 <= credits <= 10**9:
                with db:
                    db.execute(
                        "INSERT INTO usage VALUES(?, ?) ON CONFLICT(day) DO UPDATE "
                        "SET credits=credits+excluded.credits", (day, credits),
                    )
                usage.credits += credits
            else:
                # Não inventar custo zero quando o fornecedor omitir o campo.
                logging.getLogger(__name__).warning("Firecrawl sem créditos informados")
                usage.incomplete = True
                credits = None
            page_data(payload)
            if credits is not None and credits > remaining:
                raise ProviderError("firecrawl: limite de créditos ultrapassado")
            return payload


# Símbolo e valor devem estar juntos. Não comparar por substring: 125 não é
# 1.125,00, 125,90 ou um número de voo. Aceita agrupamento BR e internacional.
_AMOUNT = r"(?:\d{1,3}(?:\.\d{3})+(?:,\d{1,2})?|\d{1,3}(?:,\d{3})+(?:\.\d{1,2})?|\d+(?:[.,]\d{1,2})?)"
_BRL = re.compile(rf"(?<!\w)(?:R\$|BRL)\s*({_AMOUNT})(?!\w|[.,]\d)", re.I)
_POINTS = re.compile(rf"(?<![\w.,])({_AMOUNT})\s*(?:milhas|pontos|miles)\b", re.I)


def amount(value) -> Decimal | None:
    if isinstance(value, str):
        value = re.sub(r"^(?:R\$|BRL)\s*", "", value.strip(), flags=re.I)
        if not re.fullmatch(_AMOUNT, value) or len(value) > 24:
            return None
        if re.match(r"^\d{1,3}\.\d{3}", value):
            value = value.replace(".", "")
        elif re.match(r"^\d{1,3},\d{3}", value):
            value = value.replace(",", "")
        value = value.replace(",", ".")
    if isinstance(value, bool) or not isinstance(value, (int, float, str)):
        return None
    try:
        result = Decimal(str(value))
    except (InvalidOperation, ValueError):
        return None
    if not result.is_finite() or result < 0 or result > 10**12 or result.as_tuple().exponent < -2:
        return None
    return result


class Evidence:
    def __init__(self, text: str):
        text = re.sub(r"\*\*|__|\\(?=\$)", "", text)
        self.text = text
        self.cash = {amount(n) for n in _BRL.findall(text)}
        self.miles = {amount(n) for n in _POINTS.findall(text)}

    def shows_trip(self, item: dict) -> bool:
        # Exija que a página também mostre os aeroportos e a data da oferta.
        for code in (item.get("origin"), item.get("destination")):
            if not isinstance(code, str) or not re.fullmatch("[A-Z]{3}", code):
                return False
            if not re.search(rf"\b{code}\b", self.text):
                return False
        try:
            depart = date.fromisoformat(item.get("date"))
        except (ValueError, TypeError):
            return False
        formats = [depart.isoformat(), depart.strftime("%d/%m/%Y")]
        return any(re.search(rf"(?<!\d){value}(?!\d)", self.text) for value in formats)

    def confirm(self, value, *, miles=False, zero=False):
        if value is None:
            return None
        number = amount(value)
        allowed = self.miles if miles else self.cash
        if (number is None or number not in allowed or (not number and not zero)
                or (miles and number != int(number))):
            rejected()
            return None
        return int(number) if miles else float(number)

# Coolify, diretório base /. Rede privada, sem publicar porta no host.
FROM python:3.12-slim
ENV PYTHONUNBUFFERED=1 PYTHONDONTWRITEBYTECODE=1 APP_ENV=production \
    HISTORY_DIR=/dados STRATEGY_CSV=/dados/strategy_performance.csv MESH_CSV=/dados/routes_live.csv
WORKDIR /app
COPY engine/requirements.txt ./
RUN pip install --no-cache-dir -r requirements.txt \
    && python -c "from zoneinfo import ZoneInfo; ZoneInfo('America/Sao_Paulo')"
COPY engine/celestia_engine ./celestia_engine
RUN useradd --system --uid 10001 --user-group --home-dir /dados motor \
    && install -d -m 0700 -o motor -g motor /dados
USER motor
EXPOSE 8000
HEALTHCHECK --interval=5s --timeout=3s --start-period=10s --retries=2 \
  CMD ["python", "-c", "import urllib.request as u; u.urlopen('http://127.0.0.1:8000/api/health', timeout=2)"]
CMD ["python", "-m", "celestia_engine", "serve", "--vps", "--host", "0.0.0.0", "--port", "8000"]

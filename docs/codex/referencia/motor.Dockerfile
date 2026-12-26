# Motor: FastAPI. No Coolify, Base Directory = /. Sem domínio e sem porta publicada.
FROM python:3.12-slim
ENV PYTHONUNBUFFERED=1 PYTHONDONTWRITEBYTECODE=1 \
    HISTORY_DIR=/dados STRATEGY_CSV=/dados/strategy_performance.csv MESH_CSV=/dados/routes_live.csv
WORKDIR /app
COPY requirements.txt ./
# O Playwright fica fora: o navegador dele ocupa 393 MB, e no servidor ele é desligado.
RUN grep -vE '^(playwright|pytest)' requirements.txt > /tmp/requirements.txt && pip install --no-cache-dir -r /tmp/requirements.txt
COPY celestia_engine ./celestia_engine
# Monte um volume aqui: histórico, cota e malha. Volume novo herda este dono; pasta do servidor, não.
RUN useradd --system --uid 10001 --home-dir /dados motor && install -d -o motor -g motor /dados
USER motor
EXPOSE 8000
HEALTHCHECK --interval=5s --timeout=3s --start-period=10s --retries=2 \
  CMD ["python", "-c", "import urllib.request as u; u.urlopen('http://127.0.0.1:8000/api/health', timeout=2)"]
CMD ["python", "-m", "celestia_engine", "serve", "--host", "0.0.0.0", "--port", "8000"]

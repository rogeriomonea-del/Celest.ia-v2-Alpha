#!/usr/bin/env bash
# Executar com Bash e Docker a partir de qualquer diretório. Não publica portas.
set -Eeuo pipefail
cd "$(dirname "$0")/../.."

stage="Docker precisa estar instalado e em execução"
trap 'echo "::error::$stage (linha $LINENO)" >&2' ERR
docker info >/dev/null

# Nomes exclusivos para rodar em paralelo, sem tocar em recursos do ambiente.
prefix="celestia-ci-$$-$RANDOM-$RANDOM"
site="$prefix-site"
motor="$prefix-motor"
assets="$prefix-assets"
dados="$prefix-dados"
api_key="celestia-test-only-0000000000000000000000"
cleanup() {
  local code=$?
  trap - ERR
  if (( code != 0 )); then
    docker logs --tail 40 "$site" 2>&1 || true
    docker logs --tail 40 "$motor" 2>&1 || true
  fi
  docker rm -f "$site" "$motor" >/dev/null 2>&1 || true
  docker volume rm "$assets" "$dados" >/dev/null 2>&1 || true
  docker network rm "$prefix" >/dev/null 2>&1 || true
  docker image rm "$site" "$motor" >/dev/null 2>&1 || true
  exit "$code"
}
trap cleanup EXIT

wait_healthy() {
  local state
  stage="$1 não ficou saudável"
  for ((i=0; i<60; i++)); do
    state=$(docker inspect --format '{{.State.Status}}/{{.State.Health.Status}}' "$1")
    case "$state" in
      running/healthy) break ;;
      running/starting) sleep 1 ;;
      *) echo "$1: $state" >&2; return 1 ;;
    esac
  done
  [[ "$state" == running/healthy ]]
  stage="$1 precisa executar sem root"
  docker exec "$1" sh -c 'test "$(id -u)" -gt 0'
}

start_motor() {
  stage="Falha ao iniciar o motor"
  docker run -d --name "$motor" --network "$prefix" --network-alias celestia-motor \
    --mount "type=volume,src=$dados,dst=/dados" \
    -e APP_ENV=test -e CELESTIA_MOCK=1 -e ENGINE_DAILY_QUOTA=1 \
    -e ENGINE_API_KEY="$api_key" "$motor"
  wait_healthy "$motor"
}

stop_cleanly() {
  stage="$1 não encerrou com código 0 após SIGTERM"
  docker stop --signal SIGTERM --timeout 55 "$1"
  [[ "$(docker inspect --format '{{.State.ExitCode}}' "$1")" == 0 ]]
}

stage="Falha no build do site"
docker build -t "$site" \
  --build-arg VITE_SUPABASE_URL=https://auth.invalid \
  --build-arg VITE_SUPABASE_ANON_KEY=anon-test-only celestia_dashboard
stage="Falha no build do motor"
docker build -t "$motor" .

stage="Falha ao criar rede ou volumes Docker"
docker network create --internal "$prefix"
docker volume create "$assets"
docker volume create "$dados"
start_motor
stage="Falha ao iniciar o site"
docker run -d --name "$site" --network "$prefix" \
  --mount "type=volume,src=$assets,dst=/assets" \
  -e APP_ENV=test -e ENGINE_URL=http://celestia-motor:8000 \
  -e ENGINE_API_KEY="$api_key" -e ENGINE_USER_HMAC_KEY=ci-user-test-only-1111111111111111111111 "$site"
wait_healthy "$site"

stage="Falha na comunicação entre site e motor ou na reserva da cota"
docker exec -i "$site" node --input-type=module - before < .github/scripts/probe-images.mjs
stop_cleanly "$motor"
stage="Falha ao remover o primeiro contêiner do motor"
docker rm "$motor"
start_motor
stage="Falha ao verificar a cota no motor recriado"
docker exec -i "$site" node --input-type=module - after < .github/scripts/probe-images.mjs
stop_cleanly "$site"
stop_cleanly "$motor"
echo "Site, motor e volumes verificados."

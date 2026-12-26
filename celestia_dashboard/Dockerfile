# Coolify | Diretório base /celestia_dashboard
FROM node:24-slim AS build
WORKDIR /app
COPY package.json package-lock.json ./
RUN npm ci --include=dev --no-audit --no-fund
COPY . .
# Só parâmetros públicos podem ser argumentos de build.
ARG VITE_SUPABASE_URL
ARG VITE_SUPABASE_ANON_KEY
ARG VITE_SKYSCANNER_MEDIA_PARTNER_ID
RUN test -n "$VITE_SUPABASE_URL" && test -n "$VITE_SUPABASE_ANON_KEY" \
  || { echo "Defina a URL e a chave pública do Supabase no build" >&2; exit 1; }
RUN npm run build

FROM node:24-slim
WORKDIR /app
ARG VITE_SUPABASE_URL
ARG VITE_SUPABASE_ANON_KEY
ENV NODE_ENV=production APP_ENV=production ASSETS_DIR=/assets \
    VITE_SUPABASE_URL=$VITE_SUPABASE_URL VITE_SUPABASE_ANON_KEY=$VITE_SUPABASE_ANON_KEY
COPY --from=build /app/dist ./dist
COPY --from=build /app/dist-server ./dist-server
RUN install -d -o node -g node /assets
USER node
EXPOSE 3000
HEALTHCHECK --interval=5s --timeout=3s --start-period=10s --retries=2 \
  CMD ["node", "-e", "fetch('http://127.0.0.1:3000/healthz').then(r => process.exit(r.ok ? 0 : 1), () => process.exit(1))"]
# Processo principal recebe SIGTERM sem intermediário.
CMD ["node", "dist-server/server.mjs"]

# Site: página e /api/*. No Coolify, Base Directory = /celestia_dashboard.
FROM node:24-slim AS build
WORKDIR /app
COPY package.json package-lock.json ./
RUN npm ci --no-audit --no-fund
COPY . .
# Vão para o JavaScript público. Vazias, o build passaria calado e o login sumiria.
ARG VITE_SUPABASE_URL
ARG VITE_SUPABASE_ANON_KEY
RUN test -n "$VITE_SUPABASE_URL" -a -n "$VITE_SUPABASE_ANON_KEY" \
  || { echo "Faltam VITE_SUPABASE_URL e VITE_SUPABASE_ANON_KEY no build" >&2; exit 1; }
RUN npx vite build \
  && npx esbuild server/standalone.ts --bundle --platform=node --format=esm --target=node24 --outfile=dist-server/server.mjs

FROM node:24-slim
# A CSP libera só este endereço. É público: já está no JavaScript.
ARG VITE_SUPABASE_URL
ENV NODE_ENV=production APP_ENV=production ASSETS_DIR=/assets VITE_SUPABASE_URL=$VITE_SUPABASE_URL
WORKDIR /app
COPY --from=build /app/dist ./dist
COPY --from=build /app/dist-server ./dist-server
# Monte um volume aqui: guarda o JavaScript das versões anteriores durante a troca. Volume novo herda este dono.
RUN install -d -o node -g node /assets
USER node
EXPOSE 3000
HEALTHCHECK --interval=5s --timeout=3s --start-period=10s --retries=2 \
  CMD ["node", "-e", "fetch('http://127.0.0.1:3000/healthz').then(r => process.exit(r.ok ? 0 : 1), () => process.exit(1))"]
# Sem npm start: ele não repassa o SIGTERM direito e o processo morre com busca em andamento.
CMD ["node", "dist-server/server.mjs"]

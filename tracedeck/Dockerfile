FROM node:24-alpine AS build
WORKDIR /app
RUN corepack enable

COPY package.json pnpm-lock.yaml pnpm-workspace.yaml ./
COPY server/package.json server/package.json
COPY web/package.json web/package.json
RUN pnpm install --frozen-lockfile

COPY server server
COPY web web
ARG GRAFANA_PORT
ARG GRAFANA_DASH_METRICS_UID
ARG GRAFANA_DASH_TRACES_UID
ENV GRAFANA_PORT=$GRAFANA_PORT \
    GRAFANA_DASH_METRICS_UID=$GRAFANA_DASH_METRICS_UID \
    GRAFANA_DASH_TRACES_UID=$GRAFANA_DASH_TRACES_UID
RUN pnpm build

FROM node:24-alpine
WORKDIR /app
ENV NODE_ENV=production
COPY --from=build /app/node_modules ./node_modules
COPY --from=build /app/server/node_modules ./server/node_modules
COPY --from=build /app/server/package.json ./server/package.json
COPY --from=build /app/server/dist ./server/dist
COPY --from=build /app/web/dist ./web/dist
USER node
# The SSE client resumes with /api/stream?since=<cursor per session> — the URL
# grows with the session count and blew past Node's 16 KB default header cap at
# ~750 sessions (HTTP 431, dashboard shows "disconnected" with empty lanes).
# ponytail: 1 MB ≈ 25k sessions; paginate/POST the resume protocol beyond that.
CMD ["node", "--max-http-header-size=1048576", "server/dist/index.js"]

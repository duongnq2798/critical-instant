# Critical Instant — public read-only demo image.
# Build:  docker build -t critical-instant .
# Run:    docker run -d -p 127.0.0.1:8787:8787 -v instant-data:/data critical-instant
FROM node:24.11.1-bookworm-slim AS build
WORKDIR /app
RUN corepack enable && corepack prepare pnpm@10.10.0 --activate
COPY package.json pnpm-lock.yaml pnpm-workspace.yaml tsconfig.json ./
COPY apps/web/package.json apps/web/
COPY apps/api/package.json apps/api/
COPY packages/trace-engine/package.json packages/trace-engine/
COPY packages/cli/package.json packages/cli/
COPY packages/mcp/package.json packages/mcp/
RUN pnpm install --frozen-lockfile
COPY . .
RUN pnpm build:web

FROM node:24.11.1-bookworm-slim
WORKDIR /app
ENV NODE_ENV=production \
    INSTANT_HOST=0.0.0.0 \
    PORT=8787 \
    INSTANT_READONLY=1 \
    INSTANT_TRUST_PROXY=1 \
    INSTANT_DATA_DIR=/data
# Runtime needs no npm packages: the API and engine use only Node built-ins.
COPY --from=build /app/packages/trace-engine/src packages/trace-engine/src
COPY --from=build /app/apps/api/src apps/api/src
COPY --from=build /app/apps/web/dist apps/web/dist
COPY --from=build /app/examples/traces/*.gz examples/traces/
COPY --from=build /app/package.json ./
RUN mkdir -p /data && chown node:node /data
USER node
EXPOSE 8787
HEALTHCHECK --interval=30s --timeout=3s CMD node -e "fetch('http://127.0.0.1:8787/api/health').then(r=>process.exit(r.ok?0:1)).catch(()=>process.exit(1))"
CMD ["node", "apps/api/src/server.ts"]

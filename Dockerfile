# Works with both the classic builder and BuildKit (the prod Mac's Colima Docker has no buildx).
# Layer order is what makes deploys fast: dependencies install from the lock files alone, so a
# code change reuses them from cache and only the app is rebuilt.

FROM node:22-alpine AS ui
WORKDIR /ui
COPY ui/package.json ui/package-lock.json ./
RUN npm ci --no-audit --no-fund && npm cache clean --force
COPY ui/ ./
RUN npm run build

FROM python:3.12-slim
COPY --from=ghcr.io/astral-sh/uv:0.7.17 /uv /bin/uv
ENV UV_COMPILE_BYTECODE=1 \
    UV_LINK_MODE=copy \
    UV_NO_CACHE=1 \
    UV_PROJECT_ENVIRONMENT=/app/.venv \
    PATH=/app/.venv/bin:$PATH
WORKDIR /app/server
# 1) Dependencies only, exactly as locked in uv.lock — cached until pyproject.toml or uv.lock change.
COPY server/pyproject.toml server/uv.lock ./
RUN uv sync --frozen --no-install-project
# 2) The app itself — seconds.
COPY server/imagent_server ./imagent_server
RUN uv sync --frozen
COPY --from=ui /ui/dist /app/ui/dist
ENV IMAGENT_UI_DIR=/app/ui/dist
WORKDIR /app
EXPOSE 8300
CMD ["uvicorn", "imagent_server.main:app", "--host", "0.0.0.0", "--port", "8300"]

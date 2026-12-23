FROM node:22-alpine AS frontend
WORKDIR /app/frontend
COPY frontend/package*.json ./
RUN npm ci
COPY frontend/ ./
RUN npm run build

FROM python:3.12-slim
WORKDIR /app
COPY --from=ghcr.io/astral-sh/uv:0.9.21 /uv /usr/local/bin/uv
COPY pyproject.toml uv.lock ./
RUN uv sync --frozen --no-dev
COPY backend ./backend
COPY --from=frontend /app/frontend/dist ./frontend/dist
RUN .venv/bin/python backend/manage.py collectstatic --noinput
ENV PATH="/app/.venv/bin:$PATH" PYTHONUNBUFFERED=1
EXPOSE 8000
CMD ["sh", "-c", "gunicorn --chdir backend config.wsgi:application --workers 1 --threads 4 --bind 0.0.0.0:${PORT:-8000} --timeout 180 --access-logfile -"]

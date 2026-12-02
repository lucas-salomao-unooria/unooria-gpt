# syntax=docker/dockerfile:1
FROM python:3.13-slim

ENV PYTHONDONTWRITEBYTECODE=1 \
    PYTHONUNBUFFERED=1 \
    UV_LINK_MODE=copy \
    PORT=8080

WORKDIR /app

# Dependências de sistema (ffmpeg para áudio, git para GitHub skills e para o hook que versiona as
# missões em letramentodigital/missoes-entreredes, Node.js + Claude CLI). O python3 da imagem roda o hook.
RUN apt-get update && apt-get install -y --no-install-recommends \
    curl \
    ca-certificates \
    ffmpeg \
    git \
    gnupg \
    unzip \
    && curl -fsSL https://deb.nodesource.com/setup_22.x | bash - \
    && apt-get install -y --no-install-recommends nodejs \
    && npm install -g @anthropic-ai/claude-code \
    && apt-get clean \
    && rm -rf /var/lib/apt/lists/*

# Instala uv
COPY --from=ghcr.io/astral-sh/uv:latest /uv /uvx /bin/

# Instala dependências Python sem copiar todo código antes (melhor cache de camada)
COPY pyproject.toml uv.lock ./
RUN uv sync --frozen --no-dev

# Copia código da aplicação
COPY app ./app

# Garante diretório de dados/workspace gravável (= config.DATA_DIR; no Cloud Run é o volume GCS)
RUN mkdir -p /app/data/documents /app/data/skills_store /app/data/plugins_store /app/data/agent_workspace

EXPOSE 8080

# Cloud Run injeta PORT automaticamente (padrão 8080); sem --reload para compatibilidade async subprocess
CMD ["sh", "-c", "uv run uvicorn app.main:app --host 0.0.0.0 --port ${PORT:-8080}"]

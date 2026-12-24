FROM python:3.11.18-slim-bookworm AS runtime

ENV PYTHONDONTWRITEBYTECODE=1 \
    PYTHONUNBUFFERED=1 \
    PIP_DISABLE_PIP_VERSION_CHECK=1 \
    PIP_NO_CACHE_DIR=1 \
    PYTHONPATH=/app \
    TORCH_HOME=/app/models/torch

ARG DEBIAN_FRONTEND=noninteractive
ARG TORCH_INDEX_URL=https://download.pytorch.org/whl/cpu
ARG TORCH_VERSION=2.16.0
ARG AUDIO_SEPARATOR_EXTRA=cpu

RUN apt-get update \
    && apt-get install -y --no-install-recommends \
       build-essential \
       ca-certificates \
       curl \
       ffmpeg \
       rubberband-cli \
       fluidsynth \
       fluid-soundfont-gm \
       libsndfile1 \
       libgomp1 \
    && rm -rf /var/lib/apt/lists/*

WORKDIR /app

COPY requirements.txt requirements-basic-pitch.txt constraints.txt ./
RUN python -m pip install --upgrade pip==25.3 \
    && python -m pip install --no-cache-dir \
       --index-url "${TORCH_INDEX_URL}" \
       "torch==${TORCH_VERSION}" "torchaudio==2.11.1" \
    && python -m pip install --no-cache-dir -c constraints.txt "audio-separator[${AUDIO_SEPARATOR_EXTRA}]==0.49.1" \
    && python -m pip install --no-cache-dir -c constraints.txt -r requirements.txt \
    && python -m pip check \
    && python -m pip install --no-cache-dir --no-deps -r requirements-basic-pitch.txt

COPY swarcraft ./swarcraft
COPY scripts ./scripts

RUN mkdir -p /app/data /app/models /app/soundfonts \
    && useradd --create-home --uid 10001 --shell /usr/sbin/nologin swarcraft \
    && chown -R swarcraft:swarcraft /app

USER swarcraft
EXPOSE 8000

CMD ["uvicorn", "swarcraft.api.main:app", "--host", "0.0.0.0", "--port", "8000", "--proxy-headers"]

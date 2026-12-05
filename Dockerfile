FROM node:22-bookworm-slim AS builder
WORKDIR /app
RUN apt-get update && apt-get install -y --no-install-recommends \
    python3 make g++ \
    && rm -rf /var/lib/apt/lists/*
COPY package.json ./
RUN npm install --omit=dev

FROM node:22-bookworm-slim
WORKDIR /app
RUN apt-get update && apt-get install -y --no-install-recommends \
    ffmpeg ca-certificates python3 python3-venv curl unzip \
    && arch="$(uname -m)" \
    && case "$arch" in x86_64) darch="x86_64-unknown-linux-gnu" ;; aarch64|arm64) darch="aarch64-unknown-linux-gnu" ;; *) darch="x86_64-unknown-linux-gnu" ;; esac \
    && curl -fsSL "https://github.com/denoland/deno/releases/latest/download/deno-${darch}.zip" -o /tmp/deno.zip \
    && unzip -o /tmp/deno.zip -d /usr/local/bin \
    && chmod a+rx /usr/local/bin/deno \
    && rm -f /tmp/deno.zip \
    && python3 -m venv /opt/ytdlp \
    && /opt/ytdlp/bin/pip install --no-cache-dir --upgrade --pre "yt-dlp[default]" \
    && ln -sf /opt/ytdlp/bin/yt-dlp /usr/local/bin/yt-dlp \
    && mkdir -p /etc/yt-dlp /app/uploads /app/data \
    && printf '%s\n%s\n' '--js-runtimes deno:/usr/local/bin/deno' '--js-runtimes node:/usr/local/bin/node' > /etc/yt-dlp/config \
    && /usr/local/bin/deno --version \
    && /usr/local/bin/yt-dlp --version \
    && rm -rf /var/lib/apt/lists/*
COPY --from=builder /app/node_modules ./node_modules
COPY package.json server.js ./
COPY web ./web
ENV PORT=10000
EXPOSE 10000
CMD ["npm", "start"]

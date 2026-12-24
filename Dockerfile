FROM oven/bun:1

WORKDIR /app

RUN apt-get update && apt-get install -y --no-install-recommends ffmpeg && rm -rf /var/lib/apt/lists/*

COPY package.json bun.lock* ./
RUN bun install --frozen-lockfile

COPY . .
RUN bun run build && mkdir -p /app/var && chown -R bun:bun /app && chmod 0777 /app/var

ENV NODE_ENV=production
ENV BURROW_PORT=7780
ENV BURROW_HOST=0.0.0.0
ENV BURROW_FFMPEG=/usr/bin/ffmpeg

EXPOSE 7780

VOLUME ["/app/var"]

USER bun

CMD ["sh", "-c", "mkdir -p /app/var && if [ ! -f /app/var/burrow.sqlite ]; then bun run seed; fi && exec bun start"]

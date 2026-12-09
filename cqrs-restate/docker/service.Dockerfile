# One image for all five services: they share the source tree and dependencies.
# Build context is this directory.
#
#   docker buildx build --platform linux/arm64 \
#     -f docker/service.Dockerfile -t <registry>/lab10-cqrs-restate-service:0.1 --push .
#
# `deps` runs on the build host (native), not on the target platform: every
# dependency is pure JavaScript, so node_modules is architecture independent and
# the final stage needs no emulation at all.
FROM --platform=$BUILDPLATFORM oven/bun:1-alpine AS deps

WORKDIR /app
COPY package.json bun.lock ./
RUN bun install --frozen-lockfile --production

FROM oven/bun:1-alpine

WORKDIR /app
ENV NODE_ENV=production

COPY --from=deps /app/node_modules ./node_modules
COPY package.json bun.lock ./
COPY shared ./shared
COPY services ./services

# Which service to run is a deployment concern, not a build concern.
CMD ["bun", "run", "services/order-service/src/index.ts"]

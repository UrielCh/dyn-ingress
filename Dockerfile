FROM --platform=$BUILDPLATFORM oven/bun:1-alpine AS build

WORKDIR /usr/src/app
COPY package.json bun.lock tsconfig.json ./
RUN bun install --frozen-lockfile
COPY src/ ./src/
RUN bun run build

FROM oven/bun:1-alpine AS production
ARG NODE_ENV=production
ENV NODE_ENV=${NODE_ENV}
WORKDIR /usr/src/app
COPY --from=build /usr/src/app/dist/index.js /usr/src/app/index.js
USER bun
CMD ["bun", "run", "/usr/src/app/index.js"]

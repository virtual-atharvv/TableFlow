FROM node:22-alpine AS builder
RUN corepack enable && corepack prepare pnpm@9.15.4 --activate
WORKDIR /app

COPY pnpm-lock.yaml pnpm-workspace.yaml package.json turbo.json ./
COPY packages/config/package.json packages/config/
COPY packages/shared/package.json packages/shared/
COPY packages/ui/package.json packages/ui/
COPY apps/guest/package.json apps/guest/

RUN pnpm install --frozen-lockfile

COPY . .
RUN pnpm --filter @tableflow/guest... build
RUN chown -R node:node /app

USER node
EXPOSE 3000
CMD ["sh", "-c", "./apps/guest/node_modules/.bin/next start -H 0.0.0.0 -p ${PORT:-3000}"]

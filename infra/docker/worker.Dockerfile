FROM node:22-alpine AS base
RUN corepack enable && corepack prepare pnpm@9.15.4 --activate
WORKDIR /app

COPY pnpm-lock.yaml pnpm-workspace.yaml package.json turbo.json ./
COPY packages/config/package.json packages/config/
COPY packages/shared/package.json packages/shared/
COPY packages/db/package.json packages/db/
COPY packages/email/package.json packages/email/
COPY packages/payments/package.json packages/payments/
COPY apps/worker/package.json apps/worker/

RUN pnpm install --frozen-lockfile

COPY . .
RUN pnpm --filter @tableflow/db db:generate
RUN pnpm --filter @tableflow/worker... build
RUN chown -R node:node /app

USER node
CMD ["node", "apps/worker/dist/index.js"]

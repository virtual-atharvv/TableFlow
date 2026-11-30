FROM node:22-alpine AS base
RUN corepack enable && corepack prepare pnpm@9.15.4 --activate
WORKDIR /app

COPY pnpm-lock.yaml pnpm-workspace.yaml package.json turbo.json ./
COPY packages/config/package.json packages/config/
COPY packages/shared/package.json packages/shared/
COPY packages/db/package.json packages/db/
COPY packages/games/package.json packages/games/
COPY packages/payments/package.json packages/payments/
COPY packages/email/package.json packages/email/
COPY apps/api/package.json apps/api/

RUN pnpm install --frozen-lockfile

COPY . .
RUN pnpm --filter @tableflow/db db:generate
RUN pnpm --filter @tableflow/api... build
RUN chown -R node:node /app

USER node
EXPOSE 4000
CMD ["node", "apps/api/dist/server.js"]

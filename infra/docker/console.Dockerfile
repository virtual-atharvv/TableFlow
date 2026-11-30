FROM node:22-alpine AS builder
RUN corepack enable && corepack prepare pnpm@9.15.4 --activate
WORKDIR /app

COPY pnpm-lock.yaml pnpm-workspace.yaml package.json turbo.json ./
COPY packages/config/package.json packages/config/
COPY packages/shared/package.json packages/shared/
COPY packages/ui/package.json packages/ui/
COPY apps/console/package.json apps/console/

RUN pnpm install --frozen-lockfile

COPY . .
RUN pnpm --filter @tableflow/console... build

FROM nginxinc/nginx-unprivileged:1.27-alpine
COPY infra/docker/console.nginx.conf /etc/nginx/conf.d/default.conf
COPY --from=builder /app/apps/console/dist /usr/share/nginx/html
USER 101
EXPOSE 8080
CMD ["nginx", "-g", "daemon off;"]

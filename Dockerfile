FROM node:24-bookworm-slim@sha256:f3690d9da7fcdea20facb2f14f08cbd0f6e442164d8b4bae44f11e850597b48f AS base
RUN apt-get update && apt-get install -y --no-install-recommends openssl ca-certificates && rm -rf /var/lib/apt/lists/*
WORKDIR /app

FROM base AS build
RUN corepack enable && corepack prepare pnpm@11.25.0 --activate
COPY package.json pnpm-lock.yaml pnpm-workspace.yaml ./
COPY apps/api/package.json apps/api/package.json
COPY apps/web/package.json apps/web/package.json
COPY patches ./patches
RUN pnpm install --frozen-lockfile
COPY . .
ARG NEXT_PUBLIC_API_URL=/api
ENV NEXT_PUBLIC_API_URL=$NEXT_PUBLIC_API_URL
RUN DATABASE_URL=postgresql://build:build@localhost:5432/build pnpm db:generate && pnpm --filter @taskflow/api build && pnpm --filter @taskflow/web build
RUN mkdir -p apps/web/public && pnpm --filter @taskflow/api deploy --prod --legacy /runtime/api
RUN pnpm --filter @taskflow/api deploy --legacy /runtime/migrate
RUN node -e "const fs=require('node:fs');const path=require('node:path');const createRequire=require('node:module').createRequire;const source=createRequire(require.resolve('@prisma/client/package.json',{paths:['/app/apps/api']}));const runtime=createRequire(require.resolve('@prisma/client/package.json',{paths:['/runtime/api']}));fs.cpSync(path.dirname(source.resolve('.prisma/client/default')),path.dirname(runtime.resolve('.prisma/client/default')),{recursive:true});require('node:assert/strict').ok(runtime('@prisma/client').TaskStatus.TODO);"

FROM base AS migrate
ENV NODE_ENV=production
COPY --from=build --chown=node:node /runtime/migrate/node_modules ./node_modules
COPY --from=build --chown=node:node /app/apps/api/prisma ./prisma
USER node
CMD ["node", "node_modules/prisma/build/index.js", "migrate", "deploy"]

FROM base AS api
ENV NODE_ENV=production PORT=4000 STORAGE_DIR=/data/uploads
COPY --from=build --chown=node:node /runtime/api/package.json ./package.json
COPY --from=build --chown=node:node /runtime/api/node_modules ./node_modules
COPY --from=build --chown=node:node /runtime/api/dist ./dist
RUN mkdir -p /data/uploads && chown -R node:node /data
USER node
EXPOSE 4000
HEALTHCHECK --interval=15s --timeout=5s --start-period=30s CMD node -e "fetch('http://127.0.0.1:4000/api/health/ready').then(r=>process.exit(r.ok?0:1)).catch(()=>process.exit(1))"
CMD ["node", "dist/main.js"]

FROM base AS web
ENV NODE_ENV=production PORT=3000 HOSTNAME=0.0.0.0
COPY --from=build --chown=node:node /app/apps/web/.next/standalone ./
COPY --from=build --chown=node:node /app/apps/web/.next/static ./apps/web/.next/static
COPY --from=build --chown=node:node /app/apps/web/public ./apps/web/public
USER node
EXPOSE 3000
HEALTHCHECK --interval=15s --timeout=5s --start-period=20s CMD node -e "fetch('http://127.0.0.1:3000/login').then(r=>process.exit(r.ok?0:1)).catch(()=>process.exit(1))"
CMD ["node", "apps/web/server.js"]

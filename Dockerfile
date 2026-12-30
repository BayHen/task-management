FROM node:24-bookworm-slim@sha256:f3690d9da7fcdea20facb2f14f08cbd0f6e442164d8b4bae44f11e850597b48f AS base
RUN apt-get update && apt-get install -y --no-install-recommends openssl ca-certificates && rm -rf /var/lib/apt/lists/*
WORKDIR /app

FROM base AS vips-build
RUN apt-get update && apt-get install -y --no-install-recommends build-essential curl meson ninja-build pkg-config python3 libglib2.0-dev libexpat1-dev libjpeg62-turbo-dev libpng-dev libwebp-dev libtiff-dev libexif-dev liblcms2-dev && rm -rf /var/lib/apt/lists/*
RUN curl -fsSL https://github.com/libvips/libvips/releases/download/v8.18.8/vips-8.18.8.tar.xz -o /tmp/vips.tar.xz && echo '7871fc98498d90879d866b7de46cb52209dc859de7662dd6f596e7b0ff95014b  /tmp/vips.tar.xz' | sha256sum -c - && tar -xJf /tmp/vips.tar.xz -C /tmp
RUN meson setup /tmp/vips-build /tmp/vips-8.18.8 --prefix=/opt/vips --libdir=lib --buildtype=release --wrap-mode=nofallback -Dc_args='-march=x86-64 -mtune=generic' -Dcpp_args='-march=x86-64 -mtune=generic' -Dauto_features=disabled -Djpeg=enabled -Dpng=enabled -Dwebp=enabled -Dtiff=enabled -Dexif=enabled -Dlcms=enabled -Dzlib=enabled -Dmodules=disabled -Dintrospection=disabled -Dexamples=false && meson compile -C /tmp/vips-build && meson install -C /tmp/vips-build

FROM base AS runtime
RUN apt-get update && apt-get install -y --no-install-recommends libglib2.0-0 libexpat1 libjpeg62-turbo libpng16-16 libwebp7 libwebpdemux2 libwebpmux3 libtiff6 libexif12 liblcms2-2 && rm -rf /var/lib/apt/lists/*
COPY --from=vips-build /opt/vips/lib/libvips*.so* /usr/local/lib/
COPY --from=vips-build /tmp/vips-8.18.8/LICENSE /usr/share/licenses/libvips/LICENSE
RUN ldconfig

FROM debian:trixie-slim@sha256:8aa5a7bf5a1955bddbe7d74fcdd0b91ab30e74362a8b73af672b0481b35b44a0 AS cpu-test-tools
RUN apt-get update && apt-get install -y --no-install-recommends qemu-user gcc libc6-dev && rm -rf /var/lib/apt/lists/* && ln -s qemu-x86_64 /usr/bin/qemu-x86_64-static
COPY infrastructure/scripts/cpu-baseline.c /tmp/cpu-baseline.c
COPY infrastructure/scripts/cpu-schema-engine.sh /usr/local/bin/cpu-schema-engine
RUN chmod 755 /usr/local/bin/cpu-schema-engine
RUN gcc -static -march=x86-64 -mtune=generic -o /usr/local/bin/cpu-baseline /tmp/cpu-baseline.c

FROM vips-build AS build
RUN corepack enable && corepack prepare pnpm@11.25.0 --activate
COPY package.json pnpm-lock.yaml pnpm-workspace.yaml ./
COPY apps/api/package.json apps/api/package.json
COPY apps/web/package.json apps/web/package.json
COPY patches ./patches
RUN pnpm install --frozen-lockfile
COPY . .
ENV PKG_CONFIG_PATH=/opt/vips/lib/pkgconfig LD_LIBRARY_PATH=/opt/vips/lib SHARP_FORCE_GLOBAL_LIBVIPS=1 CFLAGS="-march=x86-64 -mtune=generic" CXXFLAGS="-march=x86-64 -mtune=generic"
RUN PATH=/app/node_modules/.bin:$PATH NODE_PATH=/app/node_modules pnpm --filter @taskflow/api exec node -e "const path=require('node:path');const cp=require('node:child_process');const root=path.resolve(path.dirname(require.resolve('sharp')),'..');cp.execFileSync(process.execPath,[path.join(root,'install/build.js')],{cwd:root,stdio:'inherit'});"
ARG NEXT_PUBLIC_API_URL=/api
ENV NEXT_PUBLIC_API_URL=$NEXT_PUBLIC_API_URL
RUN DATABASE_URL=postgresql://build:build@localhost:5432/build pnpm db:generate && pnpm --filter @taskflow/api build && pnpm --filter @taskflow/web build
RUN mkdir -p apps/web/public && pnpm --filter @taskflow/api deploy --prod --legacy /runtime/api
RUN node infrastructure/scripts/copy-sharp.cjs && find /runtime/api/node_modules -name '*.map' -type f -delete
RUN node -e "const fs=require('node:fs');const path=require('node:path');const createRequire=require('node:module').createRequire;const source=createRequire(require.resolve('@prisma/client/package.json',{paths:['/app/apps/api']}));const runtime=createRequire(require.resolve('@prisma/client/package.json',{paths:['/runtime/api']}));fs.cpSync(path.dirname(source.resolve('.prisma/client/default')),path.dirname(runtime.resolve('.prisma/client/default')),{recursive:true});require('node:assert/strict').ok(runtime('@prisma/client').TaskStatus.TODO);"

FROM runtime AS api
ENV NODE_ENV=production PORT=4000 STORAGE_DIR=/data/uploads
COPY --from=build --chown=node:node /runtime/api/package.json ./package.json
COPY --from=build --chown=node:node /runtime/api/node_modules ./node_modules
COPY --from=build --chown=node:node /runtime/api/dist ./dist
RUN mkdir -p /data/uploads && chown -R node:node /data
USER node
EXPOSE 4000
HEALTHCHECK --interval=15s --timeout=5s --start-period=30s CMD node -e "fetch('http://127.0.0.1:4000/api/health/ready').then(r=>process.exit(r.ok?0:1)).catch(()=>process.exit(1))"
CMD ["node", "dist/main.js"]

# Reuses the API image, which already ships the Prisma CLI, so migrations add almost no disk on the VPS.
FROM api AS migrate
COPY --from=build --chown=node:node /app/apps/api/prisma ./prisma
RUN cd node_modules && ln -s .pnpm/prisma@*/node_modules/prisma prisma && test -f prisma/build/index.js
HEALTHCHECK NONE
CMD ["node", "node_modules/prisma/build/index.js", "migrate", "deploy"]

FROM runtime AS web
ENV NODE_ENV=production PORT=3000 HOSTNAME=0.0.0.0
COPY --from=build --chown=node:node /app/apps/web/.next/standalone ./
COPY --from=build --chown=node:node /app/apps/web/.next/static ./apps/web/.next/static
COPY --from=build --chown=node:node /app/apps/web/public ./apps/web/public
USER node
EXPOSE 3000
HEALTHCHECK --interval=15s --timeout=5s --start-period=20s CMD node -e "fetch('http://127.0.0.1:3000/login').then(r=>process.exit(r.ok?0:1)).catch(()=>process.exit(1))"
CMD ["node", "apps/web/server.js"]

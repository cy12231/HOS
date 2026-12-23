FROM node:22.20.0-bookworm-slim AS base
WORKDIR /hos
ENV NEXT_TELEMETRY_DISABLED=1 CHECKPOINT_DISABLE=1
RUN apt-get update && apt-get install -y --no-install-recommends openssl ca-certificates && rm -rf /var/lib/apt/lists/*

FROM base AS dependencies
COPY package*.json ./
COPY apps/api/package.json apps/api/
COPY apps/web/package.json apps/web/
COPY packages/contracts/package.json packages/contracts/
COPY packages/database/package.json packages/database/
RUN npm ci --no-audit --no-fund
COPY packages/database/prisma packages/database/prisma
RUN node node_modules/prisma/build/index.js generate --schema packages/database/prisma/schema.prisma

FROM dependencies AS sources
COPY packages/contracts packages/contracts
COPY tsconfig.base.json ./

FROM sources AS api-build
COPY apps/api apps/api
RUN npm run build --workspace @hos/api

FROM sources AS web-build
COPY apps/web apps/web
RUN HOS_GATEWAY_ONLY=1 HOS_STANDALONE=1 npm run build --workspace @hos/web

# 复用 npm 下载缓存，最终镜像只复制对应工作区的依赖和运行文件。
FROM dependencies AS migrate-deps
RUN npm ci --workspace=@hos/database --ignore-scripts --prefer-offline --no-audit --no-fund

FROM base AS migrate
COPY --from=migrate-deps /hos/node_modules ./node_modules
COPY --from=dependencies /hos/node_modules/@prisma/engines ./node_modules/@prisma/engines
COPY packages/database/prisma packages/database/prisma
USER node
ENTRYPOINT ["node","node_modules/prisma/build/index.js","migrate","deploy","--schema","packages/database/prisma/schema.prisma"]

FROM dependencies AS api-deps
RUN npm ci --workspace=@hos/api --omit=dev --ignore-scripts --prefer-offline --no-audit --no-fund

FROM base AS api
ENV NODE_ENV=production
COPY --from=api-deps /hos/node_modules ./node_modules
COPY --from=dependencies /hos/node_modules/.prisma ./node_modules/.prisma
COPY packages/contracts ./packages/contracts
COPY --from=api-build /hos/apps/api/dist ./apps/api/dist
COPY packages/database/verify.mjs ./packages/database/
COPY infra/deploy/*.mjs ./infra/deploy/
USER node
CMD ["node","apps/api/dist/main.js"]

FROM base AS web
ENV NODE_ENV=production HOSTNAME=0.0.0.0 PORT=3000
COPY --from=web-build --chown=node:node /hos/apps/web/.next/standalone ./
COPY --from=web-build --chown=node:node /hos/apps/web/.next/static ./apps/web/.next/static
COPY apps/web/public ./apps/web/public
USER node
CMD ["node","apps/web/server.js"]

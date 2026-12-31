# syntax=docker/dockerfile:1.7
ARG NODE_VERSION=24

FROM node:${NODE_VERSION}-bookworm-slim AS base
ENV PNPM_HOME=/pnpm
ENV PATH=$PNPM_HOME:$PATH

RUN corepack enable && corepack prepare pnpm@12 --activate
WORKDIR /app


FROM base AS deps
COPY package.json pnpm-lock.yaml .npmrc* pnpm-workspace.yaml* ./
RUN --mount=type=cache,id=pnpm-store,target=/pnpm/store pnpm install --frozen-lockfile


FROM deps AS build
COPY tsconfig*.json prisma.config.ts ./
COPY prisma ./prisma
COPY src ./src
# prisma generate needs a URL to exist, not a database
ENV DATABASE_URL=postgresql://build:build@localhost:5432/build
RUN pnpm build
# tsc emits only .js: carry over any non-TypeScript files the generated client needs
RUN cd src/generated && find . -type f ! -name '*.ts' -exec cp --parents {} ../../dist/generated/ \;


# prod deps
FROM base AS prod-deps
COPY package.json pnpm-lock.yaml .npmrc* pnpm-workspace.yaml* ./
RUN --mount=type=cache,id=pnpm-store,target=/pnpm/store pnpm install --frozen-lockfile --prod


FROM build AS migrate
USER node
CMD [ "pnpm","db:deploy" ]


FROM node:${NODE_VERSION}-bookworm-slim AS runtime
ENV NODE_ENV=production
WORKDIR /app
RUN rm -rf /usr/local/lib/node_modules/npm /usr/local/lib/node_modules/corepack \
    && rm -f /usr/local/bin/npm /usr/local/bin/npx /usr/local/bin/corepack
COPY --from=prod-deps /app/node_modules ./node_modules
COPY --from=build /app/dist ./dist
COPY package.json ./
USER node
EXPOSE 3000
CMD [ "node","dist/server.js" ]
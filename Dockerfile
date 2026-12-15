FROM node:22-bookworm-slim

WORKDIR /app
COPY package.json package-lock.json ./
COPY server/package.json server/package.json
COPY web/package.json web/package.json
RUN npm ci

COPY . .
RUN npm run build -w @markstack/web

ENV NODE_ENV=production
ENV PORT=8787
ENV DATA_DIR=/data
ARG MARKSTACK_REVISION=dev
ARG MARKSTACK_VERSION=dev
ENV MARKSTACK_REVISION=${MARKSTACK_REVISION}
ENV MARKSTACK_VERSION=${MARKSTACK_VERSION}
EXPOSE 8787

CMD ["node", "--disable-warning=ExperimentalWarning", "server/src/index.ts"]

FROM node:22-bookworm-slim

# python3 和 docker 客户端只给旁边的升级助手容器使用。应用容器不挂载 Docker 套接字。
RUN apt-get update \
 && apt-get install -y --no-install-recommends python3 ca-certificates curl \
 && rm -rf /var/lib/apt/lists/*

ARG TARGETARCH
ARG DOCKER_CLI_VERSION=27.5.1
RUN arch="${TARGETARCH:-amd64}" \
 && case "${arch}" in \
      amd64) docker_arch=x86_64 ;; \
      arm64) docker_arch=aarch64 ;; \
      *) echo "unsupported architecture ${arch}" >&2; exit 1 ;; \
    esac \
 && curl -fsSL "https://download.docker.com/linux/static/stable/${docker_arch}/docker-${DOCKER_CLI_VERSION}.tgz" -o /tmp/docker.tgz \
 && tar -xzf /tmp/docker.tgz -C /tmp \
 && mv /tmp/docker/docker /usr/local/bin/docker \
 && chmod 755 /usr/local/bin/docker \
 && rm -rf /tmp/docker /tmp/docker.tgz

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

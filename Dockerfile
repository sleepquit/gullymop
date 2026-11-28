# gullymop: build the client and the bundled server, then run on plain Node.
FROM node:22-slim AS build
WORKDIR /src
RUN corepack enable
COPY . .
RUN pnpm install --frozen-lockfile && pnpm build

FROM node:22-slim
WORKDIR /app
# Only the built files: the server bundle needs no node_modules.
COPY --from=build /src/apps/server/dist ./server
COPY --from=build /src/apps/client/dist ./client
ENV NODE_ENV=production \
    PORT=8787 \
    GULLYMOP_DATA_DIR=/data \
    GULLYMOP_CLIENT_DIST=/app/client
RUN mkdir -p /data && chown node:node /data
USER node
VOLUME ["/data"]
EXPOSE 8787
HEALTHCHECK --interval=30s --timeout=5s --start-period=10s \
  CMD node -e "fetch('http://127.0.0.1:'+(process.env.PORT||8787)+'/api/health').then(r=>process.exit(r.ok?0:1),()=>process.exit(1))"
CMD ["node", "--enable-source-maps", "server/main.js"]

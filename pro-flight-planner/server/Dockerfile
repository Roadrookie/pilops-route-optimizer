# Build from the beta root:  docker build -f server/Dockerfile -t profp-server .
FROM node:22-alpine
WORKDIR /app
COPY server/server.js ./server.js
COPY src/rules.js ./rules.js
ENV DATA_DIR=/data PORT=8080
RUN mkdir -p /data && chown node:node /data
VOLUME /data
EXPOSE 8080
USER node
CMD ["node","server.js"]

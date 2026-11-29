FROM node:22-bookworm-slim AS build
WORKDIR /app
COPY package.json package-lock.json ./
COPY server/package.json server/package.json
COPY web/package.json web/package.json
RUN npm ci
COPY server/ server/
COPY web/ web/
RUN npm run build && npm prune --omit=dev

FROM node:22-bookworm-slim
WORKDIR /app
ENV NODE_ENV=production
ENV POSTCODE_SESSION_FILE=/tmp/postcode/session-state.json
COPY --from=build /app/node_modules/ ./node_modules/
COPY --from=build /app/server/package.json ./server/package.json
COPY --from=build /app/server/dist/ ./server/dist/
COPY --from=build /app/web/dist/ ./web/dist/
COPY data/shipments_demo.json data/routing-plan-114000.json ./data/
USER node
CMD ["node", "server/dist/index.js"]

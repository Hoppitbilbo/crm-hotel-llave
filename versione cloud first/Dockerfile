FROM node:22-bookworm-slim AS build
WORKDIR /app
COPY package.json package-lock.json ./
RUN npm ci --no-audit --no-fund
COPY tsconfig.json ./
COPY src/ src/
COPY tests/*.test.ts tests/
RUN npm run check && npm test && npm run build

FROM node:22-bookworm-slim
WORKDIR /app
RUN mkdir /data && chown node:node /data
COPY --from=build /app/dist/ dist/
COPY public/ public/
COPY docker-demo.mjs ./
ENV LLAVE_DATA_DIR=/data
USER node
EXPOSE 3000
CMD ["node", "--disable-warning=ExperimentalWarning", "dist/server.mjs"]

FROM node:24-slim AS deps
WORKDIR /app
COPY package.json package-lock.json ./
RUN npm ci
COPY . .

FROM deps AS build
RUN npm run build

FROM build AS run
ENV NODE_ENV=production HF_HOME=/app/.cache
RUN mkdir -p /app/.cache && chown -R node:node /app/.cache /app/.next
USER node
EXPOSE 3000
CMD ["npm", "run", "start"]

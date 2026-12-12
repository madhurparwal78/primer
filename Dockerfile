FROM node:24-slim AS deps
WORKDIR /app
COPY package.json package-lock.json ./
RUN npm ci
COPY . .

FROM deps AS build
RUN npm run build

FROM build AS run
# Headless Chromium: reads profile links that only render in a browser (src/lib/profile-link.ts).
RUN apt-get update && apt-get install -y --no-install-recommends chromium && rm -rf /var/lib/apt/lists/*
ENV NODE_ENV=production HF_HOME=/app/.cache CHROME_PATH=/usr/bin/chromium
RUN mkdir -p /app/.cache && chown -R node:node /app/.cache /app/.next
USER node
EXPOSE 3000
CMD ["npm", "run", "start"]

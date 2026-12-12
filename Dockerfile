# GUNSLINGER ERP — Single PaaS Image (supports both HTTP API server.ts and standalone Worker worker.ts)
FROM node:22-alpine AS base
WORKDIR /app

COPY package.json ./
RUN npm install

COPY . .
RUN npm run build

ENV NODE_ENV=production
ENV PORT=3000
EXPOSE 3000

# Default entrypoint: HTTP API + built Frontend static files.
# For the standalone Worker PaaS service, override start command with: npm run worker
CMD ["npm", "run", "start"]

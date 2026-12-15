# syntax=docker/dockerfile:1
# DentClinic — single self-contained image: the backend (Express + node:sqlite)
# serves the API, uploads, AND the built React frontend from one process.

# ---- stage 1: build the frontend ----
FROM node:24-slim AS frontend
WORKDIR /app/frontend
COPY frontend/package*.json ./
RUN npm ci
COPY frontend/ ./
RUN npm run build

# ---- stage 2: runtime (backend + built frontend) ----
FROM node:24-slim AS runtime
ENV NODE_ENV=production
ENV PORT=4000
# Seeding fake patients is OPT-IN. On a real clinic's server it must never happen
# by accident, so docker-compose.demo.yml turns it on explicitly instead.
ENV SEED_SAMPLE=0
WORKDIR /app/backend

COPY backend/package*.json ./
RUN npm ci --omit=dev

# backend source only — NO real patient data (backend/data is .dockerignored)
COPY backend/ ./
# built frontend, served by the backend at the same origin (see app.js)
COPY --from=frontend /app/frontend/dist /app/frontend/dist

# data/ holds the SQLite DB, the uploaded patient files and the generated JWT
# secret. Created here (owned by the unprivileged `node` user) so that a fresh
# named volume mounted over it inherits that ownership and stays writable.
# ---> ALWAYS mount a volume here: without one, every patient record, X-ray and
#      payment is destroyed the moment the container is replaced. <---
RUN mkdir -p data/uploads/avatars data/uploads/patient-files \
    && chown -R node:node /app/backend /app/frontend

# Drop root — nothing in this image needs it.
USER node

EXPOSE 4000

# Node 24 ships fetch, so this needs no extra package in the slim image.
HEALTHCHECK --interval=30s --timeout=5s --start-period=15s --retries=3 \
  CMD ["node", "-e", "fetch('http://127.0.0.1:' + (process.env.PORT || 4000) + '/api/health').then(r => process.exit(r.ok ? 0 : 1)).catch(() => process.exit(1))"]

# On boot: apply migrations + create the default admin, optionally seed SAMPLE
# (fake) data, then hand PID 1 to the server so it receives SIGTERM directly and
# SQLite always closes cleanly.
CMD ["sh", "-c", "node src/db/seed.js; if [ \"$SEED_SAMPLE\" = \"1\" ]; then node src/db/sampleData.js; fi; exec node src/server.js"]

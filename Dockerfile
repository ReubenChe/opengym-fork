# Single-container Cloud Run image for openGym (Frontend + Exercise Media + Node API + Firestore Sync)
# Designed for Google Cloud Run / Antigravity Remote Starter Tier (scale-to-zero, single instance).

FROM node:22-alpine AS frontend-build
WORKDIR /app/frontend
COPY frontend/package.json frontend/package-lock.json* ./
RUN npm ci --ignore-scripts
# frontend/src imports ../../../api/coach/core/* — preserve relative layout
COPY api/coach/core/ /app/api/coach/core/
COPY frontend/ ./
ARG APP_BUILD="cloudrun"
RUN APP_BUILD="$APP_BUILD" npm run build

FROM node:22-alpine AS runtime
WORKDIR /app

# Create unprivileged 'coach' user expected by api/coach privilege checks
RUN adduser -D -H -s /sbin/nologin coach

# Install API production dependencies (without optional AI SDK runtimes)
COPY api/package.json api/package-lock.json* ./api/
RUN cd /app/api && npm ci --omit=dev --omit=optional && npm cache clean --force

# Install Cloud Run Firestore bridge dependencies
COPY cloudrun/package.json cloudrun/package-lock.json* ./cloudrun/
RUN cd /app/cloudrun && npm install --omit=dev && npm cache clean --force

# Copy API source and Cloud Run entrypoint
COPY api/ ./api/
COPY cloudrun/ ./cloudrun/

# Copy built React SPA and bundled exercise stills/animations (~80 MB)
COPY --from=frontend-build /app/frontend/dist ./public
COPY catalogue/media/ ./public/exercise-media/

ENV NODE_ENV=production
ENV PORT=8080
ENV DATA_DIR=/tmp/opengym-data
ENV TRUST_PROXY=1
ENV FIRST_USER_ADMIN=1
ENV PASSWORD_LOGIN=1
ENV DEFAULT_LANG=zh-CN

EXPOSE 8080
CMD ["node", "cloudrun/server.mjs"]

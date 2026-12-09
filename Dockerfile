FROM node:22-bookworm AS upstream

# Official master snapshot from 2026-12-07.
ARG ASTERICS_RELEASE_COMMIT=f4da8626a790e099442f04c7896627b3a2655032
ADD https://codeload.github.com/asterics/Asterics-AAC/tar.gz/${ASTERICS_RELEASE_COMMIT} /tmp/asterics-aac.tar.gz
WORKDIR /app
RUN tar -xzf /tmp/asterics-aac.tar.gz --strip-components=1 \
    && rm /tmp/asterics-aac.tar.gz \
    && HUSKY=0 yarn install --frozen-lockfile --non-interactive

FROM upstream AS frontend
COPY upstream.patch /tmp/upstream.patch
RUN git apply /tmp/upstream.patch \
    && version="selfhosted-$(printf '%s\n' "$ASTERICS_RELEASE_COMMIT" "$(sha256sum /tmp/upstream.patch)" | sha256sum | cut -c1-16)" \
    && printf '%s\n' "$version" > /app/.release \
    && sed -i "s/#ASTERICS_GRID_VERSION#/$version/g" \
        src/js/util/constants.js src/vue-components/views/aboutView.vue serviceWorker.js \
    && sed -i 's/#ASTERICS_GRID_ENV#/PROD/g' src/js/util/constants.js \
    && rm -rf app/build \
    && yarn webpack --config webpack.config.js --env production \
    && node scripts/getServiceWorkerCachePaths.js

FROM node:22-bookworm-slim AS auth
ENV NODE_ENV=production
WORKDIR /app
COPY --from=upstream /app/node_modules ./node_modules
COPY auth.cjs ./auth.cjs
USER node
CMD ["node", "auth.cjs"]

FROM couchdb:3.5 AS database
COPY --chown=couchdb:couchdb --chmod=0644 couchdb.ini /opt/couchdb/etc/local.d/10-asterics.ini

FROM caddy:2-alpine AS web
COPY Caddyfile /etc/caddy/Caddyfile
COPY --from=frontend /app/.release /usr/share/asterics-release
COPY --from=frontend /app/app /srv/app
COPY --from=frontend /app/index.html /app/unsupported.html /app/serviceWorker.js /app/serviceWorkerCachePaths.js /app/LICENSE /srv/

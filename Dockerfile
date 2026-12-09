FROM node:22-bookworm AS build
WORKDIR /workspace

COPY package.json yarn.lock ./
RUN HUSKY=0 yarn install --frozen-lockfile --non-interactive

COPY babel.config.cjs webpack.config.js index.html unsupported.html serviceWorker.js ./
COPY app/ app/
COPY scripts/getServiceWorkerCachePaths.js scripts/
COPY src/ src/

RUN set -eu; \
    revision="$({ find app src scripts -type f -print0 | sort -z | xargs -0 sha256sum; \
      sha256sum index.html unsupported.html serviceWorker.js package.json yarn.lock babel.config.cjs webpack.config.js; \
      } | sha256sum | cut -c1-12)"; \
    sed -i "s/#ASTERICS_GRID_ENV#/PROD/g; s/#ASTERICS_GRID_VERSION#/docker-${revision}/g" src/js/util/constants.js; \
    sed -i "s|Asterics-AAC/releases/tag/#ASTERICS_GRID_VERSION#|Asterics-AAC/releases|g; s/#ASTERICS_GRID_VERSION#/docker-${revision}/g" src/vue-components/views/aboutView.vue serviceWorker.js; \
    sed -i "s|'https://github.com/asterics/Asterics-AAC/releases/tag/' + constants.CURRENT_VERSION|'https://github.com/asterics/Asterics-AAC/releases'|" src/js/mainScript.js; \
    npm run build

FROM nginx:stable-alpine
COPY --from=build /workspace/app/ /usr/share/nginx/html/app/
COPY --from=build /workspace/index.html /workspace/unsupported.html /workspace/serviceWorker.js /workspace/serviceWorkerCachePaths.js /usr/share/nginx/html/

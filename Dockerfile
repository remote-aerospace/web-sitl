# SPDX-License-Identifier: MIT
# Copyright (c) 2026 Remote Aero AB
#
# Builds the whole app from source (ArduPlane to WebAssembly, then the Vite
# bundle) and serves the static files with nginx on port 80.
#
#   docker build --build-arg VITE_CESIUM_ION_TOKEN=... -t web-sitl .
#   docker run -p 8080:80 web-sitl
#
# The map keys are baked into the JavaScript bundle (they're browser keys),
# so pass them as build args, see the README's "3D tiles".

# --- ArduPlane SITL -> WebAssembly (public/ardupilot/) ---
FROM python:3.12-bookworm AS ardupilot
RUN apt-get update \
    && apt-get install -y --no-install-recommends git xz-utils bzip2 build-essential \
    && rm -rf /var/lib/apt/lists/*
WORKDIR /src
COPY scripts/ scripts/
COPY ardupilot/ ardupilot/
# gen_mavlink.py writes src/mavlink/ (the copy in the repo is the same).
RUN mkdir -p src/mavlink
ENV WEB_SITL_CACHE=/cache
RUN --mount=type=cache,target=/cache scripts/build-ardupilot.sh

# --- Vite bundle (dist/) ---
FROM node:22-bookworm-slim AS web
WORKDIR /src
COPY package.json package-lock.json ./
RUN npm ci
COPY . .
COPY --from=ardupilot /src/public/ardupilot/ public/ardupilot/
ARG VITE_GOOGLE_MAPS_API_KEY=
ARG VITE_CESIUM_ION_TOKEN=
RUN npm run build

# --- Static server ---
FROM nginx:1.27-alpine
COPY docker/nginx.conf /etc/nginx/conf.d/default.conf
COPY --from=web /src/dist/ /usr/share/nginx/html/
EXPOSE 80

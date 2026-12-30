# syntax=docker/dockerfile:1.7
# Multi-stage reproducible Emscripten build container for TeXam (TeX Live 2026).

ARG EMSDK_VERSION=7.0.5

FROM emscripten/emsdk:${EMSDK_VERSION} AS base

ENV PATH="/emsdk/upstream/bin:${PATH}"

RUN apt-get update && apt-get install -y --no-install-recommends \
      autoconf \
      automake \
      bison \
      brotli \
      build-essential \
      ca-certificates \
      cmake \
      curl \
      flex \
      gperf \
      libtool \
      ninja-build \
      patch \
      perl \
      pkg-config \
      python3 \
      python3-pip \
      xz-utils \
    && pip3 install --no-cache-dir --break-system-packages 'meson>=1.11.0' \
    && rm -rf /var/lib/apt/lists/*

WORKDIR /workspace
COPY versions.env ./
COPY config/ ./config/
COPY runtime/ ./runtime/
COPY patches/ ./patches/
COPY scripts/ ./scripts/

FROM base AS source
ARG CLEAN_INTERMEDIATES=0
ARG SKIP_XETEX_DEPS=0
ENV CLEAN_INTERMEDIATES=${CLEAN_INTERMEDIATES}
ENV SKIP_XETEX_DEPS=${SKIP_XETEX_DEPS}
RUN ./scripts/00-fetch-source.sh

FROM source AS native-tools
ARG SKIP_NATIVE_ICU=0
ENV SKIP_NATIVE_ICU=${SKIP_NATIVE_ICU}
RUN ./scripts/01-build-native-tools.sh

FROM source AS core-libs
ARG CLEAN_INTERMEDIATES=0
ENV CLEAN_INTERMEDIATES=${CLEAN_INTERMEDIATES}
RUN ./scripts/02-build-core-libs.sh

FROM core-libs AS bibtex8
ARG CLEAN_INTERMEDIATES=0
ENV CLEAN_INTERMEDIATES=${CLEAN_INTERMEDIATES}
RUN ./scripts/03-build-bibtex8.sh

FROM core-libs AS xdvipdfmx
ARG CLEAN_INTERMEDIATES=0
ENV CLEAN_INTERMEDIATES=${CLEAN_INTERMEDIATES}
RUN ./scripts/03-build-xdvipdfmx.sh

FROM core-libs AS pdftex
ARG CLEAN_INTERMEDIATES=0
ENV CLEAN_INTERMEDIATES=${CLEAN_INTERMEDIATES}
COPY --from=native-tools /workspace/build/native /workspace/build/native
RUN ./scripts/03-build-pdftex.sh

FROM core-libs AS xetex
ARG CLEAN_INTERMEDIATES=0
ENV CLEAN_INTERMEDIATES=${CLEAN_INTERMEDIATES}
COPY --from=native-tools /workspace/build/native /workspace/build/native
RUN ./scripts/03-build-xetex.sh

FROM scratch AS dist
COPY --from=bibtex8 /workspace/dist/bibtex8.wasm /workspace/dist/bibtex8.mjs /
COPY --from=xdvipdfmx /workspace/dist/xdvipdfmx.wasm /workspace/dist/xdvipdfmx.mjs /
COPY --from=pdftex /workspace/dist/pdftex.wasm /workspace/dist/pdftex.mjs /
COPY --from=xetex /workspace/dist/xetex.wasm /workspace/dist/xetex.mjs /

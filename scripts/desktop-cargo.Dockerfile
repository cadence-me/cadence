# The Linux build image for apps/desktop/src-tauri (Ticket 400), used by
# scripts/desktop-cargo.mjs when the host has no cargo with the Tauri libraries.
# It is the image the Ticket 390 dependency audit built: Rust 1.100.1, the toolchain
# .github/workflows/desktop-native.yml pins, plus the Tauri system libraries.
#
#   docker build -t cadence-native-dependency-audit:1.100.1 -f scripts/desktop-cargo.Dockerfile scripts
FROM rust:1.97.1-bookworm
RUN apt-get update \
  && apt-get install -y --no-install-recommends libwebkit2gtk-4.1-dev libayatana-appindicator3-dev librsvg2-dev libssl-dev libxdo-dev \
  && rm -rf /var/lib/apt/lists/*
RUN rustup toolchain install 1.100.1 --profile minimal --no-self-update && rustup default 1.100.1

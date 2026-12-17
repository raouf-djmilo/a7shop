# ==============================================================================
# Stage 1: Compile Rust Signing Engine (release, LTO, stripped)
# ==============================================================================
FROM rust:slim-bookworm AS rust-builder

WORKDIR /app
RUN apt-get update && apt-get install -y --no-install-recommends pkg-config ca-certificates \
    && rm -rf /var/lib/apt/lists/*

COPY Cargo.toml ./
RUN mkdir -p src && echo "fn main() {}" > src/main.rs \
    && cargo build --release \
    && rm -rf src

COPY src ./src
RUN touch src/main.rs && cargo build --release

# ==============================================================================
# Stage 2: Compile `zsign` C++ iOS code-signing binary
# ==============================================================================
FROM debian:bookworm-slim AS zsign-builder

RUN apt-get update && apt-get install -y --no-install-recommends \
      git build-essential pkg-config libssl-dev ca-certificates \
    && rm -rf /var/lib/apt/lists/*

WORKDIR /src
RUN git clone --depth 1 https://github.com/zhlynn/zsign.git . \
    && make -C build/linux -j"$(nproc)" \
    && cp /src/bin/zsign /usr/local/bin/zsign \
    && strip /usr/local/bin/zsign

# ==============================================================================
# Stage 3: Minimal Non-Root Production Runtime + Apple WWDR OCSP Bundle
# ==============================================================================
FROM debian:bookworm-slim AS runtime

RUN apt-get update && apt-get install -y --no-install-recommends \
      ca-certificates curl openssl libssl3 zlib1g binutils xz-utils zstd unzip zip \
    && mkdir -p /etc/a7shop/wwdr \
    && curl -fsSL https://www.apple.com/certificateauthority/AppleWWDRCAG3.cer -o /tmp/wwdr3.cer \
    && curl -fsSL https://www.apple.com/certificateauthority/AppleWWDRCAG4.cer -o /tmp/wwdr4.cer \
    && curl -fsSL https://www.apple.com/certificateauthority/AppleWWDRCAG6.cer -o /tmp/wwdr6.cer \
    && openssl x509 -inform DER -in /tmp/wwdr3.cer -out /etc/a7shop/wwdr/wwdr-g3.pem \
    && openssl x509 -inform DER -in /tmp/wwdr4.cer -out /etc/a7shop/wwdr/wwdr-g4.pem \
    && openssl x509 -inform DER -in /tmp/wwdr6.cer -out /etc/a7shop/wwdr/wwdr-g6.pem \
    && cat /etc/a7shop/wwdr/wwdr-g3.pem /etc/a7shop/wwdr/wwdr-g4.pem /etc/a7shop/wwdr/wwdr-g6.pem > /etc/a7shop/wwdr/wwdr-bundle.pem \
    && rm -f /tmp/wwdr*.cer \
    && apt-get purge -y --auto-remove curl \
    && rm -rf /var/lib/apt/lists/* \
    && useradd --system --uid 10001 --create-home a7signer

COPY --from=rust-builder /app/target/release/a7shop-signing-engine /usr/local/bin/a7shop-signing-engine
COPY --from=zsign-builder /usr/local/bin/zsign /usr/local/bin/zsign

USER a7signer
WORKDIR /home/a7signer

ENV ZSIGN_BIN=/usr/local/bin/zsign \
    WWDR_DIR=/etc/a7shop/wwdr \
    MAX_CONCURRENT_JOBS=4 \
    RUST_LOG=info

EXPOSE 8080

ENTRYPOINT ["/usr/local/bin/a7shop-signing-engine"]

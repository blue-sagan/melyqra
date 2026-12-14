# syntax=docker/dockerfile:1.7
FROM rust:1.85-bookworm AS builder
WORKDIR /workspace

COPY Cargo.toml ./
COPY crates ./crates

RUN cargo build --release --workspace

FROM debian:bookworm-slim AS runtime
ENV RUST_LOG=info
RUN apt-get update \
    && apt-get install -y --no-install-recommends ca-certificates tzdata \
    && rm -rf /var/lib/apt/lists/*
RUN useradd --system --uid 10001 --create-home smartpremises
USER smartpremises
WORKDIR /app

FROM runtime AS api
COPY --from=builder /workspace/target/release/rust-api /usr/local/bin/rust-api
EXPOSE 8080
ENTRYPOINT ["/usr/local/bin/rust-api"]

FROM runtime AS escalator
COPY --from=builder /workspace/target/release/rust-escalator /usr/local/bin/rust-escalator
ENTRYPOINT ["/usr/local/bin/rust-escalator"]

FROM debian:bookworm-slim AS edge
ENV RUST_LOG=info
RUN apt-get update \
    && apt-get install -y --no-install-recommends ca-certificates tzdata ffmpeg \
    && rm -rf /var/lib/apt/lists/* \
    && useradd --system --uid 10002 --create-home smartpremises
USER smartpremises
WORKDIR /app
COPY --from=builder /workspace/target/release/rust-vision-edge /usr/local/bin/rust-vision-edge
ENTRYPOINT ["/usr/local/bin/rust-vision-edge"]

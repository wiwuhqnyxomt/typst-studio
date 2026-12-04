# Multi-stage production Dockerfile for typst-backend-rs
FROM rust:1.85-bookworm AS builder
WORKDIR /app

COPY Cargo.toml Cargo.lock* ./
COPY migrations ./migrations
COPY src ./src

RUN cargo build --release

FROM gcr.io/distroless/cc-debian12:nonroot
WORKDIR /app

COPY --from=builder /app/target/release/typst-backend-rs /usr/local/bin/typst-backend-rs

ENV HOST=0.0.0.0
ENV PORT=8070
ENV NODE_ENV=production
ENV EDITOR_LAZY_PROJECTS=auto
ENV TYPST_DATA_DIR=/data

EXPOSE 8070
VOLUME ["/data"]

ENTRYPOINT ["/usr/local/bin/typst-backend-rs"]

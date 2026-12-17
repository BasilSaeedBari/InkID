# Multi-stage build for PaperSort (single static Go binary with embedded web assets)
FROM golang:1.22-alpine AS builder
WORKDIR /src
COPY go.mod ./
COPY cmd ./cmd
COPY internal ./internal
RUN CGO_ENABLED=0 GOOS=linux go build -trimpath -ldflags="-s -w" -o /out/papersort ./cmd/papersort

FROM alpine:3.20
RUN adduser -D -H -u 10001 papersort
WORKDIR /app
COPY --from=builder /out/papersort /usr/local/bin/papersort
USER papersort
EXPOSE 8080
ENTRYPOINT ["papersort"]
CMD ["-addr", ":8080"]

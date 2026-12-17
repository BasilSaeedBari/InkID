# Multi-stage build for InkID (single static Go binary with embedded web assets)
FROM golang:1.22-alpine AS builder
WORKDIR /src
COPY go.mod ./
COPY cmd ./cmd
COPY internal ./internal
RUN CGO_ENABLED=0 GOOS=linux go build -trimpath -ldflags="-s -w" -o /out/inkid ./cmd/inkid

FROM alpine:3.20
RUN adduser -D -H -u 10001 inkid
WORKDIR /app
COPY --from=builder /out/inkid /usr/local/bin/inkid
USER inkid
EXPOSE 8080
ENTRYPOINT ["inkid"]
CMD ["-addr", ":8080"]

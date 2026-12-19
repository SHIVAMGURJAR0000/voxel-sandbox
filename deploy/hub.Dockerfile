# The Go hub: accounts, lobby, rooms, join tickets. Static binary, tiny runtime image.
FROM golang:1.27-alpine AS build
WORKDIR /src
COPY server-go/go.mod server-go/go.sum ./
RUN go mod download
COPY server-go/ ./
RUN CGO_ENABLED=0 go build -trimpath -ldflags="-s -w" -o /out/hub ./cmd/hub

FROM alpine:3.20
# /data holds the token-signing key (hub.key). Owned by the unprivileged user so a
# fresh named volume mounted here is writable by it.
RUN apk add --no-cache ca-certificates tzdata \
 && adduser -D -u 10001 hub \
 && mkdir /data && chown hub:hub /data
COPY --from=build /out/hub /usr/local/bin/hub
USER hub
ENV HUB_ADDR=:8091 HUB_KEY_FILE=/data/hub.key
EXPOSE 8091
ENTRYPOINT ["hub"]

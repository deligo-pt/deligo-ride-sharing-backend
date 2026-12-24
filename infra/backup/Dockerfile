# The client version must not be older than the PostgreSQL server.
FROM postgres:16-alpine

RUN apk add --no-cache openssl

COPY --chmod=755 *.sh /usr/local/bin/

RUN mkdir /backups && chown postgres:postgres /backups

USER postgres
WORKDIR /backups

ENTRYPOINT []
CMD ["backup.sh"]

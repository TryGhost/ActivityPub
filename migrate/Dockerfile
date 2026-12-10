FROM docker.io/library/alpine:3.25@sha256:69447917796609cfd4bc55d0e4989e311549510ca3c5ee4eb768e25dce5f78bc

# Binary is copied from golang-migrate's published image rather than their
# release tarball so Renovate tracks the digest. Not used as a base: it sets
# ENTRYPOINT ["migrate"] and runs on a different version of Alpine.
COPY --from=docker.io/migrate/migrate:v4.20.1@sha256:76cc2074cb6642631f34a898ced71e6aeaa6b1a4d78c4daa743275a22e0c5be7 /usr/local/bin/migrate /usr/bin/migrate

COPY bin /usr/local/bin

# Loads VAR from VAR_FILE for known secrets, to support Docker secrets.
COPY entrypoint.sh /usr/local/bin/entrypoint.sh

# bin/up and bin/create use a relative `migrations` path, so cwd stays at /.
COPY ./migrations /migrations

ENV MYSQL_DB=""

ENTRYPOINT ["entrypoint.sh"]
CMD ["up"]

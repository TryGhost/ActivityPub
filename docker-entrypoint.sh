#!/bin/sh
set -e

# Supports Docker and Compose secrets: when VAR_FILE is set for one of the
# variables below, VAR is loaded from that file. Mirrors file_env in the
# official mysql and postgres images.
file_env() {
    var="$1"
    file_var="${var}_FILE"
    eval "value=\${$var:-}"
    eval "file=\${$file_var:-}"

    if [ -z "$file" ]; then
        return
    fi

    if [ -n "$value" ]; then
        echo "error: both $var and $file_var are set, set only one" >&2
        exit 1
    fi

    if [ ! -f "$file" ] || [ ! -r "$file" ]; then
        echo "error: $file_var is set to $file, which is not a readable file" >&2
        exit 1
    fi

    # Command substitution strips trailing newlines, which secret files often end with
    value="$(cat "$file")"
    export "$var=$value"
    unset "$file_var"
}

for var in MYSQL_USER MYSQL_PASSWORD SENTRY_DSN REDIS_TLS_CERT; do
    file_env "$var"
done

exec "$@"

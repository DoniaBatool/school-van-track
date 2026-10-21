#!/bin/bash
# Runs once, the first time the Postgres volume is created.
# Creates a separate "<db>_test" database so automated tests never touch dev data.
set -euo pipefail
psql -v ON_ERROR_STOP=1 --username "$POSTGRES_USER" --dbname "$POSTGRES_DB" \
  -c "CREATE DATABASE \"${POSTGRES_DB}_test\""

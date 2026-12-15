#!/bin/sh
set -eu
psql -v ON_ERROR_STOP=1 --username "$POSTGRES_USER" --dbname "$POSTGRES_DB" \
  --set=app_password="$HOS_DB_PASSWORD" <<'SQL'
CREATE ROLE hos_app LOGIN PASSWORD :'app_password';
GRANT CONNECT ON DATABASE hos TO hos_app;
GRANT USAGE ON SCHEMA public TO hos_app;
SQL

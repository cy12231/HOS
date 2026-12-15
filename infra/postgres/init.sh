#!/bin/sh
set -eu
psql -X -v ON_ERROR_STOP=1 --username "$POSTGRES_USER" --dbname "$POSTGRES_DB" <<'SQL'
SELECT NOT EXISTS (SELECT 1 FROM pg_roles WHERE rolname = 'hos_app') AS create_app \gset
\if :create_app
\getenv app_password HOS_DB_PASSWORD
CREATE ROLE hos_app LOGIN PASSWORD :'app_password';
\endif
GRANT CONNECT ON DATABASE hos TO hos_app;
GRANT USAGE ON SCHEMA public TO hos_app;
SQL

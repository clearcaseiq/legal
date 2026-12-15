#!/usr/bin/env bash
# Run ON the QA EC2 host (via SSM) to enable Legal Knowledge Engine ML.
# Assumes repo checkout + .env.qa already present (same layout as deploy.sh).
set -euo pipefail

APP_DIR="${APP_DIR:-$HOME/clearcaseiq/legal}"
cd "$APP_DIR"

ENV_FILE=".env.qa"
COMPOSE=(docker compose -f docker-compose.deploy.yml --env-file "$ENV_FILE")

if [[ ! -f "$ENV_FILE" ]]; then
  echo "missing $ENV_FILE in $APP_DIR" >&2
  exit 1
fi

# 1) Ensure ML_* flags in .env.qa
if grep -q '^ML_SERVICE_URL=' "$ENV_FILE"; then
  sed -i 's|^ML_SERVICE_URL=.*|ML_SERVICE_URL=http://ml:8000|' "$ENV_FILE"
else
  echo 'ML_SERVICE_URL=http://ml:8000' >> "$ENV_FILE"
fi
if grep -q '^ML_RETRIEVAL_ENABLED=' "$ENV_FILE"; then
  sed -i 's|^ML_RETRIEVAL_ENABLED=.*|ML_RETRIEVAL_ENABLED=true|' "$ENV_FILE"
else
  echo 'ML_RETRIEVAL_ENABLED=true' >> "$ENV_FILE"
fi

# shellcheck disable=SC1090
set -a
# shellcheck source=/dev/null
source <(grep -E '^(DATABASE_URL|DEPLOY_ENV)=' "$ENV_FILE" | sed 's/\r$//')
set +a
: "${DATABASE_URL:?DATABASE_URL missing in .env.qa}"
export DEPLOY_ENV="${DEPLOY_ENV:-qa}"

# 2) pgvector schema on QA RDS via the compose project network
# (repo-dir checkout often names it legal_clearcaseiq; older hosts used clearcaseiq_clearcaseiq).
echo "==> applying init_pgvector.sql"
COMPOSE_NET="$(docker network ls --format '{{.Name}}' | grep -E '_clearcaseiq$' | head -n1 || true)"
COMPOSE_NET="${COMPOSE_NET:-legal_clearcaseiq}"
docker run --rm --network "$COMPOSE_NET" \
  -v "$APP_DIR/apps/ml-service/sql/init_pgvector.sql:/sql/init.sql:ro" \
  -e DATABASE_URL \
  postgres:16-alpine \
  sh -c 'psql "$DATABASE_URL" -v ON_ERROR_STOP=1 -f /sql/init.sql'

# 3) Bring up ML profile (build if needed)
echo "==> compose up ml profile"
"${COMPOSE[@]}" --profile ml up -d --build ml
"${COMPOSE[@]}" --profile ml ps ml

# Recreate API so it picks up ML_SERVICE_URL / ML_RETRIEVAL_ENABLED
echo "==> recreate api with ML flags"
"${COMPOSE[@]}" up -d --force-recreate --no-deps api

echo "==> done. Next: warm embeddings against DATABASE_URL (from laptop via SSM tunnel or on-host)."

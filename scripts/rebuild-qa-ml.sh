#!/usr/bin/env bash
# On the QA host: pull pyarrow pin and rebuild the ML image.
set -euo pipefail
APP_DIR="${APP_DIR:-$HOME/clearcaseiq/legal}"
cd "$APP_DIR"
git fetch origin main && git checkout main && git pull --ff-only origin main
docker compose -f docker-compose.deploy.yml --env-file .env.qa --profile ml build --no-cache ml
docker compose -f docker-compose.deploy.yml --env-file .env.qa --profile ml up -d ml
docker compose -f docker-compose.deploy.yml --env-file .env.qa up -d --force-recreate --no-deps api
docker compose -f docker-compose.deploy.yml --env-file .env.qa --profile ml ps ml
echo "Rebuild done. Confirm apps/ml-service/requirements.txt has pyarrow==18.1.0"

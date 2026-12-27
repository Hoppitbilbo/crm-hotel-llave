#!/bin/bash
set -eu
cd "$(dirname "$0")"
docker compose up --build --wait
open "http://127.0.0.1:${LLAVE_DEMO_PORT:-3000}"

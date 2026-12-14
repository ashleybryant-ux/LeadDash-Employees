#!/usr/bin/env bash
# Deploys LeadDash Employees on the EC2 box:
#   cd /home/ssm-user/employees && ./deploy.sh
# Pulls, installs, runs the tests, builds, boot-checks the new build on a
# spare port against a copy of the database, then restarts PM2 and confirms
# the live port answers. Stops at the first failure and leaves the running
# app untouched.
set -euo pipefail
cd "$(dirname "$0")"

PORT_LIVE=$(grep -E '^PORT=' .env 2>/dev/null | cut -d= -f2 || true)
PORT_LIVE=${PORT_LIVE:-4100}
PORT_CHECK=$((PORT_LIVE + 50))

echo "== git pull"
git pull origin main

# ---------------------------------------------------------------------------
# FASTER DEPLOYS (2026-11-12)
#   ./deploy.sh          everything, with the slow steps done only when needed
#   ./deploy.sh --quick  the same without the tests, for a small change that
#                        was already tested before it was pushed. The build,
#                        the boot check and the health check still run.
# Not for a database change: use the full deploy for those.
# ---------------------------------------------------------------------------
QUICK=0
for arg in "$@"; do
  if [ "$arg" = "--quick" ]; then QUICK=1; fi
done

echo "== npm ci"
# Installing every package takes a minute or two and only matters when the
# package list changed. The list's fingerprint is kept beside the installed
# packages, and written only after an install finishes, so a half-finished
# install is always done again.
LOCK_NOW=$(sha256sum package-lock.json | cut -d' ' -f1)
LOCK_DONE=$(cat node_modules/.leaddash-lock 2>/dev/null || true)
PACKAGES_CHANGED=1
if [ -d node_modules ] && [ "$LOCK_NOW" = "$LOCK_DONE" ]; then
  PACKAGES_CHANGED=0
  echo "packages unchanged since the last install; skipped"
else
  npm ci --no-audit --no-fund
  echo "$LOCK_NOW" > node_modules/.leaddash-lock
fi

echo "== disk check"
# A full disk breaks every app on this box, including LeadDash EHR on port 4000.
FREE_MB=$(df -Pm / | awk 'NR==2 {print $4}')
echo "free disk space: ${FREE_MB} MB"
if [ "$FREE_MB" -lt 1000 ]; then
  echo "NOT ENOUGH DISK SPACE (need 1000 MB free). Nothing was changed. See what is using it with:"
  echo "sudo du -xh --max-depth=2 / 2>/dev/null | sort -h | tail -25"
  exit 1
fi

echo "== browser for BidPrime and agency portals"
# Only the headless browser (about 100 MB, kept in ~/.cache/ms-playwright).
# The full Chromium is not needed, so remove it if an earlier deploy downloaded it.
rm -rf "$HOME"/.cache/ms-playwright/chromium-[0-9]*
# The download check is skipped when the packages did not change and the
# browser is already there. The launch check below runs every time.
if [ "$PACKAGES_CHANGED" = "0" ] && ls -d "$HOME"/.cache/ms-playwright/chromium_headless_shell-* >/dev/null 2>&1; then
  echo "browser already installed; download check skipped"
else
  nice -n 19 npx playwright-core install --only-shell chromium || echo "Chromium download failed; BidPrime checks will say so in Morgan's chat."
fi
if node -e "require('playwright-core').chromium.launch({args:['--no-sandbox']}).then(b=>b.close()).then(()=>process.exit(0),()=>process.exit(1))"; then
  echo "browser ready"
else
  echo "BROWSER NOT READY. Install its system libraries with:"
  echo "sudo apt-get install -y --no-install-recommends libatk1.0-0t64 libatk-bridge2.0-0t64 libcups2t64 libatspi2.0-0t64 libxcomposite1 libxdamage1 libxfixes3 libxrandr2 libgbm1 libpango-1.0-0 libasound2t64 && sudo apt-get clean"
fi

echo "== tests"
if [ "$QUICK" = "1" ]; then
  echo "skipped (--quick). The build, the boot check and the health check still run."
else
  # The test that renders a real video is run by itself, after the others.
  # Run beside 111 other files at low priority it was starved of processor
  # time and took over ten minutes; alone it takes about one.
  nice -n 19 npx vitest run --silent --exclude server/edits.test.ts
  echo "== tests: the video render, by itself"
  nice -n 19 npx vitest run --silent server/edits.test.ts
fi

echo "== memory check"
# The build needs about 1.5 GB. On a small server, building without enough
# memory freezes the whole box, including LeadDash EHR on port 4000.
AVAIL_MB=$(awk '/MemAvailable/ {m=$2} /SwapFree/ {s=$2} END {print int((m+s)/1024)}' /proc/meminfo)
echo "available memory plus swap: ${AVAIL_MB} MB"
if [ "$AVAIL_MB" -lt 1500 ]; then
  echo "NOT ENOUGH MEMORY TO BUILD SAFELY (need 1500 MB). Nothing was changed. Add swap with:"
  echo "sudo fallocate -l 2G /swapfile && sudo chmod 600 /swapfile && sudo mkswap /swapfile && sudo swapon /swapfile && echo '/swapfile none swap sw 0 0' | sudo tee -a /etc/fstab && free -h"
  exit 1
fi

echo "== build (low priority, so the EHR keeps answering)"
NODE_OPTIONS=--max-old-space-size=1024 nice -n 19 npm run build

echo "== boot check on port $PORT_CHECK (copy of the database)"
TMP=$(mktemp -d)
[ -f data/employees.db ] && cp data/employees.db "$TMP/employees.db"
set +e
PORT=$PORT_CHECK DATABASE_PATH="$TMP/employees.db" UPLOADS_DIR="$TMP/uploads" NODE_ENV=production NO_SCHEDULER=1 node dist/index.js > "$TMP/boot.log" 2>&1 &
PID=$!
OK=0
for i in $(seq 1 20); do
  sleep 0.5
  if curl -fsS "http://127.0.0.1:$PORT_CHECK/api/health" > /dev/null 2>&1; then OK=1; break; fi
done
kill $PID 2>/dev/null; wait $PID 2>/dev/null
set -e
if [ "$OK" != "1" ]; then
  echo "BOOT CHECK FAILED. The live app was not touched. Log:"; cat "$TMP/boot.log"; rm -rf "$TMP"; exit 1
fi
rm -rf "$TMP"
echo "boot check passed"

echo "== restart"
if pm2 describe leaddash-employees > /dev/null 2>&1; then
  pm2 restart leaddash-employees --update-env
else
  pm2 start ecosystem.config.cjs && pm2 save
fi

# Startup can take longer after a migration or when new employees are added, so wait up to 30 seconds.
UP=0
for i in $(seq 1 15); do
  sleep 2
  if curl -fsS "http://127.0.0.1:$PORT_LIVE/api/health" >/dev/null 2>&1; then UP=1; break; fi
done
if [ "$UP" = 1 ] && curl -fsS "http://127.0.0.1:$PORT_LIVE/api/health"; then
  echo; echo "LIVE on port $PORT_LIVE"
else
  echo "NOT ANSWERING on port $PORT_LIVE. Last log lines:"; pm2 logs leaddash-employees --lines 30 --nostream; exit 1
fi
echo "== company training (adds any section a workspace is missing; Brain edits are kept)"
npx tsx deploy/load-training.ts --all || echo "training load skipped"
echo "== courses and SOPs (adds any a workspace is missing; nobody is enrolled by this)"
npx tsx deploy/load-courses.ts --all || echo "courses load skipped"
echo "== portraits for new employees"
npx tsx deploy/portraits.ts || echo "portraits skipped"
echo "== LeadDash voices"
TTS_URL=$(grep -E '^LOCAL_TTS_URL=' .env 2>/dev/null | cut -d= -f2- || true)
if [ -z "$TTS_URL" ]; then
  echo "not set up (no LOCAL_TTS_URL in .env), so ElevenLabs and OpenAI speak"
elif curl -fsS -m 10 "$TTS_URL/audio/voices" > /dev/null 2>&1; then
  echo "ready at $TTS_URL"
else
  echo "NOT ANSWERING at $TTS_URL, so the backup voices speak. Start it with: sudo docker start kokoro"
fi
echo "== checksums"
md5sum server/employees/demoVideos.ts server/employees/browser.ts server/employees/huddle.ts client/src/ld/EmployeeLook.tsx server/routers.ts server/db.ts server/integrations.ts server/employees/bids.ts server/employees/sales.ts server/employees/projects.ts server/employees/coo.ts drizzle/schema.ts dist/index.js
echo "== version (the last change in this deploy)"
git log -1 --format='%h %s'

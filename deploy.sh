#!/usr/bin/env bash
# ============================================================================
# Safe production rebuild + reload for automation.easyk.in
# ----------------------------------------------------------------------------
# This app's build needs ~24 GB RAM. If nextjs is left running (or the box has
# no headroom) the build OOMs or hits webpack's null-hash crash. This script
# encodes the recipe that works reliably:
#   1. stop nextjs            (frees the RAM the heavy build needs)
#   2. free IDE memory        (VS Code TS servers / file watcher; they respawn)
#   3. build                  (with a 4 GB Node heap cap)
#   4. ONLY restart nextjs if a valid .next/BUILD_ID was produced
#      (starting nextjs on a failed build = instant site outage)
#
# RUN IT DETACHED so an SSH disconnect can't kill the build:
#     nohup bash deploy.sh > deploy.log 2>&1 &
#     tail -f deploy.log        # watch progress
#
# The site is DOWN for ~5-8 min during the build (nextjs is stopped). That
# downtime is unavoidable until the VPS has more RAM.
# ============================================================================
set -u
cd /home/easyk-automation/htdocs/automation.easyk.in || exit 1

echo "[$(date '+%H:%M:%S')] Stopping nextjs to free build headroom..."
npx pm2 stop nextjs

echo "[$(date '+%H:%M:%S')] Freeing IDE memory (auto-respawns)..."
pkill -9 -f "tsserver.js" 2>/dev/null
pkill -9 -f "bootstrap-fork --type=fileWatcher" 2>/dev/null
pkill -9 -f "jest-worker/processChild" 2>/dev/null

echo "[$(date '+%H:%M:%S')] Building (this takes several minutes on swap)..."
rm -rf .next node_modules/.cache
NODE_OPTIONS="--max-old-space-size=4096" npm run build

if [ -f .next/BUILD_ID ]; then
  echo "[$(date '+%H:%M:%S')] BUILD OK ($(cat .next/BUILD_ID)). Restarting services..."
  npx pm2 start nextjs
  npx pm2 restart worker cron-jobs whatsapp-engine
  npx pm2 save
  echo "[$(date '+%H:%M:%S')] DONE — site is back up."
else
  echo "[$(date '+%H:%M:%S')] BUILD FAILED (no BUILD_ID). nextjs left stopped — SITE IS DOWN."
  echo "Re-run: nohup bash deploy.sh > deploy.log 2>&1 &   (free more RAM first if it keeps failing)"
  exit 1
fi

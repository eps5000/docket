export TMPDIR=/workspaces/tmp DOCKET_E2E_CONTAINER=journeys539-r2 DOCKET_BASE_URL=http://127.0.0.1:17539 DOCKET_E2E_NO_RESET=1
export DOCKET_E2E_SCREENSHOTS="$PWD/evidence/screens"
mkdir -p "$DOCKET_E2E_SCREENSHOTS"
cd web
for helper in ui remaining attention; do node ../evidence/$helper.cjs >../evidence/$helper.log 2>&1; echo "$helper $?"; done
pnpm exec playwright test -c release.config.ts --output ../evidence/playwright $(sed 's|^web/||' ../evidence/browser-files.txt) >../evidence/e2e.log 2>&1
echo "playwright $?"
node ../evidence/qr.cjs >../evidence/qr.log 2>&1
echo "qr $?"
docker exec -w /app/server journeys539-r2 node -e 'const db=require("better-sqlite3")("/data/docket.db",{readonly:true});console.log(db.prepare("SELECT project_key,role,quarter_start,session_id FROM usage_slots WHERE session_id=?").all("s0806"))' >>../evidence/qr.log

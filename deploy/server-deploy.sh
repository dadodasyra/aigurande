#!/usr/bin/env bash
# Runs ON THE SERVER, called by the CI over SSH (forced command of the CI key):
#   stdin                 git bundle containing the commit to deploy
#   SSH_ORIGINAL_COMMAND  "<app> <commit sha>"
# The app folder is a git checkout. It only ever fast-forwards: the script refuses to
# overwrite files edited directly on the server, and rolls back if the app doesn't answer.
set -euo pipefail

APPS_ROOT=${APPS_ROOT:-/root}
BACKUPS=${BACKUPS:-/root/backups/deploy}

fail() { echo "DEPLOY FAILED: $*" >&2; exit 1; }

install_deps() { # from-commit to-commit
    if [ ! -d node_modules ] || ! git diff --quiet "$1" "$2" -- package.json package-lock.json; then
        npm ci --omit=dev --no-audit --no-fund
    fi
}

healthy() {
    local port i
    port=$(sed -n 's/^PORT=\([0-9]*\).*/\1/p' .env)
    for i in $(seq 20); do
        sleep 0.5
        if curl -fsS -m 5 -o /dev/null "http://127.0.0.1:$port/" 2>/dev/null \
            && { curl -fsS -m 5 -o /dev/null "http://127.0.0.1:$port/api/health" 2>/dev/null || curl -fsS -m 5 -o /dev/null "http://127.0.0.1:$port/api/lines" 2>/dev/null; }; then return 0; fi
    done
    return 1
}

main() {
    local app sha extra previous drift
    read -r app sha extra <<<"${SSH_ORIGINAL_COMMAND:-$*}"
    case "$app" in aigurande|heissenstein) ;; *) fail "unknown app" ;; esac
    [[ "$sha" =~ ^[0-9a-f]{40}$ && -z "$extra" ]] || fail "expected: <app> <commit sha>"

    exec 9>"${LOCKS:-/run/lock}/deploy-$app.lock"
    flock -w 300 9 || fail "another deploy of $app is still running"
    cd "$APPS_ROOT/$app"
    grep -q '^SECRET_KEY=.' .env || fail ".env is missing or has no SECRET_KEY"

    drift=$(git status --porcelain)
    [ -z "$drift" ] || fail "files were changed directly on the server. Commit them to the repo, then restore them here:
$drift"

    bundle=$(mktemp); trap 'rm -f "$bundle"' EXIT
    cat > "$bundle"
    git fetch --quiet "$bundle" HEAD
    [ "$(git rev-parse FETCH_HEAD)" = "$sha" ] || fail "the bundle does not contain $sha"
    previous=$(git rev-parse HEAD)
    git merge-base --is-ancestor "$previous" "$sha" || fail "$sha does not descend from the deployed commit $previous"

    # server.js migrates the database when it starts: keep a copy from before (last 10)
    mkdir -p "$BACKUPS"
    node -e 'const s = require("sqlite3"); new s.Database("database.sqlite").run("VACUUM INTO ?", [process.argv[1]], e => { if (e) { console.error(e.message); process.exit(1); } })' \
        "$BACKUPS/$app-$(date +%Y%m%d-%H%M%S).sqlite"
    ls -1t "$BACKUPS/$app"-*.sqlite | tail -n +11 | xargs -r rm --

    git merge --quiet --ff-only "$sha"
    if install_deps "$previous" "$sha" && pm2 restart "$app" >/dev/null && healthy; then
        echo "$app: deployed ${previous:0:7} -> ${sha:0:7}"
        return
    fi

    echo "$app does not answer with ${sha:0:7}, going back to ${previous:0:7}" >&2
    pm2 logs "$app" --lines 30 --nostream --err >&2 || true
    git reset --quiet --hard "$previous"
    install_deps "$sha" "$previous"
    pm2 restart "$app" >/dev/null
    healthy && fail "rolled back to ${previous:0:7}, which is running" || fail "rolled back to ${previous:0:7}, but it does not answer either"
}

main "$@"; exit # on one line: the file may be replaced by the deploy while it runs

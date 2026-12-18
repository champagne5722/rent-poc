#!/usr/bin/env bash
# reset-demo.sh 與 restore-backup.sh 共用的函式（#860）。只能被 source，不能直接執行。
# 呼叫端必須先設定 TOOLS（本目錄）、RESET_MODE、PG_TOOLS，並載入 die。

die() { echo "錯誤：$*" >&2; exit 64; }

urlf() { URL_IN="$1" node "$TOOLS/url-tool.mjs" "${@:2}"; }

pg_tool() { # pg_tool <tool> <url> [參數...]：stdin 與 stdout 直通。密碼走 PGPASSWORD，不進命令列
  local tool="$1" url="$2"; shift 2
  local host port user pass db
  host="$(urlf "$url" host)"; port="$(urlf "$url" port)"; user="$(urlf "$url" user)"; pass="$(urlf "$url" password)"; db="$(urlf "$url" db)"
  if [ "$USE_DOCKER_TOOLS" = 1 ]; then
    case "$host" in 127.0.0.1|localhost) host="host.docker.internal" ;; esac
    PGPASSWORD="$pass" docker run --rm -i -e PGPASSWORD postgres:18 "$tool" -h "$host" -p "$port" -U "$user" -d "$db" "$@"
  else
    PGPASSWORD="$pass" "$tool" -h "$host" -p "$port" -U "$user" -d "$db" "$@"
  fi
}

detect_pg_tools() {
  USE_DOCKER_TOOLS=0
  case "$PG_TOOLS" in
    local) return ;;
    docker) USE_DOCKER_TOOLS=1 ;;
    auto)
      local major=""
      if command -v pg_dump >/dev/null 2>&1; then major="$(pg_dump --version | sed -E 's/[^0-9]*([0-9]+).*/\1/')"; fi
      if [ -z "$major" ] || [ "$major" -lt 18 ]; then USE_DOCKER_TOOLS=1; fi ;;
    *) die "PG_TOOLS 只能是 local、docker 或 auto" ;;
  esac
  if [ "$USE_DOCKER_TOOLS" = 1 ]; then docker info >/dev/null 2>&1 || die "本機沒有 PostgreSQL 18 的 pg_dump，而且 Docker 沒有開。安裝 postgresql@18 或啟動 Docker"; fi
}

dbcheck() { # dbcheck <url> <子命令> [參數...]
  DB_URL="$1" node "$TOOLS/db-check.mjs" "${@:2}"
}

scheduler() { # scheduler pause|resume
  [ "$RESET_MODE" = cloudsql ] || { echo "（sql 模式沒有排程，略過）"; return 0; }
  local job
  for job in $SCHEDULER_JOBS; do gcloud scheduler jobs "$1" "rent-poc-$job" --location "$REGION" --project "$PROJECT" --quiet; done
}

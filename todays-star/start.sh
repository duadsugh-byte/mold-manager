#!/data/data/com.termux/files/usr/bin/bash
# 오늘의 별 서버 시작 + 죽으면 다시 켜기 (주식봇과 별도 프로세스·별도 포트)
cd "$(dirname "$0")"
export PORT="${PORT:-8787}"
termux-wake-lock 2>/dev/null
while true; do
  node server/server.js >> data/server.log 2>&1
  echo "[$(date '+%F %T')] 서버가 멈춰서 5초 뒤 다시 켜요" >> data/server.log
  sleep 5
done

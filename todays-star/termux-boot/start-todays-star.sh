#!/data/data/com.termux/files/usr/bin/bash
# ~/.termux/boot/ 에 복사하면 노트10이 켜질 때 자동 시작돼요 (Termux:Boot 앱 필요)
termux-wake-lock
cd ~/todays-star && nohup ./start.sh > /dev/null 2>&1 &

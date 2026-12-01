#!/usr/bin/env bash
# 서버 안 안드로이드에 카카오톡 + 메신저봇R 설치하고 봇 스크립트 넣기
# 사용법: bash install-apps.sh kakaotalk.apk msgbot.apk
#   (APK는 직접 받아서 서버에 올려야 함. ARM 서버면 arm64 버전)
set -e
KAKAO_APK="$1"
MSGBOT_APK="$2"
SERIAL=127.0.0.1:5555
BOT_NAME=pulse

adb connect $SERIAL
adb -s $SERIAL wait-for-device
until [ "$(adb -s $SERIAL shell getprop sys.boot_completed | tr -d '\r')" = "1" ]; do
  echo "안드로이드 부팅 대기..."; sleep 3
done

[ -n "$KAKAO_APK" ]  && adb -s $SERIAL install -r "$KAKAO_APK"
[ -n "$MSGBOT_APK" ] && adb -s $SERIAL install -r "$MSGBOT_APK"

# 메신저봇R 봇 폴더에 스크립트 복사
adb -s $SERIAL shell mkdir -p /sdcard/msgbot/Bots/$BOT_NAME
adb -s $SERIAL push bot/pulse_admin_bot.js /sdcard/msgbot/Bots/$BOT_NAME/$BOT_NAME.js

# 배터리 최적화 / 백그라운드 제한 해제 (꺼지지 않게)
for p in com.kakao.talk com.xfl.msgbot; do
  adb -s $SERIAL shell dumpsys deviceidle whitelist +$p || true
  adb -s $SERIAL shell cmd appops set $p RUN_IN_BACKGROUND allow || true
done
# 메신저봇R 알림 접근 권한
adb -s $SERIAL shell cmd notification allow_listener \
  com.xfl.msgbot/com.xfl.msgbot.application.service.NotificationListener || \
  echo "※ 알림 접근 권한은 화면(scrcpy)에서 직접 켜 주세요"

echo "설치 완료. 이제 PC에서 scrcpy로 화면 열고 카톡 로그인 + 메신저봇R 컴파일 하세요."

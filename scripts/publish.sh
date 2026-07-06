#!/bin/bash
set -euo pipefail

# ============================================
# Chrome Web Store 자동 배포 스크립트
# ============================================
# 환경변수 설정 필요:
#   CHROME_CLIENT_ID      - Google OAuth Client ID
#   CHROME_CLIENT_SECRET  - Google OAuth Client Secret
#   CHROME_REFRESH_TOKEN  - OAuth Refresh Token
#   CHROME_EXTENSION_ID   - Chrome Web Store Extension ID
#
# 사용법:
#   ./scripts/publish.sh              # zip 생성 + 업로드 + 게시
#   ./scripts/publish.sh --upload-only # 이미 있는 zip만 업로드
# ============================================

SCRIPT_DIR="$(cd "$(dirname "$0")" && pwd)"
PROJECT_DIR="$(dirname "$SCRIPT_DIR")"

# .env 파일이 있으면 로드
if [ -f "$PROJECT_DIR/.env" ]; then
  set -a
  source "$PROJECT_DIR/.env"
  set +a
fi

# 브랜치 기반 Extension ID 자동 선택
CURRENT_BRANCH=$(git -C "$PROJECT_DIR" rev-parse --abbrev-ref HEAD)
if [ "$CURRENT_BRANCH" = "main" ]; then
  CHROME_EXTENSION_ID="${CHROME_EXTENSION_ID_MAIN:-}"
  EXTENSION_NAME="쿠팡 지표 분석-내부"
else
  CHROME_EXTENSION_ID="${CHROME_EXTENSION_ID_OTHER:-}"
  EXTENSION_NAME="쿠팡 지표 분석"
fi
echo "=> 브랜치: $CURRENT_BRANCH → $EXTENSION_NAME ($CHROME_EXTENSION_ID)"

# 필수 환경변수 체크
for var in CHROME_CLIENT_ID CHROME_CLIENT_SECRET CHROME_REFRESH_TOKEN CHROME_EXTENSION_ID; do
  if [ -z "${!var:-}" ]; then
    echo "Error: $var 환경변수가 설정되지 않았습니다."
    exit 1
  fi
done

# 1. Access Token 발급
echo "=> Access Token 발급 중..."
TOKEN_RESPONSE=$(curl -s "https://oauth2.googleapis.com/token" \
  -d "client_id=$CHROME_CLIENT_ID" \
  -d "client_secret=$CHROME_CLIENT_SECRET" \
  -d "refresh_token=$CHROME_REFRESH_TOKEN" \
  -d "grant_type=refresh_token")

ACCESS_TOKEN=$(echo "$TOKEN_RESPONSE" | grep -o '"access_token" *: *"[^"]*"' | head -1 | sed 's/.*: *"//;s/"//')

if [ -z "$ACCESS_TOKEN" ]; then
  echo "Error: Access Token 발급 실패"
  echo "$TOKEN_RESPONSE"
  exit 1
fi
echo "   Access Token 발급 완료"

# 2. Zip 파일 준비
if [ "${1:-}" != "--upload-only" ]; then
  echo "=> zip 파일 생성 중..."
  cd "$PROJECT_DIR"
  pnpm zip
fi

# 가장 최신 chrome zip 파일 찾기
ZIP_FILE=$(ls -t "$PROJECT_DIR/.output/"*-chrome.zip 2>/dev/null | head -1)
if [ -z "$ZIP_FILE" ]; then
  ZIP_FILE=$(ls -t "$PROJECT_DIR/.output/"*.zip 2>/dev/null | head -1)
fi

if [ -z "$ZIP_FILE" ] || [ ! -f "$ZIP_FILE" ]; then
  echo "Error: zip 파일을 찾을 수 없습니다."
  exit 1
fi
echo "   zip 파일: $ZIP_FILE"

# 3. 업로드
echo "=> Chrome Web Store에 업로드 중..."
UPLOAD_RESPONSE=$(curl -s \
  -H "Authorization: Bearer $ACCESS_TOKEN" \
  -H "x-goog-api-version: 2" \
  -X PUT \
  -T "$ZIP_FILE" \
  "https://www.googleapis.com/upload/chromewebstore/v1.1/items/$CHROME_EXTENSION_ID")

UPLOAD_STATUS=$(echo "$UPLOAD_RESPONSE" | grep -o '"uploadState" *: *"[^"]*"' | head -1 | sed 's/.*: *"//;s/"//')

if [ "$UPLOAD_STATUS" != "SUCCESS" ]; then
  echo "   업로드 실패 (심사 중이거나 업데이트 불가 상태)"
  echo "   응답: $UPLOAD_RESPONSE"
  echo ""
  echo "============================================"
  echo "현재 심사 중인 버전이 있어 업로드할 수 없습니다."
  echo "심사 완료 후 다시 실행하세요."
  echo "============================================"
  exit 0
fi
echo "   업로드 완료"

# 4. 게시 (publish)
echo "=> 게시(publish) 중..."
PUBLISH_RESPONSE=$(curl -s \
  -H "Authorization: Bearer $ACCESS_TOKEN" \
  -H "x-goog-api-version: 2" \
  -H "Content-Length: 0" \
  -X POST \
  "https://www.googleapis.com/chromewebstore/v1.1/items/$CHROME_EXTENSION_ID/publish")

if echo "$PUBLISH_RESPONSE" | grep -q '"error"'; then
  echo "   게시 실패 (심사 중이거나 조건 미충족)"
  echo "   응답: $PUBLISH_RESPONSE"
  echo ""
  echo "============================================"
  echo "업로드는 완료되었지만 게시는 실패했습니다."
  echo "심사 완료 후 다시 실행하세요:"
  echo "  ./scripts/publish.sh --upload-only"
  echo "============================================"
else
  echo "   게시 완료!"
  echo ""
  echo "============================================"
  echo "배포 완료!"
  echo "============================================"
fi

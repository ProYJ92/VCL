# VCL Community Full-Stack App

로컬에서 실행하는 동적 웹사이트입니다. 백엔드는 Node.js 기본 모듈만 사용하고, 프론트엔드는 정적 파일을 백엔드가 서빙합니다.

## 구조

- `backend/server.js`: 인증, 채팅, 게시판, 파일 업로드 API
- `frontend/`: 로그인 화면과 앱 UI
- `storage/data/db.json`: 유저, 세션, 메시지, 게시물 JSON 저장소
- `storage/uploads/`: 게시판 첨부 파일 저장소

## 실행

```bash
npm start
```

브라우저에서 `http://localhost:5173`으로 접속하면 로그인 화면이 먼저 표시됩니다.

포트를 바꾸려면 `PORT=원하는포트 npm start` 형식으로 실행하면 됩니다. 테스트나 별도 배포 저장소를 쓰고 싶다면 `VCL_STORAGE_DIR` 환경변수로 데이터 저장 위치를 바꿀 수 있습니다.

## 제한

- 게시판 첨부 파일 1개 최대 100MB
- 유저 1명당 전체 업로드 최대 1GB
- 회원가입은 이름과 비밀번호만 사용

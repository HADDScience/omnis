---
status: active
updated: 2026-12-15
---
# 분류 파이프라인 B — 미디어 처리(사진 설명 · 파일 읽기)

지시: `~/work/omnis-reports/pipeline-261215/brief.md` 의 B. A(입구 · omnis-features) · C(조각 나누기 · omnis-routing)와 파일 경계를 나눴다.

## 무엇을
- `lib/objects/collect/media.ts` — `describeMedia(messageId) → MediaPart[]`. C 가 조각 나누기 입력에 붙인다.
- 사진: 카톡 이식 · 앱 업로드와 같은 프롬프트(`lib/photo-text.ts`) · 같은 모델 길(`lib/photo-describe.ts photoModelText`). 결과는 `File.description` 에 캐시(이미 있는 칸).
- 문서: PDF · 한글 · 워드(docx) · 엑셀 · 텍스트 본문. 비밀 값을 가리고 2만 자까지 `File.extractedText` 에 캐시(새 칸, 마이그레이션 `20261215160000_file_extracted_text`).
- 규칙(형식 · 캐시 · 상한)은 순수 모듈 `media-rules.ts` + 단위 시험.

## 스위치 · 값
- OMNIS_COLLECT: off — 캐시만 읽음 · dry — 만들되 첨부에 안 씀(사용량 기록만) · on — 캐시.
- 비용은 글분류 시스템 몫(AiUsage feature `classify.collect`, userId 없음). 상한은 부르는 쪽이 먼저 본다.
- 사진은 글 하나에 6장 · 파일 20MB 까지. 모르는 형식(zip · 동영상 · ppt)은 건너뛴다.

## 검증
- `pnpm run verify` · `tsx --test lib/objects/collect/media-rules.test.ts`
- `tsx scripts/verify-collect-media.ts [--model]` — 로컬 DB · _dev 저장소에서 off → dry → on → 다시 on(캐시)
- `tsx scripts/collect-media-plan.ts 30` — 읽기만 하는 dry 실측(건수)

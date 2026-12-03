---
kind: decision
status: active
canonical: mydocs/plans/2026-12-03-notification-snooze.md
last_verified: 2026-12-03
---

# 알림 정리 — 「아직이요」는 닫지 않고 미룬다, 끝난 업무의 수락은 닫는다 (2026-12-03)

작업지시: 2026-12-03 사용자 승인(먼저 말 거는 채널 설계의 PR1). 머지 · 운영 마이그레이션은 따로 승인받는다.

## 문제

- 「아직이요」가 알림을 닫아 다시 묻지 않았다.
- 끝난 업무에 「업무 수락」이 남았다. 담당자가 여럿이면 한 명이 완료를 눌러도 나머지의 완료 확인이 남았다.

## 하는 일

1. `Notification.snoozedUntil`(nullable) — 「아직이요」는 `resolvedAt` 대신 이것을 채운다.
   - 업무 마감이 앞날이면 마감 다음 평일 08:30, 아니면 이틀 뒤 평일 08:30(서울).
2. 응답 대기 판정 한 곳(`pendingActionWhere` · `isPendingAction`) — 벨 · 홈 제안 · 업무 현황 · `list_notifications` 가 미룬 것을 뺀다. 시각이 지나면 저절로 다시 걸린다(크론 없음).
   - 미룬 알림도 지울 수 없다. 지우면 다시 물을 수 없다.
3. 업무가 DONE 이 되는 두 길(알림 완료 확인 · 업무 수정)에서 완료 확인과 업무 수락을 모두 닫는다.
4. 마이그레이션: 칼럼 추가 + 이미 끝난 업무에 남은 수락 닫기. 되돌리기는 `prisma/rollbacks/`.

## 알고 두는 것

- 같은 업무에 미해결 알림이 있으면 새로 만들지 않는 규칙은 그대로다. 미룬 동안 「완료했습니다」를 다시 써도 새 알림이 생기지 않고, 때가 되면 같은 알림이 다시 뜬다.

## 확인

- 단위: `lib/notification-snooze.test.ts`
- e2e: `tests/feature/notification-snooze.spec.ts`

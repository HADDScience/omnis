---
kind: decision
status: active
canonical: mydocs/plans/2026-12-24-push-device-routing.md
last_verified: 2026-12-24
---

# 알림은 기기 하나로 — 쓰는 기기, 없으면 우선순위 첫 기기

앞 작업: [`2026-10-30-push-active-device.md`](2026-10-30-push-active-device.md) (쓰는 기기가 있으면 그 기기로만).

## 문제

정우창(작업지시자)이 12/23 노트북을 꺼 둔 사이 온 1:1 글의 알림을 받지 못했다(진단: `~/work/omnis-reports/push-diag-261224.md`).
- 구독이 노트북 브라우저 두 개뿐이었다. 쓰는 기기가 없으면 「모든 기기」로 보내지만 모든 기기가 꺼져 있었다.
- 채팅 푸시 TTL 이 1시간이라, 늦게 켠 기기는 받지 못한다.
- 설정에는 「켜짐」만 보여서 받을 기기가 노트북뿐이라는 것을 알 길이 없었다.

요청: 「아무것도 안 열려 있으면 휴대폰에 알림이 오고, PC 에 열려 있으면 휴대폰엔 안 오고 컴퓨터에만. 세컨폰 · 태블릿이 있으면 우선순위에 맞는 기기로.」

## 규칙 (정본: `lib/push-routing.ts`)

1. **쓰는 기기가 있으면 그 기기에만.** 쓰는 중이란 옴니스 창이 보이고(visible), 포커스돼 있고, 최근 3분(`ACTIVE_WINDOW_MS`) 안에 입력이 있었다는 뜻이다.
   - 탭이 뒤로 가거나, 창을 내리거나, 화면이 잠기면(visibilitychange → hidden · pagehide) 기기가 곧바로 「쓰는 중 아님」 신호를 보낸다. 3분을 기다리지 않는다.
   - 구독하지 않은(또는 끈) 기기에서 쓰는 중이면 아무 기기로도 보내지 않는다. 그 화면의 벨 · 안읽음에서 본다. 앞 작업과 같다.
2. **쓰는 기기가 없으면 우선순위 첫 기기 하나에만.**
   - 기본 순서: 가장 최근에 등록 · 사용한 휴대폰 → 태블릿 → 다른 휴대폰 → PC.
   - 설정에서 순서를 바꾸면(`rank`) 그 순서가 먼저다. 그 뒤에 새로 등록한 기기는 정한 기기들 뒤에 기본 순서로 붙는다.
3. **실패하면 다음 순위로.** 404 · 410 · 403 · 시간 초과 · 그 밖의 오류 모두 넘긴다. 404 · 410 은 구독을 지우고 `PushSubscriptionRemoval` 에 사유 · 시각 · 도메인을 남긴다.
4. **기기 판별(`lib/push-device.ts`):** userAgent 와, 구독 때 브라우저가 보낸 터치 지점 수 · standalone · 화면 짧은 변으로 가른다.
   - iPadOS 는 Macintosh 로 보고하므로, 터치 지점이 2개 이상이면 iPad 다.
   - 기기 값 없이 백필한 Mac Safari 는 PC 로 둔다. 그 기기에서 옴니스를 한 번 열면 다시 등록돼 맞춰진다.
5. **TTL:** 1:1 · 단톡방 · 옴니스 답은 12시간, 전사방 · 업무방은 6시간이다. 업무 · 일정은 그대로 24시간이다. 같은 방은 tag 로 덮어쓴다.
6. **업무 · 일정 알림**도 같은 `deliverPush` 를 지나므로 같은 규칙을 따른다.

### N = 3분인 까닭

- 기기 신호는 입력이 있을 때 1분에 한 번까지 간다(`PRESENCE_PING_MS`). 그래서 서버가 아는 마지막 사용 시각은 실제보다 최대 1분 늦다. 3분이면 「마지막 입력이 2~3분 안」이라는 뜻이고, 신호 하나가 빠져도 끊기지 않는다.
- 2분이면 신호 한 번만 늦어도, 읽고 있는 PC 를 두고 폰이 울린다.
- 5분(앞 작업의 값)이면 자리를 뜬 사람의 폰이 5분 동안 조용하다.
- 화면 잠금 · 탭 전환은 신호 삭제로 바로 처리하므로, N 은 「화면은 켜 두고 자리를 뜬 경우」에만 쓰인다.

## 바꾼 것

| 자리 | 내용 |
|---|---|
| `prisma` | `PushSubscription` 에 deviceKind · deviceName · rank · enabled · lastUsedAt · lastSuccessAt · lastFailureAt · lastFailureReason · lastReceivedAt. 새 표 `PushSubscriptionRemoval`. 마이그레이션 `20261224100000_push_device_routing` |
| `lib/push.ts` | 기기마다 따로 보내고(`sid` 를 실음), 실패하면 넘기고, 시도마다 기록 |
| `components/push-presence.tsx` | 보이고 포커스됐을 때만 신호, 가려지면 keepalive 요청으로 삭제, 열 때 기기 값과 함께 다시 등록 |
| `public/sw.js` | 받으면 `/api/push/received` 로 sid 를 보냄(→ lastReceivedAt) |
| API | `/api/push/devices`(목록 · 순서 · 끄기 · 지우기), `/api/push/received`, `/api/push/test` 에 deviceId |
| 설정 | 「알림 받는 기기」 카드(`components/settings/push-devices.tsx`) |
| 백필 | `scripts/backfill-push-devices.ts`(기본은 건식, `--apply` 로 적용). 운영은 정우창 확인 뒤 |

## 반영 순서 (운영)

1. 정우창 확인
2. 운영 DB 에 `pnpm run db:deploy` 를 적용한다(열 추가와 새 표뿐이라 옛 코드도 그대로 돈다)
3. 백필은 건식으로 먼저 보고, 확인받은 뒤 `--apply`
4. 머지

## 하지 않은 것

- 기기마다 따로 「쓰는 중」을 들고 있지 않는다. 사람마다 한 줄이고, 마지막으로 신호를 보낸 기기가 쓰는 기기다(앞 작업과 같다).
- 지운 구독 기록(`PushSubscriptionRemoval`)은 아직 화면에 보이지 않는다.

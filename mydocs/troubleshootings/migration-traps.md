---
kind: reference
status: active
canonical: mydocs/troubleshootings/supabase-limits.md
last_verified: 2026-11-27
---

# 이 작업에서 실제로 밟은 함정

전부 한 번씩 겪고 고친 것들이다. 추측이나 일반론은 넣지 않았다.

---

## Prisma 의 shadow database 는 그 DB 를 비운다

`prisma migrate diff --shadow-database-url <URL>` 은 그 주소의 스키마를 **초기화한다.**
개발용 DB 주소를 넣으면 그 DB 의 데이터가 사라진다.

이 작업에서 실제로 로컬 `omnis-db` 를 비웠다. 경위는 이렇다 —
`.env.vercel`(Neon 주소)이 다른 프로세스에 의해 `.env.production.local` 로 이름이
바뀌고 `.env`(로컬 주소)가 새로 생겼는데, `POSTGRES_URL_NON_POOLING` 을 그대로
읽어 쓰다 보니 Neon 인 줄 알았던 값이 `localhost:5432` 였다.

**대응:** DB 를 건드리는 명령은 대상 호스트를 먼저 찍고, 기대한 호스트가 아니면 멈춘다.

```bash
case "$URL" in
  *neon.tech*) echo "Neon 확인";;
  *) echo "대상이 Neon 이 아님 — 중단"; exit 1;;
esac
```

가능하면 shadow database 는 그 용도로만 쓰는 빈 DB 를 따로 둔다.

---

## WebCrypto 는 개인키로 서명 검증을 못 한다

ES256 JWT 를 만들고, 같은 키 객체로 검증했더니 전부 실패했다. 서명·발급자·수명은
모두 맞는데 검증만 되지 않았다.

`importJWK()` 에 `d`(개인키 성분)가 있는 JWK 를 주면 WebCrypto 는 용도가
`["sign"]` 인 키를 만든다. 그 키로 `verify` 를 부르면 `InvalidAccessError` 다.

**대응:** 검증용 키는 `d` 를 떼고 따로 import 한다.

```ts
const { d: _private, ...pub } = jwk
const verifyKey = await importJWK(pub, "ES256")
```

증상이 "서명이 틀렸다"로 보이기 때문에 키를 의심하기까지 시간이 걸린다.

---

## jose 의 만료 검사는 `Date.now()` 모킹으로 못 속인다

토큰 만료를 시험하려고 `Date.now` 를 앞으로 밀었다. 통하지 않았다 — jose 는
내부에서 다른 경로로 현재 시각을 본다.

**대응:** 시계를 속이지 말고, **이미 만료된 토큰을 같은 키로 직접 만든다.**

```ts
new SignJWT({ kind, sub })
  .setExpirationTime(Math.floor(Date.now() / 1000) - 3600)
  .sign(key)
```

검증기가 정말 시각을 보는지 확인하는 데는 이쪽이 더 정직하다. 60초·8시간을
실제로 기다릴 수도 없다.

---

## `router.push` 로는 라우트 핸들러의 302 를 따라가지 못한다

로그인 뒤 `/sso/authorize` 로 돌려보내려 했는데 아무 일도 일어나지 않았다.
`/sso/authorize` 는 페이지가 아니라 302 를 돌려주는 라우트 핸들러라, App Router 의
클라이언트 내비게이션이 RSC 응답을 기대하고 리다이렉트를 놓친다.

**대응:** 라우트 핸들러로 갈 때는 통째로 이동한다.

```ts
window.location.assign(callbackUrl)
```

---

## 데이터를 옮길 때 트리거를 끄지 않으면 옮긴 값이 바뀐다

`ip.progress_entries` 를 넣는 순간 `apply_progress_entry` 트리거가 깨어나
방금 넣은 상표·특허를 다시 계산한다. 원본 그대로 옮기는 것이 목적인데
적재 도중에 값이 달라진다. 감사 트리거도 마찬가지로, 이사가 편집 876건으로 기록된다.

**대응:** 적재 구간에서만 끄고, 끝나면 되돌린다. 되돌렸는지 확인까지 한다.

```sql
ALTER TABLE ip.progress_entries DISABLE TRIGGER USER;
-- … 적재 …
ALTER TABLE ip.progress_entries ENABLE TRIGGER USER;
```

```
[5] 트리거가 다시 켜져 있는가
  ✓ 트리거 12개가 모두 켜져 있다
```

계산이 맞는지는 적재가 끝난 뒤 `rebuild_ledger()` 로 따로 확인한다 —
다만 그 함수는 읽기 전용이 아니다(아래 항목 참고). 트랜잭션 안에서 돌리고 롤백한다.

---

## 사용자 id 를 옮길 때는 uuid 가 아니라 이름으로 잇는다

Supabase 의 `auth.users` 와 Omnis 의 `User` 는 서로 모르는 표라 uuid 가 겹치지
않는다. 로컬 DB 와 Neon 은 시드가 달라 같은 사람의 uuid 도 서로 다르다.

**대응:** 옮기는 SQL 에 uuid 를 박지 말고 부속질의로 사람을 찾는다.

```sql
INSERT INTO ip.members (user_id, …)
VALUES ((SELECT id FROM public."User" WHERE name = '정우창'), …);
```

같은 파일이 로컬과 Neon 양쪽에서 맞는 사람을 가리킨다.

이 이사에서는 운이 좋았다 — 업무 데이터 122행의 `updated_by` 가 전부 `NULL` 이고
감사 876행 중 870행의 `actor` 도 `NULL` 이라, 실제로 이어야 할 사람은 2명뿐이었다.
그렇지 않았다면 매핑표를 먼저 만들어 사람이 확인해야 했다.

---

## "최신 상태"를 물을 때 이력 전체를 세면 안 된다

옴니스에 "우리 차례로 남은 지식재산권 업무"를 물었더니 같은 건이 네 번씩 나왔다.
`next_turn <> 'none'` 인 **모든 진행 기록**을 센 탓이다. 옛 기록의 「회신 필요」는
이미 지나간 상태다.

**대응:** 건마다 최신 기록 하나만 본다. 그리고 값 정정(`source='edit'`)은 최신
판정에서 **뺀다** — 정정은 누구 차례인지에 대해 아무 말도 하지 않으므로, 그것을
최신으로 치면 정정 한 번에 밀린 일이 목록에서 사라진다.

```sql
SELECT DISTINCT ON (entity_kind, entity_id) *
  FROM ip.progress_entries
 WHERE source <> 'edit'
 ORDER BY entity_kind, entity_id, occurred_on DESC, created_at DESC
```

ip-platform 의 `todo-view.tsx` · `site-nav.tsx` 가 쓰던 규칙과 같다. **화면이 이미
쓰고 있는 규칙을 찾아 맞추는 것**이, 그럴듯한 SQL 을 새로 짜는 것보다 언제나 낫다.

---

## RAG 는 집계 질문에서 조용히 몇 건을 빠뜨린다

"등록된 상표 전부"처럼 개수 제한이 없는 질문은 top-K 검색으로 답할 수 없다.
K 개만 돌아오므로 나머지는 없는 것이 된다. 빠졌다는 사실이 답에 드러나지 않아
읽는 사람이 알아채지 못한다.

**대응:** 전량이 작으면(상표·특허 합쳐 27건) 한 줄 요약을 통째로 컨텍스트에 싣는다.
Omnis 가 업무 목록에 이미 쓰던 방식이다. 자세한 이력은 검색된 청크가 맡는다.

---

## `rebuild_ledger()` 는 읽기 전용이 아니다 — note 를 지운다

「대장을 다시 계산해도 그대로인가」를 회귀 시험으로 쓰다가 실제로 자료를 잃었다.

`rebuild_ledger` 는 마지막에 `note = o.note` 로 대장의 비고를 **출발선(opening_state)의
비고로 덮어쓴다.** 그런데 `create_case` 로 만든 건은 출발선의 note 가 빈 문자열이다
(만들 때 note 를 대장에만 넣고 출발선에는 넣지 않는다). 그래서 나중에 대장에 적어 둔
비고가 rebuild 한 번에 사라진다.

이 이사에서 TM-19 와 PT-12 의 비고가 그렇게 지워졌다. PT-12 의 비고에는 논문 공개일
기준 **공지예외적용 12개월 기한**이 적혀 있었다.

되돌릴 수 있었던 것은 감사 기록 덕분이다 — `audit_log.before` 에 지워지기 전 값이
그대로 남아 있어 그 자리에서 복원했다. 이 표가 왜 필요한지 보여주는 사례다.

```sql
UPDATE ip.trademarks t SET note = (a.before ->> 'note')
  FROM ip.audit_log a
 WHERE a.entity = 'trademarks' AND a.entity_id = t.id
   AND (a.before ->> 'note') <> (a.after ->> 'note') AND t.note = '';
```

**대응 두 가지.**

1. 검증에서는 트랜잭션 안에서 돌리고 **일부러 롤백한다**(`scripts/verify-ip-import.ts`).
   값을 읽어 비교하는 것이 목적이지 쓰는 것이 아니다. 겸사겸사 no-op UPDATE 가
   감사 기록에 27줄씩 쌓이던 것도 사라진다.
2. 운영에서 `rebuild_ledger` 를 부를 일이 생기면 **비고가 날아간다는 것을 알고**
   불러야 한다. 고치려면 `create_case` 가 출발선에도 note 를 넣도록 바꿔야 하는데,
   그러면 「출발선은 인수 시점의 사실」이라는 뜻이 흐려진다 — 손대기 전에 그
   의미부터 정해야 한다.

---

## 날짜 컬럼에 timestamp 를 쓰면 하루가 밀린다

출원일·등록일·기한은 달력상의 날짜지 시각이 아니다. `timestamptz` 로 두고 UTC 로
다루면 KST 오전 9시 이전의 값이 어제로 적힌다. 법정 기한에서는 그 하루가 전부다.

**대응:** `date` 타입을 쓰고, 애플리케이션에서도 `YYYY-MM-DD` 문자열로만 다룬다.
MCP 서버가 `todayKst()` 를 따로 둔 것도 같은 이유다.

---

## 운영 DB 가 `main` 보다 앞서 있을 수 있다 — `migrate dev` 를 부르면 reset 을 제안한다

규약은 「운영에 `migrate deploy` 를 먼저 적용하고, 그 다음 머지」다([`AGENTS.md`](../../AGENTS.md) Git 워크플로우).
새 표를 읽는 코드가 먼저 나가면 화면이 없는 표를 읽다 오류가 나기 때문이다.

그 순서가 만드는 부작용이 있다. **PR 이 머지되기 전까지 운영 DB 에는 `main` 에 없는
마이그레이션이 적용돼 있다.** 그 사이에 `main` 에서 갈라진 다른 브랜치는 그 파일을 갖고 있지 않다.

2026-09-22 에 실제로 이랬다 — 웹 푸시 브랜치에서 운영 상태를 보니:

```
$ pnpm exec prisma migrate status      # 운영을 가리킨 채
The last common migration is: 20260922000000_website_post_pinned

The migration have not yet been applied:
20260922020000_push_subscription                  ← 내 것

The migration from the database are not found locally in prisma/migrations:
20260922010000_website_inquiry                    ← 다른 브랜치 것. 운영에는 이미 있다
```

**무엇이 위험한가.** `prisma migrate dev` 는 이 상태를 drift 로 보고 **DB 를 리셋하자고 제안한다.**
로컬 개발 DB 에서 그 제안을 수락하면 운영 스냅샷이 날아간다. 운영을 가리킨 채 부르면 훨씬 나쁘다.

**대응.**

- 새 마이그레이션을 올릴 때는 `migrate deploy` 를 쓴다. 적용되지 않은 것만 적용하고,
  로컬에 없는 항목을 문제 삼지 않는다. 위 상황에서 그대로 통과했다
- 마이그레이션 폴더는 손으로 만든다(`20260922020000_push_subscription/migration.sql`).
  저장소의 기존 이름이 전부 `YYYYMMDDHHMMSS` 의 끝자리가 0 인 것도 그래서다 —
  `migrate dev` 를 부르지 않고 만들어 왔다
- 운영을 가리키는 명령은 대상부터 찍고 아니면 멈춘다
  ([`manual/ai-pairing.md`](../manual/ai-pairing.md) 의 "DB 를 건드리기 전에")

**남는 것:** 이 어긋남은 그 PR 이 머지되면 저절로 사라진다. 오래 열어 둔 PR 이 여럿이면
그만큼 오래 남는다.

---

## push 한 마이그레이션 폴더 이름을 바꾸지 않는다 — 데모 미리보기가 이미 적용했다

데모 프로젝트(`omnis-demo`)의 빌드 명령은 `prisma migrate deploy && pnpm run build` 다. **PR 브랜치의 미리보기 빌드도
공용 데모 DB 에 마이그레이션을 건다.** 운영(`omnis-hadd`)은 `pnpm run build` 만 해서 미리보기가 운영 DB 를 바꾸지 않는다.
그래서 push 하는 순간 데모 DB 에는 그 마이그레이션이 그 이름으로 적용된다.

2026-11-26 PR #274(국가과제 상태 v2)에서 실제로 이랬다.

1. `20261126120000_grant_stages_v2` 로 push 했다. 데모 미리보기가 데모 DB 에 적용했다(`GrantStage` enum 을 text 로 바꾸고 `DROP TYPE "GrantStage"`).
2. 그 사이 운영에 먼저 적용된 `20261126180000_job_posting_meta` 뒤에 오게 하려고 폴더 이름을 `20261126190000_grant_stages_v2` 로 바꿨다.
3. 데모 DB 는 새 이름을 처음 보는 마이그레이션으로 알고 같은 SQL 을 다시 돌렸다. `DROP TYPE "GrantStage"` 가
   `42704 type "GrantStage" does not exist` 로 멈췄다(P3018).
4. 실패한 마이그레이션이 데모 DB 기록에 남아, 그 뒤의 데모 배포가 브랜치와 상관없이 전부 **P3009**(실패한 마이그레이션이 있다)로 막혔다.

**대응.**

- **마이그레이션 이름은 처음부터 최종 이름으로 짓고, push 한 뒤에는 바꾸지 않는다.** 운영 적용 순서가 걱정되면 처음부터
  늦은 시각(그날 다른 마이그레이션보다 뒤)으로 짓는다.
- **SQL 은 다시 돌려도 같은 결과가 되게 쓴다.** `CREATE TABLE IF NOT EXISTS` · `CREATE INDEX IF NOT EXISTS` ·
  `ADD COLUMN IF NOT EXISTS` · `DROP TYPE IF EXISTS`, 제약은 `DROP CONSTRAINT IF EXISTS` 다음에 `ADD CONSTRAINT`.
  #274 는 이렇게 고쳐 통과했다. 옴니스 코어 P2(`20261127200000_object_definitions`)도 처음부터 이렇게 썼고,
  `lib/objects/sync.test.ts` 가 그 파일의 CREATE · ADD CONSTRAINT 를 검사한다.
- **이미 막혔으면** 데모 DB 를 직접 푼다. 데모 env 는 `vercel env pull --project omnis-demo` 로 받는다.
  실패한 줄은 `pnpm exec prisma migrate resolve --rolled-back <이름>` 으로 「되돌림」 처리하고, 옛 이름의 기록 줄을 정리한 뒤
  다시 배포한다.

**곁들여 알게 된 것(2026-11-27).** `migrate resolve --rolled-back` 은 **실패한** 마이그레이션에만 통한다. 성공한
마이그레이션의 표를 손으로 지운 뒤 다시 적용하려고 부르면 `cannot be rolled back because it is not in a failed state` 로
거절된다. 그럴 때는 `_prisma_migrations` 에서 그 이름의 줄을 지워야 다음 `migrate deploy` 가 다시 적용한다 —
`prisma/rollbacks/20261127200000_object_definitions.down.sql` 이 표와 그 줄을 한 트랜잭션에서 지운다.

---

## Prisma 대화형 트랜잭션은 기본 5초다 — 로컬에서 되는 일괄 쓰기가 운영에서 통째로 되돌려진다

2026-11-27 PR #282(옴니스 코어 P2)의 `objects:sync --apply --prod` 에서 실제로 이랬다.

- 스크립트는 정의 82건을 `prisma.$transaction(async (tx) => …)` 하나 안에서 **한 건씩 차례로** 썼다.
- 로컬 Postgres 에서는 금방 끝났다. 운영 Neon 에서는 칸을 쓰던 중에 `P2028 Transaction API error: Transaction not found` 로
  실패했고, 트랜잭션이 통째로 되돌려져 쓴 행이 0 이었다.
- 원인은 대화형 트랜잭션의 기본 `timeout` **5,000ms** 다. 운영 왕복을 재 보니(읽기 전용 트랜잭션 안 `SELECT 1` × 30)
  최소 73ms · **중앙 79ms** · p90 103ms · 최대 173ms 였다. 82건 × 79ms ≈ 6.5초로 5초를 넘긴다.

**대응.**

- 운영에 여러 건을 한 트랜잭션으로 쓰는 스크립트는 `$transaction(fn, { timeout: 60_000, maxWait: 10_000 })` 처럼 시간을 준다.
  #282 는 이것만으로 82건을 11초에 썼다.
- 더 줄이려면 표마다 `createMany` 로 묶어 왕복 수를 줄인다(82번 → 표 수만큼).
- 로컬에서 「잘 된다」는 것은 운영 시간의 근거가 아니다. 한 트랜잭션 안의 왕복 수 × 약 80ms 로 먼저 어림한다.
- 실패해도 트랜잭션이라 반쯤 쓰인 상태는 남지 않는다. 고친 뒤 건식 → `--apply` → 다시 건식 0건 순서로 다시 돈다.

---

## 트리거는 Prisma 스키마에 보이지 않는다 — 옴니스 코어 표에 대량 UPDATE 를 하면 outbox 가 그만큼 는다

2026-11-27 옴니스 코어 P4(`20261127235000_object_change`)부터 `CompanyRecord` · `GrantDecision` · `CrmOrg` 에
`AFTER INSERT OR UPDATE OR DELETE FOR EACH ROW` 트리거 `omnis_capture_change` 가 있다. `schema.prisma` 에는 나타나지 않고,
`prisma migrate diff` 도 트리거를 비교하지 않는다(P4 적용 뒤 DB ↔ 스키마 차이 0줄).

- **대량 UPDATE 는 행마다 `ObjectChange` 한 줄을 남긴다.** 이식 · 일괄 고침을 하면 다음 daily cron 의 소비기가 그만큼 처리한다.
  `updatedAt` 만 바꾸는 UPDATE 는 남기지 않는다.
- **트리거가 실패하면 그 표의 쓰기가 실패한다**(예외를 삼키지 않는다). 쓰기 오류가 나면 먼저
  `prisma/rollbacks/20261127235000_object_change.down.sql` 로 트리거를 걷고 원인을 본다.
- **이식 스크립트는 연결에 `omnis.actor_kind=source` 를 단다**(`lib/import-actor.ts`). 새 이식 스크립트를 만들면 같은 것을 붙인다 —
  안 붙이면 이식이 사람(screen)의 손질로 기록된다.
- 트리거를 건 표 목록은 `lib/objects/change.test.ts` 가 등록 유형과 대조한다. 유형을 등록하면 그 표의 트리거 마이그레이션을 함께 낸다.
- 성능: 같은 연결의 두 번째 쓰기부터 트리거 0.04~0.12ms, 연결마다 처음 한 번 함수 준비 약 1ms(로컬 스냅숏, EXPLAIN ANALYZE).

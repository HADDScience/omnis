---
kind: snapshot
status: active
canonical: mydocs/plans/2026-12-14-collect-system-budget.md
last_verified: 2026-12-14
---

# 글분류 시스템 한도 — 검증 (2026-12-14)

## 돌린 것

```
pnpm run verify                 → 오류 0 (경고 37, 기존)
pnpm run test:unit              → tests 1679 · pass 1679 · fail 0
node scripts/e2e-local.mjs tests/feature/collect-message.spec.ts tests/feature/ai-budget.spec.ts --project=feature
  ✓ ai-budget — 관리자 상한 저장
  ✓ ai-budget — 글분류 시스템 월 상한: 이번 달 사용이 보이고, 바꾸면 바로 그 값, 다른 칸만 저장해도 남는다
  ✓ ai-budget — MCP ai_budget 에 시스템 상한 · 사용, set_ai_budget 으로 바꾼다 · 구성원은 못 본다
  ✓ ai-budget — 구성원 막힘 · 한도 도달 안내 (기존 2건)
  ✓ collect-message — 잠금 · seen · 맥락 (기존 2건)
  ✓ collect-message — 글쓴이가 하루 상한을 다 써도 처리하고, 비용은 classify.collect · 사람 없음으로 남는다
  ✓ collect-message — 이번 달 글마다 누적이 시스템 월 상한에 닿으면 건너뛰고, 새벽 분류가 받는다
  9 passed (1.3m)
```

## 남은 것

- 운영에 이미 남은 글마다 처리 비용(12/14 이전, feature `classify` · userId 글쓴이)은 그대로 둔다 — 이번 달 사람 사용량에 남아 있다. 고치려면 운영 DB 쓰기라 따로 승인이 필요하다
- 글분류 시스템 상한을 넘었을 때 따로 알리지는 않는다(실행 기록이 없을 뿐, 새벽 분류가 받는다)

---
kind: guide
status: active
canonical: mydocs/manual/workbench.md
last_verified: 2026-12-14
---

# 작업용 컴퓨터 (0단계) — Claude Managed Agents

옴니스 에이전트가 「파일을 만들거나 프로그램을 돌려야 하는 일」을 **작업용 컴퓨터**(Anthropic 이 운영하는 리눅스 샌드박스)에 넘긴다.

- AI 가 필요하다고 판단하면 다른 도구처럼 **바로 켠다**(확인 카드 없음). 채팅에는 「작업용 컴퓨터를 켰습니다」 와 진행이 한 줄씩 올라온다.
- 결과 파일은 옴니스 File 로 받아 같은 방에 붙는다.
- 끝나면 세션 · vault · 단기 토큰을 지운다.

**꺼져 있으면 지금 동작 그대로다.** 켜진 사람(`WORKBENCH_USER_IDS`)에게만 도구 2개(`start_workbench` · `stop_workbench`)가 보인다.

## 결정 — 도구처럼 바로 (2026-12-14, 정우창)

옴니스가 가장 먼저 지킬 것은 생산성이다. 비용 최적화는 이것을 이길 수 없다. 먼저 올바르게 동작하고 성능을 낸 뒤에, 나중에 제한을 걸거나 최적화로 줄인다.

| 무엇 | 전(2026-11-26 0단계) | 지금 |
|---|---|---|
| 시작 | 미리보기 · 승인 카드 [시작] | AI 가 `start_workbench` 를 부르면 바로 켠다(도구 위험 등급 `run`, `lib/tools/registry.ts`) |
| 작업 1건 상한 | 3,000원 · 세션 예산(`budget`) · 닿으면 `NEEDS_BUDGET` → 「작업 계속」 카드(`continue_workbench`) | 없다. 세션 예산을 걸지 않고, 비용 때문에 멈추거나 「계속할까요」 를 묻지 않는다 |
| 회사 월 상한 | 30,000원 | 없다(2026-12-02 「상한은 사용자당만」) |
| 사람별 월 예산 | 30,000원, 시작 전에 막음 | 그대로(`WORKBENCH_USER_MONTHLY_KRW`). 닿으면 **새 작업만** 막고, 도는 작업은 끝까지 간다 |
| 멈춤 | `stop_workbench` 카드 | 그대로 둔다 — 사용자가 「작업 멈춰」 하면 AI 가 바로 멈춘다 |
| 기록 | `AiUsage`(feature `workbench`) | 그대로 + 작업마다 `ActivityLog`(`workbench.finished`: 비용 · 시간 · 토큰 · 모델 · 요청 첫 줄 · 끝난 까닭 · 파일 수), 크게 든 건은 큰 실행 목록(`ai_budget.bigRunKrw` 기준, 종류 「작업용 컴퓨터」). 도는 동안에도 비용을 작업에 적는다 |

- 권한 모드 「읽기만」 에서는 쓰기처럼 작업용 컴퓨터 도구를 주지 않고, 불러도 막는다. 인턴에게는 열지 않는다.
- 옛 `NEEDS_BUDGET` 행이 남아 있으면 새 작업을 받지 않고 `stop_workbench` 로 정리하라고 답한다. `WorkbenchJob.budgetKrw` 는 옛 칸이라 새 작업은 0 이다(마이그레이션 없음).
- 범위 밖(다음 PR): 작업 중 메시지를 같은 세션에 넣기(Managed Agents `user.message` 큐) · 세션 하나로 보이기.

## 흐름

```
옴니스 1:1 방  「12/1 면접 지원자 묶음 PDF 만들어줘」
  옴니스 에이전트 ─ start_workbench(확인 없이 바로, lib/workbench/agent-tools.ts · lib/agent/store.ts runTool)
    lib/workbench/service.ts startWorkbench  켜진 사람 · 한 사람 한 작업 · 사람별 월 예산 판정 → WorkbenchJob(QUEUED) → Workflow 시작
    lib/workbench/workflow.ts
      openStep   요청자 권한 단기 MCP 토큰(ip.oauth_tokens, client omnis-workbench) → vault static_bearer → 세션(예산 없음, initial_events = 일)
      pumpStep   5초마다 새 이벤트 → 진행 한 줄(lib/workbench/progress.ts) → 채팅방 · 지금까지 비용을 작업에
      finishStep 결과 파일(/mnt/session/outputs) → NAS File → 채팅방 · AiUsage(feature "workbench") · ActivityLog(workbench.finished) · 큰 실행 · 세션 · vault 삭제 · 토큰 폐기
  「작업 멈춰」  stop_workbench(바로) → interrupt → 그때까지 만든 파일 받고 치우기
```

## 지키는 것

| 무엇 | 어디서 |
|---|---|
| 에이전트는 회사 자료를 옴니스 MCP 로만, **읽기만** 한다 | MCP 쪽: `lib/omnis-mcp.ts` 가 `omnis-workbench` client 토큰에 `scope: "workbench"` 를 붙이고, 허용 목록(`lib/workbench/definitions.ts` `WORKBENCH_MCP_TOOLS`) 밖 도구를 거절한다. 에이전트 쪽: `mcp_toolset` 도 같은 목록만 켠다 |
| 발송 · 운영 쓰기 · NAS 저장을 하지 않는다 | 위 허용 목록에 쓰기가 없다. 지침(`lib/workbench/guidelines.ts`)은 `/mnt/session/outputs/requests.md` 에 요청을 남기라고 한다. 사람이 옴니스 카드로 실행한다 |
| 허용 목록은 질문 경로(`ask: "read"`)와 같은 기준이다 | 1:1 · 단톡 방(`list_chat` 포함), 개인 질문 기록, 채용 · 관리 설정이 빠진다. 0·1단계는 개인정보를 보내지 않는다는 결정을 지킨다 |
| 토큰 원문은 어디에도 남지 않는다 | 발급(`store.ts mintToken`) → 같은 단계에서 vault 로만 간다. Workflow 단계 인자는 작업 ID 뿐이다. 만료는 `WORKBENCH_MAX_MINUTES + 15분`이고, 끝나면 폐기한다 |
| 네트워크는 `limited` 다 | 패키지 저장소와 에이전트의 MCP 서버만 연다. 웹 검색 · 가져오기 도구는 끈다 |
| 비용 | 사람별 월 예산 하나. 옴니스가 새 작업을 시작하기 전에만 본다(도는 작업은 지금까지의 비용으로 센다). 작업 1건 상한 · 세션 예산 · 회사 월 상한은 없다(2026-12-14) |

## 운영에 켜기 (정우창이 직접)

1. **마이그레이션** `20261126180000_workbench` 를 운영에 먼저 적용하고(`pnpm run db:deploy`) 그다음 머지한다.
   - 이 마이그레이션은 `AiUsage` 에 칼럼 2개, `WorkbenchJob` 표, `ip.oauth_clients` 의 `omnis-workbench` 행 1개를 만든다.
2. **에이전트 · 환경 만들기** — 키가 속한 작업 공간에 한 번 만든다.
   ```
   WORKBENCH_ANTHROPIC_API_KEY=… WORKBENCH_MCP_URL=https://omnis.haddscience.com/api/ip-mcp npx tsx scripts/workbench-setup.ts
   ```
   - 출력된 `WORKBENCH_AGENT_ID` · `WORKBENCH_ENVIRONMENT_ID` 를 적어 둔다.
   - 키는 출력하지 않는다.
3. **Vercel 운영 환경변수**(omnis-hadd)

   | 이름 | 값 |
   |---|---|
   | `WORKBENCH_ANTHROPIC_API_KEY` | Anthropic API 키(지금은 정우창 개인 계정, 나중에 회사 계정) |
   | `WORKBENCH_AGENT_ID` · `WORKBENCH_ENVIRONMENT_ID` | 2번 결과 |
   | `WORKBENCH_USER_IDS` | 켤 사람의 User.id(쉼표). 0단계는 정우창만 |
   | `WORKBENCH_MCP_URL` | 생략하면 `PUBLIC_URL` + `/api/ip-mcp` |
   | `WORKBENCH_MODEL` | 생략하면 `claude-sonnet-5-5`. 바꾸면 2번을 `--agent <id>` 로 다시 돌린다 |
   | `WORKBENCH_USER_MONTHLY_KRW` | 사람별 월 예산. 생략하면 30,000. (`WORKBENCH_TASK_LIMIT_KRW` · `WORKBENCH_COMPANY_MONTHLY_KRW` 는 2026-12-14 부터 읽지 않는다 — 지워도 된다) |
   | `WORKBENCH_KRW_PER_USD` · `WORKBENCH_MAX_MINUTES` | 생략하면 1,468.8(부가세 포함) · 60 |

   env 는 새 배포에만 반영된다. 넣은 뒤 재배포한다.
4. **회사 계정으로 옮길 때**는 키를 바꾸고 2번을 다시 돌려 ID 두 개를 바꾼다. 코드는 그대로다.

**끄기**: `WORKBENCH_USER_IDS` 를 비우고 재배포한다. 도구 2개가 사라지고, 도는 작업은 끝까지 간다.

## 로컬 시범 (DB · 옴니스 없이)

```
npx tsx scripts/workbench-setup.ts --no-mcp            # MCP 없는 시험용 에이전트
WORKBENCH_AGENT_ID=… WORKBENCH_ENVIRONMENT_ID=… OUT=/tmp/wb npx tsx scripts/workbench-try.ts
```

`workbench-try.ts` 는 가짜 지원자 2명으로 묶음 PDF 를 만든다. 실행기(`runner.ts`)는 운영과 같고, 저장소만 메모리 · 폴더로 바꿨다.

## 확인한 실행 환경 (2026-11-26 실측)

| 항목 | 결과 |
|---|---|
| 한글 글꼴 | apt `fonts-nanum` · `fonts-nanum-extra` · `fonts-noto-cjk` 설치됨. NanumSquare · NanumSquareRound · 나눔고딕 · 나눔명조 · Noto Sans CJK. 한글 PPT → PDF 에 NanumSquareR 이 들어갔다(pdffonts) |
| LibreOffice | 24.2.7.2 기본 |
| python-pptx · pypdf | 1.0.2 · 3.17.4 기본 |
| HWPX | pip `python-hwpx` 7.0.2 설치됨 |
| HWP(5.x 바이너리) | pip `pyhwp` 는 설치 실패(`session.error`: pip could not install pyhwp). 그래서 환경 정의에서 뺐다 |
| 네트워크 | `limited` 에서 example.com 은 이름 풀이부터 막혔다. 패키지 저장소는 열렸다 |

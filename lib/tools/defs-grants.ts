// 인증 · 국가과제 도구 정의(2026-11-25) — 화면 회사 정보 › 인증·가점, 아카이브 › 국가과제와 같은 일. 데이터만 둔다.
// 실행은 lib/tools/plan-grants.ts. 인증 조회(list_certifications)는 회사 도구(lib/omnis-mcp.ts)에 있다.
import { CONFIRM_PROP } from "./planned"

const TEXT = { type: "string" } as const
const YMD = {
  type: "string",
  description: "YYYY-MM-DD. 빈 문자열이면 지운다",
} as const
const STAGE = {
  type: "string",
  enum: [
    "PREPARING",
    "SUBMITTED",
    "SELECTED",
    "REJECTED",
    "IN_PROGRESS",
    "COMPLETED",
    "STOPPED",
  ],
  description:
    "PREPARING 준비 · SUBMITTED 제출 완료 · SELECTED 선정됨 · REJECTED 미선정 · IN_PROGRESS 수행 중 · COMPLETED 완료 · STOPPED 중단(지원하지 않거나 도중에 그만둠, 어느 단계에서든)",
} as const

/** 인증 단계(2026-11-28) — lib/grants-labels.ts CERT_STAGES 와 같다(시험이 대조한다) */
export const CERT_STAGE = {
  type: "string",
  enum: ["CANDIDATE", "PREPARING", "APPLIED", "REVIEWING", "HELD", "RENEWAL_DUE", "EXPIRED", "STOPPED"],
  description:
    "CANDIDATE 후보 · PREPARING 준비 · APPLIED 신청 · REVIEWING 심사 중 · HELD 보유 · RENEWAL_DUE 갱신 필요 · EXPIRED 만료 · STOPPED 중단(어느 단계에서든)",
} as const

export const GRANT_TOOLS = [
  // ─── 읽기 ───
  {
    name: "list_grant_decisions",
    description: [
      "국가과제 「우리 결정」 — 준비 → 제출 완료 → 선정됨 / 미선정, 선정됨 → 수행 중 → 완료, 어디서든 중단. 담당자, 마감, 사유, 선정 통보일 · 확정 지원금 · 협약일 · 수행 기간 · 완료일, 연결된 수집기 공고.",
      "「이번 달 마감 과제」「아리 박사님 담당 과제」「제출한 과제」 를 물으면 쓴다. 사람 이름과 함께 「담당 과제」「맡은 과제」 를 물으면 그 사람을 owner 에 넣는다 — 사람 정보(list_staff)가 아니라 그 사람이 맡은 국가과제 목록이다. 과제마다 NAS 폴더(신청서 · 제출 서류)와 이어진 공고의 첨부(공고문 · 양식)도 보인다. update_grant_decision 의 decision 을 여기서 고른다.",
    ].join(" "),
    inputSchema: {
      type: "object",
      properties: {
        stage: STAGE,
        owner: { type: "string", description: "담당자 정식 이름" },
        q: {
          type: "string",
          description: "찾는 말 — 화면 검색과 같은 규칙(띄어쓰기 무시 · 부분 일치 · 여러 낱말은 모두 포함). 제목 · 기관 · 사업명 · 메모 · 사유 · 담당 · 공고 판정 근거 · 가점 항목 · 첨부 파일 이름을 본다",
        },
        query: { type: "string", description: "옛 이름 — q 와 같다" },
        due_within_days: {
          type: "integer",
          description: "오늘부터 이 날수 안에 마감인 것만(지난 것 제외)",
        },
      },
    },
  },
  {
    name: "grant_bonus_match",
    description: [
      "공고 가점 × 우리 인증 — 공고가 가점으로 인정하는 인증 · 자격(공고 본문 · 첨부에서 뽑은 항목, 근거 문장은 공고 원문)과 우리 인증(list_certifications)을 맞춘 표.",
      "항목마다 점수 · 우리 상태(보유 · 유효기간 안 · 만료 · 없음) · 근거, 맨 위에 예상 가점 합계 / 최대(상한 적용). 기준일은 공고 마감.",
      "notice 나 decision 을 주면 그 공고 표, 둘 다 비우면 가점 항목을 뽑아 둔 접수 중 공고를 예상 가점 높은 순으로. 「이 공고 가점 몇 점 받아?」「가점 받을 수 있는 공고」 를 물으면 쓴다.",
    ].join(" "),
    inputSchema: {
      type: "object",
      properties: {
        notice: { type: "string", description: "공고 id 또는 key(search_grant_notices)" },
        decision: { type: "string", description: "결정 id 또는 과제명 일부(list_grant_decisions) — 이어진 공고의 표" },
        limit: { type: "integer", description: "목록일 때 기본 15, 최대 50" },
      },
    },
  },
  {
    name: "search_grant_notices",
    description: [
      "과제 후보 — 수집기가 모은 지원사업 · R&D 공고(대표 공고)를 판정(해당 · 애매 · 비해당) · 마감 · 지역으로 찾는다.",
      "판정은 지금 사업자(개인) 기준이 기본이고 profile=corp 면 법인 기준이다. 「이번 달 마감 과제」「우리가 낼 만한 공고」 를 물으면 쓴다.",
      "공고마다 첨부(공고문 · 신청서 양식 — 이름 · 형식 · 크기 · 받는 곳)를 같이 준다. add_grant_decision 의 notice 를 여기서 고른다.",
    ].join(" "),
    inputSchema: {
      type: "object",
      properties: {
        verdict: {
          type: "string",
          enum: ["해당", "애매", "비해당"],
          description: "비우면 해당 · 애매",
        },
        deadline: {
          type: "string",
          enum: ["open", "week", "month", "all"],
          description:
            "open 접수 중(기본) · week 7일 안 · month 30일 안 · all 전체",
        },
        region: {
          type: "string",
          enum: ["national", "gyeonggi", "other"],
          description: "national 전국 · gyeonggi 경기 · other 그 밖",
        },
        q: {
          type: "string",
          description: "찾는 말 — 화면 검색과 같은 규칙(띄어쓰기 무시 · 부분 일치 · 여러 낱말은 모두 포함). 제목 · 기관 · 사업명 · 메모 · 사유 · 담당 · 공고 판정 근거 · 가점 항목 · 첨부 파일 이름을 본다",
        },
        query: { type: "string", description: "옛 이름 — q 와 같다" },
        profile: {
          type: "string",
          enum: ["sole", "corp"],
          description:
            "판정 기준 — sole 지금(개인사업자, 기본) · corp 법인 전환 뒤",
        },
        limit: { type: "integer", description: "기본 30, 최대 100" },
      },
    },
  },
  // ─── 쓰기 ───
  {
    name: "update_certification",
    description: [
      "인증 한 건을 고친다 — 단계(CANDIDATE 후보 · PREPARING 준비 · APPLIED 신청 · REVIEWING 심사 중 · HELD 보유 · RENEWAL_DUE 갱신 필요 · EXPIRED 만료 · STOPPED 중단, 어느 단계에서든 중단할 수 있다) · 사유 · 발급 기관 · 접수 마감 · 담당 · 준비물 · 근거 · 메모 · 취득일 · 유효기간. 준 칸만 바뀐다.",
      "단계를 바꾸려면 status 를 준다(중단이면 stage_reason 에 까닭). 준비물은 checklist_add(새 줄) · checklist_done(끝낸 줄 글 일부) 로 고친다. 화면 아카이브 › 인증 탭과 같다.",
    ].join(" "),
    inputSchema: {
      type: "object",
      properties: {
        certification: {
          type: "string",
          description: "인증 id 또는 이름 일부(list_certifications · get_certification)",
        },
        status: CERT_STAGE,
        stage_reason: { type: "string", description: "단계 사유 — 중단 까닭 · 심사 메모. 빈 문자열이면 지운다" },
        issuer: TEXT,
        deadline: {
          type: "string",
          description: "접수 마감 YYYY-MM-DD HH:mm(서울). 날짜만이면 그날 23:59. 빈 문자열이면 지운다",
        },
        owner: { type: "string", description: "담당 정식 이름(list_members). 빈 문자열이면 담당 없음" },
        checklist_add: { type: "array", items: { type: "string" }, description: "준비물에 더할 줄" },
        checklist_done: { type: "array", items: { type: "string" }, description: "끝낸 준비물(글 일부)" },
        evidence_url: { type: "string", description: "근거로 더할 링크(http · https)" },
        note: TEXT,
        acquired_on: YMD,
        valid_until: YMD,
        confirm: CONFIRM_PROP,
      },
      required: ["certification"],
    },
  },
  {
    name: "add_certification",
    description:
      "인증 후보를 올린다 — 인증 탭의 후보 단계로. 같은 이름이 이미 있으면 새로 만들지 않고 그 인증을 알려 준다. 「NEP 인증 따 보자」「이 가점 인증 후보로 올려」 처럼 말하면 쓴다. 공고 가점표에서 우리 상태가 없음인 항목을 올릴 때도 쓴다(source 에 공고 이름).",
    inputSchema: {
      type: "object",
      properties: {
        name: { type: "string", description: "인증명(「신제품 인증(NEP)」)" },
        issuer: TEXT,
        source: { type: "string", description: "어디서 나왔나 — 「공고 가점표: ○○ 공고」 같은 한 줄" },
        confirm: CONFIRM_PROP,
      },
      required: ["name"],
    },
  },
  {
    name: "update_grant_decision",
    description: [
      "국가과제 결정 한 줄을 고친다 — 단계 · 사유 · 메모 · 마감 · 담당자 · 신청 업무 · 선정 과제 프로젝트 · 상태별 칸(선정 통보일 · 확정 지원금 · 협약일 · 수행 시작일 · 수행 종료일 · 완료일). 준 칸만 바뀐다.",
      "owners 를 주면 담당자를 그 목록으로 바꾼다(정식 이름). task 는 업무 슬러그 또는 id, project 는 프로젝트 id 또는 이름, nas_folder 는 NAS 폴더 경로 — 빈 문자열이면 연결을 푼다.",
    ].join(" "),
    inputSchema: {
      type: "object",
      properties: {
        decision: {
          type: "string",
          description: "결정 id 또는 과제명 일부(list_grant_decisions)",
        },
        stage: STAGE,
        stage_reason: {
          type: "string",
          description: "단계를 바꾼 이유 — 중단 사유(자격 미달 · 접수 기간 지남) 등",
        },
        note: TEXT,
        deadline: YMD,
        selected_on: { ...YMD, description: "선정 통보일 YYYY-MM-DD. 빈 문자열이면 지운다" },
        awarded_amount: {
          type: "string",
          description: "확정 지원금 — 원 단위 숫자 문자열(예: \"120000000\"). 빈 문자열이면 지운다",
        },
        agreement_on: { ...YMD, description: "협약일 YYYY-MM-DD. 빈 문자열이면 지운다" },
        starts_on: { ...YMD, description: "수행 시작일 YYYY-MM-DD. 빈 문자열이면 지운다" },
        ends_on: { ...YMD, description: "수행 종료일 YYYY-MM-DD. 빈 문자열이면 지운다" },
        completed_on: { ...YMD, description: "완료일 YYYY-MM-DD. 빈 문자열이면 지운다" },
        owners: {
          type: "array",
          items: { type: "string" },
          description: "담당자 정식 이름 목록",
        },
        task: TEXT,
        project: TEXT,
        nas_folder: {
          type: "string",
          description:
            "NAS 「(2026) 예비 지원과제」 안의 이 과제 폴더 경로(/HADD Science/…, browse_nas 로 찾는다). 빈 문자열이면 연결을 푼다",
        },
        confirm: CONFIRM_PROP,
      },
      required: ["decision"],
    },
  },
  {
    name: "add_grant_decision",
    description:
      "과제 후보(공고)를 「우리 결정」 에 올린다 — 준비 단계로, 부른 사람이 담당. 같은 공고는 한 번만 올라간다. 화면 국가과제 › 과제 후보의 「올리기」 와 같다.",
    inputSchema: {
      type: "object",
      properties: {
        notice: {
          type: "string",
          description: "공고 id 또는 key(search_grant_notices)",
        },
        confirm: CONFIRM_PROP,
      },
      required: ["notice"],
    },
  },
  {
    name: "remove_grant_decision",
    description:
      "「우리 결정」 에서 과제를 내린다 — 과제 후보에서 올린(add_grant_decision) 결정만, 담당자도 함께 빠지고 그 공고는 다시 후보로 돌아간다. 되돌릴 수 없다. 노션에서 옮겨 온 결정은 내리지 않으니 update_grant_decision 으로 단계를 STOPPED(중단)로 바꾼다. 화면 국가과제 › 우리 결정 펼침 더보기의 「내리기」 와 같다.",
    inputSchema: {
      type: "object",
      properties: {
        decision: {
          type: "string",
          description: "결정 id 또는 과제명 일부(list_grant_decisions)",
        },
        confirm: CONFIRM_PROP,
      },
      required: ["decision"],
    },
  },
] as const

export const GRANT_READ_NAMES = [
  "list_grant_decisions",
  "search_grant_notices",
  "grant_bonus_match",
] as const
export type GrantReadName = (typeof GRANT_READ_NAMES)[number]
export type GrantWriteName = Exclude<
  (typeof GRANT_TOOLS)[number]["name"],
  GrantReadName
>

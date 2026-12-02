// 옴니스 코어 일반 읽기 도구(P5) — 등록한 유형이면 무엇이든 같은 세 도구로 읽는다. 데이터만 둔다.
// 실행은 lib/tools/plan-objects.ts → lib/objects/read.ts. 계획: mydocs/plans/2026-11-27-ontology-phase1.md §7-2
// MCP · 앱 AI 에 연다. 질문 경로(ask)에는 P6 에서 핵심 도구로 싣는다(lib/tools/registry.ts).
// 입력은 Gemini 에도 그대로 갈 수 있게 문자열 enum · 문자열 value 만 쓴다(#267 · #268).
import { FILTER_OPS, LIST_DEFAULT, LIST_MAX } from "../objects/read"

const TYPE = { type: "string", description: "유형 키 — describe_type 을 type 없이 불러 고른다(예: record · grant_decision · org)" } as const

export const OBJECT_TOOLS = [
  {
    name: "describe_type",
    description: [
      "옴니스 코어 유형 안내 — type 을 비우면 볼 수 있는 유형 목록(키 · 이름 · 한 줄 설명),",
      "type 을 주면 그 유형의 칸(키 · 이름 · 칸 타입 · 선택지) · 거를 수 있는 칸 · 정렬 칸 · 연결 · 쓰기 동작(기존 도구 이름).",
      "list_objects · get_object 를 처음 쓰기 전에 부른다.",
    ].join(" "),
    inputSchema: { type: "object", properties: { type: TYPE } },
  },
  {
    name: "list_objects",
    description: [
      "옴니스 코어 유형의 대상 목록 — 칸 값으로 거르고 정렬한다. 한 줄에 [id] 제목과 틀 칸(시작일 · 공개 범위 등), fields 로 고른 칸.",
      "선택지 칸은 선택지 키로 거른다(describe_type). 예: 연혁 중 수상만 → type record, filters [{ field: kind, op: eq, value: award }].",
      `limit 기본 ${LIST_DEFAULT} · 최대 ${LIST_MAX}, 더 있으면 끝에 cursor 를 준다. 한 건 전체는 get_object.`,
    ].join(" "),
    inputSchema: {
      type: "object",
      properties: {
        type: TYPE,
        filters: {
          type: "array",
          description: "모두 만족하는 것만. 거를 수 있는 칸은 describe_type 이 알려 준다",
          items: {
            type: "object",
            properties: {
              field: { type: "string", description: "칸 키" },
              op: { type: "string", enum: [...FILTER_OPS], description: "eq 같다 · ne 다르다 · in 여럿 중 하나 · contains 글 포함 · gte 이상 · lte 이하 · is_empty 비었나" },
              value: { type: "string", description: "늘 문자열. 날짜 YYYY-MM-DD · in 은 쉼표로 나눔 · is_empty 는 \"true\" · \"false\"" },
            },
            required: ["field", "op"],
          },
        },
        fields: { type: "array", items: { type: "string" }, description: "줄마다 더 보일 칸 키" },
        sort: { type: "string", description: "정렬 칸 키. 앞에 - 를 붙이면 내림차순(예: -starts_on). 비우면 시작일 내림차순 또는 제목순" },
        limit: { type: "integer", description: `기본 ${LIST_DEFAULT}, 최대 ${LIST_MAX}` },
        cursor: { type: "string", description: "앞 결과 끝의 다음 쪽 값" },
      },
      required: ["type"],
    },
  },
  {
    name: "get_object",
    description: [
      "옴니스 코어 대상 한 건 전체 — 모든 칸 값과 이웃(다른 항목을 가리키는 칸).",
      "include 로 더 본다: links(담당 같은 연결) · history(값 이력 — 누가 · 언제 · 앞 값 → 새 값, 화면 · 이식 · AI 구분) · evidence(값의 근거 원문 조각).",
      "id 는 list_objects 줄의 [ ] 안 값.",
    ].join(" "),
    inputSchema: {
      type: "object",
      properties: {
        type: TYPE,
        id: { type: "string" },
        include: { type: "array", items: { type: "string", enum: ["links", "history", "evidence"] } },
      },
      required: ["type", "id"],
    },
  },
] as const

export const OBJECT_READ_NAMES = OBJECT_TOOLS.map((t) => t.name)
export type ObjectReadName = (typeof OBJECT_READ_NAMES)[number]

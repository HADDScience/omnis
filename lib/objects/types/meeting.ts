// 회의록 — public.MeetingNote 에 기댄다(2026-12-09, M1). 쓰기는 채팅 ＋ 메뉴 「회의록」 시트(POST /api/meeting-notes)로만 — 도구 Action 은 아직 없다.
// 겉 글(ChatMessage)이 본문 · 사진 · 파일을 갖고, 이 유형은 종류 · 일시 · 장소 · 기관 · 참고할 점을 찾는 데 쓴다.
// 공개 범위는 방을 따른다 — visibility 칸이 토큰 하나다(전사방 internal, 1:1 · 단톡 room:<id>, lib/meeting-notes.ts).
// 안건 · 참석자(Json)는 칸으로 두지 않는다 — 사람 id 가 섞여 있고, 내용은 겉 글이 이미 색인된다.
import { defineType } from "../define"

export const meetingType = defineType({
  key: "meeting",
  label: "회의록",
  labelPlural: "회의록",
  storage: "table",
  backing: "public.MeetingNote",
  llmDescription:
    "채팅에서 남긴 회의 · 외부 미팅 · 행사/교육/세미나 · 상담/방문 기록 한 건 — 제목 · 종류 · 일시 · 장소 · 상대 기관 · 참고할 점. 안건 · 참석자 · 사진은 그 회의록을 올린 채팅 글에 있다. 연혁(record)이 아니다 — 연혁은 회사 실적으로 남길 대외 사건이다.",
  examples: [
    { text: "지난달 외부 미팅 기록", note: "kind = external_meeting" },
    { text: "세미나 다녀온 회의록", note: "kind = event" },
    { text: "기사로 내기로 한 행사", note: "press_plan = planned" },
  ],
  visibilityPolicy: "column",
  fields: [
    { key: "title", label: "제목", dataType: "text", frame: "title", column: "title", required: true, filterable: true },
    { key: "kind", label: "종류", dataType: "option", optionSetKey: "meeting_kind", column: "kind", required: true, filterable: true },
    { key: "all_day", label: "종일", dataType: "bool", column: "allDay", filterable: true, llmDescription: "시각 없이 날짜만 적은 회의록 — 시작은 그날 서울 자정, 끝은 비어 있다" },
    { key: "starts_at", label: "시작", dataType: "datetime", frame: "startsOn", column: "startsAt", required: true, filterable: true, sortable: true },
    { key: "ends_at", label: "끝", dataType: "datetime", frame: "endsOn", column: "endsAt", sortable: true },
    { key: "place", label: "장소", dataType: "text", column: "place", filterable: true },
    { key: "org_text", label: "상대 기관", dataType: "text", column: "orgText", filterable: true, llmDescription: "글자만 — CRM 기관과 잇지 않는다" },
    { key: "takeaways", label: "참고할 점", dataType: "longtext", column: "takeaways", filterable: true },
    {
      key: "press_plan",
      label: "기사화 여부",
      dataType: "option",
      optionSetKey: "meeting_press_plan",
      column: "pressPlan",
      filterable: true,
      llmDescription: "이 회의 · 행사 기록을 홈페이지 기사(뉴스)로 낼지 — planned 기사화 · none 안 함 · undecided 미정(기본)",
    },
    { key: "message_id", label: "겉 글", dataType: "text", column: "messageId", required: true, readOnly: true, filterable: true, llmDescription: "이 회의록을 올린 채팅 글 id — 안건 · 사진 · 파일은 그 글에 있다" },
    { key: "room_id", label: "방", dataType: "text", column: "roomId", required: true, readOnly: true },
    { key: "task_id", label: "업무", dataType: "text", column: "taskId", readOnly: true, llmDescription: "업무 스레드에서 썼으면 그 업무 id" },
    { key: "author", label: "쓴 사람", dataType: "person", frame: "owner", column: "authorId", readOnly: true, filterable: true },
    {
      key: "visibility",
      label: "공개 범위",
      dataType: "text",
      frame: "visibility",
      column: "visibility",
      readOnly: true,
      llmDescription: "방을 따르는 공개 범위 토큰 — 사람이 고르지 않는다",
    },
  ],
  actions: [],
})

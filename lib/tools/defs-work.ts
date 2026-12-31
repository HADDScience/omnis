// 묶음 1(#248) — 업무 · 프로젝트 · 채팅 방 · 알림 · 주간보고 도구 정의. 데이터만 둔다(서버 모듈을 들이지 않는다).
// 실행은 lib/tools/plan-work.ts. 쓰기는 계획을 먼저 세운다(lib/tools/planned.ts) — MCP 는 confirm=true 일 때만 쓴다.
import { CONFIRM_PROP } from "./planned"
import { MEETING_FILES_MAX, MEETING_KINDS, MEETING_KIND_LABEL, MEETING_PRESS_PLANS } from "@/lib/schemas/meeting-note"

/** 회의록 만들기 — 근거 글 상한 */
export const SOURCE_MESSAGES_MAX = 30

export const WORK_TOOLS = [
  // ─── 읽기 ───
  {
    name: "list_task_products",
    description: "업무용 제품 라벨 목록(업무 · 프로젝트에 붙는 제품 — CRM 재고 제품과 다르다). update_task · create_task 의 product 를 여기서 고른다.",
    inputSchema: { type: "object", properties: {} },
  },
  {
    name: "list_activity",
    description: [
      "활동 기록 — 누가 언제 무엇을 바꿨는지(업무 · 카드 · CRM · 프로젝트 …). 화면의 활동 기록과 같다.",
      "entity(TASK · OMNIS_CARD · PROJECT · CRM_QUOTE 등)와 entity_id 로 좁힌다. 로그인 · 비밀번호 기록은 보이지 않는다.",
    ].join(" "),
    inputSchema: {
      type: "object",
      properties: {
        entity: { type: "string", description: "대상 종류 — 예: TASK, OMNIS_CARD, PROJECT" },
        entity_id: { type: "string", description: "대상 ID" },
        limit: { type: "integer", description: "기본 10, 최대 50" },
      },
    },
  },
  {
    name: "list_room_files",
    description: [
      "방 서랍 — 방에 올라온 사진 · 파일 · 링크 · 참여자. 화면의 방 서랍과 같다.",
      "room 은 list_rooms 와 같은 규칙(방 ID 또는 이름 일부, 전사방은 「하드사이언스」). **내가 볼 수 있는 방만** 된다.",
      "파일 내용은 read_file 에 파일 ID 를 준다.",
    ].join(" "),
    inputSchema: {
      type: "object",
      properties: {
        room: { type: "string", description: "방 ID 또는 이름 일부" },
        tab: { type: "string", enum: ["photos", "files", "links", "members"], description: "기본 files" },
        period: { type: "string", enum: ["week", "month", "all"], description: "기간. 기본 all" },
        before: { type: "string", description: "이어 보기 — 앞 결과의 「다음」 시각(ISO)" },
      },
      required: ["room"],
    },
  },
  {
    name: "list_task_series",
    description: [
      "반복 업무 목록 — 내가 지시했거나 담당인 회차가 있는 것. 회차마다 마감일 · 담당 · 만들어졌는지 · 건너뜀을 보여 준다.",
      "고치기 · 멈추기는 update_task_series 에 반복 ID 를 준다.",
    ].join(" "),
    inputSchema: {
      type: "object",
      properties: { include_stopped: { type: "boolean", description: "멈춘 반복도 본다. 기본 false" } },
    },
  },

  // ─── 쓰기(계획 → 확인) ───
  {
    name: "update_task_series",
    description: [
      "반복 업무의 남은 회차(아직 업무로 만들지 않은 것)의 담당 · 마감일 · 건너뛰기를 고치거나 반복을 멈춘다. **지시한 사람만** 된다.",
      "stop=true 면 남은 회차를 만들지 않는다. 이미 만든 업무는 그대로다. 멈춘 반복은 다시 이을 수 없다.",
      "두 회차의 담당을 맞바꾸려면 rounds 에 두 회차를 함께 준다. 회차 번호는 list_task_series 로 본다.",
    ].join(" "),
    inputSchema: {
      type: "object",
      properties: {
        series: { type: "string", description: "반복 ID(list_task_series)" },
        stop: { type: "boolean", description: "true 면 반복을 멈춘다" },
        rounds: {
          type: "array",
          items: {
            type: "object",
            properties: {
              seq: { type: "integer", description: "회차 번호" },
              due: { type: "string", description: "새 마감일 YYYY-MM-DD" },
              assignees: { type: "array", items: { type: "string" }, description: "새 담당자 정식 이름들(통째로 바꾼다)" },
              skip: { type: "boolean", description: "true 건너뛰기 · false 되살리기" },
            },
            required: ["seq"],
          },
        },
        confirm: CONFIRM_PROP,
      },
      required: ["series"],
    },
  },
  {
    name: "create_project",
    description: [
      "새 프로젝트(정부과제 · 행사 · 교육프로그램 단위)를 만든다 — 화면의 프로젝트 만들기와 같다.",
      "공백 · 대소문자만 다른 이름이 이미 있으면 새로 만들지 않고 그 프로젝트를 쓴다. 먼저 list_projects 로 찾아본다.",
    ].join(" "),
    inputSchema: {
      type: "object",
      properties: {
        name: { type: "string", description: "프로젝트 이름" },
        product: { type: "string", description: "업무용 제품 이름(list_task_products) — 있는 것만" },
        purpose: { type: "string", description: "목적" },
        goal: { type: "string", description: "목표" },
        confirm: CONFIRM_PROP,
      },
      required: ["name"],
    },
  },
  {
    name: "merge_projects",
    description: [
      "프로젝트 둘을 합친다 — source 의 업무를 모두 target 으로 옮기고 source 를 보관한다. 화면의 프로젝트 합치기와 같다.",
      "되돌리는 길이 없다(보관을 풀어도 업무는 target 에 남는다). 프로젝트는 ID 로 — list_projects 로 찾는다.",
    ].join(" "),
    inputSchema: {
      type: "object",
      properties: {
        source: { type: "string", description: "합쳐져 없어질(보관될) 프로젝트 ID" },
        target: { type: "string", description: "남을 프로젝트 ID" },
        confirm: CONFIRM_PROP,
      },
      required: ["source", "target"],
    },
  },
  {
    name: "manage_room",
    description: [
      "사람끼리 대화방 — 화면의 「사람과 대화」 · 단톡방 설정과 같다.",
      "action=open: members(정식 이름) 1명이면 1:1, 2명 이상이면 단톡방(name 은 단톡방 이름). 이미 있는 1:1 은 그대로 연다.",
      "새 방은 첫 글과 함께만 생긴다 — message 에 첫 글을 준다(빈 방을 만들지 않는다, 화면과 같다).",
      "action=rename: 단톡방 이름 바꾸기. action=invite: 단톡방에 members 초대. action=leave: 단톡방에서 내가 나가기(1:1 은 나갈 수 없다).",
      "rename · invite · leave 는 room(방 ID — list_rooms)에 **내가 참여자인 단톡방**만 된다.",
      "action=collect: 이 방 글을 수집(새벽 분류 · 글마다 처리)이 읽을지 켜고 끈다 — 방 서랍 「설정」 과 같다. room 에 방 ID, collect 에 true · false.",
      "전사방은 관리자만, 단톡방 · 1:1 은 참여자만 바꾼다. 옴니스 1:1 은 방마다 두지 않는다. 지금 값은 list_rooms 의 「수집」 표시.",
    ].join(" "),
    inputSchema: {
      type: "object",
      properties: {
        action: { type: "string", enum: ["open", "rename", "invite", "leave", "collect"] },
        room: { type: "string", description: "방 ID(list_rooms) — rename · invite · leave · collect" },
        collect: { type: "boolean", description: "collect — true 면 수집 켬, false 면 끔" },
        members: { type: "array", items: { type: "string" }, description: "정식 이름(list_members) — open · invite" },
        name: { type: "string", description: "단톡방 이름 — open(2명 이상) · rename" },
        message: { type: "string", description: "첫 글 — open 으로 새 방을 만들 때 필수(이미 있는 1:1 은 넣으면 그 방에 보낸다)" },
        confirm: CONFIRM_PROP,
      },
      required: ["action"],
    },
  },
  {
    name: "manage_notifications",
    description: [
      "내 알림을 읽음으로 하거나 지운다 — 화면의 알림 목록과 같다. 내 알림만 된다.",
      "notification 에 알림 ID(list_notifications)를 주거나 all=true. 수락 · 완료 확인을 기다리는 알림은 지우지 않는다(respond_notification 으로 응답).",
    ].join(" "),
    inputSchema: {
      type: "object",
      properties: {
        action: { type: "string", enum: ["read", "delete"] },
        notification: { type: "string", description: "알림 ID" },
        all: { type: "boolean", description: "true 면 내 알림 전부(지우기는 응답 대기 알림을 남긴다)" },
        confirm: CONFIRM_PROP,
      },
      required: ["action"],
    },
  },
  {
    name: "set_notification_prefs",
    description: "내 기기 알림(푸시)을 종류별로 켜고 끈다 — 마이 › 기기 알림과 같다. 끄면 그 종류의 푸시만 멈추고 벨 알림은 남는다. 지금 값은 list_notifications 끝에 있다.",
    inputSchema: {
      type: "object",
      properties: {
        chat: { type: "boolean", description: "채팅 푸시" },
        task: { type: "boolean", description: "업무 푸시" },
        calendar: { type: "boolean", description: "일정 푸시" },
        confirm: CONFIRM_PROP,
      },
    },
  },
  {
    name: "delete_weekly_report",
    description: "내 주간보고 하나를 지운다 — 보고 화면의 지우기와 같다. 남의 보고서는 지울 수 없다. report 는 list_weekly_reports 의 ID.",
    inputSchema: {
      type: "object",
      properties: {
        report: { type: "string", description: "보고서 ID" },
        confirm: CONFIRM_PROP,
      },
      required: ["report"],
    },
  },
  // 글 전달(2026-12-31) — 실행은 lib/tools/plan-forward.ts
  {
    name: "forward_message",
    description: [
      "채팅방의 글 하나를 다른 방으로 전달한다 — 글 메뉴의 「전달」 과 같다. 회의록 카드 · 사진 · 파일도 함께 간다(다시 올리지 않는다).",
      "글은 요청한 사람 이름으로 올라가고 「전달됨」 과 원래 쓴 사람 · 시각이 붙는다. 전달한 때의 내용 그대로라 원문을 고치거나 지워도 바뀌지 않는다.",
      "내가 볼 수 있는 글만, 내가 글을 쓸 수 있는 방으로만 된다. 받는 사람에게는 그 글과 첨부만 열리고 원래 방은 열리지 않는다.",
      "있는 회의록을 다른 방에 보여 줄 때는 create_meeting_note 로 다시 만들지 말고, 글을 post_message 로 베껴 쓰지 말고 이 도구를 쓴다.",
      "옴니스 1:1 글 · 옴니스가 남긴 글 · 지운 글 · 남의 주간보고는 전달하지 않는다.",
    ].join(" "),
    inputSchema: {
      type: "object",
      properties: {
        message: { type: "string", description: "전달할 글 ID(list_chat · get_task 의 「글 …」)" },
        room: { type: "string", description: '받는 방 — post_message 의 room 과 같다(방 ID 또는 이름 일부, 전사방은 "전사방", 나와의 대화는 "me"). 업무방은 업무 슬러그 · ID' },
        comment: { type: "string", description: "함께 적을 한마디(선택). 사용자가 말한 것만" },
        confirm: CONFIRM_PROP,
      },
      required: ["message", "room"],
    },
  },
  // 회의록 만들기(2026-12-10) — 실행은 lib/tools/plan-meeting.ts
  {
    name: "create_meeting_note",
    description: [
      "회의록을 만든다 — 채팅 「＋ › 회의록」 양식과 같은 칸 · 같은 검증. 채팅 글 여러 개나 이 대화 내용을 회의록으로 정리해 달라고 하면 이 도구를 쓴다.",
      `kind: ${MEETING_KINDS.map((k) => `${k} ${MEETING_KIND_LABEL[k]}`).join(" · ")}. 작성자는 요청한 사람이다.`,
      "source_messages 에 근거가 된 채팅 글 ID(list_chat · search_knowledge 의 글 ID)를 넣으면 회의록에 근거로 이어진다 — 내용은 그 글에서만 옮기고 지어내지 않는다.",
      "file_ids 는 아직 글에 붙지 않은 파일(upload_file)만 회의록 글에 붙는다. 근거 글에 붙은 사진 · 파일은 근거 글로 이어진다(옮기지 않는다).",
      "room 을 주지 않으면 전사방에 올린다(1:1 · 단톡방은 방 ID — list_rooms, 그 방 참여자만 참석자로 넣는다). 업무 스레드면 task.",
      "date 가 근거 글 · 첨부 시각과 다르면 멈춘다 — 사용자에게 어느 날짜인지 묻고 date 를 고치거나, 사용자가 입력 날짜가 맞다고 하면 date_confirmed=true 로 다시 부른다.",
      "부르면 바로 쓰지 않고 초안(올라갈 글 그대로)을 보여 준다 — 사용자가 확인해야 저장된다.",
    ].join(" "),
    inputSchema: {
      type: "object",
      properties: {
        kind: { type: "string", enum: [...MEETING_KINDS] },
        title: { type: "string", description: "제목(120자 이내). 예: 「2026 startup learning day」" },
        date: { type: "string", description: "날짜 YYYY-MM-DD(서울)" },
        start_time: { type: "string", description: "시작 HH:MM(서울). 없으면 종일" },
        end_time: { type: "string", description: "끝 HH:MM(서울)" },
        place: { type: "string", description: "장소" },
        org: { type: "string", description: "상대 기관 · 주최(내부 회의가 아닐 때)" },
        attendees: {
          type: "array",
          description: "참석자. 사내 사람은 member 에 정식 이름(list_members), 바깥 사람은 name · affiliation",
          items: {
            type: "object",
            properties: { member: { type: "string" }, name: { type: "string" }, affiliation: { type: "string" } },
          },
        },
        agenda: {
          type: "array",
          description: "안건(1~30개). 행사면 세션 · 강연 하나가 안건 하나다",
          items: {
            type: "object",
            properties: {
              title: { type: "string" },
              notes: { type: "array", items: { type: "string" }, description: "메모 줄(줄마다 500자 이내, 30줄까지)" },
              owner: { type: "string", description: "담당 사내 사람 정식 이름(선택)" },
            },
            required: ["title"],
          },
        },
        takeaways: { type: "string", description: "참고할 점(내부 회의가 아닐 때, 2000자 이내)" },
        press_plan: { type: "string", enum: [...MEETING_PRESS_PLANS], description: "홈페이지 기사로 낼지 — planned 기사화 · none 안 함 · undecided 미정(기본)" },
        room: { type: "string", description: "올릴 방 ID(list_rooms). 없으면 전사방" },
        task: { type: "string", description: "업무 스레드에 올릴 때 — 업무 슬러그 · ID(전사방만)" },
        source_messages: { type: "array", items: { type: "string" }, description: `근거 채팅 글 ID(${SOURCE_MESSAGES_MAX}개까지)` },
        file_ids: { type: "array", items: { type: "string" }, description: `붙일 파일 ID — 아직 글에 붙지 않은 것(${MEETING_FILES_MAX}개까지)` },
        date_confirmed: { type: "boolean", description: "근거 글 · 첨부 시각과 날짜가 달라도 사용자가 이 날짜가 맞다고 했을 때만 true" },
        confirm: CONFIRM_PROP,
      },
      required: ["kind", "title", "date", "agenda"],
    },
  },
] as const

export const WORK_READ_NAMES = ["list_task_products", "list_activity", "list_room_files", "list_task_series"] as const
export type WorkReadName = (typeof WORK_READ_NAMES)[number]
export type WorkWriteName = Exclude<(typeof WORK_TOOLS)[number]["name"], WorkReadName>

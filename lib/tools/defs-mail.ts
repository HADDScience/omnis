// 메일 — 내 웍스 메일 찾기 · 스레드 읽기 · 초안(2026-12-15 정우창). 데이터만 둔다. 실행은 lib/tools/plan-mail.ts → lib/mail/service.ts.
// 권한은 메일 탭과 같다 — 자기 메일만, 메일 탭 대상(mail.users) · 직원만(인턴 · 작업용 컴퓨터 토큰은 열리지 않는다).
// 보내는 도구는 없다. draft_mail 은 초안만 만들고, 보내기는 사람이 앱의 초안 카드 · 메일 탭에서 누른다.

export const MAIL_NOT_CONNECTED = "웍스 메일이 연결되어 있지 않습니다"

export const MAIL_TOOLS = [
  {
    name: "search_mail",
    description: [
      "내 웍스 메일(받은 · 보낸 편지함) 찾기 — 대화(스레드) 목록: thread id · 마지막 날짜 · 상대 · 제목 · 통 수 · 미리보기.",
      "query 를 비우면 최근 대화부터. 상대 이름 · 주소 · 제목 · 본문 낱말로 찾는다. 내용은 read_mail_thread 로 연다.",
      "자기 메일만 본다. 메일이 연결되어 있지 않으면 그렇다고 돌려준다.",
    ].join(" "),
    inputSchema: {
      type: "object",
      properties: {
        query: { type: "string", description: "찾을 낱말 — 상대 이름 · 주소 · 제목 · 본문. 비우면 최근 것" },
        limit: { type: "integer", description: "기본 10, 최대 30" },
      },
    },
  },
  {
    name: "read_mail_thread",
    description:
      "내 메일 대화(스레드) 하나를 시간순으로 읽는다 — 보낸 사람 · 받는 사람 · 참조 · 날짜 · 제목 · 본문(회신의 인용 원문은 뺀다) · 첨부 이름. thread_id 는 search_mail 결과의 thread 값.",
    inputSchema: {
      type: "object",
      properties: { thread_id: { type: "string", description: "search_mail 의 thread 값" } },
      required: ["thread_id"],
    },
  },
  {
    name: "draft_mail",
    description: [
      "메일 초안 — 답장(kind reply: thread_id, 필요하면 message_id · all) 또는 새 메일(kind new: to · cc · subject).",
      "보내지 않는다. 앱 대화에서는 받는 사람 · 참조 · 제목 · 본문 · 첨부를 담은 초안 카드가 뜨고, 사람이 카드의 「보내기」 를 눌러야 나간다.",
      "MCP 에서는 초안 글만 돌려준다 — 보내기는 옴니스 메일 탭에서 사람이 한다.",
      "본문은 사용자가 말한 내용과 도구 결과에 있는 사실만으로 쓴다. 첨부는 이 대화의 파일 id(옴니스가 만든 파일 · 내가 올린 파일)만.",
    ].join(" "),
    inputSchema: {
      type: "object",
      properties: {
        kind: { type: "string", enum: ["reply", "new"], description: "reply 답장 · new 새 메일" },
        thread_id: { type: "string", description: "답장 — search_mail 의 thread 값" },
        message_id: { type: "string", description: "답장 — 스레드 안 특정 메일에 답할 때(read_mail_thread 의 메일 id). 비우면 마지막 메일" },
        all: { type: "boolean", description: "답장 — 전체 답장(참조까지)" },
        to: { type: "array", items: { type: "string" }, description: "새 메일 — 받는 사람(「이름 <주소>」 또는 주소)" },
        cc: { type: "array", items: { type: "string" }, description: "새 메일 — 참조" },
        subject: { type: "string", description: "새 메일 — 제목" },
        body: { type: "string", description: "본문(글)" },
        attachments: { type: "array", items: { type: "string" }, description: "첨부할 파일 id" },
      },
      required: ["kind", "body"],
    },
  },
] as const

export const MAIL_READ_NAMES = ["search_mail", "read_mail_thread", "draft_mail"] as const
export type MailReadName = (typeof MAIL_READ_NAMES)[number]
export const isMailTool = (name: string): name is MailReadName => (MAIL_READ_NAMES as readonly string[]).includes(name)

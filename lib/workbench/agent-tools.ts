// 옴니스 에이전트의 작업용 컴퓨터 도구 2개 — 다른 도구처럼 확인 카드 없이 바로 실행한다(2026-12-14 결정, mydocs/manual/workbench.md).
//   start_workbench  작업용 컴퓨터를 켜고 일을 넘긴다. 채팅에는 「작업용 컴퓨터를 켰습니다」 와 진행 기록이 이어진다
//   stop_workbench   도는 작업을 멈추고 그때까지 만든 파일을 받는다 — 사용자가 멈추라고 할 때
// 작업 1건 상한 · 「계속할까요」(옛 continue_workbench)는 없다. 한도는 사람별 월 예산 하나(service.ts).
// 둘 다 WORKBENCH_USER_IDS 에 든 사람에게만 보인다(lib/agent/tools.ts agentToolSpecs). 실행은 lib/agent/store.ts runTool.
import type { AgentToolSpec } from "@/lib/agent/tools"

export const WORKBENCH_TOOLS = ["start_workbench", "stop_workbench"] as const
export type WorkbenchTool = (typeof WORKBENCH_TOOLS)[number]
export const isWorkbenchTool = (n: string): n is WorkbenchTool => (WORKBENCH_TOOLS as readonly string[]).includes(n)

export const WORKBENCH_TOOL_SPECS: AgentToolSpec[] = [
  {
    name: "start_workbench",
    description:
      "작업용 컴퓨터(리눅스 · LibreOffice · python-pptx · pypdf · 한글 글꼴)를 켜고 일을 넘긴다. 부르면 바로 시작한다(확인 카드 없음). " +
      "여러 자료를 모아 PDF · PPT · 표를 만들거나, 파일을 바꾸고 합치고 렌더해 확인해야 하는 일처럼 필요하다고 판단하면 쓴다. " +
      "질문 · 검색 · 짧은 기록 · 단순한 docx/xlsx/pptx 한 장은 직접 하거나 create_file 로 한다. " +
      "request 에는 사용자가 한 말 그대로와, 지금까지 옴니스에서 찾은 자료의 위치(업무 슬러그 · 파일 ID · 날짜)를 함께 적는다 — 작업용 컴퓨터도 옴니스를 읽을 수 있지만 같은 것을 다시 찾느라 시간이 든다. " +
      "개인정보(주민번호 · 연락처 · 지원자 서류)와 기밀은 넣지 않는다. 진행은 이 방에 한 줄씩, 결과 파일은 끝나면 이 방에 붙는다. " +
      "발송 · 기록 바꾸기 · NAS 저장은 작업용 컴퓨터가 하지 않고 요청만 남긴다. 한 사람에 한 작업씩이다.",
    schema: {
      type: "object",
      properties: {
        title: { type: "string", description: "작업 이름 한 줄(예: 「12/1 면접 지원자 묶음 PDF」)" },
        request: { type: "string", description: "작업용 컴퓨터에게 줄 지시 전체 — 사용자 말 그대로 + 찾은 자료 위치 + 결과 파일 모양" },
      },
      required: ["title", "request"],
    },
    risk: "run",
  },
  {
    name: "stop_workbench",
    description: "도는 작업용 컴퓨터 작업을 멈춘다. 그때까지 만든 파일은 이 방에 붙이고 세션을 지운다. 사용자가 「작업 멈춰」 처럼 멈추라고 할 때만 부른다.",
    schema: { type: "object", properties: {} },
    risk: "run",
  },
]

const str = (v: unknown) => (typeof v === "string" ? v.trim() : "")

export async function executeWorkbench(name: WorkbenchTool, args: Record<string, unknown>, ctx: { userId: string; roomId: string; runId: string }): Promise<{ ok: boolean; text: string }> {
  const svc = await import("./service")
  if (name === "start_workbench") {
    const title = str(args.title)
    const request = str(args.request)
    if (!request) return { ok: false, text: "맡길 일이 비었습니다" }
    return svc.startWorkbench({ request: title ? `# ${title}\n\n${request}` : request }, ctx)
  }
  return svc.stopWorkbench(ctx)
}

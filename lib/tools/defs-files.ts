// 묶음 7(#248) — 파일 · NAS. 내가 볼 수 있는 최근 파일, 시놀로지 NAS 폴더 열람 · 이름 찾기(search_nas) · 내용 읽기(read_nas_file),
// NAS 파일을 옴니스 첨부로 잇기. 데이터만 둔다.
// 실행은 lib/tools/plan-files.ts. 권한은 화면과 같다(파일은 visibleFileWhere, NAS 는 HADD Science 공유폴더 안만).
import { CONFIRM_PROP } from "./planned"

export const FILE_TOOLS = [
  {
    name: "list_files",
    description: "내가 볼 수 있는 최근 첨부 파일 50개(최근 것부터) — 화면의 파일 고르기와 같다. 내용은 read_file 에 파일 ID.",
    inputSchema: { type: "object", properties: {} },
  },
  {
    name: "browse_nas",
    description: "사내 시놀로지 NAS(HADD Science 공유폴더)의 폴더를 열거나 파일 정보를 본다 — 화면의 NAS 와 같다. 경로를 모르면 search_nas, 파일 내용은 read_nas_file.",
    inputSchema: { type: "object", properties: { path: { type: "string", description: "NAS 경로 — 예: /HADD Science/... (윈도 Z:\\ 경로도 된다)" } }, required: ["path"] },
  },
  {
    name: "search_nas",
    description: [
      "사내 NAS(HADD Science 공유폴더)에서 파일 · 폴더를 이름(부분 일치)으로 찾는다. 띄어 쓴 낱말은 모두 이름에 들어 있어야 한다.",
      "이름 색인(매일 갱신)에서 찾으니 오늘 올린 파일은 아직 없을 수 있다 — 그럴 땐 그 폴더를 browse_nas 로 연다. 내용은 read_nas_file.",
    ].join(" "),
    inputSchema: {
      type: "object",
      properties: {
        query: { type: "string", description: "이름에 든 낱말 — 예: 「사업계획서 2026」, 「뇌 오가노이드 PCT」" },
        under: { type: "string", description: "이 폴더 아래만 — 예: /HADD Science/(2026) 예비 지원과제" },
        kind: { type: "string", enum: ["file", "dir"], description: "파일만 · 폴더만. 생략하면 둘 다" },
        limit: { type: "integer", description: "기본 30, 최대 100" },
      },
      required: ["query"],
    },
  },
  {
    name: "read_nas_file",
    description: [
      "NAS 파일의 내용을 바로 읽는다(첨부로 잇지 않는다, 읽기만). 텍스트 · PDF · 엑셀(시트별 CSV) · 워드(docx). 20MB 까지.",
      "한 번에 2만 자 — 더 있으면 머리에 적힌 from 으로 이어 읽는다. 한글(hwp)·이미지는 아직 못 읽는다.",
    ].join(" "),
    inputSchema: {
      type: "object",
      properties: {
        path: { type: "string", description: "NAS 파일 경로 — search_nas · browse_nas 가 돌려준 것" },
        from: { type: "integer", description: "이어 읽을 글자 위치(앞 결과 머리의 from=…). 생략하면 처음부터" },
      },
      required: ["path"],
    },
  },
  {
    name: "link_nas_file",
    description: "NAS 파일을 옴니스 첨부로 잇는다(복사하지 않는다) — 화면의 「NAS 파일 연결」 과 같다. 돌려받은 파일 ID 를 post_message 의 files 에 넣거나 read_file 로 읽는다. private=true 면 나만 보는 파일(단톡방 · 1:1 에 붙일 때).",
    inputSchema: {
      type: "object",
      properties: { path: { type: "string" }, private: { type: "boolean" }, confirm: CONFIRM_PROP },
      required: ["path"],
    },
  },
] as const

export const FILE_READ_NAMES = ["list_files", "browse_nas", "search_nas", "read_nas_file"] as const
export type FileReadName = (typeof FILE_READ_NAMES)[number]
export type FileWriteName = Exclude<(typeof FILE_TOOLS)[number]["name"], FileReadName>

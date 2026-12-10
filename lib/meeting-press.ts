// 회의록 → 홈페이지 기사(뉴스) 초안의 연결 지점(2026-12-10). 지금은 아무것도 만들지 않는다.
// 기사화(pressPlan = "planned")를 고른 회의록이 저장되면 createMeetingNote(lib/meeting-notes.ts)가 onMeetingPressPlanned 를 부른다.
// 기사 초안을 자동으로 만들 때는 이 함수 안에서 meetingPressSeed 로 씨앗을 만들어 lib/website-posts.ts savePost(초안 · 비공개)로 넘기면 된다.
// 기사화 여부를 나중에 바꾸는 길(수정 화면 · 도구)이 생기면 그 길도 이 함수를 부른다.
import type { MeetingNoteInput } from "@/lib/schemas/meeting-note"

/** 기사 초안의 씨앗 — 회의록에서 기사로 옮길 값. 본문 · 사진은 겉 글(messageId)에 있다 */
export interface MeetingPressSeed {
  noteId: string
  messageId: string
  title: string
  date: string
  place: string | null
  orgText: string | null
}

export function meetingPressSeed(noteId: string, messageId: string, note: Pick<MeetingNoteInput, "title" | "date" | "place" | "orgText">): MeetingPressSeed {
  return { noteId, messageId, title: note.title, date: note.date, place: note.place, orgText: note.orgText }
}

/** 기사화로 고른 회의록이 저장됐다 — 연결 지점만. 실패해도 회의록 저장을 되돌리지 않게 부르는 쪽이 기다리지 않아도 된다 */
export async function onMeetingPressPlanned(seed: MeetingPressSeed): Promise<void> {
  void seed
}

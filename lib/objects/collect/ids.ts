/** 글 하나에 실행 기록 한 줄 — id 가 글마다 하나라 같은 글을 두 요청이 처리하지 못한다(잠금) */
export const collectRunId = (messageId: string) => `collect-${messageId}`
/** 메일 하나에 실행 기록 한 줄 — 채팅 글 id 와 겹치지 않게 collect-mail- 로 시작한다 */
export const collectMailRunId = (mailMessageId: string) => `collect-mail-${mailMessageId}`
/** 카톡 이식 글 하나에 실행 기록 한 줄 — 채팅(collect-<글 id>) · 메일과 나눠 센다 */
export const collectKakaoRunId = (messageId: string) => `collect-kakao-${messageId}`

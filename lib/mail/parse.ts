// 원문 → 메일. 서버 전용.
import { simpleParser } from "mailparser"

/**
 * 본문의 cid: 이미지를 data: 로 넣지 않는다 — 큰 그림(2MB)이 HTML 을 400,000자 상한에서 잘랐다(2026-12-16, UID 3721).
 * 이미지는 스레드를 열 때 첨부 주소로 바꿔 그린다(lib/mail/inline-images.ts)
 */
export function parseMail(src: Buffer | string) {
  return simpleParser(src, { skipImageLinks: true })
}

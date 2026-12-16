import { test } from "node:test"
import assert from "node:assert/strict"
import { simpleParser } from "mailparser"
import nodemailer from "nodemailer"
import { attachmentMeta, dropDeadCid, isImageAttachment, needsReparse, resolveInlineImages, type StoredAttachment } from "./inline-images"
import { parseMail } from "./parse"
import { sanitizeMailHtml } from "./sanitize"

const at = (index: number, filename: string, size: number, contentType: string, cid: string | null, sum: string | null): StoredAttachment => ({ index, filename, size, contentType, cid, sum })
const url = (i: number) => `/api/mail/attachments/m1/${i}?inline=1`

test("이미지 첨부 — image/* 이거나 이미지 이름. SVG · PDF 는 아니다", () => {
  assert.equal(isImageAttachment({ filename: "image001.png", contentType: "image/png" }), true)
  assert.equal(isImageAttachment({ filename: "IMG_0001.HEIC", contentType: "application/octet-stream" }), true)
  assert.equal(isImageAttachment({ filename: "logo.svg", contentType: "image/svg+xml" }), false)
  assert.equal(isImageAttachment({ filename: "발주서.pdf", contentType: "application/pdf" }), false)
})

test("본문이 cid 로 부른 그림은 본문 자리에 그리고 첨부에서 뺀다 — 같은 내용의 사본(전달이 다시 붙인 것)도 뺀다", () => {
  // UID 3721 꼴: 서명 그림 넷이 본문(cid)에 있고, 같은 넷이 한 벌 더 붙어 있다
  const list = [
    at(0, "image001.png", 16571, "image/png", "image001.png@01DC", "a"),
    at(1, "image002.png", 11300, "image/png", "image002.png@01DC", "b"),
    at(2, "image003.png", 2122153, "image/png", null, "c"),
    at(3, "image004.jpg", 823, "image/jpeg", null, "d"),
    at(4, "image003.png", 2122153, "image/png", null, "c"),
    at(5, "image001.png", 16571, "image/png", null, "a"),
    at(6, "image002.png", 11300, "image/png", null, "b"),
    at(7, "image004.jpg", 823, "image/jpeg", null, "d"),
    at(8, "견적서.pdf", 2048, "application/pdf", null, "e"),
  ]
  const r = resolveInlineImages('<p>서명</p><img src="cid:image001.png@01DC"><img src="cid:IMAGE002.png@01DC">', null, list, url)
  assert.equal(r.html, `<p>서명</p><img src="${url(0)}"><img src="${url(1)}">`)
  assert.deepEqual(r.attachments.map((a) => a.index), [2, 3, 8])
})

test("인용 HTML 의 cid 도 바꾼다 · 찾지 못한 cid 그림은 지운다 · 해시가 없는 예전 줄은 이름 · 크기로 한 번만", () => {
  const list = [at(0, "a.png", 10, "image/png", "x@y", "s")]
  const r = resolveInlineImages(null, '<img src="cid:x@y"><img src="cid:gone@y">', list, url)
  assert.equal(dropDeadCid(r.htmlQuoted), `<img src="${url(0)}">`)
  const old = [{ index: 0, filename: "p.png", size: 5, contentType: "image/png" }, { index: 1, filename: "p.png", size: 5, contentType: "image/png" }] as StoredAttachment[]
  assert.deepEqual(resolveInlineImages(null, null, old, url).attachments.map((a) => a.index), [0])
  assert.equal(needsReparse(old), true)
  assert.equal(needsReparse(list), false)
  assert.equal(needsReparse([]), false)
})

test("원문 → cid 는 HTML 에 그대로 남고(data: 로 넣지 않는다), 첨부마다 cid · 해시가 남는다. 정리(sanitize)를 거쳐도 cid 가 산다", async () => {
  const png = Buffer.from("iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mNk+M9QDwADhgGAWjR9awAAAABJRU5ErkJggg==", "base64")
  const t = nodemailer.createTransport({ streamTransport: true, buffer: true })
  const raw = (await t.sendMail({
    from: "a@x.example", to: "b@x.example", subject: "s",
    html: '<p>안녕</p><img src="cid:logo@x" width="80" height="20">',
    attachments: [
      { filename: "logo.png", content: png, contentType: "image/png", cid: "logo@x" },
      { filename: "logo.png", content: png, contentType: "image/png" },
    ],
  })).message as Buffer
  const p = await parseMail(raw)
  assert.match(p.html as string, /cid:logo@x/)
  assert.doesNotMatch(p.html as string, /data:image/)
  const meta = attachmentMeta(p.attachments)
  assert.equal(meta[0].cid, "logo@x")
  assert.equal(meta[0].sum, meta[1].sum)
  const clean = sanitizeMailHtml(p.html as string)
  assert.match(clean, /src="cid:logo@x"/)
  assert.match(clean, /loading="lazy"/)
  const r = resolveInlineImages(clean, null, meta, url)
  assert.match(r.html!, /src="\/api\/mail\/attachments\/m1\/0\?inline=1"/)
  assert.equal(r.attachments.length, 0)
  // 예전 방식(simpleParser 기본)은 그림을 HTML 에 넣었다 — 큰 그림이면 HTML 이 잘렸다
  assert.match((await simpleParser(raw)).html as string, /data:image\/png/)
})

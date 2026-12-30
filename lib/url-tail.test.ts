import assert from "node:assert/strict"
import test from "node:test"

import { trimUrlTail } from "./url-tail"

test("괄호 안 주소 뒤에 붙은 조사는 링크가 아니다", () => {
  assert.equal(trimUrlTail("https://haddscience.com/admin)에"), "https://haddscience.com/admin")
  assert.equal(trimUrlTail("https://a.com/x)에서,"), "https://a.com/x")
})

test("주소에 바로 붙은 조사 · 문장부호를 뗀다", () => {
  assert.equal(trimUrlTail("https://a.com/admin에서"), "https://a.com/admin")
  assert.equal(trimUrlTail("https://a.com/admin/로."), "https://a.com/admin/")
  assert.equal(trimUrlTail("https://a.com/x?y=1입니다."), "https://a.com/x?y=1")
  assert.equal(trimUrlTail("https://a.com/x."), "https://a.com/x")
})

test("주소의 일부인 괄호 · 한글 경로는 남긴다", () => {
  assert.equal(trimUrlTail("https://ko.wikipedia.org/wiki/X_(Y)"), "https://ko.wikipedia.org/wiki/X_(Y)")
  assert.equal(trimUrlTail("https://ko.wikipedia.org/wiki/X_(Y))에"), "https://ko.wikipedia.org/wiki/X_(Y)")
  assert.equal(trimUrlTail("https://ko.wikipedia.org/wiki/오가노이드"), "https://ko.wikipedia.org/wiki/오가노이드")
  assert.equal(trimUrlTail("https://omnis.haddscience.com/chat/a#m-b"), "https://omnis.haddscience.com/chat/a#m-b")
})

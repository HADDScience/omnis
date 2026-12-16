// 메일 HTML 정리 — 스크립트 · 스타일 · 이벤트 속성 · 폼 · iframe 을 걷고, 글 모양 태그와 링크 · 표 · 이미지만 남긴다.
// 인라인 style 도 걷는다 — 메일의 색 · 글꼴이 옴니스 화면을 덮지 않게. 링크는 새 창으로 연다.
import sanitizeHtml from "sanitize-html"

export function sanitizeMailHtml(html: string): string {
  return sanitizeHtml(html, {
    allowedTags: [
      "p", "br", "div", "span", "b", "strong", "i", "em", "u", "s", "strike", "sub", "sup", "small",
      "h1", "h2", "h3", "h4", "h5", "h6", "ul", "ol", "li", "blockquote", "pre", "code", "hr",
      "a", "img", "table", "thead", "tbody", "tfoot", "tr", "td", "th", "caption", "font", "center",
    ],
    allowedAttributes: {
      a: ["href", "title", "target", "rel"],
      img: ["src", "alt", "width", "height", "loading", "decoding"],
      td: ["colspan", "rowspan"],
      th: ["colspan", "rowspan"],
    },
    allowedSchemes: ["http", "https", "mailto", "tel"],
    // cid: — 본문 안 이미지. 스레드를 열 때 첨부 주소로 바꾼다(lib/mail/inline-images.ts)
    allowedSchemesByTag: { img: ["https", "data", "cid"] },
    allowProtocolRelative: false,
    transformTags: {
      a: (tagName, attribs) => ({ tagName, attribs: { ...attribs, target: "_blank", rel: "noopener noreferrer nofollow" } }),
      // 그림은 화면에 들어올 때 받는다
      img: (tagName, attribs) => ({ tagName, attribs: { ...attribs, loading: "lazy", decoding: "async" } }),
    },
    // 걷는 태그의 글자도 버린다(스크립트 · 스타일 본문이 글로 남지 않게)
    nonTextTags: ["style", "script", "textarea", "option", "noscript", "title", "head"],
  })
}

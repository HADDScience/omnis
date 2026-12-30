// 글 속 주소가 어디서 끝나는지 정한다 — 말풍선(message-list)과 서랍의 링크 모음(room-drawer)이 같이 쓴다.
// 한국어는 주소 뒤에 말을 붙여 쓴다: 「(https://a.com/admin)에」 「https://a.com/admin에서」. 공백만으로는 끊을 수 없다.

const PUNCT = /[.,;:!?。、」』）\]}"']+$/u
/** 주소의 영문 · 숫자 · / 바로 뒤에 붙은 조사. 한글로 된 경로(…/wiki/한글)는 앞이 / 라도 조사와 똑같은 낱말이 아니면 남는다 */
const JOSA = /(?<=[A-Za-z0-9_=&%#-]|[A-Za-z0-9]\/)(?:에서는|에서도|에서|에는|에도|에|으로|로|을|를|은|는|이|가|와|과|의|도|입니다|이에요|예요)$/u

/** 짝이 없는 닫는 괄호부터는 주소가 아니다 */
function cutAtUnpairedClose(s: string): string {
  let open = 0
  for (let i = 0; i < s.length; i++) {
    if (s[i] === "(") open++
    else if (s[i] === ")" && --open < 0) return s.slice(0, i)
  }
  return s
}

/** 공백 전까지 잡은 토큰에서 주소만 남긴다 */
export function trimUrlTail(token: string): string {
  let url = cutAtUnpairedClose(token)
  for (let prev = ""; prev !== url; ) {
    prev = url
    url = url.replace(PUNCT, "").replace(JOSA, "")
  }
  return url
}

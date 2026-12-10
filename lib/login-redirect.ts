import { headers } from "next/headers"
import { redirect } from "next/navigation"
import { INTERN_HOME } from "@/lib/access/intern-policy"
import { authWithIntern } from "@/lib/auth"
import { RETURN_HEADER, loginPath } from "@/lib/login-return"

/**
 * 로그인 화면으로 보낸다 — 원래 주소(프록시가 RETURN_HEADER 에 실어 둔 것)를 callbackUrl 로 싣는다.
 * 쿠키가 없으면 프록시가 먼저 307 로 보내므로, 여기는 쿠키는 있지만 세션이 끝난 경우의 길이다.
 *
 * 인턴은 auth() 가 세션을 없는 것으로 돌려줘서(기본 거부) 인턴에게 닫힌 화면도 이 길로 온다. 인턴은 로그인한 사람이니
 * 로그인 화면이 아니라 인턴 첫 화면으로 보낸다 — 로그인 화면으로 보내면 방금 로그인한 사람이 다시 로그인하게 된다
 * (2026-12-10 운영: 초대 가입 뒤 사용 안내가 /calendar 로 옮겨 가자 로그인 화면이 떴다)
 */
export async function redirectToLogin(): Promise<never> {
  const session = await authWithIntern()
  if ((session?.user as { role?: string } | undefined)?.role === "INTERN") redirect(INTERN_HOME)
  const h = await headers()
  redirect(loginPath(h.get(RETURN_HEADER)))
}

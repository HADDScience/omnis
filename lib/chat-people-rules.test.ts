/**
 * 사람끼리 대화(5단계) 규칙. 실행: pnpm test:unit
 */
import { test } from "node:test"
import assert from "node:assert/strict"
import { defaultGroupName, dmKeyOf, groupFaceNames, omnisFaceNames, isSelfDmKey, SELF_ROOM_TITLE, selfDmKeyOf, mentionedMembers, peopleRoomTitle, planPeopleRoom, PEOPLE_PICK_MAX, PEOPLE_ROOM_NAME_MAX } from "./chat-people-rules"

const active = new Set(["me", "a", "b", "c"])

test("1:1 열쇠는 순서와 상관없이 같다 — 같은 두 사람의 방이 하나뿐이게", () => {
  assert.equal(dmKeyOf("a", "b"), dmKeyOf("b", "a"))
  assert.notEqual(dmKeyOf("a", "b"), dmKeyOf("a", "c"))
})

test("1명을 고르면 1:1, 2명 이상이면 단톡방(나를 넣어서)", () => {
  assert.deepEqual(planPeopleRoom("me", ["a"], active), { kind: "DM", otherId: "a" })
  assert.deepEqual(planPeopleRoom("me", ["a", "b"], active), { kind: "GROUP", memberIds: ["me", "a", "b"] })
})

test("나 자신 · 중복은 뺀다 — 나와 a 를 고르면 a 와의 1:1", () => {
  assert.deepEqual(planPeopleRoom("me", ["me", "a", "a"], active), { kind: "DM", otherId: "a" })
})

test("거부되어야 하는 경우 — 아무도 안 고름 · 나만 고름 · 없는 사람 · 상한 초과", () => {
  assert.ok("error" in planPeopleRoom("me", [], active))
  assert.ok("error" in planPeopleRoom("me", ["me"], active))
  assert.ok("error" in planPeopleRoom("me", ["a", "system"], active), "시스템 계정 · 퇴사자는 고를 수 없다")
  const many = Array.from({ length: PEOPLE_PICK_MAX + 1 }, (_, i) => `u${i}`)
  assert.ok("error" in planPeopleRoom("me", many, new Set(many)))
})

test("단톡방 기본 이름은 참여자 이름을 잇고 나는 맨 뒤 · 길면 「외 N명」", () => {
  assert.equal(defaultGroupName(["김아리", "윤훈"], "정우창"), "김아리, 윤훈, 정우창")
  const long = defaultGroupName(Array.from({ length: 12 }, (_, i) => `구성원${i + 1}`), "정우창")
  assert.ok(long.length <= PEOPLE_ROOM_NAME_MAX, long)
  assert.match(long, /외 \d+명$/)
})

test("1:1 이름은 보는 사람마다 상대 이름 · 단톡방은 저장한 이름", () => {
  const members = [{ id: "me", name: "정우창" }, { id: "a", name: "김아리" }]
  assert.equal(peopleRoomTitle({ kind: "DM", name: "정우창, 김아리" }, members, "me"), "김아리")
  assert.equal(peopleRoomTitle({ kind: "DM", name: "정우창, 김아리" }, members, "a"), "정우창")
  assert.equal(peopleRoomTitle({ kind: "GROUP", name: "견적팀" }, members, "me"), "견적팀")
})

test("나와의 대화 — 열쇠가 나:나 이고, 다른 사람의 1:1 로 읽히지 않는다", () => {
  assert.equal(isSelfDmKey(selfDmKeyOf("me")), true)
  assert.equal(isSelfDmKey(dmKeyOf("me", "a")), false)
  assert.equal(isSelfDmKey(null), false)
  assert.notEqual(selfDmKeyOf("me"), selfDmKeyOf("a"))
  const me = [{ id: "me", name: "정우창" }]
  assert.equal(peopleRoomTitle({ kind: "DM", name: "x", dmKey: selfDmKeyOf("me") }, me, "me"), SELF_ROOM_TITLE)
  // 상대 계정이 지워져 참여자가 나만 남은 1:1 은 나와의 대화가 아니다
  assert.equal(peopleRoomTitle({ kind: "DM", name: "정우창, 김아리", dmKey: dmKeyOf("me", "gone") }, me, "me"), "정우창, 김아리")
})

test("나를 골라도 1:1 · 단톡방 계획에 들어가지 않는다 — 나와의 대화는 따로 연다", () => {
  assert.deepEqual(planPeopleRoom("me", ["me"], active), { error: "대화할 사람을 한 명 이상 골라 주세요" })
})

test("멘션 알림은 그 방 참여자에게만 — 방 밖 사람 · 나 자신은 받지 않는다", () => {
  const members = [{ id: "me", name: "정우창" }, { id: "a", name: "김아리" }]
  assert.deepEqual(mentionedMembers("@김아리 확인 부탁", members, "me"), ["a"])
  assert.deepEqual(mentionedMembers("@윤훈 이것 좀", members, "me"), [], "참여자가 아니면 이름이 맞아도 받지 않는다 (거부되어야 하는 경우)")
  assert.deepEqual(mentionedMembers("@정우창 메모", members, "me"), [], "나 자신에게는 보내지 않는다")
  assert.deepEqual(mentionedMembers("@김아리님 @김아리 두 번", members, "me"), ["a"], "같은 사람은 한 번")
})

test("이름이 겹치면 긴 이름부터 — 「@김철수」 를 「김철」 로 잡지 않는다", () => {
  const members = [{ id: "me", name: "나" }, { id: "s", name: "김철" }, { id: "l", name: "김철수" }]
  assert.deepEqual(mentionedMembers("@김철수 확인", members, "me"), ["l"])
  assert.deepEqual(mentionedMembers("@김철 확인", members, "me"), ["s"])
})

test("groupFaceNames — 나를 빼고 들어온 순으로 둘만", () => {
  const members = [
    { id: "me", name: "나" },
    { id: "a", name: "갑" },
    { id: "b", name: "을" },
    { id: "c", name: "병" },
  ]
  assert.deepEqual(groupFaceNames(members, "me"), ["갑", "을"])
  // 나만 남았거나 한 명만 남은 방은 그만큼만 — 없는 이름을 만들지 않는다
  assert.deepEqual(groupFaceNames(members.slice(0, 2), "me"), ["갑"])
  assert.deepEqual(groupFaceNames(members.slice(0, 1), "me"), [])
})

test("여럿이 쓰는 옴니스 방의 얼굴 — 주인이 먼저, 내가 주인이면 먼저 들어온 사람, 혼자면 없다", () => {
  const me = { id: "me", name: "나" }
  const a = { id: "a", name: "가" }
  const b = { id: "b", name: "나나" }
  assert.deepEqual(omnisFaceNames([a, me, b], "me", "b"), { faceNames: ["나나"] })
  assert.deepEqual(omnisFaceNames([me, a, b], "me", "me"), { faceNames: ["가"] })
  assert.deepEqual(omnisFaceNames([me], "me", "me"), {})
  assert.deepEqual(omnisFaceNames([me, a], "me", null), { faceNames: ["가"] })
})

test("방 이름 바꾼 안내 — 누가 · 무엇으로", async () => {
  const { renameNotice } = await import("./chat-people-rules")
  assert.equal(renameNotice("정우창", "판넬 준비방"), "정우창 님이 방 이름을 「판넬 준비방」(으)로 바꿨습니다")
})

test("「사람과 대화」 요청 — userIds 와 self 중 하나, 첫 글은 글이나 파일 중 하나는 있어야", async () => {
  const { CreatePeopleRoomSchema, RenamePeopleRoomSchema } = await import("./schemas/chat-room")
  assert.equal(CreatePeopleRoomSchema.safeParse({ userIds: ["a"] }).success, true)
  assert.equal(CreatePeopleRoomSchema.safeParse({ self: true }).success, true)
  assert.equal(CreatePeopleRoomSchema.safeParse({}).success, false)
  assert.equal(CreatePeopleRoomSchema.safeParse({ self: true, userIds: ["a"] }).success, false)
  assert.equal(CreatePeopleRoomSchema.safeParse({ userIds: ["a"], message: { content: "안녕" } }).success, true)
  assert.equal(CreatePeopleRoomSchema.safeParse({ userIds: ["a"], message: { content: "   " } }).success, false)
  assert.equal(CreatePeopleRoomSchema.safeParse({ userIds: ["a"], message: { content: "", fileIds: ["0b3f7f9e-6c1a-4f53-9d55-1b5f0c1c2d3e"] } }).success, true)
  assert.equal(CreatePeopleRoomSchema.safeParse({ userIds: ["a"], message: { content: "가".repeat(4001) } }).success, false)
  // 이름을 비우면 참여자 이름 나열로 돌아간다 — 빈 이름도 받는다
  assert.equal(RenamePeopleRoomSchema.safeParse({ name: "" }).success, true)
  assert.equal(RenamePeopleRoomSchema.safeParse({ name: "가".repeat(41) }).success, false)
})

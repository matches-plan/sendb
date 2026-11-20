import assert from "node:assert/strict";
import { test } from "node:test";
import {
    CALL_RESULTS, CONNECTED_RESULTS, DEFAULT_RULES, EMPTY_MAIL, businessDueAt, conditionMatches, definitionMatches, fillVariables, isBusinessTime, matchedSince,
    ruleInputSchema, textToHtml, unfilledPlaceholder, type ProspectProfile,
} from "./rules";

const call = { type: "call" as const, dueDays: 1, findPhone: false, script: "" };
const now = new Date("2026-11-19T03:00:00Z"); // 목 12시 (한국)
const daysAgo = (d: number) => new Date(now.getTime() - d * 86_400_000).toISOString();
const profile = (patch: Partial<ProspectProfile> = {}): ProspectProfile => ({
    recordId: 1, workspaceId: 8, email: "a@b.com", company: "샌드비", person: "김주희", recordPhone: "",
    firstVisitAt: daysAgo(1), lastVisitAt: daysAgo(1), visits: 1, pageviews: 1, seconds: 30,
    visitTimes: [daysAgo(1)], pages: [{ path: "/", title: "홈", views: 1 }], mail: EMPTY_MAIL, appliedAt: null, journeyTier: null, ...patch,
});

test("조건: 페이지는 주소·제목·구역 이름으로 센다", () => {
    const p = profile({ pages: [{ path: "#service-pricing", title: "", views: 2 }, { path: "/plan", title: "요금 안내", views: 1 }] });
    assert.equal(conditionMatches({ type: "page", match: "pricing", min: 2 }, p, now), true);
    assert.equal(conditionMatches({ type: "page", match: "요금", min: 2 }, p, now), false);
});

test("조건: 오랜만에 다시 옴은 최근 방문 전에 긴 공백이 있어야 한다", () => {
    const c = { type: "returned" as const, gapDays: 30, withinDays: 3 };
    assert.equal(conditionMatches(c, profile({ visitTimes: [daysAgo(50), daysAgo(1)] }), now), true);
    assert.equal(conditionMatches(c, profile({ visitTimes: [daysAgo(10), daysAgo(1)] }), now), false);
    assert.equal(conditionMatches(c, profile({ visitTimes: [daysAgo(50), daysAgo(5)] }), now), false);
});

test("조건: 메일 열람·클릭 N번과 자동 메일 안 열어봄", () => {
    const mail = { ...EMPTY_MAIL, autoSent: 1, autoOpens: 2, coldOpens: 1, coldClicks: 1, lastAutoAt: daysAgo(4), lastAutoOpened: false };
    const p = profile({ mail });
    assert.equal(conditionMatches({ type: "opened", source: "auto", min: 2 }, p, now), true);
    assert.equal(conditionMatches({ type: "opened", source: "cold", min: 2 }, p, now), false);
    assert.equal(conditionMatches({ type: "opened", source: "all", min: 3 }, p, now), true);
    assert.equal(conditionMatches({ type: "clicked", source: "auto", min: 1 }, p, now), false);
    assert.equal(conditionMatches({ type: "unopened", days: 3 }, p, now), true);
    assert.equal(conditionMatches({ type: "unopened", days: 5 }, p, now), false);
    assert.equal(conditionMatches({ type: "unopened", days: 3 }, profile({ mail: { ...mail, lastAutoOpened: true } }), now), false);
});

test("조건 묶기: 모두 / 하나라도", () => {
    const conditions = [{ type: "visits" as const, min: 3 }, { type: "page" as const, match: "가격", min: 2 }];
    const p = profile({ visits: 1, pages: [{ path: "/p", title: "가격 안내", views: 2 }] });
    assert.equal(definitionMatches({ match: "all", conditions, actions: [call] }, p, now), false);
    assert.equal(definitionMatches({ match: "any", conditions, actions: [call] }, p, now), true);
});

test("켤 때 이미 맞던 기업 판정: 시간이 지나 맞는 조건은 마지막 방문 + N일", () => {
    const d = { match: "all" as const, conditions: [{ type: "inactive" as const, minDays: 14 }], actions: [call] };
    assert.equal(matchedSince(d, profile({ lastVisitAt: daysAgo(20) }), now), Date.parse(daysAgo(6)));
});

test("규칙은 마지막 자동 메일 후 간격이 없으면 저장하지 않는다", () => {
    const base = DEFAULT_RULES[1];
    assert.equal(ruleInputSchema.safeParse({ ...base, minGapDays: undefined }).success, false);
    assert.equal(ruleInputSchema.safeParse({ ...base, minGapDays: "" }).success, false);
    for (const r of DEFAULT_RULES) assert.equal(ruleInputSchema.safeParse(r).success, true, r.name);
});

test("빈자리·고르지 않은 혜택이 남은 메일은 켜지 않는다", () => {
    const email = (body: string, benefitId?: string) => ({ match: "all" as const, conditions: [{ type: "visits" as const, min: 2 }], actions: [{ type: "email" as const, format: "text" as const, subject: "안내", body, benefitId }] });
    assert.match(unfilledPlaceholder(email("혜택: [혜택 내용]"))!, /\[혜택 내용\]/);
    assert.match(unfilledPlaceholder(email("혜택: {{혜택}}"))!, /혜택을 골라야/);
    assert.equal(unfilledPlaceholder(email("혜택: {{혜택}}", "b1"), [{ id: "b1", text: "20% 할인" }]), null);
    assert.match(unfilledPlaceholder(email("혜택: {{혜택}}", "gone"), [{ id: "b1", text: "20% 할인" }])!, /지워졌어요/);
    for (const r of DEFAULT_RULES) assert.equal(unfilledPlaceholder(r.definition), null);
});

test("발송 시간·전화 기한은 한국 평일 기준", () => {
    assert.equal(isBusinessTime(now), true);
    assert.equal(isBusinessTime(new Date("2026-11-21T03:00:00Z")), false); // 토
    assert.equal(isBusinessTime(new Date("2026-11-19T10:00:00Z")), false); // 목 19시
    assert.equal(businessDueAt(new Date("2026-11-20T03:00:00Z"), 1).toISOString(), "2026-11-23T09:00:00.000Z"); // 금 → 월 18시
    assert.equal(businessDueAt(now, 0).toISOString(), "2026-11-19T09:00:00.000Z");
});

test("메일 칸 채우기와 본문 변환", () => {
    assert.equal(fillVariables("{{담당자}}님, {{회사}} {{혜택}}", profile(), "20% 할인"), "김주희님, 샌드비 20% 할인");
    assert.equal(fillVariables("{{담당자}}님", profile({ person: "" })), "담당자님");
    assert.equal(textToHtml("안녕 <b>\n둘째\n\n문단"), "<p>안녕 &lt;b&gt;<br>둘째</p><p>문단</p>");
});

test("전화 결과: 통화된 것만 전화 규칙 성과로 센다", () => {
    assert.deepEqual(CONNECTED_RESULTS, ["interested", "later", "not_interested"]);
    assert.equal(CALL_RESULTS.no_answer.connected, false);
});

// MCP 도구 목록·사용설명서가 서로 맞는지 (실제 DB 없음 — 모듈만 읽는다)
import { test } from "node:test";
import assert from "node:assert/strict";
import { isolateEnv } from "../auth-fake-db.test-helper";

async function load(t: Parameters<typeof isolateEnv>[0]) {
    isolateEnv(t);
    const tools = await import("./tools");
    const guide = await import("./guide");
    return { ...tools, ...guide };
}

test("도구 이름은 겹치지 않고 모두 처리기가 있다", async (t) => {
    const { TOOL_DEFINITIONS, createMcpToolHandlers } = await load(t);
    const names = TOOL_DEFINITIONS.map((d) => d.name);
    assert.equal(new Set(names).size, names.length);
    const handlers = createMcpToolHandlers();
    assert.deepEqual(names.filter((n) => !handlers[n]), []);
    assert.deepEqual(Object.keys(handlers).filter((n) => !names.includes(n)), []);
});

test("도구 설명은 한국어로 있고 inputSchema는 object다", async (t) => {
    const { TOOL_DEFINITIONS } = await load(t);
    for (const d of TOOL_DEFINITIONS) {
        assert.ok(d.description && /[가-힣]/.test(d.description), d.name);
        assert.equal(d.inputSchema.type, "object", d.name);
    }
});

test("사용설명서가 가리키는 도구는 모두 실제로 있다", async (t) => {
    const { TOOL_DEFINITIONS, GUIDE_TOPICS, SERVER_INSTRUCTIONS } = await load(t);
    const names = new Set(TOOL_DEFINITIONS.map((d) => d.name));
    const text = [...Object.values(GUIDE_TOPICS), SERVER_INSTRUCTIONS].join("\n");
    const mentioned = new Set([...text.matchAll(/\b([a-z]+(?:_[a-z]+)+)\b/g)].map((m) => m[1]));
    const { CUSTOMER_EVENT_TYPES } = await import("./customer-tools");
    const notTools = new Set(["record_id", "on_update", "on_create", "subscription_paid", "backoffice-lab-db", ...Object.keys(CUSTOMER_EVENT_TYPES)]);
    const missing = [...mentioned].filter((n) => !names.has(n) && !notTools.has(n));
    assert.deepEqual(missing, []);
});

test("발송·켜기·공개를 하는 도구 이름은 없다 (MCP는 초안까지만)", async (t) => {
    const { TOOL_DEFINITIONS } = await load(t);
    const risky = TOOL_DEFINITIONS.map((d) => d.name).filter((n) => /^(send|enable|publish|activate)_/.test(n));
    assert.deepEqual(risky, []);
});

test("시간대 없는 날짜·시각은 한국 시간으로 읽는다", async (t) => {
    isolateEnv(t);
    const { parseKst, likeEscape } = await import("./scope");
    assert.equal(parseKst("2026-12-05")?.toISOString(), "2026-12-05T00:00:00.000Z");
    assert.equal(parseKst("2026-12-05T20:00")?.toISOString(), "2026-12-05T11:00:00.000Z");
    assert.equal(parseKst("2026-12-05 14:10:30")?.toISOString(), "2026-12-05T05:10:30.000Z");
    assert.equal(parseKst("2026-12-05T20:00:00Z")?.toISOString(), "2026-12-05T20:00:00.000Z");
    assert.equal(parseKst("내일"), null);
    assert.equal(likeEscape("50%_off"), "50\\%\\_off");
});

test("통화 댓글의 #태그 줄을 읽는다", async (t) => {
    isolateEnv(t);
    const { parseTagLine } = await import("./lead-tools");
    assert.deepEqual(parseTagLine("요약\n\n#태그 결과:관심 있음 | 거절:가격,시기 아님 | 다른니즈:백오피스랩"), {
        결과: ["관심 있음"], 거절: ["가격", "시기 아님"], 다른니즈: ["백오피스랩"],
    });
    assert.equal(parseTagLine("태그 없는 댓글"), null);
});

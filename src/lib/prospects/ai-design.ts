/**
 * AI 추천 — 지금 켜진 규칙과 예전 실험 결과를 보고 끌 규칙·다시 켤 규칙·추가할 규칙을 추천하고,
 * 판정이 난 규칙의 가설 판단을 쓴다. 새 규칙은 늘 ruleInputSchema로 검증한다.
 */
import { getAiClient, type AiClient } from "../ai/client";
import { callClaudeJson } from "../ai/claude";
import { checkTokenQuota, logAiUsage, updateTokenUsage } from "../ai/quota";
import { ruleInputSchema, type ProspectBenefit, type ProspectRuleInput } from "./rules";

export class ProspectAiError extends Error {
    constructor(message: string, public status = 400) {
        super(message);
    }
}

const DESIGN_MODEL = "claude-sonnet-5-5";
function designClient(): AiClient | null {
    const base = getAiClient();
    return base?.provider === "claude" ? { ...base, model: process.env.PROSPECT_AI_MODEL || DESIGN_MODEL } : base;
}

async function ask(orgId: string, userId: string | null, purpose: string, system: string, user: string) {
    const quota = await checkTokenQuota(orgId);
    if (!quota.allowed) throw new ProspectAiError("이번 달 AI 사용량을 모두 썼어요.", 429);
    const client = designClient();
    if (!client || client.provider !== "claude") throw new ProspectAiError("AI 서비스를 사용할 수 없어요.", 503);
    const { content, usage } = await callClaudeJson(client, system, user);
    await updateTokenUsage(orgId, usage.promptTokens + usage.completionTokens);
    await logAiUsage({ orgId, userId, provider: client.provider, model: client.model, ...usage, purpose });
    const start = content.indexOf("{"), end = content.lastIndexOf("}");
    try {
        return JSON.parse(content.slice(start, end + 1)) as Record<string, unknown>;
    } catch {
        throw new ProspectAiError("AI 답을 읽지 못했어요. 다시 시도해 주세요.", 502);
    }
}

const RULE_GUIDE = `규칙 하나 = { "name", "hypothesis", "minGapDays", "definition": { "match": "all"|"any", "conditions": [...], "actions": [...] } }

conditions (기업의 방문 기록으로 판정):
- {"type":"visits","min":N} — 방문 N회 이상
- {"type":"pageviews","min":N} — 페이지를 N개 이상 열어봄 (전체 페이지 조회 수)
- {"type":"page","match":"주소나 제목에 들어간 단어","min":N} — 그 페이지를 N번 이상 봄
- {"type":"duration","minSeconds":N} — 총 머문 시간 N초 이상 (3분이면 180)
- {"type":"inactive","minDays":N} — 마지막 방문 후 N일 지남
- {"type":"returned","gapDays":N,"withinDays":M} — N일 이상 안 오다가 최근 M일 안에 다시 옴
- {"type":"opened","source":"auto"|"cold"|"all","min":N} — 메일을 N번 이상 열어봄 (auto 자동화 메일, cold 콜드메일, all 둘 다)
- {"type":"clicked","source":"auto"|"cold"|"all","min":N} — 메일 링크를 N번 이상 누름
- {"type":"unopened","days":N} — 마지막 자동화 메일을 받고 N일 동안 안 열어봄

actions (순서대로 실행):
- {"type":"email","format":"text","subject":"제목","body":"본문 (일반 글, 줄바꿈 \\n, {{회사}} {{담당자}} {{혜택}} 사용 가능)","benefitId":"혜택 id (혜택을 줄 때만)"} — 정해 둔 문구 그대로 보내는 메일
- {"type":"aiEmail","prompt":"AI에게 줄 지시","benefitId":"혜택 id (혜택을 줄 때만)"} — 기업마다 방문 기록을 보고 AI가 따로 쓰는 메일
- {"type":"call","dueDays":N,"findPhone":true,"script":"통화 스크립트 ({{회사}} {{담당자}} 사용 가능)"} — 번호가 없으면 AI로 찾고, N영업일 안에 담당 직원이 전화하도록 전화할 곳에 올리고 구글 챗으로 알림. 스크립트는 첫 인사·물어볼 것·예상 답변 대응을 짧게
- {"type":"notify"} — 구글 챗으로 담당자에게 알림 (전화 없이 알리기만)

minGapDays (꼭 넣는다): 그 기업에 마지막 자동화 메일을 보낸 뒤 며칠이 지나야 이 규칙을 실행할지. 0~365.`;

const SYSTEM_RECOMMEND = `당신은 B2B 콜드메일 뒤 사이트에 들어왔지만 아직 신청하지 않은 기업(잠재리드)의 CRM 자동화를 운영하는 분석가입니다.
지금 켜진 규칙, 예전 규칙과 그 실험 결과(받은 곳과 일부러 안 보낸 비교군의 신청률·재방문·회신·수신거부, 판정, AI 판단, 담당자 분석 메모), 방문 데이터를 보고 세 가지를 추천합니다.
1) turnOff: 지금 켜져 있지만 끄는 게 나은 규칙 — 효과 없음으로 판정됐거나, 수신거부가 늘었거나, 더 나은 규칙과 겹치는 경우. 근거가 없으면 비워 둡니다.
2) turnOn: 지금 꺼져 있지만 다시 켜는 게 나은 규칙 — 예전에 효과 있음으로 판정됐던 규칙 등. 근거가 없으면 비워 둡니다.
3) add: 새로 추가해 볼 규칙 0~3개. 사용자 요청이 있으면 그 요청을 규칙으로 바꾸는 것을 가장 먼저 합니다. 이미 켜진 규칙과 겹치지 않게 합니다.
담당자 분석 메모가 있으면 그 생각을 가장 먼저 반영합니다. 각 추천에는 데이터 근거를 한 문장으로 적습니다.
우리가 가진 데이터는 방문 횟수, 본 페이지(주소·제목, 한 페이지짜리 사이트는 "#구역이름"), 머문 시간, 방문 시각, 메일 열람·클릭, 신청 여부뿐입니다. 이걸로 표현할 수 없는 요청(직원 수, 업종 등)은 unsupported에 이유와 함께 적습니다.
할인·혜택은 등록된 혜택 목록에서 골라 benefitId에 넣고 본문에 {{혜택}}을 씁니다. 맞는 혜택이 없으면 [혜택 내용] 자리만 두고 금액을 지어내지 않습니다.
메일은 한국어로 짧고 정중하게, 영업 티를 덜 내고 답장을 부르는 말로 씁니다. 여러 규칙이 한 기업에 연달아 걸릴 수 있으니 minGapDays를 너무 짧게 잡지 않습니다.

${RULE_GUIDE}

JSON 하나만 답합니다:
{"turnOff":[{"ruleId":번호,"reason":"..."}],"turnOn":[{"ruleId":번호,"reason":"..."}],"add":[{"rule":규칙,"reason":"..."}],"unsupported":[{"text":"요청","reason":"이유"}]}`;

export interface RecommendContext {
    prompt: string;
    benefits: ProspectBenefit[];
    topPages: { path: string; title: string; views: number }[];
    stats: { total: number; repeat: number; idle: number };
    rules: { id: number; enabled: boolean; builtin: boolean; name: string; hypothesis: string; conditions: string; actions: string; verdict: string; treat: string; hold: string; unsub: string; review: string; note: string }[];
}
export interface Recommendation {
    turnOff: { ruleId: number; reason: string }[];
    turnOn: { ruleId: number; reason: string }[];
    add: { rule: ProspectRuleInput; reason: string }[];
    unsupported: { text: string; reason: string }[];
}

export async function recommendRules(orgId: string, userId: string, ctx: RecommendContext): Promise<Recommendation> {
    const line = (r: RecommendContext["rules"][number]) => [
        `- [${r.id}] ${r.name}${r.builtin ? " (기존 방문 감사 메일)" : ""}: ${r.conditions} → ${r.actions}`,
        `  판정 ${r.verdict} | 받음 ${r.treat} · 안 받음 ${r.hold} · 수신거부 ${r.unsub}`,
        r.hypothesis ? `  가설: ${r.hypothesis}` : "", r.review ? `  AI 판단: ${r.review}` : "", r.note ? `  담당자 분석: ${r.note}` : "",
    ].filter(Boolean).join("\n");
    const user = [
        ctx.prompt.trim() ? `사용자 요청:\n${ctx.prompt.trim()}` : "사용자 요청: 없음 (데이터를 보고 추천)",
        `잠재리드 ${ctx.stats.total}곳 (방문 2회 이상 ${ctx.stats.repeat}곳, 30일 넘게 안 온 곳 ${ctx.stats.idle}곳)`,
        `등록된 혜택 (id · 내용):\n${ctx.benefits.map((b) => `${b.id} · ${b.text}`).join("\n") || "없음"}`,
        `사이트에서 많이 본 페이지 (주소 · 제목 · 본 기업 수):\n${ctx.topPages.slice(0, 25).map((p) => `${p.path} · ${p.title} · ${p.views}`).join("\n")}`,
        `지금 켜진 규칙:\n${ctx.rules.filter((r) => r.enabled).map(line).join("\n") || "없음"}`,
        `꺼진 규칙:\n${ctx.rules.filter((r) => !r.enabled).map(line).join("\n") || "없음"}`,
    ].join("\n\n");
    const raw = await ask(orgId, userId, "prospect_recommend", SYSTEM_RECOMMEND, user);
    const ids = (list: unknown, enabled: boolean) => (Array.isArray(list) ? list : [])
        .map((x) => ({ ruleId: Number((x as Record<string, unknown>).ruleId), reason: String((x as Record<string, unknown>).reason ?? "").trim() }))
        .filter((x) => ctx.rules.some((r) => r.id === x.ruleId && r.enabled === enabled));
    const add: Recommendation["add"] = [];
    for (const item of Array.isArray(raw.add) ? raw.add : []) {
        const parsed = ruleInputSchema.safeParse((item as Record<string, unknown>).rule);
        if (parsed.success) add.push({ rule: parsed.data, reason: String((item as Record<string, unknown>).reason ?? "").trim() });
    }
    const unsupported = (Array.isArray(raw.unsupported) ? raw.unsupported : [])
        .map((u) => ({ text: String((u as Record<string, unknown>).text ?? ""), reason: String((u as Record<string, unknown>).reason ?? "") }))
        .filter((u) => u.text);
    return { turnOff: ids(raw.turnOff, true), turnOn: ids(raw.turnOn, false), add, unsupported };
}

export const HYPOTHESIS_LABELS: Record<string, string> = { effective: "TRUE (맞음)", ineffective: "FALSE (틀림)", insufficient: "보류 (차이가 확실하지 않음)" };
const pct = (a: number, n: number) => (n ? `${Math.round((a / n) * 1000) / 10}%` : "-");

/**
 * 규칙 결과가 판정되면 AI가 가설이 맞았는지 짧게 정리한다. 참·거짓은 통계 판정(95% 구간)을 그대로 쓰고, AI는 근거와 다음에 볼 점만 쓴다.
 */
export async function reviewHypothesis(orgId: string, userId: string | null, input: {
    name: string; hypothesis: string; conditions: string; actions: string; verdict: string;
    treat: { matured: number; applied: number; total: number; revisited: number; replied: number; unsubscribed: number };
    hold: { matured: number; applied: number; total: number; revisited: number; replied: number };
    note: string;
}) {
    const label = HYPOTHESIS_LABELS[input.verdict] ?? "보류";
    const system = `당신은 B2B 잠재리드 CRM 실험 결과를 정리하는 분석가입니다. 통계 판정은 이미 정해져 있으니 바꾸지 않습니다.
가설이 왜 ${label}(으)로 판정됐는지 숫자로 2문장, 다음 실험에서 바꿔 볼 점을 1문장으로 씁니다. 과장하지 않고 한국어로 짧게 씁니다.
JSON 하나만 답합니다: {"text":"..."}`;
    const user = [
        `규칙: ${input.name}`,
        `가설: ${input.hypothesis || "(적지 않음)"}`,
        `조건: ${input.conditions} / 할 일: ${input.actions}`,
        `판정: ${label}`,
        `받은 곳: ${input.treat.total}곳, 30일 지난 ${input.treat.matured}곳 중 신청 ${input.treat.applied}곳 (${pct(input.treat.applied, input.treat.matured)}), 재방문 ${pct(input.treat.revisited, input.treat.total)}, 회신 ${pct(input.treat.replied, input.treat.total)}, 수신거부 ${pct(input.treat.unsubscribed, input.treat.total)}`,
        `안 받은 곳(비교군): ${input.hold.total}곳, 30일 지난 ${input.hold.matured}곳 중 신청 ${input.hold.applied}곳 (${pct(input.hold.applied, input.hold.matured)}), 재방문 ${pct(input.hold.revisited, input.hold.total)}, 회신 ${pct(input.hold.replied, input.hold.total)}`,
        input.note ? `담당자 메모: ${input.note}` : "",
    ].filter(Boolean).join("\n");
    const raw = await ask(orgId, userId, "prospect_review", system, user);
    const text = String(raw.text ?? "").trim();
    if (!text) throw new ProspectAiError("AI가 판단을 쓰지 못했어요.", 502);
    return { verdict: input.verdict, text, at: new Date().toISOString() };
}

/** AI 메일 할 일 — 기업마다 방문 기록과 지시를 보고 메일 한 통을 쓴다 (빠른 모델) */
export async function writeProspectEmail(orgId: string, input: {
    prompt: string; benefit?: string;
    profile: { company: string; person: string; visits: number; seconds: number; pages: { path: string; title: string; views: number }[] };
}) {
    const quota = await checkTokenQuota(orgId);
    if (!quota.allowed) throw new ProspectAiError("이번 달 AI 사용량을 모두 썼어요.", 429);
    const client = getAiClient();
    if (!client || client.provider !== "claude") throw new ProspectAiError("AI 서비스를 사용할 수 없어요.", 503);
    const p = input.profile;
    const system = `당신은 B2B 영업 메일을 쓰는 사람입니다. 우리 콜드메일을 보고 사이트에 들어왔지만 아직 신청하지 않은 기업에게 보낼 메일 한 통을 씁니다.
지시를 따르되, 영업 티를 덜 내고 짧고 정중하게, 답장을 부르는 말로 끝냅니다. 방문 기록은 자연스럽게만 참고하고 "추적했다"는 느낌을 주지 않습니다.
없는 사실·숫자·약속을 지어내지 않습니다. 혜택이 주어지면 그 문구 그대로만 씁니다.
JSON 하나만 답합니다: {"subject":"제목","body":"본문 (일반 글, 줄바꿈 \\n)"}`;
    const user = [
        `지시: ${input.prompt}`,
        `받는 곳: ${p.company || "회사 정보 없음"} ${p.person ? `${p.person}님` : "담당자님"}`,
        `방문 ${p.visits}회, 머문 시간 ${Math.round(p.seconds / 60)}분, 많이 본 페이지: ${p.pages.slice(0, 5).map((x) => x.title || x.path).join(", ")}`,
        input.benefit ? `혜택: ${input.benefit}` : "",
    ].filter(Boolean).join("\n");
    const { content, usage } = await callClaudeJson(client, system, user);
    await updateTokenUsage(orgId, usage.promptTokens + usage.completionTokens);
    await logAiUsage({ orgId, userId: null, provider: client.provider, model: client.model, ...usage, purpose: "prospect_email" });
    const raw = JSON.parse(content.slice(content.indexOf("{"), content.lastIndexOf("}") + 1)) as { subject?: string; body?: string };
    const subject = String(raw.subject ?? "").trim(), body = String(raw.body ?? "").trim();
    if (!subject || !body) throw new ProspectAiError("AI가 메일을 쓰지 못했어요.", 502);
    return { subject: subject.slice(0, 200), body };
}

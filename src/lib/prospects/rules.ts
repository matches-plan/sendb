/**
 * 잠재리드 자동화의 순수 규칙 — 조건 판정, 규칙 정의 검증, 화면·AI에 쓰는 요약 글.
 * DB·네트워크를 쓰지 않아 서버·화면·테스트가 함께 쓴다.
 */
import { z } from "zod";

const DAY_MS = 86_400_000;

export type Verdict = "testing" | "effective" | "ineffective" | "insufficient";
export const VERDICT_LABELS: Record<Verdict, string> = {
    testing: "데이터 모으는 중",
    effective: "TRUE",
    ineffective: "FALSE",
    insufficient: "보류",
};

// ---------------------------------------------------------------- 사업부 설정 (혜택 목록)

export interface ProspectBenefit { id: string; text: string }
export interface ProspectSettings { benefits: ProspectBenefit[] }
export const DEFAULT_SETTINGS: ProspectSettings = { benefits: [] };
export const settingsSchema = z.object({
    benefits: z.array(z.object({ id: z.string().trim().min(1).max(40), text: z.string().trim().min(1, "혜택 내용을 적어 주세요.").max(200) })).max(50),
});
export function resolveSettings(saved: unknown): ProspectSettings {
    const merged = { ...DEFAULT_SETTINGS, ...(saved && typeof saved === "object" ? saved : {}) };
    return settingsSchema.safeParse(merged).data ?? DEFAULT_SETTINGS;
}

// ---------------------------------------------------------------- 기업 방문 요약

export interface ProspectMail {
    /** 받은 자동화 메일 수 */
    autoSent: number;
    autoOpens: number;
    autoClicks: number;
    coldOpens: number;
    coldClicks: number;
    lastAutoAt: string | null;
    /** 마지막 자동화 메일을 열었는지 */
    lastAutoOpened: boolean;
    lastOpenAt: string | null;
    lastClickAt: string | null;
}
export const EMPTY_MAIL: ProspectMail = { autoSent: 0, autoOpens: 0, autoClicks: 0, coldOpens: 0, coldClicks: 0, lastAutoAt: null, lastAutoOpened: false, lastOpenAt: null, lastClickAt: null };

/** 한 기업(레코드)의 방문 요약 — 콜드메일 링크로 들어온 방문자의 이후 방문까지 합친다 */
export interface ProspectProfile {
    recordId: number;
    workspaceId: number;
    email: string;
    company: string;
    person: string;
    /** 레코드에 있던 전화번호 */
    recordPhone: string;
    firstVisitAt: string;
    lastVisitAt: string;
    visits: number;
    pageviews: number;
    seconds: number;
    /** 방문 시작 시각 (오래된 순) */
    visitTimes: string[];
    /** 본 페이지 (많이 본 순) — 한 페이지짜리 사이트의 구역은 "#구역이름" */
    pages: { path: string; title: string; views: number }[];
    mail: ProspectMail;
    appliedAt: string | null;
    /** 고객 여정 판정 (관심 높음·핵심) */
    journeyTier: "urgent" | "highlight" | null;
}

const lower = (s: string) => s.toLowerCase();
export function pageMatches(page: { path: string; title: string }, word: string) {
    const w = lower(word.trim());
    return !!w && (lower(page.path).includes(w) || lower(page.title).includes(w));
}
export function pageViews(p: Pick<ProspectProfile, "pages">, words: string[]) {
    return p.pages.reduce((sum, page) => sum + (words.some((w) => pageMatches(page, w)) ? page.views : 0), 0);
}
const daysSince = (iso: string, now: Date) => (now.getTime() - Date.parse(iso)) / DAY_MS;

// ---------------------------------------------------------------- 규칙 정의

const count = (min: number, max: number) => z.coerce.number().int().min(min).max(max);
const mailSource = z.enum(["auto", "cold", "all"]);
export type MailSource = z.infer<typeof mailSource>;
/** auto = 이 잠재리드 자동화가 보낸 메일, cold = 처음 보낸 콜드메일 */
export const MAIL_SOURCE_LABELS: Record<MailSource, string> = { auto: "자동화 메일", cold: "콜드메일", all: "모든 메일" };

export const conditionSchema = z.discriminatedUnion("type", [
    z.object({ type: z.literal("visits"), min: count(1, 100) }),
    z.object({ type: z.literal("pageviews"), min: count(1, 500) }),
    z.object({ type: z.literal("page"), match: z.string().trim().min(1).max(100), min: count(1, 100) }),
    z.object({ type: z.literal("duration"), minSeconds: count(1, 36000) }),
    z.object({ type: z.literal("inactive"), minDays: count(1, 730) }),
    z.object({ type: z.literal("returned"), gapDays: count(1, 730), withinDays: count(1, 60) }),
    z.object({ type: z.literal("opened"), source: mailSource, min: count(1, 100) }),
    z.object({ type: z.literal("clicked"), source: mailSource, min: count(1, 100) }),
    z.object({ type: z.literal("unopened"), days: count(1, 60) }),
]);
export type ProspectCondition = z.infer<typeof conditionSchema>;

export const actionSchema = z.discriminatedUnion("type", [
    /** 직접 쓴 메일 — 텍스트 또는 HTML 디자인 */
    z.object({
        type: z.literal("email"),
        format: z.enum(["text", "html"]).default("text"),
        subject: z.string().trim().min(1).max(200),
        body: z.string().trim().min(1).max(50000),
        /** 넣을 혜택 — 본문·제목의 {{혜택}} 자리에 들어가고, 이 기업이 신청하면 리드관리 이벤트 칸에 적힌다 */
        benefitId: z.string().max(40).optional(),
    }),
    /** AI가 기업마다 방문 기록을 보고 쓰는 메일 */
    z.object({
        type: z.literal("aiEmail"),
        prompt: z.string().trim().min(1).max(2000),
        benefitId: z.string().max(40).optional(),
    }),
    /** 전화 — 번호가 없으면 AI로 찾고, 전화ToDo에 올린다 (사람이 전화하고 결과를 남긴다) */
    z.object({
        type: z.literal("call"),
        dueDays: count(0, 30),
        findPhone: z.boolean().default(true),
        script: z.string().trim().max(3000).default(""),
    }),
]);
export type ProspectAction = z.infer<typeof actionSchema>;

/** 전화 결과 — connected는 실제로 통화가 된 것 (전화 규칙 성과는 통화된 기업만 센다) */
export const CALL_RESULTS = {
    interested: { label: "통화 · 관심 있음", connected: true },
    later: { label: "통화 · 나중에 다시", connected: true },
    not_interested: { label: "통화 · 관심 없음", connected: true },
    no_answer: { label: "안 받음", connected: false },
    wrong_number: { label: "번호 틀림", connected: false },
} as const;
export type CallResult = keyof typeof CALL_RESULTS;
export const CONNECTED_RESULTS = (Object.keys(CALL_RESULTS) as CallResult[]).filter((k) => CALL_RESULTS[k].connected);

export const definitionSchema = z.object({
    match: z.enum(["all", "any"]),
    conditions: z.array(conditionSchema).min(1).max(10),
    actions: z.array(actionSchema).min(1).max(5),
});
export type ProspectDefinition = z.infer<typeof definitionSchema>;

export const ruleInputSchema = z.object({
    name: z.string().trim().min(1, "규칙 이름을 넣어 주세요.").max(100),
    hypothesis: z.string().trim().max(1000).default(""),
    definition: definitionSchema,
    minGapDays: z.preprocess(
        (v) => (v === "" || v === null || v === undefined ? undefined : v),
        z.coerce.number({ message: "마지막 자동화 메일 후 며칠을 기다릴지 정해 주세요." }).int().min(0).max(365),
    ),
    /** 켤 때 이미 조건에 맞던 기업도 받기 */
    includeExisting: z.boolean().default(false),
});
export type ProspectRuleInput = z.infer<typeof ruleInputSchema>;

const sourceCount = (m: ProspectMail, s: MailSource, kind: "Opens" | "Clicks") =>
    s === "auto" ? m[`auto${kind}`] : s === "cold" ? m[`cold${kind}`] : m[`auto${kind}`] + m[`cold${kind}`];

export function conditionMatches(c: ProspectCondition, p: ProspectProfile, now: Date): boolean {
    switch (c.type) {
        case "visits":
            return p.visits >= c.min;
        case "pageviews":
            return p.pageviews >= c.min;
        case "page":
            return pageViews(p, [c.match]) >= c.min;
        case "duration":
            return p.seconds >= c.minSeconds;
        case "inactive":
            return daysSince(p.lastVisitAt, now) >= c.minDays;
        case "returned": {
            const times = p.visitTimes.map((t) => Date.parse(t)).sort((a, b) => a - b);
            for (let i = times.length - 1; i > 0; i--) {
                if (now.getTime() - times[i] > c.withinDays * DAY_MS) break;
                if (times[i] - times[i - 1] >= c.gapDays * DAY_MS) return true;
            }
            return false;
        }
        case "opened":
            return sourceCount(p.mail, c.source, "Opens") >= c.min;
        case "clicked":
            return sourceCount(p.mail, c.source, "Clicks") >= c.min;
        case "unopened":
            return !!p.mail.lastAutoAt && !p.mail.lastAutoOpened && daysSince(p.mail.lastAutoAt, now) >= c.days;
    }
}
export function definitionMatches(d: ProspectDefinition, p: ProspectProfile, now: Date): boolean {
    const hits = d.conditions.map((c) => conditionMatches(c, p, now));
    return d.match === "all" ? hits.every(Boolean) : hits.some(Boolean);
}

/**
 * 기업이 이 규칙 조건에 맞게 된 때 (대략) — 방문으로 맞는 조건은 마지막 방문, 메일 반응은 마지막 열람·클릭,
 * 시간이 지나 맞는 조건(마지막 방문 후 N일·안 열어봄)은 그 시각 + N일. 규칙을 켤 때 "이미 맞던 기업은 빼기"에 쓴다.
 */
export function matchedSince(d: ProspectDefinition, p: ProspectProfile, now: Date): number {
    const last = Date.parse(p.lastVisitAt);
    const at = (iso: string | null) => (iso ? Date.parse(iso) : last);
    const since = (c: ProspectCondition) => {
        if (c.type === "inactive") return last + c.minDays * DAY_MS;
        if (c.type === "opened") return at(p.mail.lastOpenAt);
        if (c.type === "clicked") return at(p.mail.lastClickAt);
        if (c.type === "unopened") return at(p.mail.lastAutoAt) + c.days * DAY_MS;
        return last;
    };
    const hits = d.conditions.filter((c) => conditionMatches(c, p, now)).map(since);
    if (!hits.length) return last;
    return d.match === "all" ? Math.max(...hits) : Math.min(...hits);
}

/** 켜기 전에 채워야 할 것 — [혜택 내용] 같은 빈자리, 혜택을 고르지 않은 {{혜택}} */
export function unfilledPlaceholder(d: ProspectDefinition, benefits?: ProspectBenefit[]): string | null {
    for (const a of d.actions) {
        if (a.type !== "email" && a.type !== "aiEmail") continue;
        if (a.type === "aiEmail") {
            if (a.benefitId && benefits && !benefits.some((b) => b.id === a.benefitId)) return "메일에 넣을 혜택이 지워졌어요. 다시 골라 주세요.";
            continue;
        }
        const text = `${a.subject}\n${a.body}`;
        const hit = text.match(/\[[^\]\n]{1,30}\]/);
        if (hit) return `메일의 ${hit[0]} 자리를 채워야 켤 수 있어요.`;
        if (text.includes("{{혜택}}") && !a.benefitId) return "메일에 넣을 혜택을 골라야 켤 수 있어요.";
        if (a.benefitId && benefits && !benefits.some((b) => b.id === a.benefitId)) return "메일에 넣을 혜택이 지워졌어요. 다시 골라 주세요.";
    }
    return null;
}

// ---------------------------------------------------------------- 요약 글

export const secondsText = (s: number) => (s % 60 === 0 ? `${s / 60}분` : s > 60 ? `${Math.floor(s / 60)}분 ${s % 60}초` : `${s}초`);

export function conditionText(c: ProspectCondition): string {
    switch (c.type) {
        case "visits":
            return `방문 ${c.min}회 이상`;
        case "pageviews":
            return `페이지 ${c.min}개 이상 열어봄`;
        case "page":
            return `「${c.match}」 페이지 ${c.min}번 이상`;
        case "duration":
            return `머문 시간 ${secondsText(c.minSeconds)} 이상`;
        case "inactive":
            return `마지막 방문 후 ${c.minDays}일 지남`;
        case "returned":
            return `${c.gapDays}일 이상 안 오다 ${c.withinDays}일 안에 다시 옴`;
        case "opened":
            return `${MAIL_SOURCE_LABELS[c.source]} ${c.min}번 이상 열어봄`;
        case "clicked":
            return `${MAIL_SOURCE_LABELS[c.source]} 링크 ${c.min}번 이상 누름`;
        case "unopened":
            return `마지막 자동화 메일을 ${c.days}일 넘게 안 열어봄`;
    }
}
export function actionText(a: ProspectAction, benefits?: ProspectBenefit[]): string {
    switch (a.type) {
        case "email":
        case "aiEmail": {
            const benefit = a.benefitId ? benefits?.find((b) => b.id === a.benefitId)?.text : null;
            const head = a.type === "email" ? `메일 「${a.subject}」` : `AI 메일 「${a.prompt.length > 24 ? `${a.prompt.slice(0, 24)}…` : a.prompt}」`;
            return `${head}${benefit ? ` (혜택: ${benefit})` : ""}`;
        }
        case "call":
            return `${a.findPhone ? "번호 찾고 " : ""}${a.dueDays === 0 ? "오늘" : `${a.dueDays}영업일 안에`} 전화`;
    }
}
export function definitionText(d: ProspectDefinition, benefits?: ProspectBenefit[]) {
    return {
        conditions: d.conditions.map(conditionText).join(d.match === "all" ? " 그리고 " : " 또는 "),
        actions: d.actions.map((a) => actionText(a, benefits)).join(" → "),
    };
}

/** 메일 칸 — {{회사}} {{담당자}} {{혜택}} */
export function fillVariables(text: string, p: Pick<ProspectProfile, "company" | "person">, benefit?: string) {
    return text.replaceAll("{{회사}}", p.company || "고객사").replaceAll("{{담당자}}", p.person || "담당자").replaceAll("{{혜택}}", benefit ?? "");
}
const escapeHtml = (s: string) => s.replace(/&/g, "&amp;").replace(/</g, "&lt;").replace(/>/g, "&gt;");
export function textToHtml(text: string) {
    return text
        .split(/\n{2,}/)
        .map((para) => `<p>${escapeHtml(para).replace(/\n/g, "<br>")}</p>`)
        .join("");
}

// ---------------------------------------------------------------- 발송 시간

const KST_MS = 9 * 3600_000;
/** 평일 9~18시 (한국 시간) */
export function isBusinessTime(now: Date) {
    const kst = new Date(now.getTime() + KST_MS);
    const day = kst.getUTCDay(), hour = kst.getUTCHours();
    return day >= 1 && day <= 5 && hour >= 9 && hour < 18;
}
/** N영업일 뒤 18시 (한국 시간) — 전화 할 일 기한 */
export function businessDueAt(now: Date, days: number) {
    const kst = new Date(now.getTime() + KST_MS);
    let left = days;
    while (left > 0 || kst.getUTCDay() === 0 || kst.getUTCDay() === 6) {
        kst.setUTCDate(kst.getUTCDate() + 1);
        if (kst.getUTCDay() !== 0 && kst.getUTCDay() !== 6) left--;
    }
    kst.setUTCHours(18, 0, 0, 0);
    return new Date(kst.getTime() - KST_MS);
}

// ---------------------------------------------------------------- 기본 규칙

export const VISIT_ACK_RULE_NAME = "첫 방문 감사";
/** 이미 방문 감사 메일을 보내는 사업부의 「첫 방문 감사」 — 기존 기능이 보내고, 이 규칙은 켜기·비교군·결과만 맡는다 */
export const VISIT_ACK_DEFINITION: ProspectDefinition = {
    match: "all",
    conditions: [{ type: "visits", min: 1 }, { type: "duration", minSeconds: 7 }],
    actions: [{ type: "aiEmail", prompt: "방문한 페이지를 보고 기업마다 따로 쓰는 방문 감사 메일" }],
};

export const DEFAULT_RULES: ProspectRuleInput[] = [
    {
        name: VISIT_ACK_RULE_NAME,
        hypothesis: "처음 들어온 기업에 감사 메일을 보내면 다시 들어온다",
        minGapDays: 7,
        includeExisting: false,
        definition: {
            match: "all",
            conditions: [{ type: "visits", min: 1 }],
            actions: [{
                type: "email",
                format: "text",
                subject: "방문해 주셔서 감사합니다",
                body: "{{담당자}}님, 안녕하세요.\n\n보내 드린 메일을 보고 들러 주셔서 감사합니다. 궁금하신 점이 있으시면 이 메일에 편하게 답장 주세요.\n\n감사합니다.",
            }],
        },
    },
    {
        name: "재방문 사례 안내",
        hypothesis: "두 번 이상 들어온 기업에 고객 사례를 보내면 신청이 는다",
        minGapDays: 7,
        includeExisting: false,
        definition: {
            match: "all",
            conditions: [{ type: "visits", min: 2 }],
            actions: [{
                type: "email",
                format: "text",
                subject: "{{회사}}와 비슷한 고객사 사례를 보내 드려요",
                body: "{{담당자}}님, 안녕하세요.\n\n다시 살펴봐 주셔서 감사합니다. 비슷한 고민을 하던 고객사가 어떻게 쓰고 있는지 사례를 정리해 보내 드려요.\n\n편하신 때 답장 주시면 자세히 안내드리겠습니다.",
            }],
        },
    },
    {
        name: "관심 높은 기업 전화",
        hypothesis: "세 번 이상 들어오거나 가격을 두 번 본 기업은 전화하면 상담으로 이어진다",
        minGapDays: 3,
        includeExisting: false,
        definition: {
            match: "any",
            conditions: [{ type: "visits", min: 3 }, { type: "page", match: "pricing", min: 2 }],
            actions: [{ type: "call", dueDays: 1, findPhone: true, script: "안녕하세요, {{회사}} {{담당자}}님. 보내 드린 메일 보시고 사이트를 살펴보신 것 같아 연락드렸어요.\n지금 어떤 부분을 고민 중이신지 여쭤봐도 될까요?\n(가격을 보셨다면) 규모에 맞는 구성과 비용을 바로 안내드릴 수 있어요.\n(바쁘시면) 편하신 시간을 알려 주시면 다시 연락드릴게요." }],
        },
    },
    {
        name: "잠잠해진 기업 안부",
        hypothesis: "관심을 보이다 조용해진 기업에 짧은 안부를 보내면 다시 들어온다",
        minGapDays: 7,
        includeExisting: false,
        definition: {
            match: "all",
            conditions: [{ type: "visits", min: 2 }, { type: "inactive", minDays: 14 }],
            actions: [{
                type: "email",
                format: "text",
                subject: "혹시 더 궁금하신 점이 있으실까요?",
                body: "{{담당자}}님, 안녕하세요.\n\n지난번 살펴보신 내용 중 궁금하신 점이 있으시면 편하게 답장 주세요. 필요하신 자료를 바로 보내 드리겠습니다.",
            }],
        },
    },
    {
        name: "오랜만에 다시 온 기업",
        hypothesis: "오래 안 들어오다 다시 들어온 기업은 지금 다시 검토 중이다",
        minGapDays: 7,
        includeExisting: false,
        definition: {
            match: "all",
            conditions: [{ type: "returned", gapDays: 30, withinDays: 3 }],
            actions: [{
                type: "email",
                format: "text",
                subject: "다시 찾아 주셔서 반갑습니다",
                body: "{{담당자}}님, 안녕하세요.\n\n다시 찾아 주셔서 반갑습니다. 그동안 새로 나온 기능과 사례를 안내드릴까요? 이 메일에 답장 주시면 바로 연락드리겠습니다.",
            }],
        },
    },
];

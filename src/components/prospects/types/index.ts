import type { ProspectRow } from "@/lib/prospects/service";
import type { ProspectBenefit, ProspectDefinition, ProspectRuleInput, ProspectSettings } from "@/lib/prospects/rules";
import type { ArmResult, Verdict } from "@/lib/prospects/results";

export type { ProspectRow, ProspectBenefit, ProspectDefinition, ProspectRuleInput, ProspectSettings, ArmResult, Verdict };

export interface ProspectListData {
    asOf: string;
    settings: ProspectSettings;
    rows: ProspectRow[];
    rules: { id: number; name: string; enabled: boolean }[];
    pages: { path: string; title: string; prospects: number }[];
}

export interface ProspectDetailData {
    profile: ProspectRow & { visitTimes: string[]; pages: { path: string; title: string; views: number }[] };
    visits: { id: number; startedAt: string; seconds: number; pages: { url: string; title: string | null; at: string }[] }[];
    runs: { id: number; ruleId: number; name: string; arm: string; status: string; matchedAt: string; doneAt: string | null; detail: { reason?: string; notes?: string[] } }[];
    emails: { id: number; subject: string; sentAt: string | null; status: string; auto: boolean; opened: boolean; clicked: boolean }[];
    state: { phone: string | null; phoneSource: string | null; phoneStatus: string | null; followup: string; dueAt: string | null; note: string; callScript: string | null; paused: boolean; updatedBy: string | null; updatedAt: string } | null;
}

export interface ProspectRule {
    id: number;
    name: string;
    hypothesis: string;
    builtin: string | null;
    enabled: boolean;
    sortOrder: number;
    enabledByName: string | null;
    /** 내가 끄고 고칠 수 있는지 (켜진 규칙은 켠 사람만) */
    canControl: boolean;
    definition: ProspectDefinition;
    minGapDays: number;
    holdoutPct: number;
    includeExisting: boolean;
    verdict: Verdict;
    startedAt: string | null;
    enabledAt: string | null;
    replacedBy: number | null;
    aiReview: AiReview | null;
    note: string;
}

export interface AiReview { verdict: string; text: string; at: string }

export interface RulePreview { total: number; appliedTotal: number; matched: number; matchedApplied: number; open: number; examples: string[] }

export interface RuleResultRow {
    id: number;
    name: string;
    hypothesis: string;
    ownerName: string | null;
    builtin: string | null;
    enabled: boolean;
    minGapDays: number;
    holdoutPct: number;
    definition: ProspectDefinition;
    text: { conditions: string; actions: string };
    startedAt: string | null;
    replacedBy: number | null;
    verdict: Verdict;
    started: boolean;
    treat: ArmResult;
    hold: ArmResult;
    waiting: number;
    effect: { difference: number; low: number; high: number } | null;
    decidedAt: string | null;
    aiReview: AiReview | null;
    note: string;
    noteBy: string | null;
    noteAt: string | null;
}

export interface RecommendResult {
    turnOff: { ruleId: number; reason: string }[];
    turnOn: { ruleId: number; reason: string }[];
    add: { rule: ProspectRuleInput; reason: string; preview: RulePreview }[];
    unsupported: { text: string; reason: string }[];
}

export const FOLLOWUP_LABELS: Record<string, string> = {
    new: "대기",
    planned: "연락 예정",
    contacted: "연락함",
    consulting: "상담 중",
    closed: "제외",
};

import type { CallResult, ProspectBenefit, ProspectDefinition, ProspectProfile, ProspectRuleInput, ProspectSettings } from "@/lib/prospects/rules";
import type { ArmResult, Verdict } from "@/lib/prospects/results";
import type { CallRow } from "@/lib/prospects/calls";

export type { CallRow, CallResult, ProspectBenefit, ProspectDefinition, ProspectRuleInput, ProspectSettings, ArmResult, Verdict };

export interface CallListData { asOf: string; calls: CallRow[] }

export interface ProspectCall { id: number; status: string; dueAt: string; script: string; result: CallResult | null; doneAt: string | null; doneByName: string | null; ruleName: string | null }

export interface ProspectDetailData {
    profile: ProspectProfile;
    visits: { id: number; startedAt: string; seconds: number; pages: { url: string; title: string | null; at: string }[] }[];
    runs: { id: number; ruleId: number; name: string; arm: string; status: string; matchedAt: string; doneAt: string | null; detail: { reason?: string; notes?: string[] } }[];
    emails: { id: number; subject: string; sentAt: string | null; status: string; auto: boolean; opened: boolean; clicked: boolean }[];
    state: { phone: string | null; phoneSource: string | null; phoneStatus: string | null; paused: boolean; leadRecordId: number | null; movedAt: string | null; movedBy: string | null } | null;
    calls: ProspectCall[];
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

import { apiRequest } from "@/lib/swr-fetcher";
import type { CallResult, RecommendResult, ProspectRule, ProspectRuleInput, ProspectSettings, ProspectDefinition, RulePreview } from "../types";

async function send<T>(url: string, method: string, body?: unknown): Promise<T> {
    const res = await apiRequest<{ success: boolean; data: T }>(url, {
        method,
        headers: { "Content-Type": "application/json" },
        body: body === undefined ? undefined : JSON.stringify(body),
    }, 150000);
    return res.data;
}

export const saveProspectState = (recordId: number, workspaceId: number, patch: Record<string, unknown>) =>
    send(`/api/prospects/${recordId}`, "PATCH", { workspaceId, ...patch });
export const findProspectPhone = (recordId: number, workspaceId: number) =>
    send<{ found: boolean; phone?: string; reason?: string }>(`/api/prospects/${recordId}/phone`, "POST", { workspaceId });
/** 새 규칙은 꺼진 채로 만들어진다 — 켜기는 useEnableConfirm */
export const createProspectRule = (workspaceId: number, rule: ProspectRuleInput) =>
    send<ProspectRule>("/api/prospects/rules", "POST", { workspaceId, rule });
export const updateProspectRule = (id: number, rule: ProspectRuleInput) => send<ProspectRule>(`/api/prospects/rules/${id}`, "PATCH", { rule });
export const toggleProspectRule = (id: number, enabled: boolean) => send<ProspectRule>(`/api/prospects/rules/${id}`, "PATCH", { enabled });
export const deleteProspectRule = (id: number) => send<null>(`/api/prospects/rules/${id}`, "DELETE");
export const reorderProspectRules = (workspaceId: number, ids: number[]) => send<null>("/api/prospects/rules/reorder", "POST", { workspaceId, ids });
export const saveProspectSettings = (workspaceId: number, settings: ProspectSettings) => send<ProspectSettings>("/api/prospects/settings", "PUT", { workspaceId, settings });
export const previewProspectRule = (workspaceId: number, definition: ProspectDefinition) => send<RulePreview>("/api/prospects/preview", "POST", { workspaceId, definition });
export const recommendProspectRules = (workspaceId: number, prompt: string) => send<RecommendResult>("/api/prospects/recommend", "POST", { workspaceId, prompt });
export const setRuleIncludeExisting = (id: number, includeExisting: boolean) => send<ProspectRule>(`/api/prospects/rules/${id}`, "PATCH", { includeExisting });
export const saveRuleNote = (id: number, note: string) => send<ProspectRule>(`/api/prospects/rules/${id}`, "PATCH", { note });
export const refreshRuleReview = (id: number) => send<{ verdict: string; text: string; at: string }>(`/api/prospects/rules/${id}/review`, "POST", {});
export const completeProspectCall = (id: number, input: { result: CallResult; note: string; nextDueAt: string | null }) =>
    send(`/api/prospects/calls/${id}`, "PATCH", { complete: input });
export const updateProspectCall = (id: number, patch: { dueAt?: string; cancel?: true; done?: boolean }) => send(`/api/prospects/calls/${id}`, "PATCH", patch);
export const addProspectCall = (workspaceId: number, recordId: number, dueAt: string) => send("/api/prospects/calls", "POST", { workspaceId, recordId, dueAt });
export const moveProspectToLead = (workspaceId: number, recordId: number) =>
    send<{ leadRecordId: number; merged: boolean }>(`/api/prospects/${recordId}/lead`, "POST", { workspaceId });

import useSWR from "swr";
import { defaultFetcher } from "@/lib/swr-fetcher";
import type { BenefitResult } from "@/lib/prospects/service";
import type { ProspectDetailData, ProspectListData, ProspectRule, ProspectSettings, RuleResultRow } from "../types";

type Res<T> = { success: boolean; data: T };
const opts = { revalidateOnFocus: false, keepPreviousData: true };

export function useProspects(workspaceId: number | null) {
    const { data, error, isLoading, mutate } = useSWR<Res<ProspectListData>>(workspaceId ? `/api/prospects?workspaceId=${workspaceId}` : null, defaultFetcher, opts);
    return { data: data?.data, error, isLoading, mutate };
}

export function useProspectDetail(workspaceId: number | null, recordId: number | null) {
    const { data, error, isLoading, mutate } = useSWR<Res<ProspectDetailData>>(
        workspaceId && recordId ? `/api/prospects/${recordId}?workspaceId=${workspaceId}` : null, defaultFetcher, { revalidateOnFocus: false });
    return { data: data?.data, error, isLoading, mutate };
}

export function useProspectRules(workspaceId: number | null) {
    const { data, error, isLoading, mutate } = useSWR<Res<{ rules: ProspectRule[]; settings: ProspectSettings; visitAckSample: { subject: string; body: string } | null }>>(
        workspaceId ? `/api/prospects/rules?workspaceId=${workspaceId}` : null, defaultFetcher, opts);
    return { rules: data?.data.rules, settings: data?.data.settings, visitAckSample: data?.data.visitAckSample ?? null, error, isLoading, mutate };
}

export function useRuleResults(workspaceId: number | null) {
    const { data, error, isLoading, mutate } = useSWR<Res<RuleResultRow[]>>(workspaceId ? `/api/prospects/results?workspaceId=${workspaceId}` : null, defaultFetcher, opts);
    return { results: data?.data, error, isLoading, mutate };
}

export function useBenefitResults(workspaceId: number | null) {
    const { data, error, isLoading } = useSWR<Res<BenefitResult[]>>(workspaceId ? `/api/prospects/benefits?workspaceId=${workspaceId}` : null, defaultFetcher, opts);
    return { benefits: data?.data, error, isLoading };
}

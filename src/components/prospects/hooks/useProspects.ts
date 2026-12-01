import useSWR from "swr";
import { defaultFetcher } from "@/lib/swr-fetcher";
import type { BenefitResult, ProspectListsData } from "@/lib/prospects/service";
import type { CallListData, ProspectDetailData, ProspectRule, ProspectSettings, RuleResultRow } from "../types";

type Res<T> = { success: boolean; data: T };

const opts = { revalidateOnFocus: false, keepPreviousData: true };

export function useProspectPages(workspaceId: number | null) {
    const { data } = useSWR<Res<{ path: string; title: string; views: number }[]>>(workspaceId ? `/api/prospects/pages?workspaceId=${workspaceId}` : null, defaultFetcher, opts);
    return data?.data;
}

export function useCalls(workspaceId: number | null) {
    const { data, error, isLoading, mutate } = useSWR<Res<CallListData>>(workspaceId ? `/api/prospects/calls?workspaceId=${workspaceId}` : null, defaultFetcher, opts);
    return { data: data?.data, error, isLoading, mutate };
}

export const DUE_CALLS_KEY = "/api/prospects/calls/count";
/** 사업부별 오늘까지 할 전화 수 — 메뉴·탭 빨간 표시. 5분마다 다시 센다 */
export function useDueCalls() {
    const { data, mutate } = useSWR<Res<Record<number, number>>>(DUE_CALLS_KEY, defaultFetcher, { refreshInterval: 300_000, revalidateOnFocus: true });
    const counts = data?.data ?? {};
    return { counts, total: Object.values(counts).reduce((a, b) => a + b, 0), mutate };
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

export function useProspectLists(workspaceId: number | null) {
    const { data, error, isLoading, mutate } = useSWR<Res<ProspectListsData>>(workspaceId ? `/api/prospects/lists?workspaceId=${workspaceId}` : null, defaultFetcher, opts);
    return { data: data?.data, error, isLoading, mutate };
}

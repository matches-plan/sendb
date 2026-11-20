"use client";

import type { ReactNode } from "react";
import { usePathname, useRouter, useSearchParams } from "next/navigation";
import { LeadWorkspaceTabs } from "@/components/leads/ui/LeadWorkspaceTabs";
import { useLeadgenWorkspaces } from "@/components/leadgen/hooks/useLeadgenWorkspaces";
import { useFirstTab } from "@/components/leads/hooks/useFirstTab";

/** 잠재리드 화면 공통 — 맨 위 사업부 탭(?ws=), 제목 줄, 본문 */
export function ProspectShell({ title, right, counts, children }: {
    title: string; right?: (workspaceId: number) => ReactNode; counts?: Record<number, number>; children: (workspaceId: number) => ReactNode;
}) {
    const params = useSearchParams();
    const router = useRouter();
    const pathname = usePathname();
    const tabs = useLeadgenWorkspaces();
    const first = useFirstTab("prospects", tabs.isLoading ? undefined : tabs.items);
    const workspaceId = Number(params.get("ws")) || first || null;
    const select = (id: number) => {
        const q = new URLSearchParams(params.toString());
        q.set("ws", String(id));
        q.delete("record");
        router.replace(`${pathname}?${q}`, { scroll: false });
    };
    return (
        <div className="flex min-h-0 flex-1 flex-col">
            <LeadWorkspaceTabs value={workspaceId} onChange={select} items={tabs.items} loading={tabs.isLoading} prefKey="prospects" counts={counts} />
            <div className="min-h-0 flex-1 overflow-y-auto scrollbar-thin">
                <div className="space-y-4 px-8 py-4">
                    <div className="flex flex-wrap items-center justify-between gap-3">
                        <h1 className="text-2xl font-semibold tracking-tight">{title}</h1>
                        {workspaceId && right?.(workspaceId)}
                    </div>
                    {workspaceId ? children(workspaceId) : first === null ? <p className="text-sm text-muted-foreground">콜드메일을 보낸 사업부가 없어요.</p> : null}
                </div>
            </div>
        </div>
    );
}

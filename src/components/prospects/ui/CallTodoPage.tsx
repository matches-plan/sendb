"use client";

import { Suspense, useMemo, useState } from "react";
import { usePathname, useRouter, useSearchParams } from "next/navigation";
import { Search } from "lucide-react";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { cn } from "@/lib/utils";
import { CALL_RESULTS } from "@/lib/prospects/rules";
import { useCalls, useDueCalls } from "../hooks/useProspects";
import type { CallRow } from "../types";
import { ago, dateOnly, dday } from "../utils/format";
import { ProspectShell } from "./ProspectShell";
import { ProspectDetailSheet } from "./ProspectDetailSheet";
import { CompleteCallDialog } from "./CompleteCallDialog";

type View = "urgent" | "todo" | "done";

export function CallTodoPage() {
    const { counts } = useDueCalls();
    return (
        <Suspense>
            <ProspectShell title="전화ToDo" counts={counts}>{(ws) => <CallList key={ws} workspaceId={ws} />}</ProspectShell>
        </Suspense>
    );
}

function CallList({ workspaceId }: { workspaceId: number }) {
    const { data, error, isLoading, mutate } = useCalls(workspaceId);
    const due = useDueCalls();
    const params = useSearchParams();
    const router = useRouter();
    const pathname = usePathname();
    const [view, setView] = useState<View | null>(null);
    const [q, setQ] = useState("");
    const [completing, setCompleting] = useState<CallRow | null>(null);
    const selected = Number(params.get("record")) || null;
    const open = (recordId: number | null) => {
        const next = new URLSearchParams(params.toString());
        if (recordId) next.set("record", String(recordId));
        else next.delete("record");
        router.replace(`${pathname}?${next}`, { scroll: false });
    };
    const refresh = () => {
        void mutate();
        void due.mutate();
    };

    const now = data ? Date.parse(data.asOf) : 0;
    const groups = useMemo(() => {
        const calls = data?.calls ?? [];
        const todo = calls.filter((c) => c.status === "todo");
        return {
            urgent: todo.filter((c) => dday(c.dueAt, now).days <= 0),
            todo,
            done: calls.filter((c) => c.status === "done").sort((a, b) => Date.parse(b.doneAt ?? "") - Date.parse(a.doneAt ?? "")),
        };
    }, [data, now]);
    // 처음엔 중요한 전화가 있으면 「중요」, 없으면 「남은 전화」
    const current: View = view ?? (groups.urgent.length ? "urgent" : "todo");
    const needle = q.trim().toLowerCase();
    const rows = groups[current].filter((c) => !needle || [c.company, c.person, c.email, c.phone].some((v) => v.toLowerCase().includes(needle)));

    if (isLoading && !data) return <p className="text-sm text-muted-foreground">불러오는 중…</p>;
    if (error || !data) return (
        <div role="alert" className="space-y-2">
            <p className="text-sm text-destructive">전화ToDo를 불러오지 못했어요.</p>
            <Button variant="outline" className="border-border/70" onClick={() => void mutate()}>다시 불러오기</Button>
        </div>
    );

    const tabs: [View, string, number | null][] = [["urgent", "중요", groups.urgent.length], ["todo", "남은 전화", groups.todo.length], ["done", "완료", null]];
    return (
        <div className="space-y-3">
            <div className="flex flex-wrap items-center justify-between gap-3">
                <div className="flex gap-1 rounded-lg bg-muted p-1">
                    {tabs.map(([v, label, n]) => (
                        <button key={v} type="button" onClick={() => setView(v)}
                            className={cn("flex items-center gap-1.5 rounded-md px-3 py-1 text-sm", current === v ? "bg-background font-semibold shadow-none" : "text-muted-foreground hover:text-foreground")}>
                            {label}
                            {n !== null && <span className={cn("tabular-nums", v === "urgent" && n > 0 ? "font-semibold text-destructive" : "text-muted-foreground")}>{n}</span>}
                        </button>
                    ))}
                </div>
                <div className="relative w-56">
                    <Search className="pointer-events-none absolute left-2.5 top-1/2 h-4 w-4 -translate-y-1/2 text-muted-foreground" />
                    <Input className="border-border/70 pl-8" placeholder="회사·담당자·번호" value={q} onChange={(e) => setQ(e.target.value)} />
                </div>
            </div>

            <div className="overflow-x-auto border-y bg-background">
                <table className="w-full min-w-[960px] table-fixed border-collapse">
                    <colgroup>
                        <col className="w-[96px]" /><col className="w-[20%]" /><col className="w-[12%]" /><col className="w-[14%]" /><col /><col className="w-[160px]" />
                    </colgroup>
                    <thead>
                        <tr>
                            <th className={HEAD}>{current === "done" ? "완료일" : "기한"}</th><th className={HEAD}>기업</th><th className={HEAD}>담당자</th>
                            <th className={HEAD}>연락처</th><th className={HEAD}>{current === "done" ? "결과" : "규칙 · 최근 방문"}</th><th className={HEAD} />
                        </tr>
                    </thead>
                    <tbody>
                        {rows.length === 0 ? (
                            <tr><td colSpan={6} className="py-12 text-center text-sm text-muted-foreground">
                                {needle ? "찾는 기업이 없어요." : current === "done" ? "최근 30일 동안 완료한 전화가 없어요." : current === "urgent" ? "오늘까지 할 전화가 없어요." : "남은 전화가 없어요."}
                            </td></tr>
                        ) : rows.map((c) => <CallItem key={c.id} c={c} now={now} selected={selected === c.recordId} onOpen={() => open(c.recordId)} onComplete={() => setCompleting(c)} />)}
                    </tbody>
                </table>
            </div>

            <CompleteCallDialog call={completing} onClose={() => setCompleting(null)} onDone={refresh} />
            <ProspectDetailSheet workspaceId={workspaceId} recordId={selected} onClose={() => open(null)} onChanged={refresh} />
        </div>
    );
}

const HEAD = "border-b px-3 py-2 text-left text-xs font-medium text-muted-foreground";
const CELL = "px-3 py-2.5 text-sm";

function CallItem({ c, now, selected, onOpen, onComplete }: { c: CallRow; now: number; selected: boolean; onOpen: () => void; onComplete: () => void }) {
    const d = dday(c.dueAt, now);
    const done = c.status === "done";
    return (
        <tr onClick={onOpen} className={cn("cursor-pointer border-b last:border-b-0 hover:bg-muted/40", selected && "bg-accent hover:bg-accent")}>
            <td className={cn(CELL, "tabular-nums", done ? "text-muted-foreground" : d.days < 0 ? "font-medium text-destructive" : d.days === 0 ? "font-medium text-amber-600" : "text-muted-foreground")}>
                {done ? dateOnly(c.doneAt ?? c.dueAt) : d.label}
            </td>
            <td className={cn(CELL, "truncate font-medium")}>
                {c.company || "-"}
                {c.leadRecordId && <span className="ml-1.5 text-xs font-normal text-emerald-700 dark:text-emerald-300">리드</span>}
            </td>
            <td className={cn(CELL, "truncate")}>{c.person || "-"}</td>
            <td className={cn(CELL, "truncate tabular-nums")}>
                {c.phone ? (
                    <a href={`tel:${c.phone.replace(/[^\d+]/g, "")}`} onClick={(e) => e.stopPropagation()} className="hover:underline">
                        {c.phone}{c.phoneByAi && <span className="ml-1 text-xs text-muted-foreground">AI</span>}
                    </a>
                ) : <span className="text-muted-foreground">-</span>}
            </td>
            <td className={cn(CELL, "truncate text-muted-foreground")}>
                {done
                    ? [c.result ? CALL_RESULTS[c.result].label : "", c.doneByName ?? ""].filter(Boolean).join(" · ") || "-"
                    : [c.ruleName ?? "직접 올림", c.lastVisitAt ? `방문 ${ago(c.lastVisitAt, now)}` : ""].filter(Boolean).join(" · ")}
            </td>
            <td className="px-3 py-1.5 text-right" onClick={(e) => e.stopPropagation()}>
                {!done && <Button variant="outline" className="border-border/70" onClick={onComplete}>전화 완료</Button>}
            </td>
        </tr>
    );
}

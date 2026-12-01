"use client";

import { Suspense, useState } from "react";
import { usePathname, useRouter, useSearchParams } from "next/navigation";
import { Search, X } from "lucide-react";
import { toast } from "sonner";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { Select, SelectContent, SelectGroup, SelectItem, SelectLabel, SelectSeparator, SelectTrigger, SelectValue } from "@/components/ui/select";
import { Dialog, DialogContent, DialogHeader, DialogTitle } from "@/components/ui/dialog";
import { useAsyncConfirm } from "@/components/ui/alert-dialog";
import { cn } from "@/lib/utils";
import type { ProspectRow } from "@/lib/prospects/service";
import { useProspectLists } from "../hooks/useProspects";
import { saveProspectState } from "../api";
import { ago, dateOnly } from "../utils/format";
import { ProspectShell } from "./ProspectShell";
import { ProspectDetailSheet } from "./ProspectDetailSheet";

const ALL = "all";
const STEP = 20;
const HEAD = "border-b px-3 py-2 text-left text-xs font-medium text-muted-foreground";
const CELL = "px-3 py-2.5 text-sm";

/** 잠재리드 — 자동화 규칙(잠재리드 정의)마다 맞는 기업 목록 */
export function ProspectListPage() {
    const [blockedOpen, setBlockedOpen] = useState(false);
    return (
        <Suspense>
            <ProspectShell
                title="잠재리드리스트"
                right={() => <Button variant="outline" className="border-border/70" onClick={() => setBlockedOpen(true)}>자동연락 차단 목록</Button>}
            >
                {(ws) => <Lists key={ws} workspaceId={ws} blockedOpen={blockedOpen} onBlockedOpenChange={setBlockedOpen} />}
            </ProspectShell>
        </Suspense>
    );
}

function Lists({ workspaceId, blockedOpen, onBlockedOpenChange }: { workspaceId: number; blockedOpen: boolean; onBlockedOpenChange: (open: boolean) => void }) {
    const { data, error, isLoading, mutate } = useProspectLists(workspaceId);
    const { confirm, confirmationDialog } = useAsyncConfirm();
    const params = useSearchParams();
    const router = useRouter();
    const pathname = usePathname();
    const [q, setQ] = useState("");
    const setParam = (key: string, value: string | null) => {
        const next = new URLSearchParams(params.toString());
        if (value) next.set(key, value);
        else next.delete(key);
        router.replace(`${pathname}?${next}`, { scroll: false });
    };
    const selected = Number(params.get("record")) || null;
    const ruleParam = params.get("rule") ?? ALL;

    const setPaused = async (row: ProspectRow, paused: boolean) => {
        try {
            await saveProspectState(row.recordId, workspaceId, { paused });
            toast.success(paused ? "자동연락을 차단했어요." : "차단을 풀었어요.");
            void mutate();
        } catch (e) {
            toast.error(e instanceof Error ? e.message : "저장하지 못했어요.");
        }
    };
    const block = (row: ProspectRow) =>
        confirm({
            title: "잠재리드 자동연락을 중단할까요?",
            description: `${row.company || row.email}에 자동 메일·전화를 더 하지 않아요. 자동연락 차단 목록에서 풀 수 있어요.`,
            confirmLabel: "중단",
            confirmVariant: "default",
            onConfirm: () => setPaused(row, true),
        });

    if (isLoading && !data) return <p className="text-sm text-muted-foreground">불러오는 중…</p>;
    if (error || !data) return (
        <div role="alert" className="space-y-2">
            <p className="text-sm text-destructive">잠재리드를 불러오지 못했어요.</p>
            <Button variant="outline" className="border-border/70" onClick={() => void mutate()}>다시 불러오기</Button>
        </div>
    );

    const now = Date.parse(data.asOf);
    const byId = new Map(data.rows.map((r) => [r.recordId, r]));
    const rule = data.rules.find((r) => String(r.id) === ruleParam) ?? null;
    const shown = rule ? [rule] : data.rules;
    const needle = q.trim().toLowerCase();
    const rowsOf = (ids: number[]) =>
        ids.map((id) => byId.get(id)!).filter((r) => r && (!needle || [r.company, r.person, r.email, r.phone].some((v) => v.toLowerCase().includes(needle))));

    return (
        <div className="space-y-3">
            {confirmationDialog}
            <div className="flex flex-wrap items-center justify-between gap-3">
                <Select value={rule ? String(rule.id) : ALL} onValueChange={(v) => setParam("rule", v === ALL ? null : v)}>
                    <SelectTrigger aria-label="규칙" className="w-72 border-border/70"><SelectValue /></SelectTrigger>
                    <SelectContent>
                        <SelectItem value={ALL}>전체</SelectItem>
                        {([["활성 규칙", data.rules.filter((r) => r.enabled)], ["비활성 규칙", data.rules.filter((r) => !r.enabled)]] as const).map(([label, group]) => group.length > 0 && (
                            <SelectGroup key={label}>
                                <SelectSeparator />
                                <SelectLabel>{label}</SelectLabel>
                                {group.map((r) => (
                                    <SelectItem key={r.id} value={String(r.id)}>
                                        <span className={cn("truncate", !r.enabled && "text-muted-foreground")}>{r.name}</span>
                                        <span className="tabular-nums text-muted-foreground">{r.recordIds.length}</span>
                                    </SelectItem>
                                ))}
                            </SelectGroup>
                        ))}
                    </SelectContent>
                </Select>
                <div className="relative w-56">
                    <Search className="pointer-events-none absolute left-2.5 top-1/2 h-4 w-4 -translate-y-1/2 text-muted-foreground" />
                    <Input className="border-border/70 pl-8" placeholder="회사·담당자·이메일·번호" value={q} onChange={(e) => setQ(e.target.value)} />
                </div>
            </div>

            {!data.rules.length ? (
                <p className="py-12 text-center text-sm text-muted-foreground">자동화 규칙이 없어요.</p>
            ) : shown.map((r) => {
                const rows = rowsOf(r.recordIds);
                if (!rule && needle && !rows.length) return null;
                return (
                    <section key={r.id} className="space-y-1.5">
                        {!rule && (
                            <h2 className={cn("flex items-center gap-1.5 pt-2 text-sm font-semibold", !r.enabled && "text-muted-foreground")}>
                                {r.name}
                                <span className="font-normal tabular-nums text-muted-foreground">{rows.length}</span>
                                {!r.enabled && <span className="text-xs font-normal">비활성</span>}
                            </h2>
                        )}
                        <ProspectTable key={`${r.id}:${needle}`} rows={rows} now={now} selectedId={selected} empty={needle ? "찾는 기업이 없어요." : "맞는 기업이 없어요."}
                            onOpen={(id) => setParam("record", String(id))} onBlock={block} />
                    </section>
                );
            })}

            <Dialog open={blockedOpen} onOpenChange={onBlockedOpenChange}>
                <DialogContent className="flex max-h-[80vh] flex-col gap-0 p-0 sm:max-w-3xl">
                    <DialogHeader className="border-b px-6 py-4"><DialogTitle>자동연락 차단 목록</DialogTitle></DialogHeader>
                    <div className="min-h-0 flex-1 overflow-y-auto scrollbar-thin">
                        <ProspectTable rows={data.blocked} now={now} selectedId={null} empty="차단한 기업이 없어요."
                            onOpen={(id) => { onBlockedOpenChange(false); setParam("record", String(id)); }}
                            action={(row) => <Button variant="ghost" size="sm" onClick={() => void setPaused(row, false)}>해제</Button>} />
                    </div>
                </DialogContent>
            </Dialog>

            <ProspectDetailSheet workspaceId={workspaceId} recordId={selected} onClose={() => setParam("record", null)} onChanged={() => void mutate()} />
        </div>
    );
}

function ProspectTable({ rows, now, selectedId, empty, onOpen, onBlock, action }: {
    rows: ProspectRow[]; now: number; selectedId: number | null; empty: string;
    onOpen: (recordId: number) => void; onBlock?: (row: ProspectRow) => void; action?: (row: ProspectRow) => React.ReactNode;
}) {
    const [limit, setLimit] = useState(STEP);
    return (
        <div className="overflow-x-auto border-y bg-background">
            <table className="w-full min-w-[880px] table-fixed border-collapse">
                <colgroup>
                    <col className="w-[20%]" /><col className="w-[12%]" /><col className="w-[22%]" /><col className="w-[14%]" /><col className="w-[12%]" /><col className="w-[14%]" /><col className="w-[56px]" />
                </colgroup>
                <thead>
                    <tr>
                        <th className={HEAD}>기업</th><th className={HEAD}>담당자</th><th className={HEAD}>이메일</th><th className={HEAD}>연락처</th>
                        <th className={HEAD}>최근 접속</th><th className={HEAD}>최근 연락</th><th className={HEAD} />
                    </tr>
                </thead>
                <tbody>
                    {rows.length === 0 ? (
                        <tr><td colSpan={7} className="py-10 text-center text-sm text-muted-foreground">{empty}</td></tr>
                    ) : rows.slice(0, limit).map((row) => (
                        <tr key={row.recordId} onClick={() => onOpen(row.recordId)}
                            className={cn("group cursor-pointer border-b last:border-b-0 hover:bg-muted/40", selectedId === row.recordId && "bg-accent hover:bg-accent")}>
                            <td className={cn(CELL, "truncate font-medium")}>{row.company || "-"}</td>
                            <td className={cn(CELL, "truncate")}>{row.person || "-"}</td>
                            <td className={cn(CELL, "truncate text-muted-foreground")}>{row.email || "-"}</td>
                            <td className={cn(CELL, "truncate tabular-nums text-muted-foreground")}>{row.phone || "-"}</td>
                            <td className={cn(CELL, "text-muted-foreground")}>{ago(row.lastVisitAt, now)}</td>
                            <td className={cn(CELL, "truncate text-muted-foreground")}>{row.lastContact ? `${row.lastContact.method} · ${dateOnly(row.lastContact.at)}` : "-"}</td>
                            <td className="px-2 py-1 text-right" onClick={(e) => e.stopPropagation()}>
                                {action ? action(row) : onBlock && (
                                    <Button variant="ghost" size="icon" aria-label="자동연락 중단" className="opacity-0 focus-visible:opacity-100 group-hover:opacity-100" onClick={() => onBlock(row)}>
                                        <X className="h-4 w-4 text-muted-foreground" />
                                    </Button>
                                )}
                            </td>
                        </tr>
                    ))}
                </tbody>
            </table>
            {rows.length > limit && (
                <div className="border-t p-1.5 text-center">
                    <Button variant="ghost" size="sm" onClick={() => setLimit((n) => n + STEP)}>더보기 ({(rows.length - limit).toLocaleString()}건 남음)</Button>
                </div>
            )}
        </div>
    );
}

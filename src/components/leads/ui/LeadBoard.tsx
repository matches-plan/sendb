"use client";

import { useCallback, useEffect, useMemo, useState } from "react";
import { Link2, Link2Off, Pencil, Plus, Search, Trash2 } from "lucide-react";
import {
    DropdownMenu,
    DropdownMenuContent,
    DropdownMenuItem,
    DropdownMenuTrigger,
} from "@/components/ui/dropdown-menu";
import { toast } from "sonner";
import { useSWRConfig } from "swr";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { Tabs, TabsList, TabsTrigger } from "@/components/ui/tabs";
import DeleteConfirmDialog from "@/components/records/DeleteConfirmDialog";
import { useRecords } from "@/hooks/useRecords";
import type { FieldDefinition, FilterCondition } from "@/types";
import { deleteLeads, fetchLead, updateLead } from "../api";
import type { LeadRecord } from "../types";
import { STATUS_KEY } from "../utils/lead-fields";
import { useLeadStatuses } from "../hooks/useLeadStatuses";
import { LEAD_STATUS_COLORS } from "@/lib/leads/statuses";
import { CreateLeadDialog } from "./CreateLeadDialog";
import { LeadDetailPanel } from "./LeadDetailPanel";
import { LeadStatusGroup } from "./LeadStatusGroup";
import { LeadTable } from "./LeadTable";
import { useSession } from "@/contexts/SessionContext";
import { BusinessCardButton } from "@/components/sales/ui/BusinessCardButton";
import type { CardFields } from "@/components/sales/types";
import { useSalesLeads, SALES_LEADS_KEY } from "@/components/sales/hooks/useSalesLeads";
import { LinkCompanyDialog } from "@/components/sales/ui/LinkCompanyDialog";
import { BulkCardDialog } from "@/components/sales/ui/BulkCardDialog";
import { SalesImportButton } from "@/components/sales/ui/SalesImportButton";
import { UnlinkCompanyDialog } from "@/components/sales/ui/UnlinkCompanyDialog";
import { companyKey } from "../utils/lead-fields";
import { useWorkspaces } from "@/hooks/useWorkspaces";
import { workspaceLabel } from "@/lib/workspace-label";
import { cn } from "@/lib/utils";

interface LeadBoardProps {
    workspaceId: number | null;
    partitionId: number;
    fields: FieldDefinition[];
    /** sales: 영업관리 — 명함 등록·우리 담당자·미팅 기록이 붙는다 */
    mode?: "lead" | "sales";
    /** 처음부터 열어 둘 리드 (리드관리 전체 탭에서 누른 리드) */
    initialSelected?: LeadRecord | null;
    /** 리드관리: 이 사업부의 리드함 — 주면 모두 한 목록으로 보이고 리드함별로 골라 본다 */
    inboxes?: Array<{ id: number; name: string }>;
    /** 리드관리: 리드함 추가·이름 바꾸기·삭제 (관리자만) */
    inboxActions?: {
        create: () => void;
        rename: (id: number, name: string) => void;
        remove: (id: number, name: string) => void;
    };
}

const ALL = "__all__";
const IMPORTANT = "__important__";
const MINE = "__mine__";

/** 리드 관리 오른쪽 영역 — 상태 탭 · 검색 · 표 · 오른쪽 상세 패널. 파티션이 바뀌면 key로 새로 그린다 */
export function LeadBoard({ workspaceId, partitionId, fields, mode = "lead", initialSelected = null, inboxes, inboxActions }: LeadBoardProps) {
    const sales = mode === "sales";
    // 리드관리: 사업부 리드함 전체를 한 목록으로. inbox를 고르면 그 리드함만
    const merged = !sales && !!inboxes;
    const [inbox, setInbox] = useState<number | null>(null);
    const [inboxMenu, setInboxMenu] = useState<{ id: number; name: string; x: number; y: number } | null>(null);
    const scope = { workspaceScope: merged, inbox: merged ? inbox : null };
    const inboxNames = useMemo(
        () => (merged && inboxes && inboxes.length > 1 ? new Map(inboxes.map((p) => [p.id, p.name])) : undefined),
        [merged, inboxes],
    );
    const { user } = useSession();
    const [cardPrefill, setCardPrefill] = useState<CardFields | null>(null);
    // 명함 여러 장을 한꺼번에 고른 경우
    const [bulkCards, setBulkCards] = useState<File[] | null>(null);
    // 영업관리: 상세 오른쪽에 나란히 여는 연관 리드
    const [secondary, setSecondary] = useState<LeadRecord | null>(null);
    const statusField = fields.find((f) => f.key === STATUS_KEY && f.fieldType === "select");
    // 상태 목록·순서는 워크스페이스 설정(리드 대응상태)을 따른다
    const { enabled: statusOptions } = useLeadStatuses(workspaceId, statusField?.options ?? []);
    const statusColors = useMemo(
        () => ({ ...LEAD_STATUS_COLORS, ...(statusField?.optionColors ?? {}) }),
        [statusField],
    );

    const [tab, setTab] = useState(ALL);
    const [searchInput, setSearchInput] = useState("");
    const [search, setSearch] = useState("");
    const [page, setPage] = useState(1);
    const [selected, setSelected] = useState<LeadRecord | null>(initialSelected);
    // 리드 상세 오른쪽 절반에 연 콜드메일
    const [mailLogId, setMailLogId] = useState<number | null>(null);
    const [checkedIds, setCheckedIds] = useState<Set<number>>(new Set());
    const [deleteIds, setDeleteIds] = useState<number[] | null>(null);
    const [createOpen, setCreateOpen] = useState(false);

    // 검색은 입력이 멈춘 뒤 0.3초에
    useEffect(() => {
        const t = setTimeout(() => {
            setSearch(searchInput.trim());
            setPage(1);
        }, 300);
        return () => clearTimeout(t);
    }, [searchInput]);

    // 상태 묶음마다 따로 불러오므로 이 파티션의 목록을 한꺼번에 새로고침
    const { mutate } = useSWRConfig();
    const refreshAll = useCallback(() => {
        const prefix = sales ? SALES_LEADS_KEY : `/api/partitions/${partitionId}/records?`;
        mutate((key) => typeof key === "string" && key.startsWith(prefix));
        // 같은 기업 담당자 목록도 같이 새로
        if (sales) mutate((key) => typeof key === "string" && key.endsWith("/related"));
    }, [mutate, partitionId, sales]);

    // 상태 탭 하나를 볼 때만 쓰는 목록
    const filters = useMemo<FilterCondition[]>(
        () =>
            tab === ALL || tab === IMPORTANT
                ? []
                : tab === MINE
                  ? [{ field: "owner", operator: "equals", value: user?.id ?? "" }]
                  : [{ field: STATUS_KEY, operator: "equals", value: tab }],
        [tab, user?.id],
    );
    const single = useRecords({
        partitionId: sales || tab === ALL ? null : partitionId,
        page,
        pageSize: 50,
        search: search || undefined,
        filters,
        sortField: "registeredAt",
        sortOrder: "desc",
        leadExtras: true,
        important: tab === IMPORTANT,
        ...scope,
    });
    // 중요 탭 숫자 칩 — 오늘 연락할 리드 + 연락일 지났는데 댓글 없는 리드
    const importantCount = useRecords({ partitionId: sales ? null : partitionId, page: 1, pageSize: 1, important: true, ...scope });
    const allCount = useRecords({ partitionId: sales ? null : partitionId, page: 1, pageSize: 1, search: search || undefined, ...scope });
    // 리드함별 건수 (검색 반영, 리드함 선택과 상관없이)
    const inboxCount = useRecords({
        partitionId: merged && (inboxes?.length ?? 0) > 0 ? partitionId : null,
        page: 1,
        pageSize: 1,
        search: search || undefined,
        workspaceScope: true,
        inboxCounts: true,
    });
    // 영업관리: 모든 사업부를 가로지르는 목록 (사업부 탭이면 그 사업부만)
    // 영업관리 '전체'는 사업부별로 묶어 보여줘서 한 번에 넉넉히 불러온다
    const salesAll = sales && workspaceId === null;
    const salesList = useSalesLeads({ enabled: sales, workspaceId, mine: tab === MINE, search, page: salesAll ? 1 : page, pageSize: salesAll ? 200 : 50 });
    const { workspaces: allWorkspaces } = useWorkspaces();
    const list = sales ? salesList : single;

    const changeStatus = (status: string) => changeField(STATUS_KEY, status);

    /** 열린 리드의 칸 하나 바로 저장 (대응상태·우리 담당자 등) */
    const changeField = async (key: string, value: unknown) => {
        if (!selected) return;
        const prev = selected;
        setSelected({ ...prev, data: { ...(prev.data as Record<string, unknown>), [key]: value } });
        const result = await updateLead(prev.id, { [key]: value });
        if (!result.success) {
            setSelected(prev);
            toast.error(result.error || "상태 변경에 실패했습니다.");
            return;
        }
        refreshAll();
    };

    const changeSecondaryField = async (key: string, value: unknown) => {
        if (!secondary) return;
        const prev = secondary;
        setSecondary({ ...prev, data: { ...(prev.data as Record<string, unknown>), [key]: value } });
        const result = await updateLead(prev.id, { [key]: value });
        if (!result.success) {
            setSecondary(prev);
            toast.error(result.error || "저장하지 못했습니다.");
            return;
        }
        refreshAll();
    };

    const [linkOpen, setLinkOpen] = useState(false);
    // 체크한 것 중 같은 기업에 묶인 리드 (직접 묶었거나, 같은 기업명이 2명 이상)
    const companyCounts = new Map<string, number>();
    for (const r of list.records as LeadRecord[]) {
        const k = companyKey((r.data as Record<string, unknown>)?.companyName ?? (r.data as Record<string, unknown>)?.companyname);
        if (k) companyCounts.set(k, (companyCounts.get(k) ?? 0) + 1);
    }
    const checkedGrouped = (list.records as LeadRecord[]).filter((r) => {
        if (!checkedIds.has(r.id)) return false;
        const d = (r.data ?? {}) as Record<string, unknown>;
        return (typeof d.leadGroupId === "string" && !!d.leadGroupId) || (companyCounts.get(companyKey(d.companyName ?? d.companyname)) ?? 0) > 1;
    });
    const [unlinkOpen, setUnlinkOpen] = useState(false);

    const confirmDelete = async () => {
        if (!deleteIds) return;
        const result = await deleteLeads(deleteIds);
        if (!result.success) {
            toast.error(result.error || "삭제에 실패했습니다.");
            return;
        }
        toast.success(sales ? `영업고객 ${deleteIds.length}명을 삭제했습니다.` : `리드 ${deleteIds.length}건을 삭제했습니다.`);
        if (selected && deleteIds.includes(selected.id)) setSelected(null);
        setCheckedIds(new Set());
        setDeleteIds(null);
        refreshAll();
    };

    const tableProps = {
        fields,
        statusColors,
        mode,
        selectedId: selected?.id ?? null,
        onSelect: (r: LeadRecord) => {
            setSelected(r);
            setSecondary(null);
            setMailLogId(null);
        },
        onOpenMail: sales
            ? undefined
            : (r: LeadRecord, logId: number) => {
                  setSelected(r);
                  setSecondary(null);
                  setMailLogId(logId);
              },
        checkedIds,
        onCheckedChange: setCheckedIds,
        inboxNames,
    };
    // 켜진 상태들 → 목록에 없는 상태(기타) → 미지정
    const groups: Array<{ key: string; status: string; exclude?: string[] }> = [
        ...statusOptions.map((s) => ({ key: s, status: s })),
        { key: "__other__", status: "", exclude: statusOptions },
        { key: "__none__", status: "" },
    ];

    return (
        <div className="flex min-h-0 flex-1 flex-col">
            <div className="flex flex-wrap items-center justify-between gap-3 border-b p-3">
                <Tabs
                    value={tab}
                    onValueChange={(v) => {
                        setTab(v);
                        setPage(1);
                        setCheckedIds(new Set());
                    }}
                >
                    <TabsList>
                        <TabsTrigger value={ALL}>전체</TabsTrigger>
                        {sales ? (
                            // 영업관리는 상태 없이 전체 / 내 담당만
                            <TabsTrigger value={MINE}>내 담당</TabsTrigger>
                        ) : (
                            <>
                                <TabsTrigger value={IMPORTANT} className="gap-1.5">
                                    중요
                                    {importantCount.total > 0 && (
                                        <span className="rounded-full bg-rose-600 px-1.5 text-[10px] leading-4 text-white">
                                            {importantCount.total}
                                        </span>
                                    )}
                                </TabsTrigger>
                                {statusOptions.map((s) => (
                                    <TabsTrigger key={s} value={s}>
                                        {s}
                                    </TabsTrigger>
                                ))}
                            </>
                        )}
                    </TabsList>
                </Tabs>
                <div className="flex w-full items-center gap-2 max-md:flex-wrap md:w-auto">
                    {checkedIds.size > 0 ? (
                        <>
                            <span className="text-sm">{checkedIds.size}건 선택</span>
                            <Button variant="ghost" size="sm" onClick={() => setCheckedIds(new Set())}>
                                선택 해제
                            </Button>
                            {sales && checkedGrouped.length > 0 && (
                                <Button variant="outline" size="sm" onClick={() => setUnlinkOpen(true)}>
                                    <Link2Off className="mr-1 h-4 w-4" />
                                    묶인 기업에서 빼기
                                </Button>
                            )}
                            {sales && checkedIds.size >= 2 && (
                                <Button variant="outline" size="sm" onClick={() => setLinkOpen(true)}>
                                    <Link2 className="mr-1 h-4 w-4" />
                                    같은 기업으로 묶기
                                </Button>
                            )}
                            <Button variant="destructive" size="sm" onClick={() => setDeleteIds([...checkedIds])}>
                                <Trash2 className="mr-1 h-4 w-4" />
                                삭제
                            </Button>
                        </>
                    ) : (
                        <span className="shrink-0 whitespace-nowrap text-sm text-muted-foreground">
                            전체 {(tab === ALL && !sales ? allCount.total : list.total).toLocaleString()}건
                        </span>
                    )}
                    <div className="relative min-w-0 flex-1 md:flex-none">
                        <Search className="absolute left-2.5 top-1/2 h-4 w-4 -translate-y-1/2 text-muted-foreground" />
                        <Input
                            value={searchInput}
                            onChange={(e) => setSearchInput(e.target.value)}
                            placeholder="기업명 · 이름 · 연락처 검색"
                            className="h-9 w-full pl-8 md:w-64"
                        />
                    </div>
                    {sales && (
                        <BusinessCardButton
                            onScanned={(fields) => {
                                setCardPrefill(fields);
                                setCreateOpen(true);
                            }}
                            onMany={setBulkCards}
                        />
                    )}
                    {sales && <SalesImportButton workspaceId={workspaceId} onImported={refreshAll} />}
                    <Button
                        size="sm"
                        onClick={() => {
                            setCardPrefill(null);
                            setCreateOpen(true);
                        }}
                    >
                        <Plus className="mr-1 h-4 w-4" />
                        {sales ? "직접 추가" : "리드 추가"}
                    </Button>
                </div>
            </div>

            {merged && inboxes && (inboxNames || inboxActions) && (
                <div className="flex flex-wrap items-center gap-1.5 border-b px-3 py-2">
                    {/* 리드함이 하나면 그 리드함만 (오른쪽 클릭으로 이름 바꾸기·삭제) */}
                    {(inboxes.length > 1 ? [{ id: null as number | null, name: "전체 리드함" }, ...inboxes] : inboxes).map((p) => {
                        const n = p.id === null
                            ? Object.values(inboxCount.inboxCounts ?? {}).reduce((a, b) => a + b, 0)
                            : (inboxCount.inboxCounts?.[p.id] ?? 0);
                        const single = inboxes.length === 1;
                        const active = single || inbox === p.id;
                        // 리드가 없는 리드함은 흐리게 (새로 만든 리드함도 보이고 오른쪽 클릭으로 관리)
                        const empty = p.id !== null && n === 0 && !active;
                        return (
                            <button
                                key={p.id ?? "all"}
                                type="button"
                                onClick={() => {
                                    if (single) return;
                                    setInbox(p.id);
                                    setPage(1);
                                    setCheckedIds(new Set());
                                }}
                                onContextMenu={
                                    inboxActions && p.id !== null
                                        ? (e) => {
                                              e.preventDefault();
                                              setInboxMenu({ id: p.id!, name: p.name, x: e.clientX, y: e.clientY });
                                          }
                                        : undefined
                                }
                                className={cn(
                                    "inline-flex items-center gap-1.5 rounded-md px-2.5 py-1 text-sm",
                                    active ? "bg-foreground text-background" : "bg-muted/60 text-muted-foreground hover:bg-muted hover:text-foreground",
                                    empty && "opacity-50 hover:opacity-100",
                                )}
                            >
                                {p.name}
                                <span className={cn("tabular-nums text-xs", active ? "text-background/70" : "")}>{n.toLocaleString()}</span>
                            </button>
                        );
                    })}
                    {inboxActions && (
                        <Button variant="ghost" size="xs" className="ml-auto text-muted-foreground" onClick={inboxActions.create}>
                            <Plus className="h-3.5 w-3.5" />
                            리드함 추가
                        </Button>
                    )}
                    {/* 리드함 칩 오른쪽 클릭 — 이름 바꾸기·삭제 (사업부 탭과 같은 방식) */}
                    <DropdownMenu open={!!inboxMenu} onOpenChange={(v) => !v && setInboxMenu(null)}>
                        <DropdownMenuTrigger asChild>
                            <span className="pointer-events-none fixed size-0" style={{ left: inboxMenu?.x ?? 0, top: inboxMenu?.y ?? 0 }} />
                        </DropdownMenuTrigger>
                        <DropdownMenuContent align="start" className="min-w-32">
                            <DropdownMenuItem onClick={() => inboxMenu && inboxActions?.rename(inboxMenu.id, inboxMenu.name)}>
                                <Pencil className="h-4 w-4" />
                                이름 바꾸기
                            </DropdownMenuItem>
                            <DropdownMenuItem variant="destructive" onClick={() => inboxMenu && inboxActions?.remove(inboxMenu.id, inboxMenu.name)}>
                                <Trash2 className="h-4 w-4" />
                                삭제
                            </DropdownMenuItem>
                        </DropdownMenuContent>
                    </DropdownMenu>
                </div>
            )}

            {tab === ALL && !sales ? (
                <div className="min-h-0 flex-1 overflow-y-auto">
                    {groups.map((g) => (
                        <LeadStatusGroup
                            key={g.key}
                            partitionId={partitionId}
                            {...scope}
                            status={g.status}
                            exclude={g.exclude}
                            search={search}
                            {...tableProps}
                        />
                    ))}
                    {!allCount.isLoading && allCount.total === 0 && (
                        <div className="py-16 text-center text-sm text-muted-foreground">리드가 없습니다.</div>
                    )}
                </div>
            ) : salesAll ? (
                // 영업관리 전체: 사업부별 묶음 (여러 사업부에 걸친 리드는 각 사업부에 다 보인다)
                <div className="min-h-0 flex-1 overflow-y-auto">
                    {allWorkspaces.map((ws) => {
                        const rows = (list.records as LeadRecord[]).filter((r) => {
                            const ids = (r.data as Record<string, unknown>)?.workspaceIds;
                            return r.workspaceId === ws.id || (Array.isArray(ids) && ids.includes(ws.id));
                        });
                        if (rows.length === 0) return null;
                        return (
                            <section key={ws.id} className="border-b">
                                <div className="flex items-center gap-2 border-b bg-muted/30 px-3 py-2 text-sm">
                                    <span className="font-medium">{workspaceLabel(ws)}</span>
                                    <span className="text-muted-foreground">{rows.length}명</span>
                                </div>
                                <LeadTable {...tableProps} records={rows} isLoading={false} hideStatus embedded />
                            </section>
                        );
                    })}
                    {!list.isLoading && list.records.length === 0 && (
                        <div className="py-16 text-center text-sm text-muted-foreground">영업고객이 없습니다.</div>
                    )}
                    {list.total > list.records.length && (
                        <p className="py-3 text-center text-xs text-muted-foreground">
                            최근 {list.records.length}명만 보여요. 사업부 탭이나 검색으로 좁혀 보세요.
                        </p>
                    )}
                </div>
            ) : (
                <LeadTable
                    {...tableProps}
                    records={list.records as LeadRecord[]}
                    isLoading={list.isLoading}
                    page={page}
                    totalPages={list.totalPages}
                    onPageChange={setPage}
                    hideStatus={sales || tab !== IMPORTANT}
                />
            )}

            {selected && (
                <LeadDetailPanel
                    key={selected.id}
                    record={selected}
                    fields={fields}
                    statusOptions={statusOptions}
                    statusColors={statusColors}
                    onClose={() => {
                        setSelected(null);
                        setSecondary(null);
                        setMailLogId(null);
                    }}
                    mailLogId={mailLogId}
                    onMailChange={setMailLogId}
                    secondary={secondary}
                    onOpenRelated={setSecondary}
                    onCloseRelated={() => setSecondary(null)}
                    onSecondaryFieldChange={changeSecondaryField}
                    onRecordUpdate={(r) => {
                        setSelected((prev) => (prev && prev.id === r.id ? { ...prev, ...r } : prev));
                        setSecondary((prev) => (prev && prev.id === r.id ? { ...prev, ...r } : prev));
                    }}
                    onStatusChange={changeStatus}
                    onFieldChange={changeField}
                    mode={mode}
                    onDelete={() => setDeleteIds([selected.id])}
                    onCommentAdded={async () => {
                        refreshAll();
                        // 댓글에서 다음 연락일을 정했을 수 있어 열린 리드를 다시 읽는다 (유입경로 등 표 전용 값은 유지)
                        const result = await fetchLead(selected.id);
                        if (result.success && result.data) {
                            setSelected((prev) => (prev && prev.id === result.data!.id ? { ...prev, data: result.data!.data } : prev));
                        }
                    }}
                />
            )}
            <CreateLeadDialog
                key={cardPrefill ? "card" : "manual"}
                open={createOpen}
                onOpenChange={setCreateOpen}
                partitionId={merged && inbox ? inbox : partitionId}
                fields={fields}
                mode={mode}
                prefill={cardPrefill}
                workspaceId={workspaceId}
                onCreated={refreshAll}
            />
            {sales && bulkCards && (
                <BulkCardDialog files={bulkCards} workspaceId={workspaceId} onOpenChange={(v) => !v && setBulkCards(null)} onDone={refreshAll} />
            )}
            {sales && unlinkOpen && checkedGrouped.length > 0 && (
                <UnlinkCompanyDialog
                    recordIds={checkedGrouped.map((r) => r.id)}
                    currentName={String((checkedGrouped[0].data as Record<string, unknown>)?.companyName ?? "")}
                    originalName={
                        checkedGrouped.length === 1 && typeof (checkedGrouped[0].data as Record<string, unknown>)?.originalCompanyName === "string"
                            ? String((checkedGrouped[0].data as Record<string, unknown>).originalCompanyName)
                            : null
                    }
                    onOpenChange={setUnlinkOpen}
                    onDone={() => {
                        setCheckedIds(new Set());
                        refreshAll();
                    }}
                />
            )}
            {sales && linkOpen && (
                <LinkCompanyDialog
                    leads={list.records.filter((r) => checkedIds.has(r.id)) as LeadRecord[]}
                    onOpenChange={setLinkOpen}
                    onLinked={() => {
                        setCheckedIds(new Set());
                        refreshAll();
                    }}
                />
            )}
            <DeleteConfirmDialog
                open={deleteIds !== null}
                onOpenChange={(v) => !v && setDeleteIds(null)}
                count={deleteIds?.length ?? 0}
                onConfirm={confirmDelete}
            />
        </div>
    );
}

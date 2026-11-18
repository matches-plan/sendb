import { Badge } from "@/components/ui/badge";
import { VERDICT_LABELS } from "@/lib/prospects/rules";
import { cn } from "@/lib/utils";
import type { Verdict } from "../types";

const TONE: Record<Verdict, string> = {
    testing: "border-border text-muted-foreground",
    effective: "border-emerald-300 text-emerald-700 dark:text-emerald-300",
    ineffective: "border-rose-300 text-rose-700 dark:text-rose-300",
    insufficient: "border-amber-300 text-amber-700 dark:text-amber-300",
};

export function VerdictBadge({ verdict }: { verdict: Verdict }) {
    return <Badge variant="outline" className={cn("font-normal", TONE[verdict])}>{VERDICT_LABELS[verdict]}</Badge>;
}

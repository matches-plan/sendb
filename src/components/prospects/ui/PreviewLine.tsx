import type { RulePreview } from "../types";
import { pct } from "../utils/format";

/** 최근 90일 기업에 규칙을 대 본 결과 */
export function PreviewLine({ preview: p }: { preview: RulePreview }) {
    return (
        <div className="rounded-lg bg-muted/50 px-3 py-2.5 text-sm">
            <p>
                최근 90일 기업 {p.total.toLocaleString()}곳 중 <b>{p.matched.toLocaleString()}곳</b>이 조건에 맞아요.
                그중 신청 {p.matchedApplied}곳 ({pct(p.matchedApplied, p.matched)}) · 전체 신청률 {pct(p.appliedTotal, p.total)}
            </p>
            <p className="mt-0.5 text-xs text-muted-foreground">
                조건에 맞는 미신청 기업 {p.open.toLocaleString()}곳{p.examples.length ? ` · ${p.examples.join(", ")}` : ""}
            </p>
        </div>
    );
}

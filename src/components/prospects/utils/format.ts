export function duration(seconds: number) {
    if (seconds < 60) return `${seconds}초`;
    const m = Math.round(seconds / 60);
    return m < 60 ? `${m}분` : `${Math.floor(m / 60)}시간 ${m % 60}분`;
}
const KST = { timeZone: "Asia/Seoul" } as const;
export function ago(iso: string, now = Date.now()) {
    const d = Math.floor((now - Date.parse(iso)) / 86_400_000);
    if (d <= 0) return "오늘";
    if (d === 1) return "어제";
    if (d < 30) return `${d}일 전`;
    return `${Math.floor(d / 30)}달 전`;
}
export const dateTime = (iso: string) => new Date(iso).toLocaleString("ko-KR", { ...KST, month: "numeric", day: "numeric", hour: "2-digit", minute: "2-digit" });
export const dateOnly = (iso: string) => new Date(iso).toLocaleDateString("ko-KR", { ...KST, month: "numeric", day: "numeric" });
export const pct = (a: number, n: number) => (n ? `${(Math.round((a / n) * 1000) / 10).toLocaleString()}%` : "-");
/** 주소에서 경로만 ("https://a.com/x?q=1" → "/x") */
export function pathOf(url: string | null | undefined) {
    const rest = (url ?? "").trim().replace(/^[a-z][a-z0-9+.-]*:\/\/[^/]+/i, "");
    return rest.split("?")[0].split("#")[0] || "/";
}

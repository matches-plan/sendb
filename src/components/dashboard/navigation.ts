import { Home, Table2, MessageSquare, MessageCircle, Mail, Package, FileText, FileSignature, CreditCard, Layers, History, Activity, Users, BarChart3, TrendingUp, Briefcase, ListTodo, Contact, Settings, Store, UserSearch, FlaskConical, PhoneCall, Workflow } from "lucide-react";

/** badge: 메뉴 옆 빨간 숫자 (dueCalls = 오늘까지 할 전화) */
export type NavItem = { href: string; label: string; icon: typeof Home; badge?: "dueCalls" };

/** 사이드바 메뉴 묶음 (genius-hub-erp처럼 그룹 제목 + 메뉴). group이 없으면 제목 없이 */
export const navGroups: Array<{ group?: string; items: NavItem[] }> = [
    { items: [{ href: "/", label: "홈", icon: Home }] },
    {
        group: "리드젠",
        items: [
            { href: "/leadgen/stats", label: "콜드메일통계", icon: TrendingUp },
            { href: "/records", label: "레코드", icon: Table2 },
            { href: "/email", label: "콜드메일", icon: Mail },
            { href: "/email/model-lab", label: "AI 모델 실험실", icon: FlaskConical },
            { href: "/web-forms", label: "웹 폼", icon: FileText },
            { href: "/leadgen/settings", label: "리드젠 설정", icon: Settings },
        ],
    },
    {
        group: "잠재리드",
        items: [
            { href: "/leadgen/prospects/automation", label: "잠재리드너처링", icon: Workflow },
            { href: "/leadgen/prospects", label: "잠재리드리스트", icon: UserSearch },
            { href: "/leadgen/prospects/calls", label: "전화ToDo", icon: PhoneCall, badge: "dueCalls" },
            { href: "/leadgen/prospects/analysis", label: "너처링성과분석", icon: BarChart3 },
        ],
    },
    {
        group: "리드",
        items: [
            { href: "/leads/stats", label: "리드통계", icon: TrendingUp },
            { href: "/leads", label: "리드관리", icon: Users },
        ],
    },
    {
        group: "영업",
        items: [
            { href: "/sales", label: "영업고객", icon: Briefcase },
            { href: "/sales/todo", label: "영업ToDo", icon: ListTodo },
        ],
    },
    {
        group: "상담",
        items: [
            { href: "/inbox", label: "상담톡", icon: MessageSquare },
            { href: "/inbox/stats", label: "상담통계", icon: TrendingUp },
            { href: "/inbox/settings", label: "상담 설정", icon: Settings },
            { href: "/customer-contacts", label: "상담 연락처", icon: Contact },
        ],
    },
    {
        // 이미 고객사가 된 곳에 보내는 안내(가입 축하·신청 안내·소개서 등)
        group: "CRM",
        items: [
            { href: "/crm-email", label: "이메일", icon: Mail },
            { href: "/alimtalk", label: "알림톡", icon: MessageCircle },
        ],
    },
    {
        group: "행동분석",
        items: [
            { href: "/tracker", label: "트래커", icon: Activity },
            { href: "/logs", label: "발송 이력", icon: History },
            { href: "/crm", label: "고객 여정", icon: BarChart3 },
        ],
    },
    {
        group: "기타",
        items: [
            { href: "/esign", label: "전자서명", icon: FileSignature },
            { href: "/products", label: "제품 관리", icon: Package },
        ],
    },
];

export const navItems: NavItem[] = navGroups.flatMap((g) => g.items);

export const bottomNavItems = [
    { href: "/settings/business", label: "사업부 관리", icon: Store },
    { href: "/settings/workspace", label: "워크스페이스", icon: Layers },
    { href: "/settings/billing", label: "요금제", icon: CreditCard },
    { href: "/settings/organization", label: "조직 설정", icon: Settings },
];

const routeLabels: Record<string, string> = {
    ...Object.fromEntries([...navItems, ...bottomNavItems].map(({ href, label }) => [href, label])),
    "/customer-ai": "AI 응대",
    "/customer-imports": "고객 가져오기",
    "/customer-webhooks": "고객 웹훅",
    "/customer-workflows": "고객 자동화",
    "/leadgen": "리드젠",
    "/settings": "설정",
    "/admin": "관리자",
};

const segmentLabels: Record<string, string> = {
    profile: "프로필", templates: "템플릿", links: "연결", "ai-auto": "AI콜드메일 설정", "model-lab": "AI 모델 실험실",
    new: "새로 만들기", visitors: "방문자", journey: "고객 여정", edit: "수정",
    users: "사용자", organizations: "조직", payments: "결제", plans: "요금제",
    contracts: "계약", settings: "설정", versions: "버전",
};

const INTERNAL_ID = /^(?:\d+|[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12})$/i;

// 이 경로들은 독립 페이지 대신 상위 화면의 탭에서 목록을 제공한다.
const ancestorLinks: Record<string, string> = {
    // 콜드메일 고정 본문 규칙·템플릿은 AI 자동발송 목록에서 연다
    "/email/templates": "/email?tab=ai-auto",
    "/email/links": "/email?tab=ai-auto",
    "/crm-email/templates": "/crm-email?tab=templates",
    "/crm-email/links": "/crm-email?tab=links",
    "/email/ai-auto": "/email?tab=ai-auto",
    "/alimtalk/templates": "/alimtalk?tab=templates",
    "/alimtalk/links": "/alimtalk?tab=links",
    "/tracker/visitors": "/tracker",
};

// 메뉴에선 나란히 있는 화면 — 하위 주소여도 경로 표시에 상위로 넣지 않는다 (잠재리드리스트 > 전화ToDo 처럼 보이지 않게)
const siblingParents = new Set(["/leadgen/prospects"]);

export function getBreadcrumbItems(pathname: string, overrides: Record<string, string> = {}) {
    const segments = pathname.split("/").filter(Boolean);
    return segments.flatMap((segment, index) => {
        const href = "/" + segments.slice(0, index + 1).join("/");
        if (index < segments.length - 1 && siblingParents.has(href)) return [];
        // 레코드 상세는 독립 페이지가 없고 목록의 ?id= 딥링크로 열린다.
        const recordLink = segments[0] === "records" && index === 1 ? `/records?id=${encodeURIComponent(segment)}` : "";
        return {
            href: ancestorLinks[href] || recordLink || href,
            label: overrides[segment] || routeLabels[href] || segmentLabels[segment] ||
                (INTERNAL_ID.test(segment) ? "상세" : segment),
        };
    });
}

/**
 * 샌드비 AI 사용설명서 — MCP get_guide가 돌려주는 원문 (단일 출처).
 * 팀원 각자의 AI가 같은 규칙으로 데이터를 쌓게 하는 것이 목적이다. 규칙을 바꾸면 GUIDE_VERSION을 올린다.
 */
export const GUIDE_VERSION = "2026-12-02";

export const GUIDE_TOPICS = {
    start: `# 샌드비 AI 사용설명서 (v${GUIDE_VERSION})

샌드비는 회사의 리드젠 → 잠재리드 → 리드 → 영업 / 상담 / CRM을 한곳에서 관리하는 내부 툴이다.
사람은 상담톡 응대와 리드 통화만 직접 하고, 나머지 기록·설정·분석은 각자의 AI가 이 MCP로 한다.

## 영역
| 영역 | 대상 | 파티션 category | AI가 하는 일 |
| --- | --- | --- | --- |
| 리드젠 | 아직 우리를 모르는 기업(콜드메일 대상) | cold | 대상 등록, AI 콜드메일 규칙 초안·미리보기, 회사 조사, 성과 조회 |
| 잠재리드 | 리드젠 중 메일·방문으로 관심 신호를 보인 기업 | (리드젠 레코드) | 규칙 초안, 대상 목록, 전화ToDo 완료 기록, 성과 분석 |
| 리드 | 우리 서비스에 신청·가입한 기업 | lead | 통화 요약 댓글, 상태·담당자·다음 연락일, 오늘 연락할 곳 |
| 영업 | 밖에서 만난 B2B 상대(행사·협업) | sales | 상대 등록, 미팅 기록·할 일 |
| 상담 | 홈페이지 상담창 문의 | — | (사람이 응대) |
| CRM | 이미 이용 중인 고객 | (고객 플랫폼) | 고객 등록, 이용·구매 기록 적재, 너처링 대상 찾기 |

## 시작 순서
1. whoami — 내가 누구로 기록되는지, 쓸 수 있는 사업부·리드 상태·팀원 확인
2. 할 일에 맞는 주제를 get_guide로 읽기 (memo, leads, prospects, coldmail, sales, webforms, customers, analysis)
3. 기록을 남기거나 만들기 전에 find_records로 이미 있는지 찾기

## 꼭 지킬 것
- 없는 사실을 만들지 않는다. 녹음·메모에 없는 내용은 쓰지 않고, 추측은 「추측:」으로 표시한다.
- 같은 기업을 두 번 만들지 않는다 (records 주제 참고).
- 메일 발송·규칙 켜기·폼 공개·삭제는 하지 않는다. 초안까지 만들고 사람에게 화면 링크를 준다.
- 쓰기 전에 무엇을 바꿀지 사용자에게 한 줄로 확인받는다 (특히 여러 건일 때).
- 다른 사람이 남긴 댓글은 고치지 않는다.
- 날짜·시각은 한국 시간. 날짜만 줄 때는 YYYY-MM-DD, 시각은 YYYY-MM-DDTHH:mm (시간대를 안 붙이면 한국 시간으로 본다).`,

    records: `# 레코드 찾기·만들기 (중복 방지)

- 만들기 전에 find_records(query)로 회사명·이메일·전화번호를 각각 찾아본다. 전화번호는 숫자만 비교된다.
- 같은 기업 판단 순서: 이메일 도메인(회사 도메인일 때) > 전화번호 > 회사명. 애매하면 사용자에게 묻는다.
- 있으면 새로 만들지 않고 그 레코드에 add_memo로 남긴다.
- 회사명은 「(주)」「주식회사」를 빼고 쓴다. 예: 「(주)디하나」 → 「디하나」
- 전화번호는 010-1234-5678 형식, 이메일은 소문자.
- create_record의 data key는 list_partition_fields로 확인한 key만 쓴다.
- 주의: create_record는 화면에서 추가한 것과 같아서, 그 파티션에 켜진 자동화(AI 콜드메일·알림톡)가 있으면 실제로 발송된다. 특히 리드젠(cold) 파티션은 사용자가 원한 등록인지 확인하고 넣는다.
- update_record·update_lead는 수정 이력만 남기고 자동 발송(on_update 알림톡·메일)은 돌리지 않는다.
- delete_record는 쓰지 않는다 (리드·영업 레코드는 막혀 있다).`,

    memo: `# 댓글(히스토리) 남기기 — 통화·미팅 기록

리드관리는 사람이 전화로 관리하는 곳이라 댓글 히스토리가 가장 중요하다. 모두 같은 형식으로 남긴다.

## 순서
1. find_records로 기업을 찾는다 (category: lead 또는 sales).
2. 필요하면 get_record_timeline으로 지난 기록을 읽고 이어지는 내용을 쓴다.
3. add_memo(recordId, kind, content, nextContactAt?, tags) — 통화·미팅은 tags 필수

## tags (고정 선택지 — 자유 서술은 집계가 안 된다)
- result: 관심 있음 / 나중에 다시 / 관심 없음 / 안 받음 / 번호 틀림 / 계약·전환
- objections: 가격 / 시기 아님 / 내부 인력 있음 / 경쟁사 이용 중 / 결정권 없음 / 필요 없음 / 신뢰 부족 / 기타 (여러 개 가능)
- timing: 고객이 말한 시기 (예: 내년 상반기), competitor: 언급한 경쟁사, decisionMaker: 통화 상대가 결정권자인지
- otherNeeds: 우리 다른 사업부가 풀 수 있는 니즈 (예: 디자인 상담 중 "회계가 급하다" → 백오피스랩). 교차 판매 신호가 된다
- 통화에서 실제로 나온 것만 넣는다. 확실하지 않으면 비운다. 태그는 댓글 끝에 「#태그 …」 한 줄로 붙는다

## kind
call=통화, meeting=미팅, mail=메일, sms=문자, etc=기타. 통화 녹음 요약은 call.

## 본문 형식 (통화·미팅)
\`\`\`
[AI 요약] 통화 · 2026-12-02 14:10 · 상대: 홍길동 팀장
결과: 관심 있음 / 나중에 다시 / 관심 없음 / 안 받음 중 하나

요약
- 3줄 이내

고객이 말한 것
- 니즈, 걱정, 예산·시기, 경쟁사 언급 (원문에 가깝게)

우리가 약속한 것
- 자료 발송, 견적 등

다음 할 일
- 누가, 무엇을, 언제까지
\`\`\`
- 다음 연락일은 본문이 아니라 nextContactAt에 넣는다 (리드의 다음 연락일·중요 탭이 이걸 쓴다).
- 녹음 원문 전체는 붙이지 않는다. 필요한 문장만 인용한다.
- 개인 민감정보(주민번호, 계좌 등)는 쓰지 않는다.
- 상태가 바뀌었으면 update_lead로 상태도 같이 바꾼다 (예: 신규 → 연락 중).`,

    leads: `# 리드관리

- list_leads(due:'today', owner:'me') — 오늘까지 연락할 내 리드. 다음 연락일이 오늘이거나 지난 것, 전환·종료 제외.
- update_lead(recordId, status?, ownerUserId?, nextContactAt?) — 상태 변경 이력이 남는다. 상태에 걸린 자동 알림톡·메일은 MCP로는 나가지 않으니, 상태를 바꿔 고객에게 안내가 나가야 하는 경우는 사람이 화면에서 바꾼다.
- 상태 값은 사업부마다 다르다. whoami의 workspaces[].leadStatuses에 있는 값만 쓴다.
- 통화 후에는 add_memo(kind:'call')와 update_lead를 같이 한다.
- 잠재리드를 리드로 옮기는 일은 사람이 화면(잠재리드 상세 > 리드로 추가)에서 한다.`,

    prospects: `# 잠재리드 너처링

- 잠재리드는 규칙으로 정의한다: 「무엇을 한 기업(조건)에게 무엇을 할지(행동)」 + 가설.
- create_prospect_rule_draft는 꺼진 채로 만든다. 켜면 메일·전화가 나가므로 켜기는 사람이 한다.
- 켜진 규칙은 대상의 일부(holdout)를 일부러 빼서 비교군을 만든다. 효과는 비교군 대비로만 말한다.
- 가설은 측정 가능한 문장으로: 「가격 페이지를 2번 이상 본 기업에 사례 메일을 보내면 30일 신청률이 오른다」.
- 전화ToDo: list_prospect_calls → 사람이 전화 → complete_prospect_call(result, note). 통화 내용이 그 기업 댓글(통화)로 남고, 성과 분석은 통화된 결과만 센다.
- list_prospects로 규칙별 현재 대상 기업을 본다.`,

    coldmail: `# 콜드메일 (리드젠)

- list_cold_mail_rules로 지금 규칙과 지시사항(프롬프트)을 본다.
- 지시사항을 바꿀 때는 켜진 규칙을 고치지 않는다. create_cold_mail_rule_draft(copyFromRuleId, prompt…)로 새 버전 초안을 만들고, 사람이 화면에서 AB 테스트로 비교하거나 켠다.
- preview_cold_mail(ruleId, recordId)로 실제 기업 한 곳에 갈 메일을 미리 써 본다 (발송 안 됨, AI 비용 있음, 관리자 토큰만).
- 지시사항 작성 요령: 대상 업종·고민, 우리 서비스가 푸는 문제 하나, 근거(숫자·사례), 행동 요청 하나, 길이(예: 5문장 이내), 금지 표현.
- 회사 조사를 미리 넣으면 메일 품질이 오른다: list_company_research_targets → 조사 → save_company_research.
- get_cold_mail_stats(from, to, ruleIds, compareBy:'campaign')로 규칙별 성과를 비교한다.`,

    sales: `# 영업 (밖에서 만난 B2B 상대)

- 행사·미팅에서 만난 사람: find_records(category:'sales')로 찾고 없으면 create_sales_lead.
- 같은 회사 사람은 companyName을 똑같이 써야 회사로 묶인다.
- 미팅 후 add_sales_meeting(recordId, metAt, title, attendees, summary, transcript?, actionItems[{content, dueDate}]).
- summary는 memo 주제의 형식을 따른다. 할 일 기한은 영업ToDo와 다음 연락일이 된다.
- 짧은 연락(문자·메일 한 통)은 add_memo로 남긴다.`,

    webforms: `# 웹 폼

- 웹 폼 제출은 리드관리 파티션에 리드로 쌓인다.
- 만들기 전: list_partitions에서 category가 lead인 파티션을 고르고 list_partition_fields로 key를 확인한다.
- create_web_form(partitionId, name, title, fields[{label, fieldType, linkedFieldKey, isRequired}]) — 비공개로 만들어진다. 사람이 화면에서 보고 공개한다.
- 유입 구분이 필요하면 defaultValues에 [{field:'source', value:'○○ 행사'}]처럼 넣는다.
- 고칠 때는 get_web_form으로 문항 id를 받아 그대로 보낸다 (id가 없으면 새 문항, 빠진 문항은 지워짐).
- 공개 중인 폼은 MCP로 고치지 않는다. 바꾼 버전이 필요하면 새 폼을 만들어 사람에게 넘긴다.`,

    customers: `# 이용 고객·구매 데이터 (CRM)

제품마다 기록 방식이 달라도 샌드비에는 한 모양으로 쌓는다. 그래야 AI가 고객을 비교하고 실험할 수 있다.

## 순서
1. upsert_customer — 고객(회원)과 고객사. externalId는 그 서비스의 회원 ID (바뀌지 않는 값).
   attributes에는 지금 상태만: plan, signedUpAt, seats 등. 과거 이력은 넣지 않는다(이벤트로).
2. log_customer_events — 이력. type은 표준 이름만 쓴다:
   signup 가입, trial_started 체험 시작, login 접속, feature_used 기능 사용, purchase 구매·결제, renewal 갱신 결제,
   refund 환불, plan_changed 요금제 변경, subscription_canceled 구독 해지, churned 이탈 확정, support_contact 문의, seat_added 사용자 추가
3. find_customers — 너처링 대상 찾기 (예: login 14일 없음, 첫 결제 후 31일 안에 해지).

## 규칙
- sourceEventId는 원본 기록의 ID(주문번호, 로그 ID). 없으면 「회원ID+type+시각」으로 만든다. 같은 값은 두 번 저장되지 않으니 같은 파일을 다시 올려도 된다.
- 제품이 원래 부르던 이름은 rawType에 그대로 둔다 (예: rawType 'subscription_paid', type 'purchase').
- 금액은 amount(숫자, 원 단위)와 currency('KRW'). 할인·쿠폰은 properties에.
- source는 가져온 곳 이름을 늘 같게 쓴다 (예: 'dihaa-admin', 'toss', 'backoffice-lab-db').
- 어떤 표준 이름에도 안 맞으면 저장하지 말고 사용자에게 어떤 이름으로 할지 묻는다 (표준 이름을 늘리는 건 사람이 정한다).
- login·feature_used처럼 많은 기록은 하루 단위로 묶어 한 건으로 올린다 (properties.count).
- 이 도구로는 메일·알림톡이 나가지 않는다. 대상 목록을 만들어 사람에게 넘긴다.`,

    analysis: `# 분석·보고

- 숫자는 도구 결과를 그대로 인용하고 직접 다시 계산하지 않는다. 표본 수(몇 곳 중)를 함께 쓴다.
- 잠재리드 성과: get_prospect_results — 받은 곳(treat) vs 비교군(hold). 판단이 「데이터 모으는 중」이면 결론을 내지 않는다.
- 콜드메일 성과: get_cold_mail_stats. 열람은 추정치라 클릭·회신·방문을 더 믿는다.
- 리드 응대: list_leads + get_record_timeline으로 응대가 밀린 곳을 찾는다.
- 통화에서 나온 목소리: get_call_insights — 거절 사유 순위, 경쟁사, 시기, 교차 판매 신호. 가설·콘텐츠 주제·콜드메일 지시사항 개선의 재료다.
- 사이트 행동: tracker 도구(get_tracker_overview, get_funnel_analytics, get_page_analytics).
- 주간 보고 형식: 이번 주 숫자 → 지난주 대비 → 눈에 띄는 기업 3곳 → 다음 주 제안 1~3개.`,
} as const;

export type GuideTopic = keyof typeof GUIDE_TOPICS;
export const GUIDE_TOPIC_NAMES = Object.keys(GUIDE_TOPICS) as GuideTopic[];

/** initialize 응답의 서버 안내 — 짧게, 설명서를 먼저 읽게 한다 */
export const SERVER_INSTRUCTIONS = [
    "샌드비(SalesFlow) — 회사의 리드젠·잠재리드·리드·영업 데이터를 다루는 MCP 서버.",
    "처음 쓰거나 기록을 남기기 전에 whoami와 get_guide('start')를 먼저 호출하고, 작업 주제의 get_guide를 읽은 뒤 그 규칙대로 쓴다.",
    "기록을 만들기 전에는 find_records로 중복을 확인한다. 메일 발송·규칙 켜기·폼 공개·삭제는 하지 않고 초안과 화면 링크까지만 만든다.",
].join(" ");

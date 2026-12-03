# 샌드비 MCP — 팀원용 연결·사용 안내

샌드비는 사람이 직접 해야 하는 일(상담톡 응대, 리드 통화)을 빼고는 각자의 AI(Claude 등)가 MCP로 기록·설정·분석하도록 만든다.
AI가 지켜야 할 규칙(기록 형식, 중복 방지, 하면 안 되는 일)은 **MCP 안의 `get_guide` 도구가 단일 출처**다. 이 문서는 사람이 읽는 연결 안내와 자주 하는 일 예시다.

## 1. 연결하기

1. 샌드비 **조직 설정 > API 토큰**에서 내 토큰을 만든다.
   - 토큰을 만든 사람 이름으로 댓글·기록이 남는다. **한 사람당 자기 토큰**을 쓴다 (돌려 쓰지 않는다).
   - 지금은 관리자만 토큰을 만들 수 있다. 관리자가 대신 만들어 주면 그 관리자 이름으로 기록이 남으니, 직원 본인 발급 기능이 생기기 전까지는 관리자 토큰을 쓰는 사람만 기록 도구를 쓴다 (기획 문서의 결정 사항 참고).
   - 범위는 맡은 사업부만 주는 것을 권장. 잠재리드·전화ToDo 도구는 사업부(또는 조직) 범위 토큰이 필요하다.
2. AI에 MCP 서버를 추가한다.
   - 주소: `https://sendb.kr/api/mcp`
   - 헤더: `Authorization: Bearer <내 토큰>`
   - Claude Code 예: `claude mcp add --transport http sendb https://sendb.kr/api/mcp --header "Authorization: Bearer <내 토큰>"`
3. 처음에 AI에게 「샌드비 whoami 하고 get_guide 읽어줘」라고 한다. 내 이름·사업부·리드 상태 값이 맞게 나오면 연결 끝.
4. (선택) `docs/ai-mcp/sendb-skill/SKILL.md`를 Claude 스킬로 설치하면 샌드비 일을 할 때 설명서를 먼저 읽는다.

토큰은 비밀번호처럼 다룬다. 채팅·문서·깃에 붙여 넣지 않는다. 노출되면 조직 설정에서 끄고 새로 만든다.

## 2. 도구 (49개)

| 영역 | 도구 | 하는 일 |
| --- | --- | --- |
| 시작 | `get_guide`, `whoami` | 사용설명서, 내 정보·사업부·리드 상태·팀원 |
| 공통 | `find_records`, `get_record_timeline`, `add_memo`, `get_call_insights` | 전 영역 검색(중복 방지), 기업 한 곳의 전체 기록, 댓글(통화·미팅 기록, 고정 태그), 거절 사유·교차 판매 신호 모아 보기 |
| 리드관리 | `list_leads`, `update_lead` | 오늘 연락할 리드, 상태·담당자·다음 연락일 |
| 잠재리드 | `list_prospect_rules`, `create_prospect_rule_draft`, `list_prospects`, `get_prospect_results`, `list_prospect_calls`, `complete_prospect_call` | 규칙(꺼진 초안), 대상 기업, 성과(비교군 대비), 전화ToDo 완료 |
| 콜드메일 | `list_cold_mail_rules`, `create_cold_mail_rule_draft`, `update_cold_mail_rule_draft`, `preview_cold_mail`, `get_cold_mail_stats`, `list_company_research_targets`, `save_company_research` | AI 콜드메일 지시사항 초안·미리보기·성과, 회사 조사 |
| 영업 | `create_sales_lead`, `add_sales_meeting`, `list_sales_meetings` | 밖에서 만난 B2B 상대, 미팅·할 일 |
| 이용 고객(CRM) | `upsert_customer`, `log_customer_events`, `find_customers` | 회원·고객사 등록, 이용·구매 이력 적재(표준 이름 12개, 중복 자동 제외), 너처링 대상 찾기 |
| 웹 폼 | `list_web_forms`, `get_web_form`, `create_web_form`, `update_web_form`, `list_partition_fields` | 신청서 만들기(비공개로 시작)·고치기 |
| 기존 | `list_workspaces`, `list_partitions`, `list/get/create/update/delete_record`, 발송 이력, 트래커 도구 | 레코드·발송 이력·사이트 행동 |

### MCP로 하지 않는 것 (사람이 화면에서)
- 메일 발송, AI 콜드메일 규칙·잠재리드 규칙 **켜기**, 웹 폼 **공개**
- 리드관리·영업 레코드 삭제, 다른 사람 댓글 수정
- 상담톡 답변 (사람 응대 영역)

AI는 초안을 만들고 화면 링크를 준다. 사람이 보고 켠다.

## 3. 자주 하는 일 (AI에게 이렇게 말하기)

**통화 녹음 요약 올리기**
> 「설비지원몰 ○○기업 통화 녹음이야(파일/전사문 첨부). 샌드비 설명서 memo 형식으로 요약해서 리드 댓글로 남기고, 상태는 연락 중, 다음 연락일은 다음 주 화요일로.」

AI는 `find_records` → `get_record_timeline` → `add_memo(kind: call)` → `update_lead` 순으로 한다.

**오늘 전화할 곳 정리**
> 「샌드비에서 오늘까지 연락해야 하는 내 리드 목록이랑 각 기업 지난 통화 요약을 한 줄씩 정리해줘.」

**잠재리드 전화 결과 남기기**
> 「전화ToDo의 △△ 기업, 통화했고 관심 있음. 내용은 … 다음 주 금요일에 다시 전화.」

**콜드메일 지시사항 새 버전**
> 「디하 AI 콜드메일 규칙의 지시사항을 보고, 첫 문장을 업종 고민으로 시작하는 버전을 초안으로 만들어줘. 실제 기업 2곳으로 미리보기도.」

**행사에서 받은 명함**
> 「오늘 ○○ 행사에서 만난 분들이야(명함 사진). 샌드비 영업에 없으면 추가하고, 미팅 메모로 오늘 나눈 얘기 남겨줘.」

**웹 폼 만들기**
> 「설비지원몰 견적 요청 파티션에 연결되는 스마트공장 상담 신청 폼 만들어줘. 회사명·담당자·연락처·이메일·관심 분야(선택). 유입은 '12월 웨비나'로.」

**이용·구매 데이터 올리기**
> 「디하 관리자에서 받은 결제 내역 CSV야. 샌드비 설명서 customers 규칙대로 고객과 결제·해지 이력을 넣어줘. 원래 이름이 표준 이름에 안 맞는 건 넣지 말고 나한테 물어봐.」

**CRM 대상 찾기**
> 「첫 결제 후 한 달 안에 해지한 고객이랑, 결제는 했는데 14일째 접속 없는 고객 목록 뽑아줘.」

**주간 성과 보고**
> 「이번 주 콜드메일 규칙별 성과와 잠재리드 규칙 성과를 지난주와 비교해서 설명서 analysis 형식으로 보고서 써줘.」

## 4. 설명서 고치기
- 규칙 원문: `src/lib/mcp/guide.ts` (`GUIDE_TOPICS`). 바꾸면 `GUIDE_VERSION`을 올린다.
- 설명서에 적은 도구 이름이 실제로 있는지는 `src/lib/mcp/tools.test.ts`가 확인한다.

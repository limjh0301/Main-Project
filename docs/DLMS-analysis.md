# DLMS 설치 패키지 1차 분석

대상: `DLMS_hwp_24.07.26_1v6.3.0.3.exe` (설치 파일은 실행하지 않고 압축만 풀어서 분석)

## 1. 요약
- 제품: DLMS(규정 입안 편집기) v6.3.0.3 (2024-07-26 빌드). DNDX(문서→XML 변환기)가 함께 설치됨.
- 형태: **소스 없음.** 전부 컴파일된 Windows 32비트 네이티브 바이너리.
- 개발 환경: Visual C++ (MSVC 14.29, Visual Studio 2019) + MFC + Qt 4(QtCore4.dll, 정규식 등에 사용).
- 핵심 외부 의존성: **한컴오피스 한글** (OCX 컨트롤 / OLE 자동화 `HwpObject`)
- 설치 프로그램: NSIS 3.07
- 원 개발 경로(PDB): `F:\tetron\Work\Home\svn_manage\1_BS_DNDX_STD\...` → 원 개발사는 SVN으로 소스를 관리했음

## 2. 구성
| 폴더 | 주요 파일 | 역할 |
|---|---|---|
| DLMS | DLMS.exe (3.6MB) | 메인 편집기 (MFC GUI) |
| DLMS | CommonDLMS.dll, DLMSLoadHwp.dll, Hook.dll | 편집기 공통 로직, 한글 문서 로드 |
| DLMS/DNDX | DXCommon.dll, DxHwpToXML.dll, DxDocToXML.dll, DXProcess.dll | HWP/DOC → XML 변환 엔진 |
| DLMS/DNDX | IntCommon.dll | 공통 유틸 (설정 읽기 등) |
| DNDX | DnDXConverter.exe, DnDXCommand.exe | 변환기 GUI / 명령행 |
| 공통 | KillHwp.exe, OfficeCheck.exe, OleInt.exe, OcxInt.exe | 한글 프로세스 관리, 설치 버전 확인 |
| conf | parse.xml, pattern_save.xml, law.xsl, config.xml 등 | 파싱 규칙, 출력 양식, 서버 설정 |
| DLMS/doc | enactment_*.hwp, revision_*.hwp, old_and_new*.hwp | 제정문, 개정문, 신구대비표 템플릿 |
| DLMS/conf | docstyle.ini, rule.xml, setup.ini, site.ini | 편·장·절·조 인식 정규식, 서식, 사이트 정보 |

## 3. 코드 수정 없이 바꿀 수 있는 부분 (설정·템플릿)
동작의 상당 부분이 외부 파일로 빠져 있어서 이 파일들만 고쳐도 많은 것을 바꿀 수 있음.
- `DLMS/doc/*.hwp`: 제정문, 개정문, 신구대비표 양식
- `DLMS/conf/docstyle.ini`: 조문 구조 인식 정규식과 글꼴
- `conf/parse.xml`, `pattern_save.xml`: 규정명, 목차, 연혁 등을 인식하는 규칙
- `conf/law.xsl`: XML → 출력 변환
- `DLMS/conf/rule.xml`: 날짜 형식, 자동 부칙
- `conf/config.xml`: 작업 폴더, 업로드 서버(FTP + `/lmxsrv/...srv` 웹 호출)
- 문법 설명서: `변환표현식.pdf`, 변경 이력: `History.txtn`

## 4. 위험 요소
1. **한글 버전 의존성**: History에 "한글 오피스 24.06.24 패치부터 OCX 미지원 → OLE 모드로 전환"이라는 기록이 있음. 앞으로 한컴 업데이트로 다시 동작이 깨질 수 있음.
2. **PC 바인딩**: `conf/parse.xml`의 `<authorization>`에 특정 PC의 MAC 주소가 들어 있고, IntCommon.dll이 이 값을 읽음. PC를 교체하면 동작하지 않을 가능성이 있음. 확인 필요.
3. **DRM 연동**: 문서 보안(DRM, `DSCSMacEncryptFile`) 호출이 있음. 사내 DRM 솔루션이 바뀌면 영향을 받음.
4. 32비트 바이너리와 오래된 Qt4. 당장 문제는 없지만 장기적으로는 위험.

## 5. 수정 방향 (선택지)
- A. 설정·템플릿 수정: 난이도 낮음. 가장 먼저 검토할 것.
- B. 원 개발사 소스(SVN) 확보 시도: 구축 계약 산출물, 원 개발자 연락.
- C. 바이너리 패치·역분석(Ghidra): C++/MFC라서 난이도가 높고, 작은 버그 수정 정도에만 현실적임.
- D. 기능 재개발: 설정 파일, 템플릿, History.txtn을 명세서로 삼아 새로 개발(예: Python/C# + 한글 OLE 자동화).

## 6. 소스 탐색 결과 (사용자 PC)
- `C:\LMXApp\DLMS`, `C:\LMXApp\DNDX`: 설치본. 설치 패키지와 같은 바이너리 (DnDXCommand.exe, DnDXConverter.exe, DXCommon.dll, DxDocToXML.dll의 SHA-256 일치 확인)
- `C:\LMXApp\DNDX.zip`, `Downloads\DLMS.zip`: 안에 .sln/.vcxproj/.cpp/.h/.rc/.pdb 없음
- `Downloads\DLMS (1)`: 지난번 받은 설치 파일과 같은 구성
- 결론: 이 PC에는 소스 없음

## 7. 기능 명세 (사용자 매뉴얼 v6.3.0.3, 2024.09 기준)
작업 흐름: 신규작성(신규제정/일부개정/전부개정/규정폐지) → 현행문(읽기 전용)과 일부개정문을 좌우에 배치 → 편집
→ 연혁생성 → 개정태그 생성(<개정>/<신설>/<삭제>/[본조신설]/제목개정) → 개정원문 생성(태그에 날짜 삽입)
→ 신구대비표 생성 / 개정문 생성 / 개정이유 생성 → 작업저장(XML 변환 후 `C:\DLMS\comp\규정명.zip`) → 불러오기

| 기능 | 설명 |
|---|---|
| 개정태그 생성 | 현행문과 개정문의 차이를 조·항·호·목 단위로 비교해 태그를 붙임 |
| 개정원문 생성 | 임시 태그를 날짜가 들어간 정식 태그로 바꿈 (`<개정 2021. 3. 19.>`) |
| 신구대비표 | 현행/개정안/비고 3열 표. 바뀌지 않은 부분은 －(하이픈), 바뀐 부분은 밑줄. (생략)/(현행과 같음) 표시 |
| 개정문 | "제1조제1항 중 "A"을(를) "B"로(으로) 한다." 같은 문장 생성 |
| 개정일자 변경 | 태그 날짜 일괄 변경 |
| 규정구조검증 | 조·항 번호 체계 검증 |
| 목차생성 | 규정목차 트리 |
| 환경설정 | ZIP, 한자→한글, PDF·별지/별표(원본·PDF·GIF) 저장, 변환 규칙(`{제}{num}{조}{nostr}{(}{str}{)}` 문법) |

편집 규칙 제약: 삭제할 때 번호는 남겨야 함. 줄바꿈은 Enter만 사용(Shift+Enter 안 됨). 항·호·목은 끝 번호 뒤에만 추가.

## 8. 사용자 PC 설치본(`C:\LMXApp\DNDX`) 대조 결과
- 올라온 바이너리 22개, History.txtn, 변환표현식.pdf, site.ini가 모두 설치 패키지 v6.3.0.3와 SHA-256으로 일치함 → 현장에서 따로 패치된 흔적 없음
- `변환표현식.pdf` (2021.03 작성): 파싱 규칙 문법 설명서. `{num}`, `{romanum}`, `{str}`, `{endstr}`, `{nospace}`, 다중 괄호 처리, 본문·번호·별표 타이틀을 추출하는 규칙, ordinal 속성 생성 방식이 나와 있음. 단위 테스트 도구는 IntExpTest*.exe, 파싱 결과 확인은 [도구]-[옵션]-[변환 일반]-[파싱결과 저장]

## 9. DLMS 설정·양식(`DLMS\conf`, `DLMS\doc`) 대조 결과

- `doc/*.hwp` 양식 13종(_tail, draft, enactment_*, old_and_new(_A3), revision_*, rule_new)과 `conf/docstyle.ini`, `rule.xml`, `site.ini`는 설치본과 **SHA-256이 같다**. 이 PC에서 양식은 고친 적이 없다.
- `conf/setup.ini`도 설치본과 같다. 내용은 `[TAG] HANG_BASE=1` 한 줄뿐이다. 호·목·단을 신설하거나 개정하면 태그를 **항에 붙인다**. 이 값은 서수형에는 적용되지 않는다.
- `setupDefault.ini`에는 전체 옵션과 기본값이 들어 있다. `setup.ini`에 없는 키는 아래 기본값을 쓰는 것으로 보인다.
  - `[TAG]`
    - `STYLE` 0: `<개정 00.00.>`, 1: `(개정00.00.)`
    - `RARE_STYLE` 0: `[본조신설]`, 1: `(본조신설)`
    - `MULTI_NEW`: 날짜 여러 개를 표기하는 방식
    - `SEOSU_TAG_MODE`: 서수형 문서에서 태그를 붙일 위치
    - `HIGHLIGHT`, `HIGHLIGHT_COLOR`: 태그 색
  - `[STD]`
    - `BOLD_DIFF`, `MAKEHYPEN`
    - `SEPARATEMODE_DIFF`, `SEPARATEMODE_REVISION` 2: 바뀐 글자만 표시, 3: 주변 글자까지 표시 (신구대비표·개정문)
  - `[HISTORY]`
    - `AUTO_HISTORY`
    - `FILL_FOR_ALIGNMENT`: 한 자리 월·일 채우기 (0: 채우지 않음, 1: 0으로, 2: 공백으로)
    - `SPACE_COUNT_IN_DATE`, `BETWEEN_WORD_AND_DATE`
  - `[ENACTMENT] HTML`: 개정이유 HTML을 저장할지 여부
- 결론: 운영 중 바뀐 설정은 `HANG_BASE=1` 하나다. 태그 형식, 날짜 형식, 신구대비표 표시 방식은 **`setup.ini`에 키를 추가하면 코드 수정 없이 바꿀 수 있다** (선택지 A).
- `html/intro.html`도 설치본과 같다. 화면에 나오는 "개정작업 안내" 이미지 페이지다.
  - 안내하는 절차: 작업규정 열기 → 현행규정과 비교 → 규정저장(Ctrl+S) → 신구대비표 생성 → 제개정문 생성 → 개정이유 등 필수 항목 기입 → **데이터등록**. 데이터등록은 입안시스템 웹으로 전송하는 단계이며, 중간 저장할 때도 이 버튼으로 올려야 이어서 작업할 수 있다.
  - 편집 태그 명령어:
    - 조 단위: `<이동 이전 *조에서 이동>` `<삭제>` `<제목개정>` `<개정>` `<전문개정>` `<전부개정>` `<본조신설>` `<시행일>`
    - 항·호·목 단위: `<신설>` `<이동 이전 *항에서 이동>` `<삭제>` `<개정>` `<시행일>`
- `siteDefault.ini`는 빈 틀이다(`[SITE] INFO= DESC=`, `[INFO] SETTING=`). 실제 `site.ini`(UTF-16)에는 기관명 `한국과학기술정보연구원[표준]`이 들어 있다.
- 따라서 **이 PC의 DLMS·DNDX 설치본은 모두 원본 그대로이고, 운영 중 바뀐 설정은 `setup.ini`의 `HANG_BASE=1` 하나뿐이다.** 설치 파일 하나로 동일한 환경을 다시 만들 수 있다.
- 서버 연동(데이터등록) 부분은 아직 확인하지 못했다. `config.xml`의 서버 항목이 비어 있으므로, 실제 접속 정보는 다른 곳(레지스트리나 입안시스템 웹)에서 받아 오는 것으로 보인다.

## 10. 사업 문서(요구사항 정의서, 제안 발표자료)로 확인한 사실

- 사업명: **KISTI 규정·지침관리체계 및 그룹웨어 개선**
  - 수행사는 ㈜비즈웰(bizwell)이다.
  - 요구사항 정의서 Ver 1.0은 2024-06-04에 작성되었다. 작성자와 승인자 이름이 문서에 적혀 있다.
- 규정 편집기 관련 요구사항은 SFR-001(규정/지침 관리 기능 개선) 하나다. 내용은 다음과 같다.
  - 한글 파일 업로드와 문서 변환기로 등록하기(DNDX)
  - 개정문·대비표 자동 생성
  - 개정 편집, 전문 자동 생성, 오류 정정 기능
  - 규정 페이지 링크
  - 매뉴얼 현행화
  - 최근 10년 데이터 이관
- 제안서에 나오는 기능(3~6/7쪽):
  - 인용 규정·상위 법령 자동 링크
  - 2단/3단 규정 비교, 조문별 연혁 조회
  - INT-SEARCH v1.5 검색엔진 연동
  - 관리자용 제·개정 편집기: HWP 2단 편집, 신구조문대비표·개정안 자동 생성. 화면 캡처는 v6.2.2.3이다.
- **편집기를 원래 만든 곳에 대한 단서.** 아래 흔적을 보면 편집기와 검색엔진은 비즈웰이 직접 만든 것이 아니라 "INT" 계열 솔루션(가칭 인트시스템)일 가능성이 있다. 추정이며 확인이 필요하다.
  - DLL 이름: `IntCommon.dll`, `InTDLER.exe`, `OcxInt.exe`, `OleInt.exe`
  - 상태 표시줄 문구: "INT표현식 변환"
  - 검색엔진 이름: "INT-SEARCH"
  - HWP 양식의 작성자 메타데이터: `intsystem`. 임시 경로 `C:\Users\INTSYS~1\...`도 남아 있다.
  - PDB 경로의 `tetron`: 개발자 또는 다른 하청 업체일 수 있다.
  - 이 업체가 아직 영업 중이라면 **소스 확보나 유지보수 계약을 맺을 수 있는 가장 현실적인 상대**다.
- 웹 쪽(`/lmxsrv/process/*.srv`, 규정 조회 사이트 `lawFullView.srv`)은 서버에 배포된 별도 시스템이다. `.srv` 확장자로 보아 Java 서블릿일 가능성이 크다. 그렇다면 서버의 WAR, JAR, class 파일은 디컴파일로 **거의 원래 수준의 코드를 되살릴 수 있다**. 네이티브 C++ 편집기보다 훨씬 쉽다.
- 운영 URL은 `https://kisol.kisti.re.kr/rule/lmxsrv/main/main.do`이다. 웹 컨텍스트는 `/rule`, 애플리케이션은 `lmxsrv`이다. 편집기는 `.srv`로, 웹 화면은 `.do`로 요청한다. `.do`는 Spring MVC나 Struts에서 흔히 쓰는 매핑이므로 **Java WAS(Tomcat, JEUS 등) 위의 웹 애플리케이션으로 판단된다.** 서버에서 `WEB-INF/web.xml`, `WEB-INF/classes`, `WEB-INF/lib`, JSP를 확보하면 디컴파일로 분석할 수 있다.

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

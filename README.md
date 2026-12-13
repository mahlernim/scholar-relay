# ScholarRelay

ScholarRelay (Scholar Relay) imports PDFs, arXiv research papers, and webpages into Gemini Notebook (formerly NotebookLM). Organize the notebook and generate audio overviews, study materials, and other artifacts in one workflow.

[Install from the Chrome Web Store](https://chromewebstore.google.com/detail/epopghhfmpokhbalmnfcopmplffphdbb) · [Website](https://ahn-lab.org/scholar-relay/) · [Support](https://github.com/mahlernim/scholar-relay/issues) · [Privacy](./PRIVACY.md) · [한국어](#한국어) · [English](#english)

> ScholarRelay is an independent open-source extension and is not affiliated with, authorized by, or endorsed by Google. It uses your existing signed-in Gemini Notebook browser session and never asks for your Google password or verification code.

## Version 1.6.0

Review your output choices before creating a notebook. Pick quiz question types, apply your language to quizzes and flashcards, and see progress for each result. When a selected format reaches its limit, you can request generation later for one eligible notebook.

노트북을 만들기 전에 결과물과 언어를 확인하고 퀴즈 문제 유형을 선택할 수 있습니다. 퀴즈와 플래시카드에도 선택한 언어가 적용됩니다. 결과물별 진행 상황을 확인하고, 선택한 형식의 한도에 도달하면 지원되는 노트북 하나에 한해 나중에 생성을 요청할 수 있습니다.

[1.6.0 release notes · 릴리스 노트](./docs/releases/v1.6.0.md) · [1.5.7](./docs/releases/v1.5.7.md) · [1.5.6](./docs/releases/v1.5.6.md)

<details>
<summary>Earlier updates · 이전 업데이트</summary>

## Version 1.5.5

Version 1.5.5 adds Latin American Spanish interface text and notifications. Session guidance distinguishes sign-in from access restrictions. Scheduled artifacts remain distinct from active generation, and notebook links stay available when local monitoring ends. Release and Chrome Web Store publication states are recorded in the release notes.

1.5.5는 라틴 아메리카 스페인어 화면과 알림을 추가합니다. 로그인 문제와 접근 제한을 구분해 안내합니다. 예약된 결과물을 실제 생성 중인 작업과 구분하며 로컬 모니터링이 끝난 뒤에도 노트북 링크를 유지합니다. GitHub 릴리스와 Chrome 웹 스토어 게시 상태는 릴리스 노트에 기록합니다.

## Version 1.5.4

Version 1.5.4 adds Dutch interface text and notifications, corrects Simplified Chinese wording, shows available artifact duration and counts, and includes the selected audio length in the start summary. Redundant progress text has been removed. The GitHub release is available. Chrome Web Store review status is recorded in the release notes.

1.5.4는 네덜란드어 화면과 알림을 추가하고 중국어 간체 번역을 수정합니다. 제공되는 결과물 재생 시간과 개수를 표시하고 시작 전 요약에 선택한 오디오 길이를 보여 줍니다. 중복된 진행 문구를 줄였습니다. GitHub 릴리스가 공개되었습니다. Chrome 웹 스토어 심사 상태는 릴리스 노트에 별도로 기록합니다.

## Version 1.5.3

Version 1.5.3 adds Arabic interface text, notifications, and right-to-left layouts. Queue progress now distinguishes active generation, uncertain outcomes, failed requests, and completed results.

Requests that may have changed a notebook are not replayed after an authentication rejection. Session recovery remains bounded, explicit mind-map save and notebook deletion failures stay visible, and accepted note IDs and notebook links are preserved when a result needs checking.

1.5.3은 아랍어 화면과 알림, 오른쪽에서 왼쪽으로 읽는 레이아웃을 추가합니다. 대기열 진행 상태는 실제 생성 중인 작업, 결과 미확인, 실패한 요청과 완료된 결과를 구분합니다.

노트북을 변경했을 수 있는 요청은 인증 거부 후 다시 보내지 않습니다. 세션 복구 횟수를 제한하고, 마인드맵 저장과 노트북 삭제의 명시적 실패를 표시합니다. 결과 확인이 필요한 경우 접수된 노트 ID와 노트북 링크를 유지합니다.

</details>

## Paper selection

Select linked papers individually. Create separate notebooks or combine up to 20 sources in one notebook, optionally including the current webpage as context. The combined notebook waits for source readiness before generation. If a source cannot be processed, inspect the failure or explicitly skip it before continuing. Uncertain remote mutations are never replayed automatically.

On alphaXiv, open a paper in the reader or abstract view and click ScholarRelay to import its PDF. Links to specific revisions keep that revision. You can also select papers from an alphaXiv feed.

alphaXiv에서 논문 뷰어나 초록 페이지를 열고 ScholarRelay를 누르면 논문 PDF를 가져옵니다. 특정 버전의 링크를 열면 해당 버전을 가져오며, alphaXiv 피드에서 여러 논문을 선택할 수도 있습니다.

When one paper is detected, Use this webpage imports the open page instead. With Import page text if the URL fails turned on in Settings, a webpage URL that Gemini Notebook cannot fetch is replaced by the page's text once, including headings, links and image addresses. The setting is off by default.

The compact selector remembers its notebook mode. Optional per-site detection shows a blue candidate count independently of progress. With arXiv access, bounded HTML metadata lookups improve titles without downloading PDFs. Website access is optional and can be revoked in Chrome.

연결된 논문을 개별 선택하여 각각의 노트북으로 만들거나, 현재 웹페이지를 포함한 최대 20개 소스를 하나의 노트북으로 합칠 수 있습니다. 소스 준비가 끝난 뒤 생성하며, 처리 실패 시 확인하거나 해당 소스를 명시적으로 제외한 뒤 계속합니다. 결과가 불확실한 요청은 자동 재시도하지 않습니다. 논문이 하나만 감지되어도 '이 웹페이지 사용'으로 현재 페이지를 가져올 수 있습니다. 설정에서 'URL을 가져오지 못하면 페이지 본문 가져오기'를 켜면 Gemini Notebook이 웹페이지 URL을 가져오지 못할 때 제목, 링크, 이미지 주소를 포함한 페이지 본문을 한 번 대신 추가합니다. 기본값은 꺼짐입니다. 사이트별 자동 감지와 arXiv 제목 조회는 선택 권한을 사용하며 진행 배지와 별도로 논문 후보 수를 표시합니다.

## Screenshots

| Workflow | Settings |
| --- | --- |
| ![ScholarRelay queue showing ready, generating and queued work](./docs/screenshots/workflow.png) | ![ScholarRelay artifact and language settings](./docs/screenshots/settings.png) |

---

## 한국어

ScholarRelay(Scholar Relay)는 PDF, arXiv 연구 논문, 웹페이지를 Gemini Notebook(이전 명칭 NotebookLM)으로 가져옵니다. 노트북을 정리하고 AI 오디오 오버뷰, 학습 자료 등 원하는 아티팩트를 한 번에 생성합니다.

화면과 알림을 영어, 한국어, 일본어, 스페인어, 라틴 아메리카 스페인어, 프랑스어, 독일어, 브라질 포르투갈어, 중국어 간체, 이탈리아어, 중국어 번체, 힌디어, 아랍어, 네덜란드어로 제공합니다. 화면 언어는 Chrome 설정을 따르며 지원하지 않는 언어에서는 영어를 사용합니다. 아티팩트 생성 언어는 별도 설정이며 기존 선택값은 유지됩니다. 기술 진단은 상세 내용에 원문으로 표시됩니다.

1.4.4는 생성 제한과 PDF 다운로드 대기를 명확히 표시하고, 논문이 아닌 페이지에서 자동화를 시작하기 전에 확인합니다. 실패하거나 중지된 ScholarRelay 노트북은 내용을 확인한 뒤 명시적으로 삭제할 수 있으며 자동 삭제는 하지 않습니다.

### 주요 기능

- 현재 탭에서 PDF, arXiv 논문, 웹페이지를 감지해 Gemini Notebook 소스로 추가합니다.
- HTML 메타데이터에서 논문 제목과 PDF 링크를 먼저 찾고 URL로 가져옵니다. 가져오기가 실패한 경우에만 PDF를 내려받아 업로드하며, 로컬 PDF도 지원합니다.
- 새 노트북을 선택한 기존 컬렉션에 자동으로 추가할 수 있습니다.
- 감지한 논문 제목을 우선 사용하거나 Gemini Notebook의 자동 제목 생성을 선택할 수 있습니다.
- 로컬 PDF 제목은 제한된 앞뒤 영역에서 확인하며, 찾지 못하면 파일명 또는 Gemini Notebook의 자동 제목을 사용합니다.
- 오디오, 비디오, 보고서, 퀴즈, 플래시카드, 인포그래픽, 슬라이드, 마인드맵, 데이터 표를 원하는 조합으로 생성합니다.
- 팝업을 닫아도 Chrome의 절전형 알람으로 진행 상태를 확인하며 완료 알림, 차임, 노트북 자동 열기를 설정할 수 있습니다.

### 설치

Chrome 120 이상과 Gemini Notebook에 로그인할 Google 계정이 필요합니다.

1. [Chrome 웹 스토어](https://chromewebstore.google.com/detail/epopghhfmpokhbalmnfcopmplffphdbb)에서 **Chrome에 추가**를 클릭합니다.
2. Chrome 도구 모음의 **확장 프로그램** 메뉴에서 ScholarRelay를 고정합니다.
3. [Gemini Notebook](https://notebook.google.com)에 로그인합니다.

스토어에서 설치한 확장 프로그램은 Chrome이 자동으로 업데이트합니다.

<details>
<summary>ZIP으로 수동 설치 및 업데이트</summary>

1. [최신 릴리스](https://github.com/mahlernim/scholar-relay/releases/latest)의 **Assets**에서 `scholar-relay-vX.Y.Z.zip`을 다운로드합니다. GitHub가 자동 제공하는 **Source code** ZIP은 설치용 파일이 아닙니다.
2. ZIP을 계속 사용할 폴더에 압축 해제합니다.
3. Chrome에서 `chrome://extensions`를 열고 **개발자 모드**를 켭니다.
4. **압축해제된 확장 프로그램을 로드**를 클릭하고 `manifest.json`이 들어 있는 폴더를 선택합니다.
5. [Gemini Notebook](https://notebook.google.com)에 로그인합니다.

새 릴리스 ZIP의 파일을 기존 확장 프로그램 폴더에 덮어쓴 다음 `chrome://extensions`에서 확장 프로그램의 **새로고침** 버튼을 클릭합니다. 같은 폴더를 사용하면 기존 설정이 유지됩니다.

수동 설치본에서 스토어 버전으로 전환할 때는 기존 설정을 확인해 두고, 수동 설치본을 사용 중지한 뒤 스토어 버전을 설치하세요. 설정은 자동으로 이전되지 않을 수 있습니다.

</details>

### 사용 방법

1. PDF, arXiv 논문 또는 웹페이지를 열고 ScholarRelay 아이콘을 클릭합니다.
2. **변경**을 눌러 결과물과 언어를 조정합니다. 노트북과 사용 환경은 톱니바퀴에서 설정합니다.
3. 감지된 소스로 **노트북 만들기**를 누르거나 로컬 PDF를 저장합니다. 저장이 확인될 때까지 팝업을 열어 두세요.
4. 다른 논문을 열어 추가합니다. 각 논문은 추가 당시의 설정으로 별도 노트북과 결과물을 만듭니다.
5. 대기열에서 진행 상태를 확인하고 **노트북 열기**를 클릭합니다.

### 설정

| 영역 | 기능 |
| --- | --- |
| **노트북 설정** | 새 노트북을 추가할 컬렉션과 감지한 논문 제목 사용 여부 |
| **아티팩트 설정** | 아티팩트 선택, 형식, 길이, 언어, 스타일, 맞춤 안내 |
| **사용 환경** | 데스크톱 알림, 완료 차임, 완료된 노트북 자동 열기 |

컬렉션 추가에 실패해도 소스 처리와 아티팩트 생성은 계속됩니다. 컬렉션 목록은 현재 로그인한 Gemini Notebook 계정에서 불러옵니다.

마인드맵을 제외한 모든 결과물에 공통 언어를 적용합니다. 퀴즈에서는 빈칸 채우기, 단일 선택, 복수 선택, 단답형 중 하나 이상을 고를 수 있습니다. 기본값은 네 가지 모두입니다. 각 작업에는 대기열에 추가한 시점의 설정이 저장됩니다.

선택한 결과물 중 하나가 한도에 도달했다고 Gemini Notebook이 알려 오면 **이번 노트북만 나중에 생성**을 선택할 수 있습니다. 여러 소스를 합친 노트북도 가능합니다. 마인드맵과 데이터 표를 제외하고 노트북 하나만 선택해야 합니다. 선택한 모든 결과물의 생성 시점은 Gemini Notebook이 정하며 다음 작업에는 예약이 적용되지 않습니다.

데이터 표 요청이 거절되면 노트북 채팅에서 CSV 형식으로 요청해 보세요. 다른 결과물의 상태는 대기열에서 따로 확인할 수 있습니다.

논문은 하나씩 준비하며 최대 3개 노트북에서 동시에 결과물을 생성합니다. 저장 후 팝업을 닫아도 되지만 생성 요청이 접수될 때까지 Chrome을 실행해 두세요. 모든 요청의 접수가 확인되면 Chrome을 닫아도 Gemini Notebook에서 생성이 계속된다는 안내가 표시됩니다. 대기열 일시정지는 새 작업만 멈추고, 개별 작업 중지는 다른 논문에 영향을 주지 않습니다. 결과가 불확실하면 기존 노트북을 확인하세요.

대기열에는 미완료 작업을 최대 20개까지 저장합니다. 로컬 PDF는 업로드를 위해 일시적으로 기기에 저장하며 파일당 40 MiB, 합계 100 MiB로 제한됩니다. 업로드, 실패 또는 작업 제거 후 파일을 삭제합니다. 최근 종료 작업은 최대 50개를 보관하며 **종료된 작업 지우기**로 기록을 삭제할 수 있습니다.

### 권한 및 문제 해결

- `https://accounts.google.com/*` 권한은 제한된 Notebook 로그인 확인에서 기존 브라우저 세션의 리디렉션을 따라간 뒤 최종 응답 주소와 상태를 확인하는 데 사용합니다. 로그인 페이지 본문, 비밀번호, 인증 코드를 읽지 않으며 쿠키 API도 사용하지 않습니다. 시간 초과나 중간 리디렉션만으로 로그아웃 상태라고 판단하지 않습니다.
- PDF 다운로드를 위해 현재 페이지와 다른 사이트에 있는 PDF를 직접 내려받아야 할 때 해당 PDF 사이트에 대한 Chrome 권한을 요청합니다. URL 가져오기는 다운로드 권한 없이 먼저 시도하며, 업로드가 필요할 때만 권한을 요청합니다. 권한을 거부하면 파일을 직접 선택할 수 있습니다.
- 로컬 `file://` PDF를 읽으려면 확장 프로그램 세부정보에서 **파일 URL에 대한 액세스 허용**을 켜야 할 수 있습니다.
- 실행되지 않으면 [Gemini Notebook](https://notebook.google.com)에 로그인되어 있는지 확인하고 다시 시도합니다.
- 컬렉션이 보이지 않으면 Gemini Notebook에서 컬렉션을 만든 뒤 설정의 새로고침 버튼을 클릭합니다.
- PDF URL 가져오기나 처리 실패가 확인되면 같은 노트북에 PDF 업로드를 한 번 시도합니다. 논문 페이지가 무료 열람이 아니라고 표시하면 Gemini Notebook이 읽을 수 없는 URL 가져오기를 건너뛰고 PDF를 바로 내려받아 업로드합니다. 다운로드 권한이 필요하면 팝업에서 허용하거나 PDF를 직접 선택하세요. 시간 초과나 결과가 불확실한 응답에서는 추가 업로드를 실행하지 않습니다.
- Chrome 메모리를 안전하게 유지하기 위해 직접 내려받기 및 로컬 업로드는 40 MiB로 제한됩니다. 더 큰 원격 PDF는 URL 가져오기를 사용하고, 더 큰 로컬 파일은 Gemini Notebook에서 직접 업로드합니다.
- 출판사가 확장 프로그램의 PDF 다운로드를 거부해도 시작한 탭에 논문 페이지가 그대로 열려 있으면 그 페이지에서 PDF를 한 번 더 요청합니다.

---

## English

ScholarRelay localizes the interface and notifications in English, Korean, Japanese, Spanish, Latin American Spanish, French, German, Brazilian Portuguese, Simplified Chinese, Italian, Traditional Chinese, Hindi, Arabic, and Dutch. The interface follows Chrome's language with English fallback. Artifact output language is a separate setting and existing choices are preserved. Original technical diagnostics remain available in Details.

### Highlights

- Detects PDFs, arXiv papers, and webpages in the current tab and adds them to Gemini Notebook.
- Reads paper titles and PDF links from HTML first, then imports the PDF URL. Downloads and uploads only after a confirmed import failure, with local PDF uploads also supported.
- Can automatically add each new notebook to a selected existing collection.
- Can prefer the detected paper title or let Gemini Notebook choose the notebook title.
- Checks bounded head and tail regions for local PDF titles, then falls back to a useful filename or Gemini Notebook naming.
- Generates any combination of audio, video, reports, quizzes, flashcards, infographics, slide decks, mind maps, and data tables.
- Uses Chrome's event-driven alarms to monitor progress after the popup closes, with optional notifications, a completion chime, and automatic notebook opening.

### Install

Requires Chrome 120 or newer and a Google account signed in to Gemini Notebook.

1. Visit the [Chrome Web Store](https://chromewebstore.google.com/detail/epopghhfmpokhbalmnfcopmplffphdbb) and click **Add to Chrome**.
2. Pin ScholarRelay from the **Extensions** menu in the Chrome toolbar.
3. Sign in to [Gemini Notebook](https://notebook.google.com).

Chrome automatically updates extensions installed from the store.

<details>
<summary>Manual ZIP installation and updates</summary>

1. Under **Assets** on the [latest release](https://github.com/mahlernim/scholar-relay/releases/latest), download `scholar-relay-vX.Y.Z.zip`. GitHub's automatically generated **Source code** archives are not install-ready extensions.
2. Extract the ZIP into a folder you will keep.
3. Open `chrome://extensions` and enable **Developer mode**.
4. Click **Load unpacked** and select the extracted folder containing `manifest.json`.
5. Sign in to [Gemini Notebook](https://notebook.google.com).

Extract the new release over the existing extension folder, then click the extension's **Reload** button on `chrome://extensions`. Reusing the same folder preserves your settings.

When switching from a manual installation to the store version, note your settings and disable the manual copy before installing from the store. Settings may not transfer automatically.

</details>

### Use

1. Open a PDF, arXiv paper, or webpage and click the ScholarRelay icon.
2. Choose **Change** to adjust the selected artifacts and language. Use the gear for notebook and experience settings.
3. Start with the detected source or choose a local PDF.
4. Follow progress and click **Open in Gemini Notebook** when complete.

### Settings

| Section | Controls |
| --- | --- |
| **Notebook Settings** | Destination collection and whether to prefer the detected paper title |
| **Artifact Settings** | Artifact selection, format, length, language, style, and custom instructions |
| **Experience** | Desktop notifications, completion chime, and automatic notebook opening |

Source processing and artifact generation continue if collection assignment fails. Collections are loaded from the currently signed-in Gemini Notebook account.

The output language applies to every artifact except mind maps. Choose any combination of fill in the blank, single choice, multiple select and short answer for quizzes. All four are enabled by default. Each job keeps the settings selected when it was added.

When Gemini Notebook reports a limit for a selected format, choose **Generate later for this notebook** to request scheduling for all selected results. This requires a single notebook, which can combine sources, without mind maps or data tables. Gemini Notebook chooses the start time. The next job defaults to immediate generation.

If a data table is rejected, ask for CSV in notebook chat. The queue shows the status of your other results separately.

The queue prepares one paper at a time and monitors generation in up to three notebooks together. Once saved, you can close the popup. Keep Chrome running until all artifact requests are accepted. The popup then confirms that Gemini Notebook will keep generating even if Chrome closes. Pause queue stops new starts. Stopping one job leaves other papers alone. If an outcome is uncertain, check the existing notebook.

The queue holds up to 20 unfinished jobs. Local PDFs are saved temporarily on your device, up to 40 MiB each and 100 MiB combined, and removed after upload, failure, or removal from the queue. Up to 50 ordinary finished jobs are retained. **Clear finished jobs** removes those records while preserving unresolved scheduled handoffs and uncertain or ongoing notebook deletions.

### Permissions and troubleshooting

- Access to `https://accounts.google.com/*` lets a bounded Notebook login check follow the existing browser session and inspect the final response URL and status. The extension does not read the sign-in page body, passwords, verification codes, or cookies through an API. A timeout or intermediate redirect alone does not mean you are signed out.
- For PDF downloads, Chrome asks for access to a specific PDF website when the PDF is hosted on a different site and must be downloaded directly. URL import is tried first without download access. If upload fallback needs permission, you can grant it or select the PDF manually.
- To read local `file://` PDFs, enable **Allow access to file URLs** in the extension's details.
- If a run does not start, confirm that you are signed in at [Gemini Notebook](https://notebook.google.com) and retry.
- If a collection is missing, create it in Gemini Notebook and use the refresh button in Settings.
- Confirmed PDF URL import or processing failures trigger one upload fallback in the same notebook. When the article page marks the paper as not free to read, the PDF is downloaded and uploaded directly instead of trying a URL import that Gemini Notebook cannot read. If download access is needed, reopen the popup to grant it or select the PDF manually. Timeouts and uncertain responses do not trigger another upload.
- Direct downloads and local uploads are limited to 40 MiB to keep Chrome memory use safe. Larger remote PDFs use URL import, while larger local files should be uploaded directly in Gemini Notebook.
- If a publisher refuses the extension's PDF download while its article page is still open in the tab you started from, the PDF is requested once more from that page.

## Credits and compatibility

The consumer integration was heavily informed by [`teng-lin/notebooklm-py`](https://github.com/teng-lin/notebooklm-py).

Google's [Gemini Notebook API preview](https://developers.google.com/notebook/docs) supports notebook and source operations. Artifact generation is still on the [API roadmap](https://developers.google.com/notebook/docs/roadmap). ScholarRelay uses your signed-in web session and internal web endpoints for the full workflow. Service changes may require compatibility updates.

[Developer notes](./docs/DEVELOPMENT.md) cover implementation decisions, release troubleshooting, and the Chrome Web Store submission history.

## License

MIT. See [LICENSE](./LICENSE).

### Version 1.4.4

Generation limits and PDF download waits now provide focused guidance and same-notebook recovery. Non-paper pages require confirmation before automation starts. Failed or stopped ScholarRelay notebooks can be inspected and explicitly deleted, but are never deleted automatically.

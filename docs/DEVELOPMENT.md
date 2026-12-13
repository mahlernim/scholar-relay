# ScholarRelay development notes

Recorded on September 3, 2026. This history covers engineering decisions, validation, and Chrome Web Store submissions. Earlier sections describe v1.2.2. The v1.3.0 entry records the subsequent changes. Maintenance rules are in [AGENTS.md](../AGENTS.md).

The account below was reconstructed from commits, pull requests, release assets, recorded development and submission sessions, a targeted search of the maintainer's two mailboxes, and a signed-in developer-console check on September 3. Code links and release links provide publicly inspectable evidence. Session observations are identified where they add information that Git cannot establish. Email bodies, private account links, authentication values, and customer data are not included.

## Timeline and evidence

Commit and session dates below use Korea Standard Time. Store dates are transcribed as displayed, without an exposed timezone or time of day. A release date, submission date, and publication observation describe different events.

| Date | Milestone | Evidence |
| --- | --- | --- |
| February 19 | Initial GitHub preparation under the Chrome PDF to NotebookLM name. On-demand page inspection and upstream attribution were already part of the project. Internal audit material was removed from the user README. | [Initial preparation](https://github.com/mahlernim/scholar-relay/commit/0ce21a0), [README cleanup](https://github.com/mahlernim/scholar-relay/commit/b4eb5c6) |
| February 26 | Improved error handling and fallback guidance when NotebookLM could not import a PDF URL. | [Fallback changes](https://github.com/mahlernim/scholar-relay/commit/a9cdd79) |
| August 3 | Released v1.1.0 with updated request envelopes, safer mutation handling, corrected styles, and optional paper-title naming enabled by default. | [Compatibility changes](https://github.com/mahlernim/scholar-relay/commit/04ce972), [v1.1.0](https://github.com/mahlernim/scholar-relay/releases/tag/v1.1.0) |
| August 18 | Released v1.1.1 with host migration, corrected status and option values, and stricter recovery of uncertain source additions. | [PR #1](https://github.com/mahlernim/scholar-relay/pull/1), [v1.1.1](https://github.com/mahlernim/scholar-relay/releases/tag/v1.1.1) |
| August 30 | Added PDF metadata title extraction, remote PDF handling, and existing-collection assignment. Released v1.2.0, then prepared ScholarRelay branding and the v1.2.1 store submission. | [PDF changes](https://github.com/mahlernim/scholar-relay/commit/4cd1117), [collections](https://github.com/mahlernim/scholar-relay/commit/73cf65d), [store preparation](https://github.com/mahlernim/scholar-relay/commit/9ed7925) |
| August 30 | Store setup generated a payment receipt and a contact-email confirmation request. English and Korean listing resources were prepared. | Mailbox search performed September 3, [localizations](https://github.com/mahlernim/scholar-relay/commit/954d181) |
| August 31 | Hardened detection caching, pipeline ownership, cancellation, PDF ingestion, packaging, and browser smoke coverage. Several CI harness revisions were necessary. | [PR #2](https://github.com/mahlernim/scholar-relay/pull/2), [PR #3](https://github.com/mahlernim/scholar-relay/pull/3) |
| August 31 | Published the finalized v1.2.2 GitHub package. Canceled the older v1.2.1 store review and submitted v1.2.2 on the same item with automatic publication enabled. Dashboard observation was `Pending review`. | [PR #4](https://github.com/mahlernim/scholar-relay/pull/4), [v1.2.2](https://github.com/mahlernim/scholar-relay/releases/tag/v1.2.2), recorded submission session |
| September 3 | Confirmed a public ScholarRelay listing with `Add to Chrome` and version 1.2.2. Updated the README to lead with store installation. The signed-in console separately confirmed `Published - public` and published package version 1.2.2. | [Public listing](https://chromewebstore.google.com/detail/epopghhfmpokhbalmnfcopmplffphdbb), [README change](https://github.com/mahlernim/scholar-relay/commit/eef28e1), developer-console observation |

The store displayed August 31 as its update date when publication was checked on September 3. The signed-in console's Items table showed creation on August 30 and last update on August 31. These fields do not establish the exact approval timestamp, and the inspected Status and Package pages did not expose one. Searches in both maintainer mailboxes, including Spam and Trash, found no approval or rejection notice. The supported account is that v1.2.2 was pending on August 31 and publicly available by September 3. There is no evidence here of a reviewer rejection or its cause.

## Product direction and architecture

The project grew from sending a paper to NotebookLM for audio into a workflow for source ingestion, notebook naming, collection placement, and multiple artifact types. ScholarRelay became the product name during store preparation. Historical repository redirects and older release filenames still use Chrome PDF to NotebookLM. They are historical identifiers rather than additional products to maintain.

The browser already has the source page and the user's signed-in Google session. Keeping the workflow in an extension avoids introducing a separate developer service or a second sign-in flow. The resulting maintenance cost is dependence on the consumer web application's internal protocol. This implementation was informed by [teng-lin/notebooklm-py](https://github.com/teng-lin/notebooklm-py), but it is a JavaScript port with Chrome-specific runtime constraints.

| File | Responsibility |
| --- | --- |
| [`notebooklm-api.js`](../notebooklm-api.js) | Authentication discovery, host selection, RPC envelopes, uploads, collection operations, artifact generation and readiness |
| [`background.js`](../background.js) | Pipeline orchestration, persisted state, alarms, notifications, and remote work |
| [`runtime-policy.js`](../runtime-policy.js) | Serialized state changes, run ownership, recovery and cooperative stopping |
| [`popup.js`](../popup.js), [`popup.html`](../popup.html) | User actions, settings, detection presentation and progress |
| [`content.js`](../content.js), [`detection-policy.js`](../detection-policy.js) | Page metadata extraction and validation of cached detection against its tab and URL |
| [`pdf-file-policy.js`](../pdf-file-policy.js), [`pdf-metadata.js`](../pdf-metadata.js) | Bounded PDF transfers, signature checks and title selection |
| [`site-permissions.js`](../site-permissions.js) | Origin checks for optional PDF download access |
| [`offscreen.js`](../offscreen.js), [`offscreen.html`](../offscreen.html) | Completion audio outside the service worker |

## Problems and decisions

### 1. A working Python integration did not guarantee a working JavaScript port

The August audits focused on the shared wire contract, including authentication, source registration, notebook reads, uploads, generation, polling and media URLs. Python CLI conveniences were outside that compatibility scope.

The v1.1.0 repair updated nested template options and the artifact capability envelope. It also corrected video style values and added native infographic style support. A plausible-looking nested array can still be wrong for the service, so payload tests inspect the exact serialized positions rather than merely checking that a request was sent.

The v1.1.1 audit found additional changes. The preferred personal host became `notebook.google.com`, with `notebooklm.google.com` retained as a fallback. Token discovery, RPC calls, resumable uploads and returned notebook links use the selected host consistently. Flashcard options are serialized as `[quantity, difficulty]`, with `MORE = 3`. The artifact status mapping at that revision is `UNKNOWN = 0`, `PENDING = 1`, `PROCESSING = 2`, `COMPLETED = 3`, `FAILED = 4`, `SUGGESTED = 5` and `PENDING_REVIEW = 6`.

These are versioned implementation observations. Future compatibility work should compare the actual upstream payload builders and the extension's tests before changing individual constants. See [PR #1](https://github.com/mahlernim/scholar-relay/pull/1) and [`tests/notebooklm-api.test.js`](../tests/notebooklm-api.test.js).

### 2. A timeout could hide a successful mutation

The difficult failure was an uncertain result from a request that creates remote state. Resending `ADD_SOURCE` after a network error could create a duplicate. A matching source already in the notebook could also be mistaken for the result of the latest request.

The August 3 development record describes an earlier timeout implementation aborting a request and potentially interfering with a delayed source commit. That could lead to treating a notebook as empty and deleting it. The revised implementation stops waiting for a slow response body after headers have been accepted, while allowing the accepted transport to finish. It then uses bounded read-only probes to look for the committed source.

The August 18 refinement takes a snapshot of existing source IDs before mutation. Recovery succeeds only when exactly one matching source has an ID absent from that snapshot. An older match or multiple new matches cannot establish which source this request created, so the extension reports uncertainty rather than guessing.

Read-only requests can retry transient failures with a bounded budget and `Retry-After` handling. A confirmed authentication failure permits a single session refresh. Ambiguous mutation failures do not enter the ordinary transient retry loop. Collection assignment follows the same principle by checking membership after an uncertain response.

This deliberately trades some automatic recovery for protection against duplicate remote work. Recovery behavior belongs in tests that exercise stale matches, ambiguous matches and accepted-but-stalled responses, not only immediate success responses.

### 3. A completed artifact was not always ready to play

The service's lifecycle status alone was insufficient for audio and video. The v1.1.0 update continued polling until a usable media URL existed, even if the artifact status was already completed. Otherwise the UI could promise a playable result before one was available.

The August 3 session recorded a successful signed-in arXiv flow with infographic, audio and video output. A live local-PDF smoke was explicitly omitted during that release, although upload payloads remained covered by deterministic tests. That historical validation should not be expanded into a claim that every input path was tested live.

### 4. PDF URLs and paper titles required separate fallback decisions

A PDF accessible in the user's browser may not be importable by the remote service from its URL. The February error-handling changes made the manual-upload fallback clearer. Later work supported downloading a selected remote PDF in the browser and uploading its bytes, subject to permissions and size limits.

Naming presented a different problem. Automatic notebook titles could make it difficult to recognize the original paper. v1.1.0 added a default-on option to use the detected paper title while retaining an opt-out. v1.2.0 improved direct-PDF title handling through XMP and PDF Info metadata. Generic titles, URL-shaped strings and opaque filenames are rejected. When there is no trustworthy title, Gemini Notebook can choose the name.

The metadata reader is deliberately small. It recognizes the tested metadata forms and is not a general PDF parser. The fallback to service-generated naming is part of that design. See [`tests/pdf-metadata.test.js`](../tests/pdf-metadata.test.js).

### 5. Organization should not prevent artifact generation

v1.2.0 added assignment of a newly created notebook to an existing collection. The collection list comes from the signed-in account. Tests cover the observed type-3 listing payload, malformed rows, existing membership, confirmation after assignment and reconciliation after a stalled response.

Collection placement is useful organization, but source processing and artifact creation remain useful when placement fails. The pipeline therefore continues and exposes the placement issue. It does not discard the notebook because an optional organizational step failed.

### 6. Popup lifetime and service-worker lifetime differ from pipeline lifetime

The popup can close while work is running. A Manifest V3 worker can also stop between events. Long-running progress therefore uses persisted state and Chrome alarms, with a 0.5-minute polling baseline and Chrome 120 as the manifest minimum.

Recovery distinguishes waiting from mutation. The `wait_source` and `wait_artifacts` phases can restore a missing polling alarm. Interrupted setup and mutation phases produce an actionable error instead of automatically creating the same remote objects again. Elapsed time comes from stored timestamps, so delayed alarms do not make an old request appear new.

The August 31 audit identified additional races. Detection from one tab could be reused for another. Overlapping starts, stale stop messages, delayed alarms and old asynchronous continuations could overwrite a newer run.

The hardening bound cached detection to the exact tab and URL, serialized state changes, and attached ownership to `runId`. A continuation must still own the active run before changing its state or advancing it. A failure in a side effect after a committed state write cannot erase the committed ownership. Alarm cleanup is coordinated with replacement runs.

Stopping is cooperative and exposed only during polling phases. It stops later work by this extension. It cannot promise to undo a source or generation request already accepted by Google. See [PR #2](https://github.com/mahlernim/scholar-relay/pull/2) and [`tests/safety-policy.test.js`](../tests/safety-policy.test.js).

### 7. The 32 MiB limit bounds the extension's own memory use

The upload bridge can hold PDF bytes, a Base64 representation, serialized messages, decoded bytes and metadata strings during one workflow. Base64 alone expands a 32 MiB payload to approximately 42.7 MiB. Additional simultaneous copies increase the working footprint further.

The 32 MiB cap was chosen as a conservative engineering bound. It is not a demonstrated universal browser limit, a Google upload quota, or a Chrome Web Store review requirement. Raising it responsibly would require measuring memory use across the actual transfer path.

The hardening validates PDF signatures, bounds Base64 payloads and stops streaming reads before accumulating an unlimited response. Larger remote PDFs can fall back to URL import. Larger local files need direct upload in Gemini Notebook. The English and Korean store descriptions were updated to explain that behavior before resubmitting v1.2.2.

### 8. Permission declarations had to describe the actual data flow

Store preparation narrowed permanent access to the service hosts and the local-file path, with optional HTTP/S access requested for a selected cross-origin PDF. `activeTab` and on-demand scripting support inspection when the user invokes the extension. There is no `cookies` API permission, and no developer backend receives the user's documents.

That architecture still handles authentication information, page URLs and website content. The privacy description needed to explain those flows even though the developer does not collect them on a server. The store preparation distinguished session-backed requests from password collection, and temporarily held file bytes from persistent settings and pipeline state.

The independent-product wording, bundled executable code, optional-origin behavior, [privacy policy](../PRIVACY.md) and listing copy were aligned with the implementation. These changes make the product and its disclosures easier to assess. The available evidence does not identify which changes influenced Google's approval.

## Why the browser CI took several attempts

The August 31 history contains a series of harness repairs. Passing unit tests and packaging did not establish that a fresh browser could load the extension and use the popup. Notification emails corroborate failures on the relevant revisions, including a failure on merged `main` after PR #2.

| Obstacle | Revision and lesson |
| --- | --- |
| Browser and extension discovery differed across developer machines and hosted runners. | [Runner discovery](https://github.com/mahlernim/scholar-relay/commit/0b95ed4), followed by browser-selection experiments. Locally installed Chrome was not a reproducible CI baseline. |
| Waiting for page load did not establish extension readiness. | [Popup readiness](https://github.com/mahlernim/scholar-relay/commit/de00b69). Readiness needed checks for the actual extension page and controls. |
| The smoke environment needed a separate Linux browser job. | [Linux smoke](https://github.com/mahlernim/scholar-relay/commit/32b9191). Packaging remained on Windows, while browser smoke used Linux and Xvfb. |
| A Windows-specific temporary-path check broke cleanup on Linux. | [Portable cleanup](https://github.com/mahlernim/scholar-relay/commit/8a0c3cc). Compare path parents and basenames with platform-aware utilities before recursive removal. |
| A popup target could become a permanent `chrome-error` page before registration was ready. | [Fresh-target retry](https://github.com/mahlernim/scholar-relay/commit/d32d330). Close the failed target and open a fresh one within a bounded retry window. |
| Browser selection and flag-based extension loading still failed after those fixes. | [Pinned Chromium](https://github.com/mahlernim/scholar-relay/commit/d7d208d), then [DevTools pipe loading](https://github.com/mahlernim/scholar-relay/commit/d27e2bc). Pinning alone was insufficient. The final harness loads the unpacked extension explicitly and receives its ID. |

The final harness uses `--remote-debugging-pipe` and `Extensions.loadUnpacked`, an isolated copied extension and temporary browser profile, bounded command waits, and guarded cleanup. CI pins Chromium revision `1688779` and Node 24 in the recorded workflow.

The smoke checks tab-specific detection, visible pipeline errors, rejection of a second start, stale stop rejection and stopping the current run. It uses local fixtures and controlled state. It does not sign in to Google or prove live remote artifact generation. Those are separate acceptance checks.

The practical lesson is to verify the exact pushed or merged commit. A green local run or an earlier branch revision cannot establish that the final hosted run passed. The September 3 README revision passed both hosted jobs in [run 33703632683](https://github.com/mahlernim/scholar-relay/actions/runs/33703632683).

## Chrome Web Store submission history

### Initial preparation

The August 30 store work covered ScholarRelay identity, icons, two localized descriptions, screenshots, a promotional image, permission explanations, privacy declarations, support and privacy links, and reviewer instructions. The archived [listing document at v1.2.2](https://github.com/mahlernim/scholar-relay/blob/v1.2.2/docs/chrome-web-store-listing.md) preserves the prepared copy and asset paths.

Reviewer instructions described signing in with the reviewer's own account, importing a public paper, testing settings and permissions, and allowing time for artifact generation. No shared developer login was supplied.

The retrieved setup emails establish a payment receipt and a contact-email confirmation request on August 30. Those messages alone do not establish that an extension was submitted, reviewed or published. The submission account comes from the recorded dashboard work.

### Replacing the pending v1.2.1 submission

On August 31, the recorded store state still had v1.2.1 under review while the finalized v1.2.2 package was available. The decision was to cancel the old review and resubmit the finalized package, accepting the possible loss of review queue time. The rationale was to distribute the tested package and matching disclosures. A higher approval probability was not established.

The existing item ID `epopghhfmpokhbalmnfcopmplffphdbb` was retained. The v1.2.2 ZIP uploaded successfully, and the only identified description addition was the accurate PDF size-limit paragraph in English and Korean. The session recorded verification of package version, permissions, privacy declarations, public visibility, free pricing, all-region distribution and reviewer instructions.

Automatic publication after approval was selected. The final observed dashboard status was `Pending review`. This was a successful submission, not evidence of publication at that moment.

### Confirming publication and retiring the draft document

On September 3 the public listing exposed `Add to Chrome` for version 1.2.2. The README then changed from ZIP-first installation to store-first installation in both languages, with toolbar pinning, automatic updates, a support link and collapsed manual-install instructions.

The subsequent signed-in check under the MahlerLab publisher confirmed the following visible fields.

| Console surface | Observed state on September 3 |
| --- | --- |
| Items table | ScholarRelay 1.2.2, created August 30, last updated August 31, `Published - public` |
| Status, Published tab | The revision is published and available to the public |
| Package, Published table | Version 1.2.2 with English and Korean |
| Draft surfaces | A separate unpublished draft and draft package version 1.2.2 were visible alongside the published revision |

The unpublished-draft label describes the draft surface and does not override the published revision's status. No upload, save, submission, rollback or distribution change was performed during this inspection. The visible fields confirm publication but leave the exact approval time unresolved.

The old `Maintainer: store package` section and live submission-preparation document were removed. They were useful during application but had become a second copy of store content that could drift. Their historical versions remain in Git. This retrospective preserves the reasons and evidence without presenting an obsolete application draft as the current listing.

## Packaging and future development

The final v1.2.2 ZIP contains 19 allowlisted runtime files. It excludes the README, developer notes, tests, source artwork, CI configuration and temporary material. The same canonical ZIP is used for GitHub releases and store upload. GitHub's automatic source archive is a different artifact.

Published v1.2.2 package SHA-256, verified again against the local archive and GitHub asset digest on September 3, 2026.

```text
6c6af08ec0ae01218a31256d6e881714b3b60399d1123e3bcf1c5098ac28b489
```

Use the existing commands according to the change being made.

Use Node.js 24.22.1 or a newer 24.x release for development and testing. CI checks
for the latest 24.x release at or above that security baseline.

| Command | Purpose and scope |
| --- | --- |
| `npm test` | Deterministic API, metadata, permissions and lifecycle tests. The finalized v1.2.2 release recorded 51 passing tests. |
| `npm run smoke:chrome` | Real extension popup and local lifecycle smoke. Set `CHROME_PATH` to a compatible Chromium executable when discovery is insufficient. |
| `npm run package:store` | PowerShell packager producing `dist/scholar-relay-vX.Y.Z.zip` and its `.sha256` sidecar from the manifest version. |
| `npm run capture:assets` | Regenerate README screenshots and store compositions using an isolated profile and sample state. Inspect all regenerated images before committing. |

For a runtime release, align manifest and package versions, run the existing required gates, inspect the ZIP allowlist and embedded version, verify extracted bytes against the intended checkout, and preserve the submitted ZIP digest. A rebuilt ZIP can differ because archive metadata changes, even when runtime source bytes are identical. Record the exact upload artifact rather than assuming a later rebuild has the same hash.

If changing the protocol, record the upstream revision examined and the affected wire-contract tests. If changing permissions or data flows, update the relevant policy and store disclosures. If changing a screenshot-visible feature, regenerate and inspect the corresponding assets. Documentation-only edits do not require a new extension release.

A useful future decision entry should name the observed failure, supporting evidence, chosen change, practical tradeoff, validation performed, and any remaining uncertainty. For store updates, also record the previous review state, submitted version and digest, dashboard result, publication mode, and later public availability check.

## Local folder cleanup and retained assets

The September 3 inventory found a clean tracked checkout with `dist/` as the only ignored output directory. There were no loose temporary screenshots or Syncthing temporary files to remove. The existing ignore rule for `icons/~syncthing~*.tmp` remains useful if synchronization creates another transient file.

The old local `scholar-relay-v1.2.1.zip` and its checksum sidecar were removed after each file's SHA-256 matched the corresponding published GitHub asset digest. They totaled 63,916 bytes and remain recoverable from [release v1.2.1](https://github.com/mahlernim/scholar-relay/releases/tag/v1.2.1). The v1.2.2 ZIP and sidecar were retained as the current release artifacts.

| Retained material | Why it is useful |
| --- | --- |
| `docs/screenshots/` | Referenced by the README and used as inputs to the store compositions |
| `docs/store-assets/` | Published-size screenshots and promotional artwork, with HTML sources for future revisions |
| `icons/*.svg` and `icons/render-*.html` | Editable icon sources and render compositions, separate from runtime PNGs |
| `scripts/` and `tests/` | Release tooling and coverage of failures encountered during development |
| `dist/` | Ignored local build output, currently retaining only v1.2.2 and its checksum |

The screenshot capture utility still uses the earlier port-and-flag loading approach and a Windows-specific cleanup guard. It has not received the smoke harness's later DevTools pipe and portable-cleanup changes. Keep its source and existing artwork, but check compatibility before the next asset regeneration. This documentation and cleanup task did not run it or change its behavior.

The project is small enough that removing reusable artwork or release tools would save little space while making future updates harder. Retiring verified duplicate builds is the useful cleanup here.

## v1.3.0 URL import, recovery, and popup update

The previous remote PDF path downloaded and uploaded bytes to obtain metadata even when the article HTML already supplied a useful title. Issues #6 and #7 separate title detection from transfer and add one safe upload fallback. PR #9 merged recovery first, PR #10 then enabled URL-first import. The user subsequently included issue #5, completed in PR #11. Issue #8 raises the upload limit and prepares this release.

Title candidates follow scholarly metadata, article JSON-LD, Open Graph, article heading, and document title. Detection preserves arXiv versions and recognizes publisher metadata and full-paper download links, including eLife. Generic titles, filenames, URLs, challenge pages, figures, and supplements are excluded. A missing HTML title leaves naming to Gemini Notebook. A useful HTML title bypasses PDF metadata decoding.

Confirmed import rejection or a reported source-processing error can claim one upload fallback in the existing notebook. The failed URL source is retained and recorded. Artifact generation uses the replacement source. Authentication, quota errors, ambiguous mutation responses, pending processing, and the ten-minute timeout do not initiate another upload. Downloads that need access pause for a popup permission action or manual file selection. Interrupted uploads with unknown outcomes are never replayed automatically. Older saved states are handled conservatively.

The 40 MiB limit is 41,943,040 bytes. A real Chrome extension smoke transferred that payload through runtime messaging and the resumable upload client to a controlled local server. The server received exactly the expected bytes and SHA-256. The full JSON message was 55,924,172 bytes, below 64 MiB. A 40 MiB plus one byte message was rejected, as was an oversized streaming response without Content-Length.

On the local Windows run, the transfer and oversized-message check took about four seconds. The popup timer observed a 1.02 second maximum gap. Samples reached approximately 109 MiB of popup JavaScript heap, 107 MiB of worker heap, and 133 MiB of worker backing storage. These are sampled categories, not a measurement of total peak browser memory. Large Base64 messages still cause a brief pause and substantial temporary allocations. The cap is an engineering bound, not a guarantee for every device or a Google quota.

Validation includes 69 deterministic tests, real Chrome extension smoke, syntax and package gates, metadata precedence and publisher fixtures, immediate and delayed confirmed failure, permission resumption, overlapping fallback calls, cancellation, restart, ambiguous responses, and rejection above the size bound. Controlled transport uses synthetic PDF bytes and does not claim Google ingestion of a 40 MiB document.

Separately, the signed-in Gemini Notebook UI accepted the arXiv PDF at https://arxiv.org/pdf/1706.03762, the eLife PDF at https://elifesciences.org/articles/91194.pdf, and a small valid local PDF. The eLife source view exposed the full paper, including the Introduction. These live checks establish service acceptance. The isolated Chrome smoke exercises the extension itself against controlled responses.

The completed popup measured 344 pixels high at 360 pixels wide. Results and the notebook link remain visible, completed workflow details are collapsed, and settings use a bounded scroll area. README and store screenshots were regenerated and visually inspected. Korean and English release notes are in [v1.3.0](releases/v1.3.0.md).

### v1.3.0 release and store submission

Released and submitted on September 3, 2026. The final implementation is commit `26a2a9b1278e8a9bd2d2c3ab75ebeab0177c06db`. Each implementation PR passed CI on its exact final head. Both merged-main jobs passed in [run 33743568257](https://github.com/mahlernim/scholar-relay/actions/runs/33743568257) before [v1.3.0](https://github.com/mahlernim/scholar-relay/releases/tag/v1.3.0) was tagged and published with equivalent Korean and English notes.

The canonical `scholar-relay-v1.3.0.zip` contains 20 allowlisted runtime files and is 66,238 bytes. Its embedded version and every extracted file matched the release checkout. The local digest and GitHub release asset digest both matched the following SHA-256. This exact ZIP was uploaded to the existing store item `epopghhfmpokhbalmnfcopmplffphdbb`.

```text
ebb85fa25e405c4e28a2dfeea06ed950dff38c8c415d9a0b47e8c4f7ae47a310
```

The dashboard verified draft package 1.3.0 with English and Korean before submission. Both descriptions now explain HTML titles, URL-first import, one confirmed-failure fallback, manual permission resumption, the compact popup, and 40 MiB. Global and Korean screenshots and the promotional tile were replaced with current artwork. Reviewer instructions were updated, and existing privacy declarations remained applicable.

At approximately 19:24 KST, the dashboard confirmed that the extension was submitted for review and displayed `Pending review`. Automatic publication after approval was checked. This records successful submission, not approval or public availability of v1.3.0. The subsequent publication result must be confirmed on both the dashboard and public listing and appended here.

The live eLife check also accepted its selected version-specific `elife-91194-v1.pdf` download link. It reached a selectable source after processing. The validation notebook retains the arXiv, both eLife URL forms, and local PDF sources.

## Next release preparation during v1.3.0 review

The user authorized preparing the next patch while v1.3.0 remains in review. Development and tested PR merges can proceed now. Keep the existing store submission untouched and prepare a draft release for later submission.

Issue #15 keeps the term artifact and shortens source actions and notebook settings. Artifact language moves above the individual artifact sections while preserving the saved key and six existing language-aware generation calls. Permission waits request an action rather than claiming work continues. Stop Monitoring explains that accepted Google work can continue. Errors retain diagnostics in expandable details and uncertain outcomes direct users to inspect the notebook before starting again. Replacement details explain the same-notebook upload and retained failed source without showing internal IDs.

Validation passed 69 tests and the isolated Chrome smoke, including language persistence with Audio disabled, collapsed error details, running and permission states, ownership guards, and the existing real 40 MiB transfer. The completed popup remains 344 pixels high at 360 pixels wide. Current README and store screenshots were regenerated and visually inspected.

Issue #14 updates localized names and summaries around PDF import into Gemini Notebook and uses Scholar Relay naturally in the README and prepared descriptions. The summaries fit the 132-character limit. The popup keeps the compact ScholarRelay brand. [Prepared store copy](releases/v1.3.1-store-listing.md) includes equivalent English and Korean descriptions and the required search follow-up. Listing changes are staged in the repository, not applied during v1.3.0 review. Search visibility remains unverified until the next version is published and indexed, so #14 remains open.

Version 1.3.1 contains the wording and listing work. [Release notes](releases/v1.3.1.md) are provided in Korean and English. The next release is prepared as a draft only. The publication monitor continues to track v1.3.0 independently.

### v1.3.1 verified draft

Prepared September 4, 2026. PR #16 closed #15 after exact-head CI passed at `b8c28a2df1e3f33455a529808814439470aea600`. PR #17 references #14 and passed exact-head CI at `ca486404c72cfb37f95f3e1ec3503aba63e4349d`. The release target is merged commit `eb54076fc3629373293ca3d092041e2344ddd3ca`, with both merged-main jobs successful in [run 33831010800](https://github.com/mahlernim/scholar-relay/actions/runs/33831010800).

The canonical `scholar-relay-v1.3.1.zip` contains 20 allowlisted runtime files and is 67,079 bytes. Embedded version, manifest and package alignment, every archived file's bytes, and checksum sidecar were verified locally. The uploaded GitHub asset digest matches the local SHA-256.

```text
221d6f39610fb02bff8e02c8ec0ee43eded443caaf431bd6d92737618da9e5a9
```

[GitHub release draft](https://github.com/mahlernim/scholar-relay/releases/tag/untagged-578261f1a8a2f9d1e07f), release ID `382447938`, contains the ZIP and checksum with equivalent Korean and English notes. It is a draft, not a published release. The store submission result for v1.3.1 is **not submitted**. No changes were made to the existing v1.3.0 store submission or live listing during this work. Its publication is tracked separately by the existing follow-up and was not rechecked during release preparation.

When proceeding with publication, use this exact ZIP and the prepared store descriptions and screenshots. Do not rebuild the ZIP. Confirm v1.3.0 publication first, then publish and submit v1.3.1 when authorized. Record submission and eventual dashboard and public-listing confirmation here. Keep #14 open until the post-publication search observations are recorded.

### v1.3.0 public availability confirmed

On September 4, 2026 at approximately 19:26 KST, the [public Chrome Web Store listing](https://chromewebstore.google.com/detail/scholarrelay/epopghhfmpokhbalmnfcopmplffphdbb) displayed version 1.3.0, an update date of September 4, 2026, and an Add to Chrome button. Its description now explains HTML titles, URL-first import, same-notebook upload fallback, and the 40 MiB limit. This confirms public availability. The precise approval and publication times were not observed.

The developer dashboard redirected to Google's Verify it is you sign-in page, so its publication status could not be independently confirmed. Dashboard verification remains outstanding until the publisher signs in again. No store mutation was performed.

GitHub release ID `382447938` was still a v1.3.1 draft during this check. Its verified package remains ready for the next authorized publication step. It was not published, rebuilt, or submitted. Issue #14 still awaits post-v1.3.1-publication search observations.

### v1.3.1 issue-fix candidate

Later on September 4, the user authorized including issues #19 through #23 in the unsubmitted v1.3.1 draft. This supersedes the earlier instruction to retain its original ZIP unchanged. The v1.3.0 store package and public listing remain untouched.

Notebook title and link attributes now escape quotes. New runs require at least one artifact before any remote creation, with another check before generation if settings change during ingestion. Legacy empty-task polling completes as source-import success before evaluating its timeout. Nonempty all-failed runs still fail. Alarm listeners contain stale ownership and unexpected errors, preserve overlap exclusion, and log cleanup-effect failures without overwriting replacement runs. The separate `suggested` and `pending_review` protocol question is tracked in #25 and is not changed here.

Local PDF metadata reads use the first and last 256 KiB. Base64 metadata callers also bound decoding before allocating decoded bytes, with quartet alignment. XMP retains priority across both windows, and disjoint regions are not concatenated into a false metadata match. Metadata outside or crossing a window falls back to a useful filename or service-generated naming. Unused polling helpers, duplicate popup readers, and the redundant MIME branch were removed. The injected page reader remains separate.

Local validation passed 81 deterministic tests and the Chrome smoke. The smoke exercises quoted title and link attributes, empty-task completion wording, and the real local-file popup entry point with a 40 MiB file and no supplied title. Metadata and signature reads totaled 525,312 bytes. The controlled server received all 41,943,040 bytes with matching SHA-256. The message was 55,924,192 bytes and the popup remained 344 pixels high at 360 pixels wide. This is controlled transport validation, not a claim of live Google ingestion or a universal memory improvement measurement.

The replacement candidate ZIP has 20 unchanged allowlisted entries, version 1.3.1, and 67,482 bytes. Every decompressed entry matches the checkout and the checksum sidecar was verified. Its SHA-256 is below.

```text
bb4a0d28225801503656b892e101ede3bf632ee8194bfee44186fb09b9fdb343
```

The previous draft ZIP and checksum were retained locally under `dist/draft-backups/221d6f39610fb02bf/` after verifying the original digest. Exact-head and merged-main CI must pass before this candidate replaces the assets in release draft `382447938`. Record the final merged target and CI evidence with the draft update. Keep the release a draft and the store status **not submitted** until publication is authorized. The current bilingual release notes and prepared store copy include these fixes and the bounded naming behavior. Issue #14 still requires post-publication search evidence.

### v1.3.1 refreshed draft verified

[PR #26](https://github.com/mahlernim/scholar-relay/pull/26) closed #19 through #23 after both exact-head CI jobs passed at `80fef3e26517e3803a589aad832ae13fa3802080`. Both merged-main jobs passed in [run 33864057407](https://github.com/mahlernim/scholar-relay/actions/runs/33864057407) at release target `01a5be40d2bae92d0250d9c8a13b2476cbd1bdd4`.

The final checkout normalized Windows line endings, so the candidate byte check correctly rejected the earlier local ZIP. The package was rebuilt from merged main and every decompressed file was verified again. The final ZIP contains the same 20 allowlisted runtime entries, version 1.3.1, and 67,374 bytes. This supersedes the provisional candidate above, which was never uploaded. The final SHA-256 is below.

```text
e5c41f442410bdff365371deb6ea7cbfcc01fcf0a03ddcab61e1ebc3e782fb94
```

The ZIP and checksum replaced the assets in [the existing release draft](https://github.com/mahlernim/scholar-relay/releases/tag/untagged-7e1681531a9834af4293), ID `382447938`. Both asset digests matched the local files. The draft target is the merged commit above and its bilingual notes include final CI and digest evidence. A fresh API read confirmed `draft = true` and no publication timestamp. Store status remains **not submitted**. No store action or v1.3.0 package change occurred.

Use this final ZIP without rebuilding for the next authorized publication and submission. The original draft remains recoverable from the local backup noted above. Keep #14 open for post-publication search observations and #25 open for protocol verification.

### v1.3.1 publication and unsubmitted store draft

The user subsequently authorized publication and submission. GitHub release `382447938` was published on September 4 at `2026-09-04T10:44:47Z`, targeting `01a5be40d2bae92d0250d9c8a13b2476cbd1bdd4`. Its ZIP remains 67,374 bytes with SHA-256 `e5c41f442410bdff365371deb6ea7cbfcc01fcf0a03ddcab61e1ebc3e782fb94`. A fresh GitHub read during localization preparation confirmed the publication timestamp and unchanged asset digest.

After publisher verification, the same ZIP was uploaded to the existing store item. The observed Package page showed Draft 1.3.1 and Published 1.3.0. English and Korean descriptions and replacement screenshots were saved. These dashboard observations were made earlier in this task, before the localization work, and do not establish a later submission or publication. Submission was paused when the user expanded the scope to localization. Version 1.3.1 was not submitted for review in that session.

### v1.3.2 localization preparation

The user approved coordinated UI and store localization in issue #28. The published v1.3.1 ZIP is immutable. Version 1.3.2 adds English, Korean, Japanese, Spanish, French, German, and Brazilian Portuguese catalogs for static and dynamic popup text, settings, accessible toggle labels, progress, recovery guidance, and desktop notifications. Store names, summaries, descriptions, and localized screenshots accompany the interface.

Chrome chooses the UI locale with English fallback. The existing `language` setting, option values, custom prompts, notebook titles, collection names, and wire payloads remain unchanged. In particular, adding `pt_BR` for the UI does not rewrite the existing `pt` artifact-language value. Persisted states and worker diagnostics remain locale-independent. Progress is presented from stable state, including per-artifact status and elapsed time. Original diagnostics stay behind translated Details, while unknown mutation outcomes continue to tell users to inspect the existing notebook before restarting.

The translation source and terminology evidence are in [localization notes](localization/README.md). Published localized Google help was checked for feature names. This is not a claim that every signed-in locale UI was inspected or every translation independently reviewed by a native speaker. No authentication, ingestion, generation, retry, or permission behavior was changed.

Local checks include 87 deterministic tests, complete generated catalogs and placeholders, all static popup labels, translated worker notifications, and the isolated Chrome smoke. Seven locale fixtures check completion, expanded settings, uncertain-result errors, permission waits, and artifact polling at 360 pixels. Saved output language with audio disabled and user prompts survive save/reopen. The real 40 MiB local-file path still reads 525,312 metadata/signature bytes and delivers exactly 41,943,040 bytes to the controlled server with matching SHA-256. No live Google document mutations were needed for this UI-only release.

The first local smoke inherited the system language and exposed an English-only harness assumption. Its baseline now explicitly requests English, followed by deterministic seven-locale checks. Background-tab screenshot capture required bringing the isolated test tab to the front. These were harness corrections, not reasons to alter production language selection.

The candidate remains a draft until its publication step is authorized. Record exact-head CI, merged-main CI, final package bytes and digest below before preparing the release draft. Keep #14 open for post-publication search evidence and #25 open for protocol verification.

### v1.3.2 verified draft

[PR #29](https://github.com/mahlernim/scholar-relay/pull/29) closed #28 after both exact-head CI jobs passed at `b83ead784baba7d1d436b66a7d275ca8b0dde2ae` in [run 33866885722](https://github.com/mahlernim/scholar-relay/actions/runs/33866885722). Both merged-main jobs passed at `2a7ef7a3265d8c99da83ef525059ecf407955d03` in [run 33867047014](https://github.com/mahlernim/scholar-relay/actions/runs/33867047014).

The canonical ZIP was built from that merged Windows checkout. It contains 26 allowlisted runtime files, embeds version 1.3.2, and is 114,101 bytes. Every decompressed file matches the release checkout and the checksum sidecar was verified. The ZIP and sidecar were uploaded to GitHub draft `382668031` in [the release list](https://github.com/mahlernim/scholar-relay/releases). Both uploaded asset digests match their local files. The ZIP SHA-256 is below.

```text
5921bf2adea872eb4ea23378d3399f925f1775852a287581bfc461a6716963a5
```

The final catalogs contain 198 UI messages per locale plus name and summary metadata. All 87 tests pass, including localized worker notifications and unchanged diagnostics. Seven-locale Chrome smoke and the original real 40 MiB transfer pass locally and in hosted CI. The global and six localized pairs of store screenshots were regenerated and visually inspected. The capture tool now checks caption/image bounds and constrains grid columns after Korean headline overflow was detected and corrected.

A fresh release read confirmed `isDraft = true` and target `2a7ef7a3265d8c99da83ef525059ecf407955d03`. Version 1.3.2 is **not published and not submitted to the store**. No developer-console mutation occurred during localization preparation. The earlier observed store draft remains 1.3.1 unless subsequently changed outside this task. Published v1.3.1 still has its original `e5c41f44...82fb94` digest, verified locally and against GitHub.

For the next authorized publication step, use this exact ZIP without rebuilding. Use [the seven descriptions](releases/v1.3.2-store-listing.md), global screenshots for English, and `docs/store-assets/<locale>/` for Korean, Japanese, Spanish, French, German, and Brazilian Portuguese. Verify package version and all seven languages in the dashboard before submission. Record submission and eventual public availability separately. Issues #14 and #25 remain open for their existing follow-ups.

### v1.3.2 publication and store submission

The user authorized publication on their behalf. [GitHub v1.3.2](https://github.com/mahlernim/scholar-relay/releases/tag/v1.3.2) was published at `2026-09-04T11:22:41Z` from the verified draft, targeting `2a7ef7a3265d8c99da83ef525059ecf407955d03`. The latest documentation-only merged-main CI also passed in [run 33867394049](https://github.com/mahlernim/scholar-relay/actions/runs/33867394049). The canonical ZIP was not rebuilt. Its 26 entries, embedded version, decompressed bytes, 114,101-byte size, and SHA-256 `5921bf2adea872eb4ea23378d3399f925f1775852a287581bfc461a6716963a5` were reverified before upload.

The same ZIP was accepted by existing Chrome Web Store item `epopghhfmpokhbalmnfcopmplffphdbb`. The Package page showed Draft 1.3.2, all seven languages, and unchanged permissions. Published remained 1.3.0. All seven descriptions were saved and read back against the prepared copy. English uses two updated global screenshots. Korean, Japanese, Spanish, French, German, and Brazilian Portuguese each have two matching localized screenshots. Existing reviewer instructions remain applicable.

Submission succeeded on September 4, 2026, with the confirmation “Your extension was submitted for review” and dashboard status “Pending review”, verified by `2026-09-04T11:29:59Z`. Automatic publication after approval was checked. Pending review is not public availability. Verify the public version and localized listing after approval. Keep #14 open until post-publication search evidence is recorded, and keep unrelated #25 open. Published v1.3.1 remains unchanged.

### September 5 review fixes

Issues #32 through #35 cover notebook ID parsing, uncertain generation outcomes, initial media readiness, and absent source statuses. Notebook creation now decodes the Project ID field at index 2 rather than searching title strings. The reference examined was `teng-lin/notebooklm-py` commit `6494d409fa6fae09b32fd4ce696fc28c1d7c52fd`, particularly `_web/rows/notebooks.py` and `_web/rows/sources.py`. Creation and polling apply the same media readiness requirement, and source polling requires explicit readiness. Malformed mutation envelopes remain uncertain, including calls that permit an explicit null acknowledgement. An unidentified generation request retains inspection guidance and its diagnostic instead of claiming that Google generated nothing. Arbitrary newly listed artifacts are not adopted without reliable attribution.

Local validation passed 93 tests and the Chrome smoke, including the real 40 MiB transfer, seven locales, and expandable uncertain-artifact diagnostics. Existing published packages were not rebuilt. Issue #36 tracks the subsequent persistent queue and clear handoff states. Issue #25 remains separate because the upstream reference still describes `pending_review` semantics as unconfirmed.

### v1.4.0 paper queue preparation

The September 5 review fixes merged in [PR #37](https://github.com/mahlernim/scholar-relay/pull/37), closing #32 through #35. Both checks passed at head `9052d22a008e1670c6e203755ee7ed671df960dc`. [Merged-main CI](https://github.com/mahlernim/scholar-relay/actions/runs/33938501040) passed at `c067890d9c29a4f525fc3b5353123e75e60830a2`.

Issue #36 replaces the single pipeline record with a serialized, persistent job queue. The queue prepares one paper at a time and monitors up to three generating notebooks. Each job keeps source identity, settings, notebook and artifact IDs, diagnostics, and ownership checks. Pausing affects new starts. Stopping a job preserves other jobs and remote work already accepted by Gemini Notebook. Permission waits release the preparation slot. Resuming a PDF fallback joins the queue instead of taking another paper's slot. Interrupted writes remain uncertain and are not replayed.

Local PDFs commit to IndexedDB before enqueue acknowledgment. Per-file and combined bounds are 40 MiB and 100 MiB, with 20 unfinished jobs and 50 finished history entries. Files are removed after upload, failure, or removal. Startup cleans orphaned files and migrates the legacy pipeline record. Queue records and alarm changes share one writer so stale cleanup cannot remove a newer job's wakeup. Authentication and reads have bounded waits, as do PDF downloads and uploads. Accepted mutation response bodies retain their existing non-abort policy.

The popup keeps current-paper actions available alongside the queue, shows per-job handoff guidance, and preserves expandable diagnostics. Settings defaults are shared by the popup and worker. Seven UI catalogs, README, privacy disclosures, store descriptions, and screenshots cover the new behavior. The controlled Chrome smoke exercises two complete notebook/artifact pairs with distinct IDs and languages. It also stops and restarts the worker with a saved 40 MiB PDF before uploading and verifying the original bytes. These are controlled-service checks, not a claim of a fresh live Google generation test.

Version 1.4.0 is being prepared. Existing published and submitted ZIPs remain unchanged. The signed-in store dashboard still showed version 1.3.2 Pending review on September 5. Release and submission evidence will be recorded separately.

### v1.4.0 release and store submission

[PR #38](https://github.com/mahlernim/scholar-relay/pull/38) closed #36 after both exact-head checks passed at `e934dd59bb92b84a03a9a448686d709f1cb76ce8` in [run 33939365594](https://github.com/mahlernim/scholar-relay/actions/runs/33939365594). Both merged-main checks passed at `2c621a22aa6625def4fae179f5fff284a841ae27` in [run 33939433192](https://github.com/mahlernim/scholar-relay/actions/runs/33939433192). Validation includes 103 tests, seven-locale Chrome smoke, two independent notebook/artifact jobs, and a saved 40 MiB PDF surviving a worker restart before an exact-byte upload.

[GitHub v1.4.0](https://github.com/mahlernim/scholar-relay/releases/tag/v1.4.0) was published at `2026-09-05T02:35:21Z`, targeting that merged commit. The canonical ZIP contains 30 allowlisted runtime files, embeds version 1.4.0, and is 126,310 bytes. Every decompressed file matches the release checkout. The checksum sidecar and GitHub asset digest match the local ZIP.

```text
76fd5d45874f98f5c0e81fb29987ecefc74600d62c3b478bccb298ad6e0237db
```

The superseded v1.3.2 store review was canceled before uploading this same v1.4.0 ZIP to existing item `epopghhfmpokhbalmnfcopmplffphdbb`. Its Package page confirmed Draft 1.4.0, all seven languages, and unchanged permissions. Published remained 1.3.0. The published ZIP was not rebuilt. Store submission and eventual publication are recorded separately below.

All seven descriptions in [the submitted listing](releases/v1.4.0-store-listing.md) were saved and compared with the prepared copy after a fresh dashboard load. English uses two global screenshots. The other six languages each have two matching localized screenshots, with the queue first and settings second. Storage and alarm justifications now describe the queue and temporary PDF retention. The 472-character reviewer instructions cover two separate paper jobs, closing and reopening the popup, accepted requests, pausing new starts, and local PDF limits. All changed fields were read back. An older open dashboard tab retained stale privacy values, so verification used a fresh tab without replaying the save.

Submission succeeded on September 5, 2026, around `2026-09-05T02:50Z`, with the confirmation “Your extension was submitted for review”. Automatic publication after approval was checked. A subsequent Package view confirmed Pending review, submitted version 1.4.0, revision `00005`, all seven languages, and Published 1.3.0. Pending review is not public availability. Verify the public version and localized listing after approval. Keep #14 open until post-publication search evidence is recorded and keep unrelated #25 open.

A fresh public listing read at approximately `2026-09-05T02:51Z` independently confirmed version 1.3.0 and two languages. The v1.4.0 queue and seven-language listing were not yet public.

### v1.4.1 reliability hotfix and store submission

[PR #49](https://github.com/mahlernim/scholar-relay/pull/49) closed #43 through #45 after both exact-head checks passed at `26a72179d9e8a085efcb5937452f836d016f0ff6`. Both merged-main checks passed in [run 34043210299](https://github.com/mahlernim/scholar-relay/actions/runs/34043210299) at release target `e6130fda038e5ed3cca3b6569782481437494b89`. Validation includes 106 tests, seven-locale Chrome smoke, and an exact-byte 40 MiB PDF transfer after a worker restart.

[GitHub v1.4.1](https://github.com/mahlernim/scholar-relay/releases/tag/v1.4.1) was published at `2026-09-06T15:45:15Z`, targeting that merged commit. The canonical ZIP contains 30 allowlisted runtime files, embeds version 1.4.1, and is 126,601 bytes. The checksum sidecar and downloaded GitHub assets were verified against the local release artifact. The ZIP SHA-256 is below.

```text
4b31f685d73479d9e92d46de759bc9b342363ee839e57f3fb48469bc216617fe
```

The pending v1.4.0 store review was canceled because it contained the reliability defects fixed in v1.4.1. The same canonical v1.4.1 ZIP was uploaded to existing item `epopghhfmpokhbalmnfcopmplffphdbb`. The Package view confirmed version 1.4.1, all seven languages, and unchanged permissions before submission.

Submission succeeded on September 7, 2026, with the confirmation “Your extension was submitted for review”. The dashboard showed `Status: Pending review` at `2026-09-06T15:54:07Z`. Automatic publication after approval was selected. Pending review is not public availability, and the public listing remains version 1.3.0 until approval. Verify the public version and localized listing after approval.

### v1.4.2 remaining issue review

Issues #42, #46, #47, and #48 describe reproducible defects. Version 1.4.2 reads notebook titles only from the confirmed Project title slot, preserves multi-line JSON response records, shares concurrent authentication token fetches, and scales the final upload deadline from 25 seconds to 185 seconds at the 40 MiB limit. It also avoids rebuilding unchanged progress markup, adds keyboard and ARIA behavior to collapsible artifact settings, distinguishes stopped progress from active work, and retains completed artifact details. Short acronyms and two-character East Asian titles are accepted while generic filenames remain excluded. PDF Info literals now preserve balanced parentheses, and hex strings decode raw backslash bytes without treating them as escapes.

Issue #25 does not justify a behavior change. Current upstream evidence at [`teng-lin/notebooklm-py` commit `f31f0f9`](https://github.com/teng-lin/notebooklm-py/commit/f31f0f9d1db225242ac8f7754f955444b0fcff46) identifies status 5 as a suggestion rather than a real artifact and filters it from normal artifact listings. Status 6 remains unobserved on that transport, including 0 of 42 live artifacts and 0 of 301 recorded rows, so its name does not establish a user-review workflow. Upstream conservatively treats both states as non-terminal. ScholarRelay already filters suggestions and continues polling every status except confirmed completion or failure. Treating either state as successful, failed, or user-actionable would add an unsupported inference, so the existing behavior is retained and #25 can close without a code fix.

The v1.4.1 Web Store submission remains unchanged and pending review. Version 1.4.2 is preparation for a later release and must not replace the submitted package until publication is separately authorized.

### September 8 session-discovery review

Issues #52 and #53 distinguish session discovery from remote mutation failure. Every explicit refresh now shares one in-flight operation, including queued setup and RPC recovery. A warm-cache caller waits for that refresh, and a late rejection of old credentials does not invalidate newer credentials. The fresh-session check at each job start and the single refresh after a confirmed RPC authentication rejection remain in place.

Discovery reports sign-in requirements only for explicit unauthorized responses or recognized Google sign-in redirects from both candidate hosts. Rate limits, temporary transport/service failures and unrecognized markup retain separate bounded diagnostics. Diagnostics omit response bodies, transport exception text and redirect queries. English and Korean notes follow. Existing packages and the submitted store review are unchanged.

English: Avoid misleading sign-in advice when Gemini Notebook is unavailable or its session page is not recognized. Share overlapping session refreshes without replaying uncertain notebook, source or artifact creation.

한국어: Gemini Notebook 연결 장애나 세션 페이지 인식 실패를 로그인 필요로 잘못 안내하지 않습니다. 동시에 발생하는 세션 갱신을 공유하며 결과가 불확실한 노트북, 소스, 아티팩트 생성은 다시 실행하지 않습니다.

### September 8 queue recovery and error navigation

Issues #54 and #55 add a persisted connection hold only when session discovery fails before notebook creation. Unstarted jobs and PDFs stay saved. Accepted jobs keep being monitored. An explicit connection retry clears only the matching hold, not the user's independent pause. Errors after setup and uncertain mutations never enter this retry path. Error notifications open an extension details tab for their job, even before a notebook exists. Failure-stage and bounded diagnostic fields survive alongside partial results. Notification targets are validated before navigation.

English: Keep queued papers and PDFs during a connection outage instead of failing each paper. Retry the connection explicitly. Error notifications identify the paper and open its details with the failed stage retained.

한국어: 연결 장애가 발생해도 대기 중인 논문과 PDF를 실패 처리하지 않고 보관합니다. 사용자가 연결을 다시 시도할 수 있습니다. 오류 알림에서 해당 논문의 상세 화면을 열며 실패한 단계와 부분 완료 결과를 유지합니다.

No existing release package or store submission is changed. Regression coverage includes persisted holds, worker restart, PDF bytes, stale resume, independent pause, ongoing monitoring, no mutation replay and safe notification routing. Browser checks cover the job link, failed-stage display and connection action.

### September 8 compact queue progress

Issues #56 and #57 reuse the queue's phase row for a small activity indicator, confirmed artifact counts and elapsed time. The clock uses saved timestamps and freezes terminal jobs at completion. Only its text changes on local timer ticks, leaving card markup, focus, expanded history and network polling unchanged. Counts appear after artifact submission is settled rather than treating the partial submission list as the final total. Reduced motion disables both queue rotation and the existing active-step pulse.

English: See elapsed time and completed artifact counts without adding height to the queue cards. The no-PDF message no longer has a decorative file icon or excessive padding. Both page import and local upload remain available.

한국어: 대기열 카드의 높이를 늘리지 않고 경과 시간과 완료된 아티팩트 수를 표시합니다. PDF 미감지 안내의 장식용 파일 아이콘과 과도한 여백을 제거했습니다. 웹페이지 가져오기와 로컬 PDF 업로드는 그대로 사용할 수 있습니다.

All seven UI catalogs are updated. Deterministic checks cover timestamps, stopped and completed jobs, partial submission and activity state. Browser checks cover seven-language layouts, live text updates, stable card height and focus, expanded history, reduced motion and both no-PDF actions. Existing release versions and submitted packages are unchanged.

### v1.4.2 publication and API submission

On September 8, 2026, the public listing and authenticated API confirmed v1.4.1 was published. PR #51 checks passed at a0a4e06408d21548ecaecc9d230fbdda85533321, and merged-main CI passed at a9ecdac489d3bd633dea090b026290dc5658fdf2 in run 34045282596. The release was built from a separate clean checkout at that commit, preserving unrelated local changes.

[GitHub v1.4.2](https://github.com/mahlernim/scholar-relay/releases/tag/v1.4.2) was published with equivalent English and Korean notes. The canonical ZIP contains 30 allowlisted runtime files, embeds version 1.4.2, and is 127,696 bytes. Every decompressed file matches the release checkout. The downloaded GitHub ZIP matches the original and passes ZIP integrity verification. SHA-256 is `5f42ed67302c0e5928873b34599233cde629d31a6389d369022a4ba307288655`.

The shared google-store-publisher CLI validated the artifact and produced a dry-run plan with warning blocking enabled, normal review, and automatic publication after approval. The same ZIP was submitted to existing item `epopghhfmpokhbalmnfcopmplffphdbb`. Upload returned `SUCCEEDED`, and both submission reconciliation and an independent status read returned submitted version 1.4.2 `PENDING_REVIEW`. Published remained 1.4.1. Pending review is not public availability.

A dedicated Chrome Web Store service account was linked with explicit authorization. Local operator authentication uses short-lived impersonated tokens without a downloaded service-account key. The local runbook and fixed-target wrapper are at `%USERPROFILE%/.config/store-publisher/README.md` and `scholar-relay.ps1`. The wrapper invokes the shared CLI and works around its Windows gcloud launch failure. Status is read-only, submit defaults to a dry run, and execution requires the Execute switch. Do not replay uncertain submissions or cancel active review without authorization. No recurring monitor was created.

The separately reported sign-in detection failure has not been confirmed fixed by v1.4.2. Concurrent token-request sharing should not be presented as proof that this reported problem is resolved.

### v1.4.3 expedited release

PRs #58, #59 and #60 merged in dependency order after their exact-head checks passed. Version 1.4.3 replaces the pending 1.4.2 submission with session discovery classification, fully shared token refreshes, durable connection holds, actionable error notifications and compact progress. The existing remote-mutation uncertainty safeguards remain unchanged. The original signed-in incident is not claimed to be reproduced or fully resolved.


### PDF-wait recovery candidate

Issue #63 makes PDF-download waits explicit on queue cards with the download reason, time waiting, same-notebook PDF selection, and permission recovery only for missing extension access. Waiting jobs retain their source diagnostics across restarts and claim a best-effort notification once. Legacy waits without a timestamp say Waiting for you. Existing scheduling continues other eligible jobs without automatic retry, expiry, or notebook deletion.

PDF 다운로드 대기 카드에 원인, 대기 시간, 기존 노트북에서 계속할 PDF 업로드 버튼을 표시합니다. 확장 프로그램 권한이 부족한 경우에만 권한 허용 버튼을 표시합니다. 재시작해도 오류 정보를 유지하고 알림은 한 번만 시도합니다. 대기 시작 시각이 없는 기존 작업은 사용자 조치 대기로 표시하며 다른 논문은 계속 처리합니다. 다음 릴리스 후보이며 배포된 동작은 변경되지 않았습니다.

### Generation-limit feedback candidate

Issue #62 preserves per-artifact RATE_LIMITED diagnostics in a localized queue-card and job-view warning. Successful artifacts remain visible. Uncertain mutations and unrelated failures do not become quota claims. No reset time, daily allowance, global queue hold, or automatic generation retry is inferred.

생성 제한이 발생한 아티팩트를 대기열 카드와 작업 화면에 표시하고 완료된 결과를 유지합니다. 결과가 불확실한 요청이나 다른 오류를 할당량 소진으로 표시하지 않으며 초기화 시각이나 자동 재시도를 추가하지 않습니다. 다음 릴리스 후보이며 배포된 동작은 변경되지 않았습니다.

### v1.4.4 automation and cleanup candidate

Issues #62, #63, #67, and #68 are combined in the v1.4.4 candidate. In addition to the focused generation-limit and PDF-wait feedback, starting from a page without a detected paper now asks for confirmation before creating a notebook. Failed and stopped jobs can offer an explicit unused-notebook cleanup action. Cleanup first reads current sources and artifact states, refuses completed or possibly active work and shared notebook references, then requires an unchanged second inventory before one delete request. An uncertain delete is recorded and never replayed automatically.

Simplified Chinese joins the seven existing extension and store locales. The manifest, package, locale catalogs, metadata drafts, listing copy, screenshots, and packaging checks stay aligned at version 1.4.4. Chinese copy is machine-assisted and receives a direct UI terminology review before store submission.

The new static landing page at `https://ahn-lab.org/scholar-relay/` leads with repeatable automation. It shows one saved preset applied to multiple papers, uses a compact responsive layout, selects among eight languages from the browser locale with English fallback, and includes a shareable visual workflow card. The website stays outside the extension ZIP.

English: Confirm intentional no-paper starts, show precise generation and PDF-wait guidance, and let users remove an unused job notebook only after a guarded inspection. Add Simplified Chinese and an automation-focused multilingual landing page.

한국어: 논문이 감지되지 않은 페이지에서는 자동화를 시작하기 전에 확인합니다. 생성 제한과 PDF 대기 원인을 명확히 표시하고, 실패하거나 중단된 작업의 불필요한 노트북은 안전 점검 후에만 삭제할 수 있습니다. 중국어 간체와 자동화를 강조한 다국어 랜딩 페이지를 추가합니다.

### September 11 landing hero screenshots

The landing hero now shows the real settings and queue popup captures side by side instead of a diagrammatic mock interface. Neither image obstructs the other. Short labels explain that saved artifact choices apply to every paper and that the queue keeps work moving. A separate note calls out that another paper can be saved while generation continues.

The rest of the page now leads with what users receive. It names the available study-material formats, one notebook per paper, the 20-paper queue, three concurrent generators, progress visibility, and direct access to completed work. The redundant share-card caption was removed. The landing language also selects its matching screenshot set across all eight supported locales. The copies are byte-identical to the maintained product captures under `docs/screenshots/`. Desktop and 390 px mobile browser checks covered screenshot visibility, text wrapping, horizontal overflow, and console errors. This website-only change does not alter the extension package or submitted store artifact.

The follow-up localization pass removes every visible English fallback from Korean, Japanese, Spanish, French, German, Brazilian Portuguese, and Simplified Chinese. Product terms follow the current official Gemini Notebook help labels for each language. Accessible labels, image descriptions, footer links, share status, and the page description are localized with the main copy. The English-only workflow image was replaced by a responsive HTML workflow that uses the same localized labels. Deterministic coverage checks require every visible key in all eight locales. Browser checks covered every locale plus Korean and German at 390 pixels. The extension package and submitted store artifact remain unchanged.

### v1.5.0 completion preferences and cancelled starts

Issues #72 and #74 restore standby when a no-paper confirmation is declined and enable notebook opening by default when no preference exists. Existing saved completion preferences remain authoritative. All eight locales label the control Open notebook when ready. Completion timing and independent notification, chime and opening controls are unchanged.

한국어: 논문이 없는 페이지의 시작 확인을 취소하면 대기 상태를 유지합니다. 저장된 설정이 없으면 완료 후 노트북 열기를 기본으로 활성화하며 기존 사용자의 개별 설정은 그대로 유지합니다.

### v1.5.0 cancellation foundation

Issue #73 adds persisted keep-or-delete cancellation intent, including during accepted creation, upload and generation requests. A late creation result retains its notebook identity before further steps are stopped. Cleanup waits for local in-flight operations, is scoped to the selected notebook, and records uncertain deletion without replay. Failed-job explicit deletion can remove partial results after inline confirmation. Successful jobs keep their result link. Queued cancellation removes the job and its saved PDF, while a start race requests the processing choice.

한국어: 처리 중에도 노트북 유지 또는 삭제를 선택하여 중단할 수 있습니다. 진행 중인 요청의 결과를 확인한 뒤 다음 단계를 막으며, 삭제 결과가 불확실하면 자동으로 재시도하지 않습니다. 실패한 작업은 일부 완료 결과도 삭제됨을 확인한 후 정리할 수 있습니다.

### v1.5.0 selective and combined notebooks

Issue #75 adds a compact paper selector with explicit Separate and One notebook modes. Combined jobs persist their source list, import sources sequentially into the same notebook, and pass only ready source IDs to generation. Source processing failures wait for explicit exclusion, while uncertain mutations retain the existing stop-and-check policy. Continuation is scoped to the displayed source index. Saved request IDs protect partial batches and popup closure from duplicate enqueue.

Optional site grants enable a per-tab blue candidate count independently of the progress badge. arXiv title enrichment uses bounded HTML reads, two concurrent requests, ten lookups per opening, and a local expiring cache. It never fetches PDFs for titles. The published permissions remain optional. Site-access refusal leaves manual scanning and URL import available.

The blue count includes a single detected paper. Single-paper pages also offer the site detection control so users can enable the indicator before their next visit.

한국어: 논문을 선택하여 개별 노트북이나 하나의 노트북으로 만들고, 현재 웹페이지도 선택하여 포함할 수 있습니다. 소스 준비 후 생성하며 처리 실패는 명시적으로 제외한 뒤 계속할 수 있습니다. 선택 권한으로 사이트별 자동 감지와 제한된 arXiv 제목 조회를 제공하고 진행 배지와 별도로 후보 수를 표시합니다.

논문이 하나만 감지되어도 파란색 숫자 1을 표시합니다. 단일 논문 페이지에서도 사이트 자동 감지를 켤 수 있어 다음 방문부터 표시를 확인할 수 있습니다.

### v1.5.0 Italian and localization audit

Italian is the ninth interface locale, with 283 messages, store metadata and screenshots. All nine catalogs preserve placeholders. Single-item paper and source counts use singular wording, selection clearing is explicit, and a failed combined source shows Failed rather than Waiting. The unpacked browser checks cover the selector, progress, errors, settings and layout in nine languages. Italian is machine-assisted without independent native-speaker sign-off.

Manifest and package versions are aligned at 1.5.0. English and Korean release notes and nine store descriptions are prepared under `docs/releases/`. The live website remains the published-release site until the release rollout. Store submission and publication are separate steps, and issue #66 remains observational.

한국어: 이탈리아어를 아홉 번째 화면 언어로 추가하고 283개 문구와 스토어 메타데이터, 스크린샷을 준비했습니다. 모든 언어의 치환 값을 확인하고 단일 항목 문구, 전체 선택 해제와 실패한 소스 표시를 개선했습니다. 실제 확장 프로그램의 선택 화면, 진행 상황, 오류와 설정을 9개 언어로 검증합니다. 이탈리아어는 기계 보조 번역이며 독립적인 원어민 검수는 받지 않았습니다. 버전은 1.5.0으로 맞추고 릴리스 자료를 준비하되 스토어 제출과 게시는 별도로 진행합니다.

### September 26 status-tagged artifact listings

Issue #83 compares the extension with [`teng-lin/notebooklm-py` commit `e11c91b`](https://github.com/teng-lin/notebooklm-py/commit/e11c91b), the v0.8.3 main branch. Artifact creation payloads and enum codes are unchanged since the `f31f0f9` review. Upstream #2432 keeps a missing artifact unresolved until timeout, which ScholarRelay already did. The same change reads `LIST_ARTIFACTS` with `raise_on_null_status`. A null result tagged with a canonical non-OK status at index 5 is a failed read rather than an empty listing.

ScholarRelay previously checked that slot only for `UserDisplayableError`, so any other status became an empty map. Polling then waited silently until the timeout, and unused-notebook cleanup could read the notebook as having no artifacts. The listing now opts into the same check. Codes 1 through 16 raise `RPC_NULL_STATUS`, while plain nulls, OK, and unrecognized payloads keep the previous empty result. An unauthenticated status joins the existing single session refresh. Polling logs other failures and keeps tasks in progress, and cleanup refuses to proceed. No failed read becomes completion, failure, or a quota claim. Other RPCs keep their behavior because upstream records some that attach a status to successful nulls.

Deterministic tests cover a status-tagged failure, plain and empty listings, unrecognized payloads, the unauthenticated refresh and its exhaustion, and unchanged handling for calls without the opt-in.

한국어: notebooklm-py `e11c91b`와 비교해 아티팩트 목록 응답이 비어 있으면서 오류 상태를 담은 경우를 빈 목록이 아닌 읽기 실패로 처리합니다. 인증 상태는 기존의 한 번의 세션 갱신을 따르고, 그 밖의 실패는 기록만 하고 작업을 계속 기다립니다. 정리 기능은 이런 응답에서 노트북을 삭제하지 않습니다. 다른 요청의 동작은 바뀌지 않습니다.

### September 26 Traditional Chinese

Issue #85 adds Traditional Chinese as the tenth interface locale, with 283 messages, store metadata, and screenshots. The existing Simplified Chinese catalog contains mistranslated product terms, so zh_TW is translated from the English source rather than converted from zh_CN. Product labels were read from every Studio customize dialog in the signed-in Gemini Notebook interface with `hl=zh-TW`, without generating anything. Examples are 語音摘要, 影片摘要, 報告, 學習卡, 測驗, 資訊圖表, 簡報, 心智圖, 資料表, and the audio formats 深入探索, 摘要, 評論, 辯論. The interface uses 報告 where the help page says 報表, and the interface wins. Artifact becomes 工作室內容, following the interface's 工作室製作內容 wording.

`scripts/build-locales.mjs` now loads every source-keyed catalog through one map instead of per-locale branches. The ten-locale Chrome smoke passed at 360 pixels with Playwright Chromium 1200. The newest local build no longer loaded the unpacked extension through the capture flags. Only zh_TW screenshots are committed, because re-rendering other locales changed pixels without changing content. The translation is machine-assisted without independent native-speaker review.

한국어: 중국어 번체를 열 번째 화면 언어로 추가했습니다. 제품 용어는 중국어 번체로 설정한 Gemini Notebook 화면의 각 스튜디오 설정 창에서 직접 확인했고, 간체 번역을 변환하지 않고 영어 원문에서 번역했습니다. 10개 언어 Chrome 검증을 통과했으며 원어민 검수는 받지 않았습니다.

### v1.5.1 release preparation

Version 1.5.1 combines issue #83 (PR #84) and issue #85 (PR #86). Both PRs passed CI on their exact heads before merging. The release adds Traditional Chinese and treats status-tagged null artifact listings as failed reads. Manifest and package versions are aligned at 1.5.1. English, Korean, and Traditional Chinese notes are in `docs/releases/v1.5.1.md`. The ten-language store descriptions are in `docs/releases/v1.5.1-store-listing.md` and require the Developer Dashboard, because the API cannot edit listing text or screenshots.

Issue #82 recorded a live Korean Long audio request from the exact ScholarRelay payload. The web interface hides Long for Korean on the tested account, while the backend accepted and retained length 3 with `ko` and produced about 20 minutes of audio. No code change followed.

The store publisher account is `mahlerlabdiy@gmail.com` with service account `scholar-relay-publisher@mahlerlab-store-publisher.iam.gserviceaccount.com`. On machines where another gcloud account is active, set `CLOUDSDK_CORE_ACCOUNT` for the publishing process rather than switching the active account.

한국어: v1.5.1은 중국어 번체 추가와 아티팩트 상태 읽기 오류 처리 개선을 포함합니다. 스토어 설명과 스크린샷은 개발자 대시보드에서 반영해야 합니다.

### v1.5.1 initial release and store submission

On September 26, 2026, PRs #84, #86 and #88 merged after exact-head CI passed. Release commit `3193663c4a0248baecd650f8a38f3e365968e1a2` passed merged-main CI 36213513655 and preflight 36213513628. [GitHub v1.5.1](https://github.com/mahlernim/scholar-relay/releases/tag/v1.5.1) points to that commit.

The release ZIP contains 33 allowlisted files and embeds version 1.5.1. Its published size is 182,161 bytes and SHA-256 is `26573fdf1ddac8df0bda5ef69005a55bd46b71c2d5923c45e887607828d76599`. This release includes the artifact-listing fix and Traditional Chinese support. The earlier draft's claim that only one file changed from v1.5.0 was incorrect.

The original submission returned upload SUCCEEDED and PENDING_REVIEW while 1.5.0 remained published. This is a historical submission record. The subsequent cancellation, listing update and resubmission are recorded below, and current status must be checked before another release.

한국어

2026년 9월 26일 v1.5.1을 GitHub에 공개하고 같은 ZIP을 Chrome 웹 스토어에 제출했습니다. 아티팩트 목록 조회 수정과 중국어 번체 지원을 포함하며 이전 버전에서 한 파일만 바뀌었다는 초안의 주장은 수정했습니다. 최초 제출 당시에는 검토 대기였고 1.5.0이 게시되어 있었습니다. 이후 설명 갱신과 재제출은 아래에 기록하며 새 릴리스 전에는 현재 상태를 다시 확인해야 합니다.

### v1.5.1 listing update

On September 26, 2026, the pending v1.5.1 review was canceled with explicit authorization and returned to draft. The existing v1.5.1 package was retained. Traditional Chinese now has the description from `docs/releases/v1.5.1-store-listing.md` and the three `zh_TW` screenshots in workflow, settings, papers order. Its package title and summary match `docs/localization/metadata.json`. Each existing locale matched the v1.5.0 source before editing, with only the language-count sentence changed from nine to ten. After saving and reloading, all ten descriptions matched the v1.5.1 source exactly and all existing image sets were unchanged. Privacy, permission justifications, distribution and pricing were not edited.

The dashboard confirmed "Your extension was submitted for review" and "Status: Pending review" with automatic publication after approval enabled. At 03:45 UTC, the API confirmed submitted v1.5.1 `PENDING_REVIEW` and published v1.5.0 `PUBLISHED`, with no warning or takedown flags. No package was uploaded again. The retained release is commit `3193663c4a0248baecd650f8a38f3e365968e1a2`, whose published ZIP SHA-256 is `26573fdf1ddac8df0bda5ef69005a55bd46b71c2d5923c45e887607828d76599`. Submission is not publication. Verification that the public listing shows ten languages including 中文（繁體） remains pending until approval and publication.

한국어로는 기존 v1.5.1 심사를 명시적 승인에 따라 취소한 뒤 중국어 번체 설명과 워크플로, 설정, 논문 순서의 스크린샷 3장을 추가했습니다. 기존 9개 언어는 지원 언어 수를 9개에서 10개로 바꾸는 문장만 수정했고, 저장 후 다시 불러와 10개 설명이 원문과 정확히 일치하며 기존 이미지가 그대로임을 확인했습니다. 기존 패키지와 개인정보, 권한 설명, 배포 및 가격 설정은 유지했습니다. 승인 후 자동 게시하도록 다시 제출했으며 현재 v1.5.1은 심사 대기, 공개 버전은 v1.5.0입니다. 게시 후 공개 페이지에 중국어 번체를 포함한 10개 언어가 표시되는지 확인해야 합니다.

### September 29 usage, server waits and page-text recovery

Issues #93, #96 and #97 share transport, queue ownership and failure presentation. The candidate adds three focused runtime modules and keeps the existing compact popup layout. Usage occupies the subtitle and artifact labels. Recovery consent occupies the failed job's action row.

Server Retry-After values are not clamped. A persisted read gate shares the not-before time across the extension's default browser-account context, including session-token refreshes and Notebook service host aliases. This is deliberately conservative client policy, not a claim that Google's rate limit is account-wide. Switching the default Google account does not shorten an existing wait. PDF-origin throttling and compute reset timestamps remain separate. A resumable source baseline read keeps its original five-minute deadline and attempt budget. Source and artifact polling preserve their original ten- and twenty-minute deadlines. Uncertain writes retain a known wait without being replayed.

Usage decoding accepts the enabled account flag and successful quota response only. It selects windows by their wire codes, retains unknown action codes, and derives omitted zero percentages only from a finite counterpart. Popup-open, job-start and one coalesced post-failure read are best effort. A request already running before the failure cannot supply fresh failure context. Snapshots and failure reset hints stay in memory and expire at the earliest reset. A compute reset is advisory and is never used as a transport retry time.

Page-text recovery requires RPC code 9 and exactly one newly matching ERROR source with experimental connection diagnostic 1. Unknown or ambiguous diagnostics remain ineligible. The job retains the original tab ID and URL. Consent and the specific site permission precede all extraction. A standalone top-frame extractor reads visible article/main content, excludes forms, hidden nodes and embedded material, and caps UTF-8 text plus provenance at 200 kB. It does not fetch the page. A persisted claim and upload-start marker prevent repeated uploads across concurrent clicks or restarts. The existing preparation slot, cancellation ownership and readiness checks also apply. The failed URL source remains in the notebook. Interrupted or uncertain imports require inspection rather than another automatic mutation.

Validation includes deterministic API and worker tests, browser extraction checks, consent and advisory-label layouts in all ten locales at 320 and 360 pixels, and the existing 40 MiB PDF and queue smoke. A signed-in read-only live probe confirmed the enabled flag, success status, window codes 1 and 2, omitted zero encoding, timestamp tuples and 24 action codes. It created no notebook, source or generation. Text upload and quota-failure behavior use controlled fixtures, not a destructive live account test. Translations have no independent native-speaker review. Updated privacy disclosures and all ten store descriptions are release candidates and require the dashboard privacy review before publication. The submitted v1.5.1 package is unchanged.

한국어

서버 대기 시각과 준비 단계의 기한을 저장하고 세션 갱신으로 대기를 우회하지 않도록 했습니다. 연산 사용량은 기존 부제와 항목 이름에 안내용으로 표시하며 메모리에서만 유지하고 만료 시 숨깁니다. 페이지 본문 복구는 실패 원인과 소스가 확인된 경우에만 제공하며, 원래 탭의 ID와 URL, 동의, 사이트 권한을 확인합니다. 최대 200 kB의 본문을 기존 노트북에 한 번만 전송하고 실패 소스는 보존합니다. 취소와 재시작 시 중복 전송을 막습니다. 10개 언어의 좁은 화면, 브라우저 추출, 대기열과 기존 PDF 검증을 수행했습니다. 실제 계정에서는 조회만 검증했으며 업로드나 생성은 수행하지 않았습니다. 공개 및 스토어 개인정보 변경은 후속 릴리스 단계로 남습니다.

### Popup design polish

Issue #98 changes popup presentation without adding strings. The start views now show the requested artifacts and artifact language under the primary button, and that line opens Settings. It reads saved settings over the defaults and updates on every autosave. The single PDF view leads with a known paper title and keeps the URL as secondary text.

Accent, success, warning, error, and dim text colors were darkened to reach WCAG AA contrast on white, and 10px text was raised to 11px. Artifact rows in Settings use sentence case below the uppercase group titles. The duplicate Settings header was removed along with its catalog entry, leaving 282 messages. The close button uses the accent color. Queue, job, and site tool actions are outlined buttons, while selection shortcuts stay as text links.

Wording changes are deferred because the catalog is keyed by English source text and every change needs translation in ten locales. The compact progress smoke now waits for the finished-jobs list instead of a fixed delay after reload. That delay failed once in CI and once locally. README and store screenshots are unchanged and should be recaptured when this ships. The local capture script did not load the unpacked extension reliably on this machine, as noted for v1.5.1.

### Popup wording pass

Issue #101 follows the design pass with copy changes. Start buttons name the result instead of the queue. They read Create notebook, Create notebook from page, and Create $1 notebooks, while the saved-job feedback still mentions the queue. The paper list drops the summary line that repeated the button, labels its count as selected, and offers One per paper beside One notebook. The arXiv title action now says where titles come from.

Queue help describes system behavior, and the queued, preparing, and accepted hints are shorter. Buttons use sentence case, and the Settings close button reads Done because settings already save on change. Report instructions keep the Custom requirement in the label and move the built-in note to help text.

The catalog has 278 messages. New and changed rows were translated from the English source for all nine other locales, reusing each catalog's existing notebook and queue terms. Case-only renames keep their previous translations. Translations are machine-assisted without native-speaker review. Product labels such as Audio Overview and Deep Dive are unchanged.

### September 30 queue outcome wording

Issue #105 aligns queue phases, hints and animation with task outcomes. Generating requires a known task ID with an in-progress status. Unresolved-only jobs show Needs checking without activity animation. Confirmed failed requests use a failure-specific hint, while uncertain outcomes keep inspection guidance. Ready is reserved for completed results or a completed source-only import. Existing counts and the priority of permission, generation-limit and server-wait guidance remain intact. These are presentation changes and do not alter mutations, polling, ownership or cancellation.

The [wording review](localization/reviews/issue-105/README.md) retains a shared semantic prompt, independent Opus and Gemini proposals, model provenance and Astra's final choices. The requested Opus 6 model was unavailable. Claude's supported `opus` selection reported `claude-opus-5-5`. The Gemini client selected `gemini-3.8-flash-high` but did not return a served model ID. An explicitly selected `gpt-6-astra` reviewer compared both proposals and the existing catalogs. This narrow review does not complete the full Simplified Chinese audit in #87 or constitute native-speaker validation.

Baseline probes reproduced Generating with animation for all-uncertain tasks and Ready for completed jobs containing failures. Focused regression fixtures cover those cases, mixed active and uncertain tasks, all-completed polling, source-only completion and hint priority. The real popup smoke includes all eleven locales at 320 and 360 pixels. Release versions, published packages and store materials are not changed by this PR.

한국어

대기열의 단계와 안내 문구가 작업 결과에 맞게 표시되도록 수정했습니다. 실제로 진행 중인 작업이 확인된 경우에만 생성 중 표시와 애니메이션을 사용합니다. 결과가 불확실하거나 실패한 요청이 있으면 확인 필요로 표시하고, 확인된 실패에는 별도 안내를 제공합니다. 완료 개수와 기존 복구 안내의 우선순위는 유지합니다. Opus와 Gemini의 독립 번역 제안을 Astra가 비교한 최종 문구와 선택 이유를 저장했으며, 원어민 검수나 중국어 간체 전체 검토를 완료했다는 의미는 아닙니다.

### October 8 RPC outcomes and session recovery

Issue #91 closes the remaining HTTP 401/403 mutation replay path. Every sent write now retains an uncertain outcome while a shared credential refresh prepares later calls. A refresh failure cannot replace that uncertainty. URL and collection imports can still reconcile confirmed results with reads, and a failed reconciliation preserves the original outcome. Read RPCs retain one authentication replay. Cancellation during refresh preserves the notebook and prevents the next artifact request.

The upstream review examined `teng-lin/notebooklm-py` at `1d8920fddb49aa6ad4b0ad4548c3047a4d0e22ce`. Its strict note-update contract and mutation rejection fixes informed explicit null-status checks for mind-map content saves and notebook deletion. Plain null acknowledgements remain valid. Deletion accepts canonical NOT_FOUND as already absent and rejects other explicit failures. A mind-map update failure preserves its accepted note ID separately from the artifact task ID through polling and restart. Failed or uncertain deletion retains the notebook link.

Upstream #2465 also informed one extra homepage read after a confirmed read-RPC authentication failure returns an app page without usable tokens. The extra read uses browser-managed cookies and is shared by concurrent refresh callers, with one extra attempt across both app hosts. Ordinary discovery, access-gate redirects and the read-RPC replay budget keep their existing behavior. The regressions use simulated transport, including expired sessions, rejected saves, cancellation and restart. They do not claim a reproduced Google production incident. This is a release candidate and does not change the published v1.5.2 package.

Validation passed 277 deterministic tests, locale checks, the full eleven-language Chrome smoke including 320/360 pixel recovery layouts and the 40 MiB transfer, and repository preflight. The validation ZIP contains 37 allowlisted files with matching embedded versions, source bytes and SHA-256 sidecar. It is a local test artifact, not a submitted release.

한국어

HTTP 401/403 응답을 받은 변경 요청은 다시 보내지 않고 결과 미확인 상태를 유지합니다. 세션 갱신은 이후 요청에만 사용하며 갱신이나 결과 조회 실패로 기존의 불확실성을 덮어쓰지 않습니다. 읽기 요청은 인증 갱신 후 한 번만 재시도하고, 갱신 중 작업을 취소하면 다음 생성을 시작하지 않습니다.

마인드맵 저장과 노트북 삭제의 명시적 서버 오류를 성공으로 처리하지 않습니다. 정상적인 빈 확인 응답과 이미 없는 노트북의 삭제는 성공으로 유지합니다. 저장에 실패한 마인드맵의 노트 ID는 아티팩트 ID와 구분하여 재시작 후에도 보존하고, 삭제 실패나 결과 미확인 시 노트북 링크를 유지합니다. 읽기 요청의 인증 실패 후 토큰이 없는 앱 페이지를 받으면 공유된 세션 갱신에서 홈페이지를 한 번만 추가 조회합니다. 모의 응답으로 회귀 동작을 검증했으며 실제 Google 장애를 재현한 것은 아닙니다. 다음 릴리스 후보이며 공개된 v1.5.2 패키지는 변경하지 않습니다.

자동 테스트 277개, 번역 카탈로그 검사, 11개 언어의 Chrome 검증과 320/360 픽셀 복구 화면, 40 MiB 전송, 저장소 사전 검사를 통과했습니다. 검증용 ZIP의 허용 파일 37개와 내장 버전, 원본 바이트, SHA-256 확인 파일을 대조했습니다. 이 ZIP은 로컬 검증용이며 스토어에 제출하지 않았습니다.


### October 8 v1.5.3 Arabic patch release

PRs #106 and #107 integrate the reviewed queue outcome wording and RPC safeguards. The patch version remains in the 1.5 series as requested. Arabic adds all 292 interface messages and localized metadata, notifications, store descriptions and screenshots, bringing the extension to twelve languages. A separate editorial review checked source meaning, placeholders and the official Arabic Help terms. This is machine-assisted review without native-speaker certification.

The popup mirrors supported Arabic layouts with logical spacing and switch movement. Unsupported right-to-left browser languages retain the English fallback layout. User titles, collection names, URLs and custom prompts keep their values and use direction isolation where needed. Regression coverage includes narrow 320/360-pixel layouts, mixed text, keyboard focus and controls, saved settings, and the existing recovery and queue states. The screenshot helper uses the same explicit DevTools extension loading approach as the smoke runner and supports selecting a locale.

The manifest and package version are 1.5.3. The release ZIP adds only the Arabic catalog to the runtime allowlist. English and Korean release notes describe equivalent behavior, and all twelve store descriptions use the current language count. Publication observations and the submitted package digest are retained with the [release](https://github.com/mahlernim/scholar-relay/releases/tag/v1.5.3). A store submission remains distinct from approval and public availability. Issue #66 stays open pending the required search evidence.

한국어

검토된 대기열 결과 문구와 RPC 안전장치를 반영하고 패치 버전 1.5.3으로 준비했습니다. 아랍어 화면 문구 292개, 메타데이터, 알림, 스토어 설명과 스크린샷을 추가하여 열두 개 언어를 지원합니다. 별도의 의미 검토와 공식 아랍어 도움말 용어 확인을 진행했으며 원어민 검수는 아닙니다. 아랍어 레이아웃과 스위치 이동을 반전하고, 지원하지 않는 언어의 영어 대체 화면은 왼쪽에서 오른쪽 방향을 유지합니다. 사용자 제목, 모음 이름, URL, 프롬프트의 원래 값은 보존합니다. 좁은 화면과 혼합 문자, 키보드 조작, 저장된 설정과 기존 복구 상태를 검증합니다. 스토어 제출과 승인, 실제 공개는 구분하여 기록하며 검색 확인이 필요한 #66은 계속 열어 둡니다.

### October 16 status message trim

The source-processing step reads Waiting for source processing... like the other step labels. The polling interval does not help users act and is no longer shown. The artifact step drops its rounded elapsed-minutes line because the queue card already shows a live elapsed clock. Fourteen catalog rows left from removed controls are deleted from every locale. Remaining translations are unchanged, and the shortened wait label reuses each locale's existing first sentence.


### October 16 v1.5.4 draft patch

PR #111 removes redundant polling and elapsed-minute text and unused catalog rows. Its merged changes are reconciled with the full Simplified Chinese audit, retaining the frozen independent proposals and a separate reconciliation record for the 279 active keys. Dutch adds a complete catalog, notifications, metadata, store copy and three screenshots, bringing support to thirteen interface languages. The output-language selector and protocol values remain unchanged.

Artifact details now show available duration and counts from existing reads. Partial polling preserves earlier metadata. Compact submitted and returned audio options remain local with each task. The start summary includes the selected audio length. The reported 25:11 case was confirmed as Default by both returned configuration and the user. Issue #109 closed without a fix. No wire-format change or automatic regeneration was added. Live coverage and synthetic-only video and slide coverage are recorded in [artifact evidence](releases/v1.5.4-artifact-evidence.md).

Validation passed 290 automated tests, thirteen-language Chrome smoke at 320/360 pixels, queue and recovery checks, saved audio lengths, Arabic layout and the exact 40 MiB transfer. Dutch and Chinese store screenshots were visually inspected. This is a patch candidate with aligned manifest and package version 1.5.4, a 39-file package allowlist, and equivalent [English and Korean release notes](releases/v1.5.4.md). Exact-head and merged-main CI gate the draft release. Public release and Chrome Web Store submission are not authorized in this preparation task.

한국어

중복된 조회 주기와 경과 분 안내, 사용하지 않는 번역 항목을 제거한 PR #111을 중국어 간체 전체 검토 결과와 통합했습니다. 네덜란드어 화면, 알림, 메타데이터, 스토어 설명과 스크린샷을 추가하여 13개 화면 언어를 지원합니다. 결과물 언어 선택과 통신 값은 유지합니다.

기존 조회에서 제공되는 재생 시간과 개수를 상세 행에 표시하고 부분 응답에서도 기존 정보를 보존합니다. 오디오의 요청 및 반환 설정은 작업과 함께 로컬에 보관하며 시작 전 요약에 선택한 길이를 표시합니다. 25분 11초 사례는 사용자 설정과 서버 모두 기본 길이로 확인되어 #109를 수정 없이 종료했습니다. 요청 형식 변경이나 자동 재생성은 추가하지 않았습니다.

자동 테스트 290개, 13개 언어의 320/360 픽셀 화면, 대기열과 복구, 저장된 오디오 길이, 아랍어 레이아웃과 40 MiB 전송을 검증했습니다. 네덜란드어와 중국어 스토어 스크린샷을 확인했습니다. 버전은 패치 1.5.4이며 허용된 런타임 파일은 39개입니다. PR과 병합된 main의 CI를 확인한 뒤 초안 릴리스를 준비하며 공개와 스토어 제출은 진행하지 않습니다.


### October 16 v1.5.4 publication and store submission

The user authorized publication and store submission after the draft preparation. [v1.5.4](https://github.com/mahlernim/scholar-relay/releases/tag/v1.5.4) is published from commit `a4ff399bf595735a4d938a6ef75983bd79bb555d`. Exact PR-head CI run 38863317383 and merged-main CI run 38863757658 passed. The public release download matches the verified ZIP, with 39 allowlisted entries and 222659 bytes.

SHA-256 `f919696afb1b62b3dbd92355104e74723e4623a0e4d2de053234616f2a2aae5f`

The same ZIP was uploaded once to existing Chrome Web Store item `epopghhfmpokhbalmnfcopmplffphdbb`. Upload returned SUCCEEDED for 1.5.4. The dashboard saved all thirteen descriptions, the new Dutch listing and three Dutch screenshots, and three replacement Simplified Chinese screenshots. Readback matched each description after line-ending normalization. Both localized screenshot sets were visually verified. The dashboard submission succeeded with automatic publication after approval enabled. A subsequent API read confirmed submitted 1.5.4 as PENDING_REVIEW and published 1.5.3 at 100%, with neither warning nor takedown flags. Pending review is not public store availability. Issue #66 stays open for post-publication search evidence, and #95 retains its live video and slide metadata validation follow-up.

한국어

초안 준비 후 사용자의 공개 및 제출 승인을 받아 커밋 `a4ff399bf595735a4d938a6ef75983bd79bb555d`의 v1.5.4를 GitHub에 공개했습니다. PR 최종 커밋과 병합된 main의 CI가 통과했습니다. 공개 다운로드의 허용 파일 39개, 크기 222659바이트와 위 SHA-256이 검증한 ZIP과 일치합니다.

같은 ZIP을 기존 Chrome 웹 스토어 항목에 한 번 업로드하여 1.5.4의 SUCCEEDED 응답을 확인했습니다. 13개 언어 설명, 네덜란드어 목록과 스크린샷 3개, 교체한 중국어 간체 스크린샷 3개를 저장하고 대조했습니다. 승인 후 자동 공개를 설정하여 제출했으며 후속 API 조회에서 1.5.4는 PENDING_REVIEW, 공개 버전은 1.5.3의 100% 배포로 확인했습니다. 경고나 게시 중단 표시는 없습니다. 심사 대기는 스토어 공개 완료가 아닙니다. #66의 공개 후 검색 확인과 #95의 실제 동영상 및 슬라이드 메타데이터 검증은 계속 열어 둡니다.

### October 22 v1.5.5 session recovery and scheduled artifacts

Issues #94 and #110 share one session-discovery change. Exact HTTPS app origins are checked before using tokens. Recognized marketing gates become SESSION_ACCESS_REQUIRED. A successful tokenless app page permits one shared, bounded read-only `/login` check. Only a final HTTP 200 or 401 at a validated Google sign-in destination establishes AUTH_REQUIRED. An arbitrary 401, unknown destination, blocked response, timeout or intermediate redirect cannot establish sign-out. Rate limits, service failures, access restrictions and unrecognized destinations retain their diagnostic priority. No cookies, tokens, HTML bodies or account selectors are persisted. The existing connection row saves queued papers and PDF references and offers a validated app link plus an explicit connection retry. Pausing the queue remains independent of recovery.

Read-only live qualification first showed that Chrome hid the login check's final cross-origin response under the existing host grants. The user then approved the exact required `https://accounts.google.com/*` host permission. With that production manifest, the candidate extension in a fresh signed-out Chrome 155 profile received tokenless HTTP 200 app pages, followed `/login` to a final `accounts.google.com/ServiceLogin` HTTP 401 response, and returned AUTH_REQUIRED. [Sanitized evidence](releases/v1.5.5-session-evidence.json) retains host, path, status and classification without tokens, cookies, account identifiers, local profile paths or full redirect URLs. No `webRequest` or Cookies API permission is added, and the extension neither reads Accounts page bodies nor submits credentials or selects an account.

A separate signed-in browser navigation through `/login` returned to the app. This confirms the navigation behavior only, not the candidate extension running in the user's signed-in profile. Automated tests confirm that valid signed-in app pages skip the probe and that a probe returning to the app does not establish sign-out. Partial redirects and failed or timed-out probes remain unconfirmed, preserving the preceding SESSION_UNRECOGNIZED evidence. The new host grant enables final-response inspection without inferring identity from intermediate redirects. The [permission justification](releases/v1.5.5-permissions.md) records that scope.

Issue #115 treats status 7 as scheduled in create and list responses. Scheduled identities survive partial or unknown listings and restarts. Scheduled work remains nonterminal, and only known active siblings animate. The existing 20-minute observation window and three active generation slots remain bounded. Jobs that have observed scheduled work and still have unresolved remote tasks at the deadline become handed_off with their task identities, notebook link and a frozen observation time. They release their local slot without a completion notification, regeneration, timeout failure or automatic deletion. History pruning and Clear finished jobs preserve these unresolved records. Confirmed final task evidence can still complete or fail the job after a worker restart.

Spanish for Latin America uses `es_419` and keeps Spain Spanish as a separate locale. All 284 source messages, metadata, notifications, recovery guidance and store descriptions are translated. Product terms follow official es-419 Help. This is machine-assisted editorial review, not native-speaker certification. Validation passed 358 automated tests, checks of all 14 locale catalogs and syntax checks for 49 JavaScript files and 47 JSON files. Fourteen locales are covered by the popup smoke at 320 and 360 pixels. The manifest and package are aligned at patch version 1.5.5, with 40 runtime files. Publication and Chrome Web Store submission are authorized after all release checks pass. Final provenance and provider state are retained with the [release](https://github.com/mahlernim/scholar-relay/releases/tag/v1.5.5).

한국어

#94와 #110은 하나의 세션 탐색 수정으로 처리합니다. 정확한 HTTPS 앱 주소를 검증한 뒤 토큰을 사용하며 접근 제한, Google 로그인 필요와 알 수 없는 응답을 구분합니다. 세션 정보가 없는 정상 앱 응답에만 제한된 읽기 전용 로그인 확인을 한 번 허용합니다. 검증된 최종 로그인 주소의 HTTP 200 또는 401만 로그인 필요로 판단하며 임의의 401, 차단된 응답, 시간 초과나 중간 리디렉션만으로 판단하지 않습니다. 사용량 제한, 서비스 장애, 접근 제한과 알 수 없는 주소의 우선순위를 유지합니다. 쿠키, 토큰, 응답 본문과 계정 선택 정보는 저장하지 않습니다. 기존 연결 안내에서 논문과 PDF 참조를 보존하고 안전한 앱 링크와 직접 연결 재시도를 제공합니다. 대기열 일시 정지는 별도로 유지합니다.

기존 호스트 권한에서는 최종 로그인 응답이 Chrome에 가려지는 것을 확인한 뒤 사용자가 정확한 필수 `https://accounts.google.com/*` 권한을 승인했습니다. 이를 적용한 후보 확장 프로그램을 새 로그아웃 상태 Chrome 155 프로필에서 실행하여 앱의 세션 정보 없는 HTTP 200 응답과 최종 `accounts.google.com/ServiceLogin` HTTP 401 응답을 확인했고 AUTH_REQUIRED를 반환했습니다. 공개한 근거에는 호스트, 경로, 상태와 판별 결과만 포함하며 토큰, 쿠키, 계정 식별자, 로컬 프로필 경로나 전체 리디렉션 URL은 없습니다. `webRequest`나 Cookies API 권한은 추가하지 않았으며 Accounts 본문 읽기, 인증 정보 제출과 계정 선택을 하지 않습니다.

별도의 로그인된 브라우저에서 `/login` 이동이 앱으로 돌아오는 것도 확인했습니다. 이는 브라우저 이동 검증이며 사용자의 로그인된 프로필에서 후보 확장 프로그램을 실행한 검증은 아닙니다. 자동 테스트에서는 유효한 로그인 세션이면 추가 확인을 생략하고 확인 요청이 앱으로 돌아오는 것을 로그아웃으로 판단하지 않습니다. 중간 리디렉션, 실패한 확인과 시간 초과는 이전의 SESSION_UNRECOGNIZED 근거를 유지합니다.

#115는 서버 상태 7을 예약됨으로 처리하고 조회와 재시작 후에도 작업 ID를 보존합니다. 예약 상태는 완료로 처리하지 않으며 실제 활성 작업만 애니메이션을 표시합니다. 20분의 로컬 확인과 동시 생성 세 자리 제한을 유지합니다. 예약 상태를 관찰한 작업이 기한에도 해결되지 않으면 노트북 링크와 작업 상태를 기록에 남기고 로컬 자리를 비웁니다. 완료 알림, 재생성, 시간 초과 실패나 자동 삭제를 하지 않습니다. 기록 정리에서도 해결되지 않은 작업을 보존합니다.

라틴 아메리카 스페인어 `es_419`를 별도로 추가하여 14개 화면 언어를 지원합니다. 284개 문구, 메타데이터, 알림, 복구 안내와 스토어 설명을 번역했으며 공식 도움말 용어를 참고했습니다. 기계 보조 검토이며 원어민 검수는 아닙니다. 자동 테스트 358개, 14개 언어 카탈로그 검사, JavaScript 파일 49개와 JSON 파일 47개의 구문 검사를 통과했습니다. 팝업 검증은 14개 언어의 320/360 픽셀 화면을 다룹니다. 버전은 패치 1.5.5이며 런타임 파일은 40개입니다. 모든 검증 후 공개와 스토어 제출을 진행하고 최종 빌드 근거와 심사 상태는 릴리스에 기록합니다.


### November 5 v1.5.6 import recovery

PRs #118, #120, #121, #122 and #123 address #117 and #119. The release preserves their original commits and corrects three reproduced regressions. An uncertain URL mutation never triggers text creation from an empty listing. Source-timeout reconciliation accepts a ready source and does not replace missing or processing work. A stopped download cannot start a page retry. Page requests also receive cancellation and expire without worker heartbeats. Early source checks are scoped to the saved run, source and wait start.

The optional text fallback is off by default, saves at most 200 kB in local IndexedDB, and uploads once after confirmed rejection or processing failure. Existing direct confirmation remains available. Only publisher HTTP 401/403 responses qualify for a same-origin retry in the unchanged original tab. No permissions are added. The Chrome Web Store API reported v1.5.5 published at 100% without a pending submission or policy flags before release preparation.

한국어: PR 5개를 통합하고 불확실한 URL 요청 뒤의 중복 소스 생성, 이미 준비된 소스의 대체와 취소 후 페이지 다운로드 시작을 수정했습니다. 선택적인 본문 대체 기능은 기본으로 꺼져 있으며 최대 200 kB를 로컬에 임시 저장하고 실패가 확인된 경우에만 한 번 업로드합니다. 출판사의 HTTP 401/403 응답만 원래 탭에서 재시도하며 취소와 작업자 종료 시 전송을 중단합니다. 새 권한은 추가하지 않습니다.

### December 13 v1.6.0 generation and recovery

[Issue #128](https://github.com/mahlernim/scholar-relay/issues/128) combines two implementation steps in one store update. The internal 1.5.8 step recognizes the nested video media variant, scopes explicit request rejection to the affected artifact, and checks the final upload acknowledgement. Lost or incomplete acknowledgements keep the registered source ID for read-only recovery. A queue-wide check determines whether local work still needs Chrome. The popup keeps partial results visible and offers a shortcut to output settings.

The 1.6.0 step adds quiz type selection and opt-in deferred generation. Compare the [upstream implementation](https://github.com/teng-lin/notebooklm-py/tree/f72b808af26004b34bf2e350470bdb48450c4535), [output language](https://github.com/teng-lin/notebooklm-py/pull/2530) and [question types](https://github.com/teng-lin/notebooklm-py/pull/2532). Selecting all four types omits the exclusion field. [Generate later](https://support.google.com/gemininotebook/answer/17670842?hl=en) is offered when a selected format has reached its limit, for one notebook with supported formats. The choice travels with the job and never changes the next job's default. Old jobs retain immediate submission. The [public API roadmap](https://developers.google.com/notebook/docs/roadmap) still lists artifact generation. Keeping the signed-in workflow avoids adding a second login or new permissions.

Validation covers legacy and nested video shapes, rejection mixed with success, PDF finalization and restart, all 15 nonempty quiz selections and per-job scheduling. Chromium exercises the real popup and worker against local fixtures, including 14 languages at 320 and 360 pixels and the 40 MiB PDF boundary. Loading unpacked release files at the same path with an isolated profile checks the 1.5.7 to 1.6.0 upgrade, including paused work, saved PDF bytes, active and scheduled IDs, settings and history. This does not test live Google generation or the signed store installer.

내부 1.5.8에서 영상 완료 판정, 결과물별 요청 거절, PDF 전송 확인과 대기열 안내를 수정했습니다. 1.6.0에서 퀴즈 문제 유형과 노트북별 예약을 추가했습니다. 예약은 선택한 형식의 한도가 확인된 경우에만 제안하며 기존 작업과 다음 작업의 기본값을 바꾸지 않습니다. 새 권한 없이 기존 웹 세션을 사용합니다. 독립 Chromium 프로필에서 모의 응답과 압축 해제한 배포 파일로 14개 언어, 40 MiB 전송과 1.5.7에서의 직접 업데이트를 검증했습니다. 실제 Google 계정에서 생성하거나 서명된 스토어 설치본으로 업데이트하지는 않았습니다.

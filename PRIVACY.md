# Privacy Policy for ScholarRelay

Last updated December 13, 2026

ScholarRelay is an independent browser extension that helps a user add a PDF or webpage to the user's own Gemini Notebook account (formerly NotebookLM) and request artifacts. It is not affiliated with, authorized by, or endorsed by Google.

## Data the extension handles

The extension handles only data needed for a user-requested workflow:

- The URL and title of the active tab, and limited page content needed to detect a PDF link or paper title.
- Article text from the original open tab after a separate recovery confirmation, or at job creation when the optional text-fallback setting is enabled. This can include content visible only after signing in, link destinations and image addresses. Extraction excludes forms, hidden elements, scripts, embedded frames and media bytes, is limited to 200 kB including provenance, and does not refetch the page. Equations and embedded content may be incomplete.
- A PDF selected by the user or detected in the active tab. Selected local PDFs are saved temporarily in extension-owned IndexedDB so queued uploads survive popup and browser restarts. Remote PDF downloads remain temporary in memory.
- Extension settings, custom artifact instructions, selected collection, and pipeline progress.
- Gemini Notebook notebook, source, collection, and artifact identifiers and status information.
- Available account compute-meter percentages, reset times and per-action availability. These are advisory snapshots, not a promise of remaining generations or a successful retry.
- The existing authenticated Gemini Notebook browser session. The extension makes HTTPS requests that allow Chrome to attach the session already established by the user on Gemini Notebook.
- For a PDF hosted on a different website, the extension may request access to that specific website and use the site's existing browser session when downloading the user-selected PDF.
- If the publisher refuses that download, the extension can request the same PDF once from the article page the user started from, while that tab still shows the page. The bytes stay in memory and are uploaded only to the user's notebook.

The extension never asks for, reads, stores, or transmits a Google password or multi-factor authentication code. It does not use the Chrome Cookies API. Temporary Gemini Notebook CSRF and session values are kept only in service-worker memory and are discarded when that worker stops.

For Notebook connection checks, required access to https://accounts.google.com/* lets Notebook requests follow redirects using the browser-managed session and inspect the final response URL and HTTP status. When normal Notebook pages lack usable session information, the extension can make one bounded login check starting on a Notebook host. These checks do not read the sign-in page body, passwords, verification codes, or cookies through an API. They do not use webRequest or monitor other browsing. A blocked response, timeout, or intermediate redirect alone does not establish that the user is signed out. Full redirect URLs and queries are not saved. The resulting connection error category can be saved with a queued job so recovery guidance survives a restart.

## How data is used and shared

HTML metadata is read before remote PDF import. PDF bytes are downloaded only when upload is needed, such as after a confirmed URL import failure or when the article page marks the paper as not free to read.

Data is used only to detect the source selected by the user, upload or import it into the user's Gemini Notebook account, apply the user's notebook settings, request the selected artifacts, and report progress.

Import page text sends the confirmed tab's article text to Google as a text source in the same notebook. The original failed source remains. The extension requests access to that specific site on the confirmation click and checks that the tab still shows the original URL. Declining confirmation prevents extraction and upload. The text includes the capture time and a source URL without query or fragment. Article text is held in memory only and is not written to the extension's queue or local history.

Import page text if the URL fails is off by default. When it is on and the user starts a webpage import, the extension reads the open tab's visible text, links and image addresses at that click and saves it in the extension's local IndexedDB storage with the queued job. The text is sent to Google only after a confirmed URL import rejection or source-processing failure. An uncertain request or an empty source listing does not trigger another upload. Saved text is deleted when the URL source is ready, after the text upload attempt, or when the job fails or is cancelled. Cleanup interrupted by browser shutdown finishes when the extension next starts.

Usage reads occur on popup open, job start and once after a generation-limit failure. Unavailable or expired data is hidden. Snapshots and failure-related reset hints stay in popup or service-worker memory, with no usage history or developer telemetry. A read does not generate content or debit usage locally.

Data is transmitted to:

- Google's Gemini Notebook service, as necessary to perform the workflow requested by the user.
- Google's sign-in service at accounts.google.com, when the bounded Notebook login check follows a redirect there.
- The host of a user-selected PDF, when the extension must download that PDF. Cross-origin access is requested for that specific host before downloading.

The developer does not operate a server for this extension and does not receive extension data. The extension contains no analytics, advertising, tracking, or telemetry. Data is not sold, licensed, used for advertising, or made available for human review by the developer.

Google and source websites process data under their own terms and privacy policies. Users should upload only material they have the right to use.

## Optional paper discovery

When enabled for a specific site, the extension scans links on that site locally and updates its toolbar candidate count. It does not import detected documents automatically. With optional arXiv permission, opening the selector can request up to ten paper metadata pages with two concurrent bounded reads. These requests omit credentials and do not download PDFs. The arXiv host receives these requests. No developer server receives browsing data.

Selection drafts remain in session storage. Notebook mode and enabled origins are stored locally. The title cache retains up to 100 records for 24 hours of reuse. Expired records are removed on subsequent lookups. Combined jobs retain the selected source list and per-source status. Records with uncertain deletion outcomes remain available for checking even when ordinary history is cleared.

## Local storage and retention

- Settings, including quiz question types, and custom instructions remain in Chrome local extension storage until the user changes them or removes the extension.
- The paper queue stores source URLs, titles, a settings snapshot and the immediate or deferred generation choice for each job, Gemini Notebook identifiers, progress, and available artifact duration and counts. Audio tasks also retain compact submitted and returned language, format, length and instruction-presence values without duplicating custom prompt text. It holds up to 20 unfinished jobs and normally retains up to 50 finished jobs. Clear finished jobs removes ordinary finished history. Jobs whose local monitoring ended while scheduled work remained unresolved, and jobs with uncertain or ongoing notebook deletion, are preserved beyond that history limit and are not removed by Clear finished jobs. Their source details, notebook links, and artifact identifiers remain available for checking. Removing the extension deletes the queue.
- Queued PDF bytes are stored in IndexedDB, with a 40 MiB limit per file and 100 MiB combined limit. They are removed after upload, failure, or removal of the queued job. Cleanup interrupted by browser shutdown finishes when the extension next starts. Gemini Notebook authentication values are never saved to persistent storage.
- Website permissions remain until the user revokes them in Chrome or removes the extension.
- Retry eligibility times and bounded operation deadlines are saved locally so worker restarts do not bypass a server wait. They contain no authentication tokens. Page-text recovery claims and replacement-source identifiers are retained with the job to prevent duplicate uploads after interruption.

Removing the extension deletes its Chrome-managed local storage and permission grants. Data already sent to Gemini Notebook remains under the user's control in Gemini Notebook.

This includes imported article text. Clearing local job history does not delete Google's copy. Delete the source or notebook in Gemini Notebook to remove that copy, subject to Google's retention policy. A stopped or uncertain import is never uploaded again automatically.

## Chrome Web Store Limited Use

The use of information received from Chrome APIs complies with the Chrome Web Store User Data Policy, including the Limited Use requirements. Data is used only to provide the extension's disclosed, user-facing single purpose.

## Security

Gemini Notebook requests use HTTPS. Direct PDF downloads use the source URL selected by the user, which may use HTTP or HTTPS. The extension bundles all executable code inside the extension package and does not load or execute remote code. The [Gemini Notebook API preview](https://developers.google.com/notebook/docs) covers notebook and source operations. Artifact generation remains on the [API roadmap](https://developers.google.com/notebook/docs/roadmap). The extension uses the signed-in web session for this workflow. Service changes may affect compatibility.

## Contact

Questions and privacy requests can be submitted through the project's public support tracker:

https://github.com/mahlernim/scholar-relay/issues

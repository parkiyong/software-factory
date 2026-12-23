# Software Factory — Web Dashboard & Design Specification

Status: Greenfield Specification · Last updated: 2026-12-23

Companion documents:
- [prd.md](../prd.md): product requirements and user flows.
- [architecture.md](architecture.md): backend architecture, SQLite event store, durable queue, and pluggable providers.

---

## 1. Design Philosophy & Principles

The web dashboard (`apps/web`) is an engineer-grade operational workspace built for speed, calm clarity, and full keyboard operability on an internal network.

1. **One accent color with one meaning.** Saturated blue (`--primary`) is reserved strictly for *"needs a human"* (Inbox count badges, `waiting` stage indicators, active selection rails, focus rings). In-progress agent work uses cyan (`--info`), never blue, so attention signals stay unmistakable at a glance.
2. **Keyboard-first without mouse compromise.** Every list, board, triage queue, diff review, health console, and chart supports single-key navigation and scrubbing. Every handled shortcut lives in one centralized registry (`KEYS`) that drives key handlers, footer hints, and the `?` shortcut sheet — no undocumented shortcuts.
3. **Calm density & honest telemetry.** Numbers use `tabular-nums`, monetary and duration figures animate smoothly with springs rather than jumping, and live status is reflected truthfully (disabling mutating controls when the SSE feed disconnects).
4. **Zero-bloat craftsmanship.** Built on **Next.js 16 (App Router)**, **React 19**, **Tailwind CSS 4**, **Base UI (`@base-ui/react`)**, **lucide-react**, **motion**, and **next-themes**. Custom, lightweight, purpose-built modules own the code diff reviewer, SVG spend charts, agent timeline replay, forms, and monochrome ASCII loading bars — no heavy third-party chart, diff, or form libraries.
5. **Accessible by default.** Every text tier meets WCAG AA 4.5:1 contrast against the darkest surface it sits on in both light and dark modes. All animations honor `prefers-reduced-motion: reduce`.
6. **Zero sign-in friction.** On the internal network, opening the dashboard lands immediately on `/`. Operator attribution (for activity audit logs and exclusive job takeover locks) is handled via an optional display handle or a trusted corporate reverse-proxy header.

---

## 2. Visual Design System & Tokens

### 2.1 Typography

Loaded via `next/font/google` on `<html>`:
- **Sans / Headings:** `Geist` (`--font-sans`, `--font-heading`)
- **Monospace / Code / Keys / Glyphs:** `Geist Mono` (`--font-mono`)
- **Base scale:** Dense operational sizing — body UI `14px` (`text-sm`), navigation & tabs `13px` (`text-[13px]`), metadata/footer/pills `11px–12px` (`text-[11px]`, `text-xs`), home greeting `24px–30px` (`text-2xl md:text-[1.875rem]`), page headings `16px` (`text-base font-medium`).

### 2.2 Color Tokens (Light & Dark Mode)

Defined in `apps/web/src/app/globals.css` with Tailwind CSS 4 `@theme inline` mappings:

| Token | Light Mode | Dark Mode | Semantic Role |
|---|---|---|---|
| `--background` | `#ffffff` | `color-mix(neutral-950 95%, white)` | Main canvas |
| `--foreground` | `neutral-800` | `neutral-100` | Primary text |
| `--card` / `--popover` | `#ffffff` | `color-mix(background 98%, white)` | Elevated surfaces |
| `--sidebar` | `neutral-50` | `color-mix(neutral-950 97%, white)` | Left navigation rail |
| `--primary` | `#0057ff` | `#2a6bff` | "Needs you" accent & primary buttons (4.5:1 with white text) |
| `--primary-text` | `color-mix(primary 90%, black)` | `#6694ff` | Accent text on tinted/muted fills (4.5:1 contrast) |
| `--ring` | `#0057ff` | `#3d7bff` | Keyboard focus ring (`2px` via `focus-ring` / `focus-ring-inset`) |
| `--muted` / `--accent` | `black / 4%` | `white / 4%` | Subtle fills & hover states |
| `--muted-foreground` | `color-mix(neutral-500 90%, black)` | `color-mix(neutral-500 82%, white)` | Secondary labels (4.5:1 on muted surfaces) |
| `--faint-foreground` | `color-mix(neutral-500 95%, black)` | `var(--muted-foreground)` | Tertiary metadata |
| `--border` / `--input` | `black / 8%`, `black / 10%` | `white / 6%`, `white / 8%` | Hairline dividers & input borders |
| `--info` / `--info-foreground` | `cyan-500` / `cyan-700` | `cyan-500` / `cyan-400` | Active agent work in progress |
| `--success` / `--success-foreground` | `emerald-500` / `emerald-700` | `emerald-500` / `emerald-400` | Passing checks, merged, healthy |
| `--warning` / `--warning-foreground` | `amber-500` / `amber-700` | `amber-500` / `amber-400` | Degraded health, caution notices |
| `--destructive` / `--destructive-foreground` | `red-500` / `red-700` | `color-mix(red-500 90%, white)` / `red-400` | Failures, problems, destructive actions |

#### Stage Tokens (`--stage-*`)
Each pipeline stage has a dedicated dot color, icon, and foreground tone:

| Stage | Label | Token (Light / Dark) | Lucide Icon |
|---|---|---|---|
| `queued` | Queued | `muted-foreground` at 50% | `CircleDashedIcon` |
| `triage` | Triage | `sky-500` / `sky-400` | `CircleDotDashedIcon` |
| `investigating` | Investigating | `violet-500` / `violet-400` | `CircleDotDashedIcon` |
| `implementing` | Implementing | `teal-500` / `teal-400` | `CircleDotIcon` |
| `verifying` | Verifying | `amber-500` / `amber-400` | `CircleDotIcon` |
| `pr` | PR · CI | `indigo-500` / `indigo-400` | `GitPullRequestArrowIcon` |
| `waiting` | Needs you | `var(--primary)` | `CircleAlertIcon` |
| `merged` | Merged | `var(--success)` | `CircleCheckIcon` |
| `failed` | Failed | `var(--destructive)` *(muted if all items are operator-stopped)* | `CircleXIcon` |

#### Tool, Syntax, Chart & Scene Tokens
- **Agent tool calls:** `--tool-execute` (`amber-500` / `amber-600|400` for shell/command execution), `--tool-edit` (`orange-500` / `orange-600|400` for file edits).
- **Code syntax viewer:** `--syntax-keyword` (violet), `--syntax-string` (emerald), `--syntax-number` (amber), `--syntax-type` (sky), `--syntax-call` (blue).
- **Spend charts:** `--chart-1` (violet), `--chart-2` (teal), `--chart-3` (orange), `--chart-4` (pink), `--chart-5` (lime).
- **Inbox Zero illustration:** `--scene-hue` (`--primary`), `--scene-hue-deep`, `--scene-sun`, `--scene-leaf`, `--scene-pot`, `--scene-sky-top/low`, `--scene-dawn`, `--scene-dusk-top/low`.

### 2.3 Radii, Motion & Utility Classes

- **Base radius:** `--radius: 0.625rem` (`sm: 0.6x`, `md: 0.8x`, `lg: 1x`, `xl: 1.4x`).
- **Standard easing:** `--ease-out: cubic-bezier(0.23, 1, 0.32, 1)`.
- **Spring physics:** Layout & rail transitions use `{ type: "spring", stiffness: 500, damping: 40 }`; numeric rolling springs use `{ stiffness: 120, damping: 22 }`.
- **Utility & component classes:**
  - `.focus-ring` / `.focus-ring-inset`: 2px `--ring` on `:focus-visible` only.
  - `.press`: tactile `scale(0.97)` on `:active` (disabled under reduced motion).
  - `.timeline-enter`: `@starting-style` 220ms fade + `4px` upward slide for newly streamed events.
  - `.nav-pending`: 250ms delayed fade-in so fast route transitions never flash a spinner.
  - `.dot-grid`: 14px radial dot pattern for canvas accents.
  - `.ascii-glyphs`: fixed-grid monospace (`line-height: 1`, `letter-spacing: 0`, `font-variant-ligatures: none`) powering monochrome block-letter art and the 14-cell `AsciiSweep` indeterminate loading bar.
- **Reduced motion:** `@media (prefers-reduced-motion: reduce)` disables spin/pulse/ping/skeleton CSS animations, drops transforms from `.timeline-enter` and `.press`, freezes `AsciiSweep` on a static frame, and wraps the shell in `<MotionConfig reducedMotion="user">`.

---

## 3. Application Shell & Page Chrome

### 3.1 Left Sidebar Rail (`AppShell`)

- **Desktop:** Collapsible vertical rail whose state persists across reloads in the `sidebar_state` cookie (`expanded` vs `collapsed`), toggled via the rail button or `[`. Collapsed icons show right-aligned `Tooltip` popovers.
- **Mobile:** Slides in as a `Sheet` drawer triggered by `NavButton` in the top page band.
- **Skip link:** First focusable element jumps directly to `<main id="content">`.
- **Top section:**
  - Brand tile (`LogoTile`) + collapse toggle (`PanelLeftIcon`).
  - **Search button:** Styled like a compact input (`Search` + `⌘K` / `Ctrl+K`), opens the global Command Palette.
- **Navigation groups (`NAV`):**
  - **Work:** `Home` (`/`), `Inbox` (`/inbox`, live primary-blue numeric badge when expanded or blue dot when collapsed), `Jobs` (`/jobs`), `Activity` (`/activity`)
  - **Insight:** `Spend` (`/spend`), `Health` (`/health`)
  - **Configure:** `Repositories` (`/repos`), `Settings` (`/settings`, highlights as fallback for `/setup/*` once setup finishes), `Setup` (`/setup`, shown automatically only while required setup steps remain)
  - Active item selection uses the longest matching `href` prefix with a spring-animated rail indicator.
- **Bottom section:**
  - **Setup progress card (`SetupRow`):** Compact progress bar (`done/total`) linking to `/setup` whenever required setup steps remain. Dismissible via hover `×` button (`localStorage` remembers the dismissed fraction and automatically resurfaces if progress changes).
  - **Operator & Theme menu (`OperatorMenu`):** Replaces traditional account/sign-out controls for zero-login internal operation:
    - Shows the current operator handle (e.g., `alice` or `local-operator`) and avatar initials.
    - Menu items: **Set display name** (opens inline/dialog handle editor or links to `/settings/operator`; disabled with explanation if controlled by a trusted corporate proxy header), **Dark / Light mode** toggle.

### 3.2 Page Band & Footer (`Page`)

Every dashboard page renders inside `<Page>`:
- **Sticky Header Band (`h-11`, sticky when viewport height ≥ `32rem`):**
  - Left: Mobile `NavButton`, optional `parent` breadcrumb link + chevron, page `title` (`<h1>`) or `crumb` (when an in-content `<PageHeading>` serves as `<h1>`), optional muted `trail`.
  - Right: Page-specific `actions` slot (e.g., `NeedsYouLink` on Home, view toggle + filter menu + New Job button on Jobs).
- **Content Container:**
  - Configurable width preset (`2xl`, `3xl`, `5xl`, `6xl`, `full`), optional vertical centering (`center` for Home), or full-bleed mode (`bleed` for Board / Split Workspace / Diff).
- **Sticky Footer (`h-10`, sticky when viewport height ≥ `32rem`):**
  - Left: Contextual page summary or active keyboard hints (`KbdHint`, e.g., `J K move · ↵ open · Y merge · N dismiss`).
  - Right: `LiveStatus` SSE connectivity pill (`Live` / `Reconnecting…` / `Offline`), `[ sidebar` hint (desktop), and subtle self-hosted engine label (`Self-hosted · Docker`).

---

## 4. Command Palette & Centralized Keyboard Shortcuts

### 4.1 Command Palette (`⌘K` on macOS, `Ctrl+K` elsewhere)

Opens from anywhere (including inside text inputs). Uses a fuzzy ranker across three groups:
- **Jobs:** Shows the 5 most recently moved jobs when empty; up to 8 ranked matches by title, key, or repo when querying (showing stage dot, key, title, and repo).
- **Go to:** Every sidebar page, plus `Jobs → Board` (`/jobs?view=board`) and every Settings sub-section (`General`, `Harnesses`, `Integrations`, `Operator`).
- **Actions:** `New job` (navigates to `/` and focuses composer), `Dark / Light mode`, `Collapse / Expand sidebar`, `Keyboard shortcuts` (`?`), `Set operator name`.

With a query, groups reorder dynamically so the group containing the highest-scoring hit leads.

### 4.2 Complete Keyboard Shortcut Registry (`KEYS`)

Pressing `?` outside a text field opens the **Keyboard Shortcuts** dialog listing every group below:

| Context | Keys | Action |
|---|---|---|
| **Anywhere** | `⌘K` / `Ctrl+K` | Open Command Palette |
| | `?` | Show Keyboard Shortcuts dialog |
| | `[` | Collapse or expand sidebar |
| | `Esc` | Close dialog, menu, or overlay |
| **Command Palette** | `↑` / `↓` | Move through results |
| | `Enter` | Open selected result or run action |
| **Home** | `/` or `C` | Focus the task composer |
| | `Enter` | Start the job |
| | `Shift+Enter` | Insert newline in task |
| **Jobs & Board** | `J` / `K` or `↑` / `↓` | Move through jobs |
| | `H` / `L` or `←` / `→` | Move between board columns |
| | `Enter` | Open job in side panel |
| | `Esc` | Close side panel |
| | `F` | Open selected job full screen (`/jobs/[id]`) |
| **Inbox** | `J` / `K` or `↑` / `↓` | Next / previous item (`J` = Later, wraps) |
| | `Enter` | Open job detail |
| | `Y` | Confirm primary action (Approve & Merge / Retry / Retry Revert) |
| | `N` | Dismiss item |
| | `Esc` | Blur answer box |
| **Activity** | `J` / `K` or `↑` / `↓` | Move through entries |
| | `Enter` | Open entry's job or target page |
| **Health** | `1`–`5` | Jump directly to check row |
| | `J` / `K` or `↑` / `↓` | Next / previous check |
| **Health Build Chart** | `←` / `→` | Step through recent 90 builds |
| | `Home` / `End` | Jump to first / latest build |
| | `Esc` | Stop inspecting |
| **Spend Chart** | `←` / `→` | Step through time buckets |
| | `Home` / `End` | First / last bucket |
| | `Esc` | Stop inspecting |
| **Job · Diff Review** | `J` / `K` | Next / previous changed file |
| | `V` | Toggle file viewed |
| | `S` | Toggle Split vs. Unified diff view |
| | `C` | Add inline comment on focused line |
| | `N` | Jump to next comment |
| | `R` | Open Finish Review popover (Request Changes / Merge) |
| **Takeover Command** | `Enter` | Execute command |
| | `Shift+Enter` | Insert newline |

---

## 5. Page-by-Page Specifications

### 5.1 Home (`/`)

- **Layout:** Centered `max-w-2xl` column (`width="2xl" center`). Top band right action shows `NeedsYouLink` (primary-blue count pill linking to `/inbox` when items await attention).
- **Greeting (`Greeting` + `GooOrb`):**
  - 48px animated SVG metaball orb (`GooOrb`) using a Gaussian blur + alpha-threshold `feColorMatrix` filter blending `--info` and `--success` spheres; orbits gently when idle and accelerates while submitting.
  - Time-of-day client greeting (`Good morning / Good afternoon / Good evening / Hello, <operator>`), SSR-safe with `Hello` fallback before hydration.
  - If required setup steps remain, displays a compact `SetupNudgeLink` directly below the greeting.
- **Job Composer (`NewJobForm`):**
  - Rounded bordered card containing an auto-sizing textarea with rotating example placeholders (every 3.2 s when empty & motion allowed).
  - **Downward growth geometry:** A `ResizeObserver` measures textarea height growth and compresses the starter-chip area below so the composer's top edge stays visually anchored while typing.
  - **IME-safe submit:** `Enter` submits, `Shift+Enter` inserts a newline; tracks `compositionend` timestamps (100 ms guard) so CJK/IME confirmation never triggers accidental submission.
  - **Idempotent submission:** Carries a client-generated `submissionId` UUID regenerated on `pageshow` bfcache restore to prevent duplicate jobs on Back navigation.
  - **Controls row:** Repository picker (auto-selected when 1 repo exists), Harness selector (**Claude Code**, **OpenCode**, **Antigravity**, **Cursor CLI** — defaults to repo preset → workspace default, graying out unconnected harnesses with a link to `/settings/harnesses`), optional Model override input/select, and primary Submit button with spinner.
  - **Starter chips (`STARTERS`):** 4 pills beneath the composer (`Fix a bug`, `Add tests`, `Build a feature`, `Upgrade a dependency`). Clicking one types/fills the template and automatically selects the first `[bracketed placeholder]` range for immediate replacement.
- **Empty State:** If no repository is enabled yet, shows an `EmptyPane` directing the user to `/repos`.

### 5.2 Inbox (`/inbox`)

- **Purpose:** Fast, focused single-item triage desk for every job currently needing human input (agent question, PR ready for review/merge, job failure, or failed auto-revert).
- **Queue Behavior:**
  - Derived purely from live board state (`inboxOf(cards, now)`).
  - Syncs active item key to `?item=` via `window.history.replaceState` so navigating to a job and pressing Browser Back returns to the exact item.
  - **Chip bar + Focused Card:** Shows a compact row of upcoming item chips at top and one richly detailed request card below with directional slide transitions (`dir: 1 | -1` on navigation, upward exit when resolved/dismissed).
  - **Focus retention:** When resolving or dismissing an item unmounts the focused button, focus returns cleanly to the desk container (or the Inbox Zero heading) so keyboard triage never breaks.
  - **Inline actions per item kind:**
    - *Question:* Option buttons + free-text answer box (`Esc` blurs) + Submit.
    - *PR Review:* Diff summary, checks pill, **Approve & Merge** (`Y`), **Request changes** (inline note), **Open Job** (`Enter`), **Dismiss** (`N`).
    - *Failure / Failed Revert:* Error summary, **Retry** (`Y`) with optional note, **Dismiss** (`N`).
- **Inbox Zero Scene (`InboxZero`):**
  - Custom animated SVG desk illustration (400×240 viewBox): window with sky gradient, potted plant, coffee mug, desk surface, and sparkles.
  - When the operator clears the final item during the session (`celebrate=true`), plays a one-time flight animation folding the last letter into a primary-blue paper plane flying out the window; if the inbox was already empty on arrival, renders the calm clear sky directly.

### 5.3 Jobs Workspace (`/jobs`)

- **Dual Layouts:** Segmented control in the page band switches between **List** (`?view=list`) and **Board** (`?view=board`), persisted in a preference cookie.
- **Filters:** `FilterPopover` filters by Repository, Harness, Model, and (in List view) Stage/Status; active filter count renders as a muted breadcrumb trail in the page band.
- **Split Side Panel (`JobsWorkspace`):**
  - Clicking any job (or pressing `Enter`) sets `?job=<id>` via History API without a full page reload and slides open a resizable/docked right-hand **Job Panel** rendering the full `JobDetail` component (`titled={false}` since the panel header names the job).
  - Rapid keyboard walking (`J`/`K`) debounces panel fetches and carries over `lastGood` content while loading so the pane never flashes empty.
  - Panel header offers **Full screen** (`F` → `/jobs/[id]`) and **Close** (`Esc`).
- **Board View (`Board` + `Column` + `BoardCard`):**
  - Horizontal snap-scrolling columns separated by hairlines (`divide-x`), one per non-empty stage in pipeline order.
  - Empty stages collapse into a single ghost button at the right end (`N empty stages`, cookie-persisted toggle) with a tooltip listing hidden stages.
  - `Merged` and `Failed` columns cap initial cards with an inline "Show all" expansion (synced with keyboard navigation).
  - **`BoardCard`:** Spring `layoutId={card.id}` moves cards smoothly across columns on live stage changes; displays a 2.4-second subtle arrival highlight (`ARRIVAL_MS = 2400`), repo & job key, title, hairline `StatusMark` pill (or `Taken over by <operator>` badge), recipe checks icon + `passed/total` count, PR link badge, age, and live `Spend` readout.
- **List View (`JobsList`):**
  - Compact grouped rows per stage with `STAGE_META` icons/tones (when every job in `Failed` was operator-stopped, the section drops red for muted neutral).
  - Each row shows status icon, key, title, repo, harness, hairline status pill, checks count, spend/compute, and relative time.

### 5.4 Job Detail (`/jobs/[id]` and Side Panel)

Container-query responsive (`@container`) so the exact same `JobDetail` component adapts seamlessly between the narrow split side panel and the full-width `/jobs/[id]` route.

1. **`ReplayHeader`:**
   - Top row: Repository chip, `PageHeading` (job title), PR pill link (when open), and `ChecksPill`.
   - Telemetry row: Pulsing `LiveDot` + current stage badge, harness & model label, rolling spring token/spend/compute counters (`Spend`), and elapsed duration.
   - Controls row: **`DriverBar`** (Take Over / Hand Back buttons with automatic focus transfer `useHoldFocus` and unpushed-commands notice when commands were run during takeover) + **Stop** button (with confirmation dialog).
2. **Fixed Underline `JobTabs` Bar:** Always anchored immediately beneath `ReplayHeader` with 5 tabs:
   - **`Timeline` (`RunReplay`):**
     - Leads with `NextAction` focal card whenever human input is needed (open question with `data-question-answer` textarea, merge approval offer, or retry panel on failure).
     - Vertical step rail with `StepNode` circles (green check for done, spinning cyan ring for active turn, muted dot for pending), collapsible `ActivityRow` items for tool calls (amber `--tool-execute` for shell commands, orange `--tool-edit` for file edits), formatted `AgentText` markdown/code blocks, screenshot thumbnails (verified PNGs served via `/api/jobs/[id]/screenshots/[blob]`), and `WorkingOutLoud` live status + `AsciiSweep` bar while a turn is running.
     - Bottom hairline-bordered collapsible **`Details`** accordion: original Prompt, Recipe Checks detail, Earlier Attempts switcher, and inline Message/Steer/Interrupt box (`JobControls`).
   - **`Diff` (`DiffTab` + `CodeReview`):**
     - Fetches live diff against attempt base via `GET /api/jobs/[id]/lens/diff` (which proxies over authenticated internal RPC to `worker` so `web` never touches Docker).
     - Toolbar shows changed file count, base SHA pill (`ReviewBase`), last-read timestamp, Refresh button, Split/Unified toggle (`S`), and **Finish review** (`R`) button.
     - File list with viewed checkboxes (`V`), `J`/`K` file stepping, inline line-level comment composer (`C`), next-comment jumper (`N`), and review submission sending all line comments + summary as one **Request changes** steer (or **Approve & Merge** when eligible).
   - **`Files` (`FilesTab`):**
     - Read-only repository file tree (`lens/tree`) and bounded syntax-highlighted file viewer (`lens/file`, using `--syntax-*` tokens) with control-character marking and secret redaction.
   - **`Command` (`CommandBox`):**
     - Runs one-off shell commands as `runner` inside the job sandbox (`Enter` to run, `Shift+Enter` newline). Streams output live with secret scrubbing, records every invocation in History, and displays an unpushed-changes notice on `DriverBar`.
   - **`History` (`JobActivity`):**
     - Chronological log of every operator and factory event on the job.

### 5.5 Activity (`/activity`)

- Live SSE stream (`/api/activity/stream`) of workspace-wide events (jobs filed, questions answered, steers, takeovers, commands run, PR merges/reverts, repository/policy changes, harness connections, settings changes).
- Keyboard navigable with `J`/`K` (or `↑`/`↓`) and `Enter` to open the associated job or settings page.

### 5.6 Spend (`/spend`)

- **Header:** UTC period summary + `PeriodControl` (presets: 24h, 7d, 30d, 90d, plus Custom UTC date-range picker synced to URL query params).
- **Top 2-Column Grid (`lg:grid-cols-2`):**
  1. **`SpendSplitCard`:** Total model spend + compute estimate with interactive proportion bars switchable across **Harness**, **Model**, and **Repository**.
  2. **`SpendChart`:** Custom zero-dependency SVG chart (168px plot height, 180-sample Catmull-Rom smooth curves) with `Spend` (Model spend + Compute estimate lines) and `Turns` view tabs, interactive pointer & keyboard scrubbing (`←`/`→`, `Home`/`End`, `Esc`), vertical crosshair, and spring-animated `Roll` numeric readouts. Explicitly distinguishes `unpriced` / unmetered turns rather than silently folding them into `$0.00`.
- **Breakdown Tables (`SpendTable`):** Three full-width sortable tables (`By harness`, `By model`, `By repository`) displaying mini sparkline trends, turn counts, tokens, model USD, awake compute hours/USD, and totals.

### 5.7 Health (`/health`)

- **Read-only by design:** Renders the latest `heartbeats`, poll/delivery metrics, SQLite DB/WAL size, and snapshot build rows from SQLite without running slow live probes on page load.
- **Master-Detail `HealthConsole` (`@4xl:grid-cols-[minmax(0,1fr)_380px]`):**
  - Left column: Interactive `listbox` of 5 system checks (`1`–`5` or `J`/`K` selection, animated left primary selection bar, pulsing status dot when `warn` or `error`):
    1. **Reconcile & Queue:** 1-minute scheduler freshness, queue depth, failed step streaks.
    2. **Sources & Chat:** GitHub Issues poll/webhook freshness & 24h delivery count; Microsoft Teams webhook/bot status.
    3. **Harnesses:** Connected coding agents count (errors if 0 harnesses are configured so no job can run).
    4. **Sandboxes & Disk:** Active/stopped Docker container counts vs. `FACTORY_MAX_CONCURRENT_JOBS`, orphan sweep recency, and host disk free % vs. `FACTORY_MIN_DISK_FREE_PCT` Disk Guard threshold.
    5. **Snapshots:** Base image & per-repo warm OCI image build state (warns while building or on latest warm failure; errors on 3 consecutive base failures).
  - Right column (`380px`): Detailed diagnostic panel for the selected check, showing exact error class/message, timestamps, and direct fix links (e.g., **Build again** button for snapshots).
- **Snapshot History (`BuildBars`):** Interactive 90-bar timeline for the base image and each enabled repository's warm snapshot (`←`/`→`, `Home`/`End`, `Esc` to inspect individual builds, duration, status, and commit/warm key).

### 5.8 Repositories (`/repos`)

- Lists all connected repositories as expandable disclosure rows (`?open=<repo>` URL synced) plus an **Add repository** picker querying the GitHub App installation.
- Inside each repository disclosure:
  - Status & onboarding badge (Ready, Building warm image, Onboarding PR open, Disabled).
  - Actions: **Enable / Disable**, **Refresh recipe** (re-reads `.factory/setup.json`), **Rebuild warm image**.
  - **Policy form (`RepoPolicyForm`):** Autonomy level (`Off`, `Trial`, `Merge when confident`), optional required review gate, default harness & model overrides, per-repo concurrency limit.
  - **Secrets form (`SecretForm`):** Write-only encrypted key/value storage for setup secrets required by `.factory/setup.json`, with per-secret toggle for whether the secret is permitted during PR recipe check runs (secrets are never sent back to the browser after saving).

### 5.9 Settings (`/settings/*`)

Persistent left section navigation (`SettingsNav`) across 4 sections:
1. **General (`/settings`):** Workspace default harness & model, workspace-wide `maxInFlight` concurrency limit, compute cost estimate rate (`USD/hr`), and retention window readout.
2. **Harnesses (`/settings/harnesses`):** Connection cards (`HarnessCard`) for **Claude Code**, **OpenCode**, **Antigravity**, and **Cursor CLI**, each supporting API key entry or guided headless login panel (`LoginPanel` streaming sign-in links from `connectLogin`), provider-terms notices, and Disconnect actions.
3. **Integrations (`/settings/integrations`):**
   - **GitHub App:** Connection status, installation list, polling status, and optional webhook configuration.
   - **Microsoft Teams:** Outbound Workflows webhook URL setup (with "Send test card" action) and optional Bot Framework App credentials for interactive mode.
   - **Adapter Registry:** Status of active `IssueSourceAdapter`s and `ChatAdapter`s (clearly showing the pluggable extension point for future trackers/chat platforms).
4. **Operator (`/settings/operator`):** Optional local display handle stored in a browser cookie (or read-only banner when `FACTORY_TRUST_PROXY_HEADERS=true` supplies the handle from a corporate reverse proxy), plus Light / Dark / System theme selector. No login, password, or passkey management UI.

### 5.10 Setup Checklist (`/setup/*`)

Guided step-by-step onboarding hub automatically hidden from the sidebar once all required steps are complete:
1. **Encryption key backup** (`/setup/encryption-key`): Confirms `FACTORY_ENCRYPTION_KEY` has been saved safely offline (never displays the key itself; records a one-time `key_backup.confirmed` event).
2. **GitHub App** (`/setup/github-app`): One-click GitHub App manifest registration or manual App credentials form for private networks.
3. **First Harness** (`/settings/harnesses`): Connect at least one ACP agent.
4. **Microsoft Teams** *(Optional)* (`/setup/teams`): Paste Workflows webhook URL or configure Bot credentials.
5. **First Repository & First Job** (`/repos`, `/`): Add a repo, wait for warm snapshot, and file a job.

---

## 6. Client Architecture, Live Feeds & Security

### 6.1 Server/Client Data Flow
- **SSR + Live Hydration:** `DashboardLayout` queries initial `BoardCard[]`, active driver names, compute rate, sidebar cookie state, and setup progress on the server, passing them into `BoardProvider` so the very first HTML byte renders real data with zero layout shift.
- **SSE Providers:**
  - `BoardProvider` subscribes to `/api/board/stream?after=<seq>` and powers Home (`NeedsYouLink`), Sidebar (`NavItemBadge`), Inbox (`useInboxQueue`), Jobs List, Board, and Command Palette simultaneously from one EventSource connection per tab.
  - `useJobFeed` subscribes to `/api/jobs/[id]/stream?after=<seq>` with incremental event folding (`foldTimeline`) and `loadOlder()` pagination.
  - `useEventSource` manages exponential backoff reconnects and exposes `FeedStatus` (`live` | `reconnecting` | `offline`) to `LiveStatus` (footer) and `FeedReachProvider` (gracefully disables mutating buttons while disconnected).
  - `useNow` provides a single shared ticking clock across relative ages, arrival highlights, and awake compute timers.
- **Server Actions & Forms:**
  - Mutations run through Next.js Server Actions wrapped in a `useFormAction` / `reachable` helper that handles offline errors gracefully and preserves user-typed drafts on refusal.
  - Every mutating action writes an event with a client-generated `requestId` / `submissionId` idempotency key and enqueues a SQLite task (waking `worker` via internal ping) — `apps/web` never calls Docker or performs external GitHub/Teams writes directly.

### 6.2 Web Security & Content Handling
- **Untrusted sandbox output:** Every string originating from a sandbox (timeline output, diffs, file contents, command stdout/stderr, screenshot captions) is treated as untrusted text, rendered safely without raw HTML injection, with ASCII control characters visibly marked and secret values redacted.
- **Verified screenshots:** `/api/jobs/[id]/screenshots/[blob]` serves PNG bytes fetched via the GitHub App read token only if the blob SHA matches a recorded `pr.opened` evidence entry for that job, its SHA-256 matches, and it passes strict PNG structure verification, sent with `Content-Type: image/png` and `X-Content-Type-Options: nosniff`.
- **CSP & Nonces:** Per-request cryptographic nonce passed from middleware via header to `RootLayout` and `ThemeProvider`, locking down inline script execution.
- **Zero Docker privileges:** ESLint boundary rules forbid `apps/web` from importing Docker client modules or write-side GitHub/Teams executors.

# NEXORA OS Design System: Operational Intelligence

Direction: industrial mission-control x scientific visualisation x editorial typography. Dense, calm, instrument-like. Hairline borders, a fine CSS-only grid texture, corner ticks, mono metadata. No glassmorphism, no glow, no rounded-card grids.

## Tokens (`apps/web/src/app/globals.css`, Tailwind v4 `@theme`)

| Token | Value | Use |
|---|---|---|
| `bg` | #090C12 | page |
| `surface` | #101722 | panels, rail |
| `elevated` | #151E2B | menus, inputs on hover, toasts |
| `border` / `border-strong` | #233041 / #33455C | hairlines / interactive borders |
| `accent` | #5EEAD4 | primary action, active state, live |
| `accent-2` | #60A5FA | informational, secondary node colour |
| `text` / `muted` | #E8EEF5 / #8E9CAE | body / metadata |
| `ok` `warn` `danger` | #4ADE80 #FBBF24 #F87171 | status only |

Status colours are used sparingly and are never the only signal: every status has an icon and a text label (`lib/status.ts`).
Utility classes: `.mono-label` (uppercase tracked mono caption), `.tabular`, `.skeleton-sweep`, `.page-enter`.
Background grid: 24px minor and 120px major lines, `background-attachment: fixed`, pure CSS.

## Typography

- Display: Space Grotesk (`font-display`), headings, key numbers, wordmark.
- UI: Inter (`font-sans`), body and controls.
- Technical: IBM Plex Mono (`font-mono`), ids, hashes, timestamps, logs, kickers.
- Page headings use `SectionHeader`: mono kicker with a rule, large display title, short lede.

## Components (`components/ui`)

Button (primary/secondary/outline/ghost/danger, `loading`), IconButton (mandatory `label`, tooltip), Badge, StatusPill (domains: task, run, step, approval, agent, risk), Input, Textarea, Field, Select (Radix), Switch, Tabs, Tooltip, Dialog, Sheet, ConfirmDialog (optional type-to-confirm for destructive actions), DataTable (dense, sortable, `aria-sort`, responsive column hiding), Skeleton/SkeletonRows, EmptyState, ErrorState (with retry), Spinner, Progress, MeterBar (consumed/reserved/available, textual `aria-label`, hatch pattern for reserved so it is not colour-only), AnimatedNumber (µUSD via `formatUsd`), Kbd, SectionHeader, PanelFrame (signature panel: hairline border, 4 corner ticks, mono label strip), Toast (`useToast`).

## Shell (`components/shell`)

Collapsible left rail (icons + labels; Motion `layoutId` active indicator; icon-only on tablet), top bar (workspace, provider-mode badge, pending approvals badge, SSE indicator, command palette trigger), mobile bottom tab bar + drawer, cmdk command palette (Ctrl/Cmd+K), `AuthGuard` (redirects to `/login` on any `ApiError` 401), skip link.

Provider mode badge: `SIMULATED` (amber outline), `LIVE MODEL` (accent), `MODE UNKNOWN` until `/api/settings` answers. It never claims live unless settings say so.

## Data layer

- `lib/api.ts`: `api/apiGet/apiPost/...`, base `/api`, JSON, sends `x-nexora-csrf` (cookie `nexora_csrf`) on mutations, throws `ApiError {status, code, message}` from the `{error:{code,message}}` envelope.
- `lib/query.ts`: query-key registry `qk` and `makeQueryClient` (no retry on 4xx).
- `hooks/useApi.ts`: `useApiQuery`, `useApiMutation`, `itemsOf`.
- `hooks/useEventStream.ts`: single EventSource on `/api/events/stream?after=<lastSeq>`, exponential backoff with jitter, batched into the zustand store (cap 2000), debounced invalidation by event type (`keysForEvent`).
- `stores/live.ts`: `useLiveStore` (events, connection, selection, palette) and `usePrefs` (persisted: pause animations, rail collapsed).
- `lib/format.ts`, `lib/status.ts`, `lib/nav.ts`.

## Motion principles

Motion explains state change, it does not decorate. Short (150-250ms) ease-out-quint transitions; the only continuous motion is semantically meaningful (running spinner, pending pulse, reconnect blink). The rail indicator and tab indicator glide with `layoutId`. `MotionConfig reducedMotion="user"` plus a global CSS `prefers-reduced-motion` rule; a persisted "Pause animations" preference (Settings or command palette) sets `html[data-motion=paused]` and forces reduced motion app-wide.

## Accessibility rules

1. Skip-to-content link first in tab order; `main#main-content`.
2. Visible 2px accent focus ring on every interactive element.
3. Icon-only controls require `aria-label` (IconButton enforces it).
4. Never colour alone: status = colour + icon + label; connection = shape + label; budget segments = pattern + text.
5. Dialogs/sheets via Radix (focus trap, Esc, labelled title + description).
6. Tables have captions and `aria-sort`; sortable headers are buttons.
7. Toasts live in a polite `aria-live` region; errors use `role="alert"`.
8. Command palette is fully keyboard operable (Ctrl/Cmd+K, arrows, Enter, Esc).
9. Honest states: pages show skeleton, ErrorState with retry, or a descriptive EmptyState. No mock KPIs, no lorem.

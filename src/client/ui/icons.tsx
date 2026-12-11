/**
 * Inline SVG icon set for the AAID browser half.
 *
 * Self-contained on purpose: no DSH icon imports, so a host icon rename can
 * never crash the bundle. Every glyph is drawn on a 16x16 viewBox in
 * `currentColor` (stroke style, round caps/joins) and is decorative by
 * default (`aria-hidden`); callers that use an icon as the only content of a
 * control must pass `aria-label` (and usually `role="img"`) themselves.
 *
 * @module all-agents-in-dsh/client/ui/icons
 */

import type { ReactNode, SVGProps } from 'react'

/** Props accepted by every AAID icon: native SVG attributes, defaults below. */
export type AaidIconProps = SVGProps<SVGSVGElement>

/** One icon component: props in, decorative SVG out. */
export type AaidIconComponent = (props: AaidIconProps) => ReactNode

/**
 * Build one icon component from its inner paths.
 *
 * @param children - SVG children in the 16x16 viewBox (stroke inherits).
 * @returns a component rendering a decorative 16px SVG.
 */
function createIcon(children: ReactNode): AaidIconComponent {
  return function AaidIcon({ width = 16, height = 16, viewBox = '0 0 16 16', 'aria-hidden': ariaHidden = true, focusable = false, ...props }: AaidIconProps): ReactNode {
    return (
      <svg
        width={width}
        height={height}
        viewBox={viewBox}
        fill="none"
        stroke="currentColor"
        strokeWidth={1.4}
        strokeLinecap="round"
        strokeLinejoin="round"
        aria-hidden={ariaHidden}
        focusable={focusable}
        {...props}
      >
        {children}
      </svg>
    )
  }
}

/** Agent/person glyph (the selected external agent). */
export const AgentIcon = createIcon(<><circle cx="8" cy="5" r="2.6" /><path d="M3 13.2c1-2.4 2.8-3.6 5-3.6s4 1.2 5 3.6" /></>)
/** Bot glyph (provider/new agent). */
export const BotIcon = createIcon(<><rect x="3" y="5" width="10" height="8" rx="2" /><path d="M8 5V2.8" /><circle cx="8" cy="2.4" r="0.7" fill="currentColor" stroke="none" /><circle cx="6" cy="9" r="0.8" fill="currentColor" stroke="none" /><circle cx="10" cy="9" r="0.8" fill="currentColor" stroke="none" /><path d="M6.2 11.4h3.6" /></>)
/** Stacked-layers glyph (model). */
export const ModelIcon = createIcon(<><path d="M8 2 13.8 4.8 8 7.6 2.2 4.8Z" /><path d="m2.2 8 5.8 2.8L13.8 8" /><path d="m2.2 11.2 5.8 2.8 5.8-2.8" /></>)
/** Brain-ish glyph (thinking effort). */
export const ThinkingIcon = createIcon(<><path d="M6.6 13.6v-1.2a2.7 2.7 0 1 1 .9-5.2A2.9 2.9 0 0 1 12 8a2.6 2.6 0 0 1-1.4 4.9v.7" /><path d="M8 4.8v5M5.6 7.2h.01" /></>)
/** Sliders glyph (mode/features). */
export const ModeIcon = createIcon(<><path d="M3 4.5h5.4M11.6 4.5H13M3 8h1.4M7.6 8H13M3 11.5h7.4M13.6 11.5H13" /><circle cx="10" cy="4.5" r="1.6" /><circle cx="6" cy="8" r="1.6" /><circle cx="12" cy="11.5" r="1.6" /></>)
/** Shield glyph (permission mode). */
export const ShieldIcon = createIcon(<><path d="M8 2 13 3.8v4.1c0 3.1-2.1 5.1-5 6.1-2.9-1-5-3-5-6.1V3.8Z" /><path d="m5.9 8 1.5 1.5 2.8-3" /></>)
/** Bulleted-lines glyph (queue). */
export const QueueIcon = createIcon(<><circle cx="3.2" cy="4.2" r="0.7" fill="currentColor" stroke="none" /><circle cx="3.2" cy="8" r="0.7" fill="currentColor" stroke="none" /><circle cx="3.2" cy="11.8" r="0.7" fill="currentColor" stroke="none" /><path d="M5.8 4.2H13M5.8 8H13M5.8 11.8h5" /></>)
/** Up-right arrow glyph (steer). */
export const SteerIcon = createIcon(<><path d="M3.5 12.5 12 4" /><path d="M6.2 4H12v5.8" /></>)
/** Filled square glyph (stop). */
export const StopIcon = createIcon(<rect x="4" y="4" width="8" height="8" rx="1.2" fill="currentColor" stroke="none" />)
/** Counter-clockwise arrow glyph (rewind). */
export const RewindIcon = createIcon(<><path d="M3.2 8a4.8 4.8 0 1 1 1.4 3.4" /><path d="M2.8 3.4v3.2h3.2" /></>)
/** Branch glyph (fork). */
export const ForkIcon = createIcon(<><circle cx="5" cy="3.6" r="1.7" /><circle cx="5" cy="12.4" r="1.7" /><circle cx="11.2" cy="4.6" r="1.7" /><path d="M5 5.3v5.4M11.2 6.3c0 3-2.9 3.4-5.2 4.4" /></>)
/** Two-head glyph (sub-agent). */
export const SubagentIcon = createIcon(<><circle cx="6" cy="6.4" r="2.5" /><path d="M1.8 13.2c.8-2.2 2.3-3.3 4.2-3.3 1.1 0 2 .4 2.8 1.1" /><circle cx="10.8" cy="4.4" r="1.8" /><path d="M9.6 9.9c.5-.2 1-.3 1.6-.3 1.4 0 2.4.8 3 2.3" /></>)
/** Cog glyph (settings). */
export const SettingsIcon = createIcon(<><circle cx="8" cy="8" r="2" /><path d="M8 2.2v2M8 11.8v2M2.2 8h2M11.8 8h2M4 4l1.4 1.4M10.6 10.6 12 12M12 4l-1.4 1.4M5.4 10.6 4 12" /></>)
/** Down chevron glyph. */
export const ChevronDownIcon = createIcon(<path d="m4 6 4 4 4-4" />)
/** Right chevron glyph. */
export const ChevronRightIcon = createIcon(<path d="m6 4 4 4-4 4" />)
/** Left chevron glyph (drill-in back rows). */
export const ChevronLeftIcon = createIcon(<path d="m10 4-4 4 4 4" />)
/** Check glyph. */
export const CheckIcon = createIcon(<path d="m3.4 8.6 3 3L12.6 4.6" />)
/** Close/X glyph. */
export const CloseIcon = createIcon(<path d="m4 4 8 8M12 4l-8 8" />)
/** Warning triangle glyph. */
export const WarningIcon = createIcon(<><path d="M8 2.6 13.8 13H2.2Z" /><path d="M8 6.4v2.8" /><circle cx="8" cy="11.1" r="0.7" fill="currentColor" stroke="none" /></>)
/** Filled dot glyph. */
export const DotIcon = createIcon(<circle cx="8" cy="8" r="3" fill="currentColor" stroke="none" />)
/** Clock glyph (timer/duration). */
export const TimerIcon = createIcon(<><circle cx="8" cy="9" r="5" /><path d="M8 6.4V9l2 1.4M6 2.4h4M8 2.4V4" /></>)
/** Dollar glyph (cost). */
export const DollarIcon = createIcon(<><path d="M8 2.2v11.6" /><path d="M10.4 4.3C10 3.3 9.2 2.9 8 2.9c-1.6 0-2.9.9-2.9 2.2 0 2.9 5.8 1.7 5.8 4.2 0 1.3-1.2 2.2-2.9 2.2-1.2 0-2.1-.5-2.6-1.4" /></>)
/** Split +/- glyph (diff). */
export const DiffIcon = createIcon(<><rect x="2.4" y="2.4" width="11.2" height="11.2" rx="2" /><path d="M5.4 6.2h2.2M6.5 5.1v2.2M9.8 10h2.2" /></>)
/** Document glyph (file). */
export const FileIcon = createIcon(<><path d="M4 2h5l3 3v9H4Z" /><path d="M9 2v3h3M6.2 8.2h3.6M6.2 11h3.6" /></>)
/** Terminal glyph. */
export const TerminalIcon = createIcon(<><rect x="2.4" y="3" width="11.2" height="10" rx="1.8" /><path d="m4.8 6.2 2 1.8-2 1.8M8.2 10.2h3.4" /></>)
/** Magnifier glyph (search). */
export const SearchIcon = createIcon(<><circle cx="7" cy="7" r="4.2" /><path d="m10.2 10.2 3.4 3.4" /></>)
/** Globe glyph (web). */
export const WebIcon = createIcon(<><circle cx="8" cy="8" r="5.8" /><path d="M2.2 8h11.6M8 2.2c1.4 1.6 2.1 3.5 2.1 5.8s-.7 4.2-2.1 5.8c-1.4-1.6-2.1-3.5-2.1-5.8S6.6 3.8 8 2.2Z" /></>)
/** Plus glyph. */
export const PlusIcon = createIcon(<path d="M8 3v10M3 8h10" />)
/** Arc glyph (spinner; animate via CSS `animation` on the svg if desired). */
export const SpinnerIcon = createIcon(<path d="M13.4 8a5.4 5.4 0 1 1-1.6-3.8" />)

/** All AAID icons keyed by their stable short names. */
export const AAID_ICONS = {
  agent: AgentIcon,
  bot: BotIcon,
  model: ModelIcon,
  thinking: ThinkingIcon,
  mode: ModeIcon,
  shield: ShieldIcon,
  queue: QueueIcon,
  steer: SteerIcon,
  stop: StopIcon,
  rewind: RewindIcon,
  fork: ForkIcon,
  subagent: SubagentIcon,
  settings: SettingsIcon,
  chevronDown: ChevronDownIcon,
  chevronRight: ChevronRightIcon,
  chevronLeft: ChevronLeftIcon,
  check: CheckIcon,
  close: CloseIcon,
  warning: WarningIcon,
  dot: DotIcon,
  timer: TimerIcon,
  dollar: DollarIcon,
  diff: DiffIcon,
  file: FileIcon,
  terminal: TerminalIcon,
  search: SearchIcon,
  web: WebIcon,
  plus: PlusIcon,
  spinner: SpinnerIcon,
} as const

/** Stable short name of one AAID icon (a key of {@link AAID_ICONS}). */
export type AaidIconName = keyof typeof AAID_ICONS

/** Alias of {@link AAID_ICONS} under the singular name earlier surfaces used. */
export const AaidIcon = AAID_ICONS

export {
  AgentIcon as agent,
  BotIcon as bot,
  ModelIcon as model,
  ThinkingIcon as thinking,
  ModeIcon as mode,
  ShieldIcon as shield,
  QueueIcon as queue,
  SteerIcon as steer,
  StopIcon as stop,
  RewindIcon as rewind,
  ForkIcon as fork,
  SubagentIcon as subagent,
  SettingsIcon as settings,
  ChevronDownIcon as chevronDown,
  ChevronRightIcon as chevronRight,
  ChevronLeftIcon as chevronLeft,
  CheckIcon as check,
  CloseIcon as close,
  WarningIcon as warning,
  DotIcon as dot,
  TimerIcon as timer,
  DollarIcon as dollar,
  DiffIcon as diff,
  FileIcon as file,
  TerminalIcon as terminal,
  SearchIcon as search,
  WebIcon as web,
  PlusIcon as plus,
  SpinnerIcon as spinner,
}

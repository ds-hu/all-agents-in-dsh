/**
 * Zero-internal-dependency React primitives for the AAID browser half.
 *
 * Replaces every legacy UI-primitives import: these
 * components draw the DSH-native look from the single `.aaid-*` stylesheet
 * (see `ui/styles.ts`) and import nothing but `react` (plus `ui/icons.tsx`).
 * Overlays are positioned `fixed` from their trigger's rect instead of
 * portaled — `react-dom` is outside this kit's allowed import set — so they
 * escape ordinary overflow clipping the same way a portal would; surfaces
 * mounted inside a `transform`ed ancestor should mount their trigger at the
 * slot root (the shipped seats do).
 *
 * @module all-agents-in-dsh/client/ui/primitives
 */

import { cloneElement, createContext, useCallback, useContext, useEffect, useId, useRef, useState } from 'react'
// `createPortal` is intentionally unused: react-dom sits outside this kit's allowed import set (react only), so overlays anchor `fixed` to their trigger instead — see the module header.
import type { ButtonHTMLAttributes, CSSProperties, KeyboardEvent, MouseEvent, ReactElement, ReactNode, RefObject } from 'react'
import { CheckIcon, ChevronDownIcon, ChevronRightIcon, CloseIcon } from './icons.js'
import {
  Button as DshButton,
  Modal as DshModal,
  SegmentedControl as DshSegmentedControl,
  StateDot as DshStateDot,
  type ButtonVariant as DshButtonVariant,
  type StateDotState as DshStateDotState,
} from './dsh-ui.js'

/** Placement of an anchored panel relative to its trigger. */
export type AaidPlacement = 'bottom-start' | 'bottom-end' | 'top-start' | 'top-end'

/**
 * Call `handler` on any `pointerdown` outside `ref` while `active`.
 *
 * @param ref - element treated as "inside" (trigger + panel wrapper).
 * @param handler - invoked once per qualifying outside press.
 * @param active - listen only while true (default true).
 */
export function useOutsideClick(ref: RefObject<HTMLElement | null>, handler: () => void, active = true): void {
  useEffect(() => {
    if (!active) return
    const listener = (event: PointerEvent): void => {
      if (ref.current !== null && !ref.current.contains(event.target as Node)) handler()
    }
    document.addEventListener('pointerdown', listener, true)
    return () => { document.removeEventListener('pointerdown', listener, true) }
  }, [ref, handler, active])
}

/**
 * Call `handler` on Escape while `active`.
 *
 * @param handler - invoked on each Escape press.
 * @param active - listen only while true (default true).
 */
export function useEscape(handler: () => void, active = true): void {
  useEffect(() => {
    if (!active) return
    const onKey = (event: globalThis.KeyboardEvent): void => {
      if (event.key === 'Escape') handler()
    }
    document.addEventListener('keydown', onKey)
    return () => { document.removeEventListener('keydown', onKey) }
  }, [handler, active])
}

/**
 * Measure and compute a fixed-position style clamped to the viewport,
 * compensating for any transformed/filtered ancestor that creates a
 * containing block for `position: fixed` overlays.
 *
 * @param triggerEl - trigger button element.
 * @param panelEl - mounted panel element (if available).
 * @param placement - panel placement.
 * @param fallbackWidth - estimated panel width when unmeasured (default 280).
 * @returns fixed-position style clamped to the viewport.
 */
function placeAnchoredPanel(triggerEl: HTMLElement, panelEl: HTMLElement | null, placement: AaidPlacement, fallbackWidth = 280): CSSProperties {
  const rect = triggerEl.getBoundingClientRect()
  const vw = window.innerWidth
  const vh = window.innerHeight
  const gap = 6
  const measured = panelEl?.getBoundingClientRect()
  const width = measured !== undefined && measured.width > 0 ? measured.width : fallbackWidth
  const viewportLeft = Math.max(8, Math.min(placement.endsWith('end') ? rect.right - width : rect.left, vw - width - 8))
  let originLeft = 0
  let originTop = 0
  let originBottom = vh
  if (panelEl !== null) {
    const prevLeft = panelEl.style.left
    const prevRight = panelEl.style.right
    const prevTop = panelEl.style.top
    const prevBottom = panelEl.style.bottom
    panelEl.style.left = '0px'
    panelEl.style.right = 'auto'
    panelEl.style.top = '0px'
    panelEl.style.bottom = 'auto'
    const zero = panelEl.getBoundingClientRect()
    originLeft = zero.left
    originTop = zero.top
    panelEl.style.top = 'auto'
    panelEl.style.bottom = '0px'
    originBottom = panelEl.getBoundingClientRect().bottom
    panelEl.style.left = prevLeft
    panelEl.style.right = prevRight
    panelEl.style.top = prevTop
    panelEl.style.bottom = prevBottom
  }
  const left = viewportLeft - originLeft
  if (placement.startsWith('top')) return { position: 'fixed', left, bottom: originBottom - (rect.top - gap), zIndex: 1000 }
  return { position: 'fixed', left, top: Math.min(rect.bottom + gap, vh - 48) - originTop, zIndex: 1000 }
}

/**
 * Trigger element accepted by Menu/Popover.
 *
 * React 19 types `ReactElement` props as `unknown`, so the kit pins the
 * generic to a record: any button/chip element assignable to
 * `Record<string, unknown>` props works, and {@link triggerProps} reads its
 * handlers safely.
 */
export type TriggerElement = ReactElement<Record<string, unknown>>

/**
 * Read a trigger element's props through a safe cast.
 *
 * @param trigger - element passed as a Menu/Popover `trigger`.
 * @returns its props as a string-keyed record (never null at runtime).
 */
function triggerProps(trigger: TriggerElement): Record<string, unknown> {
  return trigger.props as Record<string, unknown>
}

/**
 * Compose a trigger's own click handler with the kit's by calling the
 * former first, then the latter. Behavior is unchanged from the previous
 * inline composition.
 *
 * @param trigger - element whose `onClick` (if any) runs first.
 * @param handler - kit handler run after the trigger's own.
 * @returns the composed click handler.
 */
function composeTriggerClick(trigger: TriggerElement, handler: (event: MouseEvent) => void): (event: MouseEvent) => void {
  const own = triggerProps(trigger).onClick as ((event: MouseEvent) => void) | undefined
  return (event: MouseEvent): void => {
    own?.(event)
    handler(event)
  }
}

/** Props shared by Chip and the menu/popover triggers. */
export interface ChipProps {
  /** Main label text (truncates with ellipsis). */
  readonly label?: string
  /** Effective-value text beside the label (thinking level, a choice). */
  readonly value?: string
  /** Leading icon element (16px). */
  readonly icon?: ReactNode
  /** Show the rotating chevron (default true). */
  readonly chevron?: boolean
  /** Whether the chevron reads open (default false). */
  readonly open?: boolean
  /** Disabled state. */
  readonly disabled?: boolean
  /** Click handler. */
  readonly onClick?: (event: MouseEvent) => void
  /** Accessible label override (defaults to label + value). */
  readonly 'aria-label'?: string
  /** Native title tooltip. */
  readonly title?: string
  /** Extra class appended to `.aaid-chip`. */
  readonly className?: string
  /** Alternate label content when `label` does not fit the text prop. */
  readonly children?: ReactNode
}

/**
 * Composer chip trigger (agent/model/thinking/mode pickers).
 *
 * Renders the shipped 28px composer-chip metrics; compose as a Menu/Popover
 * trigger or standalone with `onClick`.
 *
 * @param props - see {@link ChipProps}.
 * @returns the chip button.
 */
export function Chip({ label, value, icon, chevron = true, open = false, disabled, onClick, title, className, children, 'aria-label': ariaLabel }: ChipProps): ReactNode {
  const text = children ?? label
  return (
    <button
      type="button"
      className={className === undefined ? 'aaid-chip' : `aaid-chip ${className}`}
      disabled={disabled}
      onClick={onClick}
      title={title}
      aria-expanded={chevron ? open : undefined}
      aria-haspopup={chevron ? 'menu' : undefined}
      aria-label={ariaLabel ?? (label === undefined ? undefined : value === undefined ? label : `${label}: ${value}`)}
    >
      {icon !== undefined && <span className="aaid-chip-icon">{icon}</span>}
      {text !== undefined && <span className="aaid-label">{text}</span>}
      {value !== undefined && <span className="aaid-chip-value">{value}</span>}
      {chevron && (
        <span className="aaid-chip-chevron" data-aaid-open={open ? 'true' : 'false'}>
          <ChevronDownIcon width={12} height={12} />
        </span>
      )}
    </button>
  )
}

/** Button visual variant. */
export type AaidButtonVariant = 'primary' | 'outline' | 'ghost' | 'danger'
/** Button size. */
export type AaidButtonSize = 'sm' | 'md'

/** Props of {@link Button}: native button attributes plus variant/size/icon. */
export interface ButtonProps extends ButtonHTMLAttributes<HTMLButtonElement> {
  /** Visual variant (default `outline`). */
  readonly variant?: AaidButtonVariant
  /** Size (default `md`). */
  readonly size?: AaidButtonSize
  /** Leading icon element. */
  readonly icon?: ReactNode
  /** Button content. */
  readonly children?: ReactNode
}

/**
 * Text button (`.aaid-btn`) for cards, settings and tool rows.
 *
 * @param props - see {@link ButtonProps}.
 * @returns the button element.
 */
export function Button({ variant = 'outline', size = 'md', icon, children, className, type = 'button', ...rest }: ButtonProps): ReactNode {
  if (variant === 'danger') {
    // DSH has no danger button atom; keep the plugin's token-styled variant
    // rather than painting a primary button red through a CSS override.
    return (
      <button type={type} className={className === undefined ? 'aaid-btn' : `aaid-btn ${className}`} data-aaid-variant="danger" data-aaid-size={size} {...rest}>
        {icon}{children}
      </button>
    )
  }
  const mapped: DshButtonVariant = variant === 'primary' ? 'primary' : variant === 'ghost' ? 'ghost' : 'outline'
  return (
    <DshButton
      variant={mapped}
      size={size}
      {...(icon === undefined ? {} : { icon })}
      className={className === undefined ? 'aaid-btn' : `aaid-btn ${className}`}
      type={type}
      {...rest}
    >
      {children}
    </DshButton>
  )
}

/** Props of {@link IconButton}. */
export interface IconButtonProps extends ButtonHTMLAttributes<HTMLButtonElement> {
  /** Accessible label — required, this button has no visible text. */
  readonly label: string
  /** Size: `sm` 24px square, `md` 28px composer square (default `sm`). */
  readonly size?: 'sm' | 'md'
  /** Icon element (usually from `ui/icons.tsx`). */
  readonly children?: ReactNode
}

/**
 * Icon-only square button for queue rows, headers and card chrome.
 *
 * @param props - see {@link IconButtonProps}.
 * @returns the button element.
 */
export function IconButton({ label, size = 'sm', children, className, type = 'button', 'aria-label': ariaLabel, ...rest }: IconButtonProps): ReactNode {
  return (
    <button
      type={type}
      className={className === undefined ? 'aaid-iconbtn' : `aaid-iconbtn ${className}`}
      data-aaid-size={size}
      aria-label={ariaLabel ?? label}
      title={rest.title ?? label}
      {...rest}
    >
      {children}
    </button>
  )
}

/** Status-dot state, mapped to `data-aaid-state` colors in the stylesheet. */
export type AaidStateDotState = 'ongoing' | 'done' | 'success' | 'error' | 'warning' | 'idle'

/** Props of {@link StateDot}. */
export interface StateDotProps {
  /** Dot state. */
  readonly state: AaidStateDotState
  /** Accessible name; when set the dot is an `img`, otherwise decorative. */
  readonly label?: string
  /** Extra class appended to `.aaid-dot`. */
  readonly className?: string
}

/**
 * 8px status dot (running/done/error/warning/idle session states).
 *
 * @param props - see {@link StateDotProps}.
 * @returns the dot span.
 */
export function StateDot({ state, label, className }: StateDotProps): ReactNode {
  const mapped: DshStateDotState = state === 'success' ? 'done' : state
  return (
    <span
      className={className === undefined ? 'aaid-dot' : `aaid-dot ${className}`}
      data-aaid-state={state}
      role={label === undefined ? undefined : 'img'}
      aria-label={label}
    >
      <DshStateDot state={mapped} />
    </span>
  )
}

/** Props of {@link Spinner}. */
export interface SpinnerProps {
  /** Accessible name for the loading region (default `Loading`). */
  readonly label?: string
  /** Extra class appended to `.aaid-spinner`. */
  readonly className?: string
}

/**
 * CSS spinner for loading states.
 *
 * @param props - see {@link SpinnerProps}.
 * @returns the spinner span.
 */
export function Spinner({ label = 'Loading', className }: SpinnerProps): ReactNode {
  return (
    <span
      className={className === undefined ? 'aaid-spinner' : `aaid-spinner ${className}`}
      role="status"
      aria-label={label}
    />
  )
}

/** Props of {@link Tooltip}. */
export interface TooltipProps {
  /** Tooltip text (the child keeps its own accessible name). */
  readonly label: string
  /** Side of the child the tip appears on (default `top`). */
  readonly side?: 'top' | 'bottom'
  /** The single trigger element (button, chip, …). */
  readonly children: ReactNode
}

/**
 * Hover/focus tooltip (`role="tooltip"`) around one trigger element.
 *
 * @param props - see {@link TooltipProps}.
 * @returns the child wrapped with its tooltip.
 */
export function Tooltip({ label, side = 'top', children }: TooltipProps): ReactNode {
  const wrapRef = useRef<HTMLSpanElement>(null)
  const [show, setShow] = useState(false)
  const [style, setStyle] = useState<CSSProperties>({})
  const place = useCallback((): void => {
    const el = wrapRef.current?.firstElementChild
    if (el === undefined || el === null) return
    const rect = el.getBoundingClientRect()
    const left = Math.max(8, Math.min(rect.left + rect.width / 2 - 90, window.innerWidth - 188))
    setStyle(side === 'top' ? { position: 'fixed', left, bottom: window.innerHeight - rect.top + 6 } : { position: 'fixed', left, top: rect.bottom + 6 })
  }, [side])
  useEffect(() => { if (show) place() }, [show, place])
  return (
    <span
      ref={wrapRef}
      style={{ display: 'inline-flex' }}
      onMouseEnter={() => { setShow(true) }}
      onMouseLeave={() => { setShow(false) }}
      onFocus={() => { setShow(true) }}
      onBlur={() => { setShow(false) }}
    >
      {children}
      {show && <span className="aaid-tooltip" role="tooltip" style={style}>{label}</span>}
    </span>
  )
}

/** Close handler a Menu provides to its items through context. */
const MenuCloseContext = createContext<() => void>(() => undefined)

/** Props of {@link MenuItem}. */
export interface MenuItemProps {
  /** Row title (truncates). */
  readonly label?: string
  /** Native title tooltip on the row button. */
  readonly title?: string
  /** Supporting second line under the title. */
  readonly hint?: string
  /** Leading icon element. */
  readonly icon?: ReactNode
  /** Show the selected check at the trailing edge. */
  readonly checked?: boolean
  /** Disabled state (skipped by arrow navigation). */
  readonly disabled?: boolean
  /** Fired on activation; the enclosing Menu closes unless `closeOnSelect` is false. */
  readonly onSelect?: () => void
  /** Keep the enclosing Menu open after activation (default true closes). Drill-in rows use this. */
  readonly closeOnSelect?: boolean
  /** Extra class appended to `.aaid-menu-item`. */
  readonly className?: string
  /** Row content override (label/hint/icon props are ignored when set). */
  readonly children?: ReactNode
}

/**
 * One menu row (`role="menuitem"`); rendered inside {@link Menu}.
 *
 * @param props - see {@link MenuItemProps}.
 * @returns the row button.
 */
export function MenuItem({ label, hint, icon, checked = false, disabled, onSelect, closeOnSelect = true, className, children, title }: MenuItemProps): ReactNode {
  const close = useContext(MenuCloseContext)
  return (
    <button
      type="button"
      role="menuitem"
      className={className === undefined ? 'aaid-menu-item' : `aaid-menu-item ${className}`}
      disabled={disabled}
      title={title}
      onClick={() => { onSelect?.(); if (closeOnSelect) close() }}
    >
      {children ?? (
        <>
          {icon !== undefined && <span className="aaid-menu-item-icon">{icon}</span>}
          <span className="aaid-menu-item-body">
            {label !== undefined && <span className="aaid-menu-item-title">{label}</span>}
            {hint !== undefined && <span className="aaid-menu-item-hint">{hint}</span>}
          </span>
          {checked && <span className="aaid-menu-item-check"><CheckIcon width={14} height={14} /></span>}
        </>
      )}
    </button>
  )
}

/** Hairline separator row inside a Menu. */
export function MenuSeparator(): ReactNode {
  return <div className="aaid-menu-separator" role="separator" />
}

/** Props of {@link MenuHeading}. */
export interface MenuHeadingProps {
  /** Heading text. */
  readonly children?: ReactNode
}

/** Small section heading row inside a Menu. */
export function MenuHeading({ children }: MenuHeadingProps): ReactNode {
  return <div className="aaid-menu-heading">{children}</div>
}

/** Props of {@link MenuValueRow}: a root drill-in row naming its current value. */
export interface MenuValueRowProps {
  /** Section title (e.g. `模型` / `Model`). */
  readonly label?: string
  /** Current effective value text (e.g. the model name). */
  readonly value?: string
  /** Fired on activation; the enclosing Menu stays open (drill-in). */
  readonly onSelect?: () => void
  /** Extra class appended to `.aaid-menu-item`. */
  readonly className?: string
}

/**
 * Root drill-in row (`role="menuitem"`): title, current value at the
 * trailing edge, and a right chevron. Activation never closes the menu —
 * the caller swaps the panel to the drilled-in section.
 *
 * @param props - see {@link MenuValueRowProps}.
 * @returns the row button.
 */
export function MenuValueRow({ label, value, onSelect, className }: MenuValueRowProps): ReactNode {
  return (
    <MenuItem closeOnSelect={false} onSelect={onSelect} className={className === undefined ? 'aaid-menu-value-row' : `aaid-menu-value-row ${className}`}>
      <span className="aaid-menu-item-body">
        {label !== undefined && <span className="aaid-menu-item-title">{label}</span>}
      </span>
      {value !== undefined && <span className="aaid-menu-value">{value}</span>}
      <span className="aaid-menu-value-chevron" aria-hidden="true"><ChevronRightIcon width={14} height={14} /></span>
    </MenuItem>
  )
}

/** Props of {@link Menu}. */
export interface MenuProps {
  /** The trigger element; gets `aria-haspopup/expanded/controls` injected. */
  readonly trigger: TriggerElement
  /** Controlled open state; omit for uncontrolled. */
  readonly open?: boolean
  /** Initial open state when uncontrolled. */
  readonly defaultOpen?: boolean
  /** Open-state change callback (controlled or uncontrolled). */
  readonly onOpenChange?: (open: boolean) => void
  /** Panel placement (default `bottom-start`; composer triggers use `top-*`). */
  readonly placement?: AaidPlacement
  /** External ref for the panel element (drill-in menus re-focus the back row after a section swap). */
  readonly panelRef?: RefObject<HTMLDivElement | null>
  /** Menu rows ({@link MenuItem}, separators, headings). */
  readonly children?: ReactNode
}

/**
 * Dropdown menu (`role="menu"`): outside-click/Escape close, arrow-key
 * navigation with Home/End, focus restored to the trigger on close.
 *
 * @param props - see {@link MenuProps}.
 * @returns the trigger plus, while open, the anchored panel.
 */
export function Menu({ trigger, open, defaultOpen = false, onOpenChange, placement = 'bottom-start', panelRef: externalPanelRef, children }: MenuProps): ReactNode {
  const anchorRef = useRef<HTMLSpanElement>(null)
  const innerPanelRef = useRef<HTMLDivElement>(null)
  const panelRef = externalPanelRef ?? innerPanelRef
  const menuId = useId()
  const [innerOpen, setInnerOpen] = useState(defaultOpen)
  const isOpen = open ?? innerOpen
  const [style, setStyle] = useState<CSSProperties>({ position: 'fixed', zIndex: 1000 })
  const setOpen = useCallback((next: boolean, restore = false): void => {
    if (open === undefined) setInnerOpen(next)
    onOpenChange?.(next)
    if (!next && restore) anchorRef.current?.querySelector<HTMLElement>('button')?.focus()
  }, [open, onOpenChange])
  const close = useCallback((): void => { setOpen(false, true) }, [setOpen])
  useOutsideClick(anchorRef, close, isOpen)
  useEscape(close, isOpen)
  useEffect(() => {
    if (!isOpen) return
    const place = (): void => {
      const triggerEl = anchorRef.current?.querySelector<HTMLElement>('button')
      if (triggerEl !== undefined && triggerEl !== null) setStyle(placeAnchoredPanel(triggerEl, panelRef.current, placement))
    }
    place()
    panelRef.current?.querySelector<HTMLElement>('[role="menuitem"]:not(:disabled)')?.focus()
    window.addEventListener('resize', place)
    window.addEventListener('scroll', place, true)
    return () => { window.removeEventListener('resize', place); window.removeEventListener('scroll', place, true) }
  }, [isOpen, placement])
  const onPanelKey = (event: KeyboardEvent<HTMLDivElement>): void => {
    const items = Array.from(panelRef.current?.querySelectorAll<HTMLElement>('[role="menuitem"]:not(:disabled)') ?? [])
    if (items.length === 0) return
    const index = items.indexOf(document.activeElement as HTMLElement)
    if (event.key === 'ArrowDown' || event.key === 'ArrowUp') {
      event.preventDefault()
      const next = event.key === 'ArrowDown'
        ? items[(index + 1 + items.length) % items.length]
        : items[(index - 1 + items.length) % items.length]
      next?.focus()
    } else if (event.key === 'Home') { event.preventDefault(); items[0]?.focus() } else if (event.key === 'End') { event.preventDefault(); items[items.length - 1]?.focus() }
  }
  const triggerEl = cloneElement<Record<string, unknown>>(trigger, {
    'aria-haspopup': 'menu',
    'aria-expanded': isOpen,
    'aria-controls': menuId,
    onClick: composeTriggerClick(trigger, () => { setOpen(!isOpen) }),
  })
  return (
    <span ref={anchorRef} style={{ display: 'inline-flex' }}>
      {triggerEl}
      {isOpen && (
        <MenuCloseContext.Provider value={close}>
          <div ref={panelRef} id={menuId} className="aaid-menu" role="menu" data-aaid-menu style={style} onKeyDown={onPanelKey}>
            {children}
          </div>
        </MenuCloseContext.Provider>
      )}
    </span>
  )
}

/** Props of {@link Popover}. */
export interface PopoverProps {
  /** The trigger element; gets `aria-haspopup="dialog"` injected. */
  readonly trigger: TriggerElement
  /** Controlled open state; omit for uncontrolled. */
  readonly open?: boolean
  /** Initial open state when uncontrolled. */
  readonly defaultOpen?: boolean
  /** Open-state change callback. */
  readonly onOpenChange?: (open: boolean) => void
  /** Panel placement (default `bottom-start`). */
  readonly placement?: AaidPlacement
  /** Accessible name of the dialog panel. */
  readonly label: string
  /** Panel content. */
  readonly children?: ReactNode
}

/**
 * Non-modal popover (`role="dialog"`): Escape/outside-click close, focus
 * restored to the trigger. For the context-meter popover and mode confirms.
 *
 * @param props - see {@link PopoverProps}.
 * @returns the trigger plus, while open, the anchored panel.
 */
export function Popover({ trigger, open, defaultOpen = false, onOpenChange, placement = 'bottom-start', label, children }: PopoverProps): ReactNode {
  const anchorRef = useRef<HTMLSpanElement>(null)
  const panelRef = useRef<HTMLDivElement>(null)
  const panelId = useId()
  const [innerOpen, setInnerOpen] = useState(defaultOpen)
  const isOpen = open ?? innerOpen
  const [style, setStyle] = useState<CSSProperties>({ position: 'fixed', zIndex: 1000 })
  const setOpen = useCallback((next: boolean, restore = false): void => {
    if (open === undefined) setInnerOpen(next)
    onOpenChange?.(next)
    if (!next && restore) anchorRef.current?.querySelector<HTMLElement>('button')?.focus()
  }, [open, onOpenChange])
  const close = useCallback((): void => { setOpen(false, true) }, [setOpen])
  useOutsideClick(anchorRef, close, isOpen)
  useEscape(close, isOpen)
  useEffect(() => {
    if (!isOpen) return
    const place = (): void => {
      const triggerEl = anchorRef.current?.querySelector<HTMLElement>('button')
      if (triggerEl !== undefined && triggerEl !== null) setStyle(placeAnchoredPanel(triggerEl, panelRef.current, placement))
    }
    place()
    window.addEventListener('resize', place)
    window.addEventListener('scroll', place, true)
    return () => { window.removeEventListener('resize', place); window.removeEventListener('scroll', place, true) }
  }, [isOpen, placement])
  const triggerEl = cloneElement<Record<string, unknown>>(trigger, {
    'aria-haspopup': 'dialog',
    'aria-expanded': isOpen,
    'aria-controls': panelId,
    onClick: composeTriggerClick(trigger, () => { setOpen(!isOpen) }),
  })
  return (
    <span ref={anchorRef} style={{ display: 'inline-flex' }}>
      {triggerEl}
      {isOpen && (
        <div ref={panelRef} id={panelId} className="aaid-menu aaid-popover" role="dialog" aria-label={label} data-aaid-popover style={style}>
          {children}
        </div>
      )}
    </span>
  )
}

/** Props of {@link Modal}. */
export interface ModalProps {
  /** Whether the modal is shown. */
  readonly open: boolean
  /** Close request (Escape, mask click, close button). */
  readonly onClose: () => void
  /** Dialog title; also the accessible name when `label` is unset. */
  readonly title?: string
  /** Accessible name override. */
  readonly label?: string
  /** Show the header close button (default true when a title is set). */
  readonly showClose?: boolean
  /** Footer content (action buttons right-aligned by the shell). */
  readonly footer?: ReactNode
  /** Body content. */
  readonly children?: ReactNode
}

/**
 * Modal dialog (`role="dialog"`, `aria-modal`): Escape/mask-click close,
 * initial focus into the dialog, focus restored on close.
 *
 * @param props - see {@link ModalProps}.
 * @returns the modal, or null while closed.
 */
export function Modal({ open, onClose, title, label, showClose, footer, children }: ModalProps): ReactNode {
  const closeVisible = showClose ?? title !== undefined
  return (
    <DshModal open={open} onClose={onClose} title={label ?? title ?? ''} headless backdropBlur>
      <div className="aaid-modal" role="dialog" aria-modal="true" aria-label={label ?? title} data-aaid-modal tabIndex={-1}>
        {(title !== undefined || closeVisible) && (
          <div className="aaid-modal-head">
            {title !== undefined && <h2 className="aaid-modal-title">{title}</h2>}
            {closeVisible && (
              <IconButton label="Close" onClick={onClose}>
                <CloseIcon width={14} height={14} />
              </IconButton>
            )}
          </div>
        )}
        <div className="aaid-modal-body">{children}</div>
        {footer !== undefined && <div className="aaid-modal-foot">{footer}</div>}
      </div>
    </DshModal>
  )
}

/** One option of {@link Segmented}. */
export interface SegmentedOption {
  /** Stable value. */
  readonly value: string
  /** Visible label. */
  readonly label: string
  /** Leading icon element. */
  readonly icon?: ReactNode
  /** Disabled state. */
  readonly disabled?: boolean
}

/** Props of {@link Segmented}. */
export interface SegmentedProps {
  /** Options to choose from. */
  readonly options: readonly SegmentedOption[]
  /** Controlled selected value. */
  readonly value?: string
  /** Initial selected value when uncontrolled. */
  readonly defaultValue?: string
  /** Selection callback. */
  readonly onChange?: (value: string) => void
  /** Accessible group label. */
  readonly 'aria-label': string
}

/**
 * Segmented radio group (behaviour, enabled-scope pickers).
 *
 * @param props - see {@link SegmentedProps}.
 * @returns the radiogroup.
 */
export function Segmented({ options, value, defaultValue, onChange, 'aria-label': ariaLabel }: SegmentedProps): ReactNode {
  const id = useId()
  const [inner, setInner] = useState(defaultValue ?? options[0]?.value ?? '')
  const selected = value ?? inner
  return (
    <div className="aaid-segmented" data-aaid-segmented>
      <DshSegmentedControl
        id={id}
        label={ariaLabel}
        value={selected}
        options={options.map((option) => ({
          value: option.value,
          label: option.label,
          ...(option.disabled === undefined ? {} : { disabled: option.disabled }),
        }))}
        onChange={(next) => { if (value === undefined) setInner(next); onChange?.(next) }}
      />
    </div>
  )
}

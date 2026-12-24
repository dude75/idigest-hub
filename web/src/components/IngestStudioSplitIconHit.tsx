import type { KeyboardEvent } from 'react'
import type { LucideIcon } from 'lucide-react'
import { cn } from '@/lib/utils'
import { ingestStudioHitSurfaceClassName } from './ingestStudioHitSurface'

type Side = {
  icon: LucideIcon
  label: string
  ariaLabel: string
  onClick: () => void
}

type Props = {
  left: Side
  right: Side
  disabled?: boolean
  className?: string
}

function SplitSide({ side, disabled }: { side: Side; disabled?: boolean }) {
  const Icon = side.icon

  function activate() {
    if (disabled) return
    side.onClick()
  }

  function onKeyDown(e: KeyboardEvent<HTMLDivElement>) {
    if (e.key === 'Enter' || e.key === ' ') {
      e.preventDefault()
      activate()
    }
  }

  return (
    <div
      role="button"
      tabIndex={disabled ? -1 : 0}
      className={cn('ingest-studio-split-icon-hit__side', disabled && 'ingest-studio-split-icon-hit__side--disabled')}
      aria-label={side.ariaLabel}
      aria-disabled={disabled || undefined}
      onClick={() => activate()}
      onKeyDown={onKeyDown}
    >
      <Icon className="ingest-studio-split-icon-hit__icon pointer-events-none" strokeWidth={1.25} aria-hidden="true" />
      <span className="ingest-studio-split-icon-hit__label pointer-events-none">{side.label}</span>
    </div>
  )
}

/** Two icon targets in one ingest studio hit surface (mic + meeting, etc.). */
export function IngestStudioSplitIconHit({ left, right, disabled, className }: Props) {
  return (
    <div
      className={cn(
        ingestStudioHitSurfaceClassName(),
        'ingest-studio-split-icon-hit',
        disabled && 'ingest-studio-split-icon-hit--disabled',
        className,
      )}
    >
      <SplitSide side={left} disabled={disabled} />
      <div role="presentation" aria-hidden className="ingest-studio-split-icon-hit__divider" />
      <SplitSide side={right} disabled={disabled} />
    </div>
  )
}
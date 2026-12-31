import { memo, useRef, useState, useEffect, useCallback, type MouseEvent, type CSSProperties, type RefObject } from 'react'

interface TruncatedTextProps {
  text: string
  className?: string
  /** Max width as CSS value (e.g. '180px', '100%', '12rem'). Omit to use parent width. */
  maxWidth?: string
  /** HTML tag to render. Defaults to 'span'. */
  as?: 'span' | 'p' | 'div'
  /** Truncate by characters before CSS width truncation. */
  maxChars?: number
  /** Allow double click to toggle marquee mode for long titles. */
  enableMarquee?: boolean
  /** Optional test id for interaction checks. */
  testId?: string
}

/**
 * Renders text with ellipsis truncation.
 * Uses native CSS truncation and a native title tooltip without measuring every
 * passive row. Marquee geometry is measured only while the user activates it.
 */
export const TruncatedText = memo(function TruncatedText({
  text,
  className = '',
  maxWidth,
  as: Tag = 'span',
  maxChars,
  enableMarquee = false,
  testId
}: TruncatedTextProps) {
  const ELLIPSIS = '\u2026'
  const ref = useRef<HTMLElement>(null)
  const lastClickDetailToggleAtRef = useRef(0)
  const lastPlainClickAtRef = useRef(0)
  const [isMarquee, setIsMarquee] = useState(false)
  const [marqueeDistance, setMarqueeDistance] = useState(0)

  const isCharTruncated = typeof maxChars === 'number' && text.length > maxChars
  const displayText = !isMarquee && isCharTruncated
    ? `${text.slice(0, maxChars)}${ELLIPSIS}`
    : text

  const isOverflowing = useCallback(() => {
    const el = ref.current
    return isCharTruncated || Boolean(el && el.scrollWidth > el.clientWidth)
  }, [isCharTruncated])

  useEffect(() => {
    if (!isMarquee) return
    const el = ref.current
    if (!el) return
    const updateDistance = () => {
      setMarqueeDistance(Math.max(0, el.scrollWidth - el.clientWidth))
    }
    updateDistance()
    if (typeof ResizeObserver === 'undefined') return
    const observer = new ResizeObserver(updateDistance)
    observer.observe(el)
    return () => observer.disconnect()
  }, [isMarquee, text])

  const toggleMarquee = useCallback((event: MouseEvent<HTMLElement>) => {
    if (!enableMarquee || (!isMarquee && !isOverflowing())) return false
    event.stopPropagation()
    setIsMarquee((current) => !current)
    return true
  }, [enableMarquee, isMarquee, isOverflowing])

  const handleClick = useCallback((event: MouseEvent<HTMLElement>) => {
    if (!enableMarquee || (!isMarquee && !isOverflowing())) return
    event.stopPropagation()
    const isSecondPlainClick = lastPlainClickAtRef.current > 0 && event.timeStamp - lastPlainClickAtRef.current <= 500
    if (event.detail !== 2 && !isSecondPlainClick) {
      lastPlainClickAtRef.current = event.timeStamp
      return
    }
    lastPlainClickAtRef.current = 0
    if (toggleMarquee(event)) {
      lastClickDetailToggleAtRef.current = event.timeStamp
    }
  }, [enableMarquee, isMarquee, isOverflowing, toggleMarquee])

  const handleDoubleClick = useCallback((event: MouseEvent<HTMLElement>) => {
    if (!enableMarquee || (!isMarquee && !isOverflowing())) return
    event.stopPropagation()
    if (Math.abs(event.timeStamp - lastClickDetailToggleAtRef.current) < 50) return
    toggleMarquee(event)
  }, [enableMarquee, isMarquee, isOverflowing, toggleMarquee])

  const style: CSSProperties & { '--truncated-text-marquee-distance'?: string } = {
    ...(maxWidth ? { maxWidth } : {}),
    ...(isMarquee ? { '--truncated-text-marquee-distance': `${marqueeDistance}px` } : {})
  }

  return (
    <Tag
      ref={ref as RefObject<never>}
      className={`block ${isMarquee ? 'overflow-hidden whitespace-nowrap' : 'truncate'} ${className}`}
      style={style}
      title={text}
      onClick={handleClick}
      onDoubleClick={handleDoubleClick}
      data-testid={testId}
      data-marquee-active={isMarquee ? 'true' : 'false'}
    >
      {isMarquee ? (
        <span className="truncated-text-marquee-track">
          {text}
        </span>
      ) : (
        displayText
      )}
    </Tag>
  )
})

import { useMediaQueryPreference } from './useMediaQueryPreference'

export function usePrefersReducedMotion(fallback = false): boolean {
  return useMediaQueryPreference('(prefers-reduced-motion: reduce)', fallback)
}

export function motionAwareScrollBehavior(): ScrollBehavior {
  const root = document.documentElement
  return root.dataset.motionLevel === 'reduced'
    || root.dataset.motionReduced === 'true'
    || root.dataset.a11yReducedMotion === 'true'
    || window.matchMedia?.('(prefers-reduced-motion: reduce)').matches
    ? 'auto'
    : 'smooth'
}

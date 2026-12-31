import devHubBrandMarkUrl from '../../../../resources/icon.svg'

type DevHubBrandMarkProps = {
  className?: string
  size?: number
}

export function DevHubBrandMark({ className, size = 24 }: DevHubBrandMarkProps): React.JSX.Element {
  return (
    <img
      src={devHubBrandMarkUrl}
      alt=""
      aria-hidden="true"
      data-brand="devhub-dh-sunrise"
      data-testid="devhub-brand-mark"
      width={size}
      height={size}
      className={className}
      draggable={false}
    />
  )
}

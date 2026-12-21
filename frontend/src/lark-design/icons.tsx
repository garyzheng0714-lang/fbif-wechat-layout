import type { CSSProperties, ReactElement, ReactNode, SVGProps } from 'react'

type IconStyle = CSSProperties & {
  '--lark-icon-trim-start'?: string
  '--lark-icon-trim-end'?: string
}

export interface IconProps extends SVGProps<SVGSVGElement> {
  size?: number | string
}

export type IconComponent = (props: IconProps) => ReactElement

function renderIcon(
  {
    size = 16,
    width,
    height,
    viewBox = '0 0 16 16',
    fill = 'none',
    stroke = 'currentColor',
    strokeWidth = 1.25,
    strokeLinecap = 'round',
    strokeLinejoin = 'round',
    style,
    'aria-hidden': ariaHidden,
    'aria-label': ariaLabel,
    'aria-labelledby': ariaLabelledBy,
    ...rest
  }: IconProps,
  slug: string,
  trimStart: string,
  trimEnd: string,
  body: ReactNode,
): ReactElement {
  const trimStyle: IconStyle = style
    ? { '--lark-icon-trim-start': trimStart, '--lark-icon-trim-end': trimEnd, ...style }
    : { '--lark-icon-trim-start': trimStart, '--lark-icon-trim-end': trimEnd }
  return (
    <svg
      xmlns="http://www.w3.org/2000/svg"
      width={width ?? size}
      height={height ?? size}
      viewBox={viewBox}
      fill={fill}
      stroke={stroke}
      strokeWidth={strokeWidth}
      strokeLinecap={strokeLinecap}
      strokeLinejoin={strokeLinejoin}
      aria-hidden={ariaHidden ?? (ariaLabel || ariaLabelledBy ? undefined : true)}
      aria-label={ariaLabel}
      aria-labelledby={ariaLabelledBy}
      {...rest}
      data-icon={slug}
      style={trimStyle}
    >
      {body}
    </svg>
  )
}

export function Alert(props: IconProps): ReactElement {
  return renderIcon(
    props,
    "alert",
    "-0.0779em",
    "-0.0779em",
    <g>
      <path d="M9.311 4.36 L13.012 11.022 C13.567 12.021 12.844 13.25 11.701 13.25 L4.299 13.25 C3.156 13.25 2.433 12.021 2.988 11.022 L6.689 4.36 C7.26 3.332 8.74 3.332 9.311 4.36 Z" />
      <line x1="8" y1="6.25" x2="8" y2="8.75" />
      <circle cx="8" cy="10.9" r="0.825" fill="currentColor" stroke="none" />
    </g>,
  )
}

export function AlertCircle(props: IconProps): ReactElement {
  return renderIcon(
    props,
    "alert-circle",
    "-0.0281em",
    "-0.0281em",
    <g>
      <circle cx="8" cy="8" r="6" />
      <line x1="8" y1="5.25" x2="8" y2="8.75" />
      <circle cx="8" cy="11.15" r="0.825" fill="currentColor" stroke="none" />
    </g>,
  )
}

export function AlignLeft(props: IconProps): ReactElement {
  return renderIcon(
    props,
    "align-left",
    "-0.0437em",
    "-0.0437em",
    <g>
      <line x1="2.25" y1="3.25" x2="13.75" y2="3.25" />
      <line x1="2.25" y1="6.375" x2="9.75" y2="6.375" />
      <line x1="2.25" y1="9.625" x2="13.75" y2="9.625" />
      <line x1="2.25" y1="12.75" x2="9.75" y2="12.75" />
    </g>,
  )
}

export function Anchor(props: IconProps): ReactElement {
  return renderIcon(
    props,
    "anchor",
    "-0.0437em",
    "-0.0437em",
    <g>
      <circle cx="8" cy="3.75" r="1.75" />
      <line x1="8" y1="5.5" x2="8" y2="14.25" />
      <path d="M4.5 8.5 H2.25 A5.75 5.75 0 0 0 13.75 8.5 H11.5" />
    </g>,
  )
}

export function ArrowCircleUp(props: IconProps): ReactElement {
  return renderIcon(
    props,
    "arrow-circle-up",
    "-0.0281em",
    "-0.0281em",
    <g transform="rotate(-90 8 8)">
      <circle cx="8" cy="8" r="6" />
      <line x1="5" y1="8" x2="11" y2="8" />
      <path d="M8.75 5.75 L11 8 L8.75 10.25" />
    </g>,
  )
}

export function ArrowDown(props: IconProps): ReactElement {
  return renderIcon(
    props,
    "arrow-down",
    "-0.1062em",
    "-0.1062em",
    <g transform="rotate(90 8 8)">
      <line x1="2.75" y1="8" x2="13.25" y2="8" />
      <path d="M8.5 3.25 L13.25 8 L8.5 12.75" />
    </g>,
  )
}

export function ArrowLeft(props: IconProps): ReactElement {
  return renderIcon(
    props,
    "arrow-left",
    "-0.0750em",
    "-0.0750em",
    <g transform="rotate(180 8 8)">
      <line x1="2.75" y1="8" x2="13.25" y2="8" />
      <path d="M8.5 3.25 L13.25 8 L8.5 12.75" />
    </g>,
  )
}

export function ArrowLeftRight(props: IconProps): ReactElement {
  return renderIcon(
    props,
    "arrow-left-right",
    "-0.0594em",
    "-0.0594em",
    <g>
      <line x1="2.5" y1="8" x2="13.5" y2="8" />
      <path d="M5.75 4.75 L2.5 8 L5.75 11.25" />
      <path d="M10.25 4.75 L13.5 8 L10.25 11.25" />
    </g>,
  )
}

export function ArrowRight(props: IconProps): ReactElement {
  return renderIcon(
    props,
    "arrow-right",
    "-0.0750em",
    "-0.0750em",
    <g>
      <line x1="2.75" y1="8" x2="13.25" y2="8" />
      <path d="M8.5 3.25 L13.25 8 L8.5 12.75" />
    </g>,
  )
}

export function ArrowUp(props: IconProps): ReactElement {
  return renderIcon(
    props,
    "arrow-up",
    "-0.1062em",
    "-0.1062em",
    <g transform="rotate(-90 8 8)">
      <line x1="2.75" y1="8" x2="13.25" y2="8" />
      <path d="M8.5 3.25 L13.25 8 L8.5 12.75" />
    </g>,
  )
}

export function ArrowUpRight(props: IconProps): ReactElement {
  return renderIcon(
    props,
    "arrow-up-right",
    "-0.1219em",
    "-0.1219em",
    <g>
      <line x1="3.5" y1="12.5" x2="12.5" y2="3.5" />
      <path d="M6 3.5 L12.5 3.5 L12.5 10" />
    </g>,
  )
}

export function AtSign(props: IconProps): ReactElement {
  return renderIcon(
    props,
    "at-sign",
    "-0.0281em",
    "-0.0281em",
    <g>
      <circle cx="8" cy="8" r="2.5" />
      <path d="M10.5 8 V9 A1.75 1.75 0 0 0 14 9 V8 A6 6 0 1 0 11.6 12.8" />
    </g>,
  )
}

export function BadgeCheck(props: IconProps): ReactElement {
  return renderIcon(
    props,
    "badge-check",
    "-0.0360em",
    "-0.0361em",
    <g>
      <path d="M8.778 2.413 L9.618 3.129 C9.81 3.292 10.049 3.391 10.301 3.412 L11.4 3.499 C11.987 3.546 12.454 4.013 12.501 4.6 L12.588 5.699 C12.609 5.951 12.708 6.19 12.871 6.382 L13.587 7.222 C13.969 7.67 13.969 8.33 13.587 8.778 L12.871 9.618 C12.708 9.81 12.609 10.049 12.588 10.301 L12.501 11.4 C12.454 11.987 11.987 12.454 11.4 12.501 L10.301 12.588 C10.049 12.609 9.81 12.708 9.618 12.871 L8.778 13.587 C8.33 13.969 7.67 13.969 7.222 13.587 L6.382 12.871 C6.19 12.708 5.951 12.609 5.699 12.588 L4.6 12.501 C4.013 12.454 3.546 11.987 3.499 11.4 L3.412 10.301 C3.391 10.049 3.292 9.81 3.129 9.618 L2.413 8.778 C2.031 8.33 2.031 7.67 2.413 7.222 L3.129 6.382 C3.292 6.19 3.391 5.951 3.412 5.699 L3.499 4.6 C3.546 4.013 4.013 3.546 4.6 3.499 L5.699 3.412 C5.951 3.391 6.19 3.292 6.382 3.129 L7.222 2.413 C7.67 2.031 8.33 2.031 8.778 2.413 Z" />
      <path d="M5.5 8.25 L7.25 10 L10.5 6.5" />
    </g>,
  )
}

export function BadgeSeal(props: IconProps): ReactElement {
  return renderIcon(
    props,
    "badge-seal",
    "-0.0314em",
    "-0.0314em",
    <g>
      <path d="M8.692 2.291 L8.983 2.518 C9.24 2.719 9.567 2.807 9.889 2.761 L10.255 2.71 C10.766 2.638 11.261 2.923 11.454 3.402 L11.592 3.744 C11.714 4.046 11.954 4.286 12.256 4.408 L12.598 4.546 C13.077 4.739 13.362 5.234 13.29 5.745 L13.239 6.111 C13.193 6.433 13.281 6.76 13.482 7.017 L13.709 7.308 C14.027 7.714 14.027 8.286 13.709 8.692 L13.482 8.983 C13.281 9.24 13.193 9.567 13.239 9.889 L13.29 10.255 C13.362 10.766 13.077 11.261 12.598 11.454 L12.256 11.592 C11.954 11.714 11.714 11.954 11.592 12.256 L11.454 12.598 C11.261 13.077 10.766 13.362 10.255 13.29 L9.889 13.239 C9.567 13.193 9.24 13.281 8.983 13.482 L8.692 13.709 C8.286 14.027 7.714 14.027 7.308 13.709 L7.017 13.482 C6.76 13.281 6.433 13.193 6.111 13.239 L5.745 13.29 C5.234 13.362 4.739 13.077 4.546 12.598 L4.408 12.256 C4.286 11.954 4.046 11.714 3.744 11.592 L3.402 11.454 C2.923 11.261 2.638 10.766 2.71 10.255 L2.761 9.889 C2.807 9.567 2.719 9.24 2.518 8.983 L2.291 8.692 C1.973 8.286 1.973 7.714 2.291 7.308 L2.518 7.017 C2.719 6.76 2.807 6.433 2.761 6.111 L2.71 5.745 C2.638 5.234 2.923 4.739 3.402 4.546 L3.744 4.408 C4.046 4.286 4.286 4.046 4.408 3.744 L4.546 3.402 C4.739 2.923 5.234 2.638 5.745 2.71 L6.111 2.761 C6.433 2.807 6.76 2.719 7.017 2.518 L7.308 2.291 C7.714 1.973 8.286 1.973 8.692 2.291 Z" />
    </g>,
  )
}

export function Bank(props: IconProps): ReactElement {
  return renderIcon(
    props,
    "bank",
    "-0.0281em",
    "-0.0281em",
    <g>
      <path d="M4.556 4.259 L7.597 2.485 C7.846 2.34 8.154 2.34 8.403 2.485 L11.444 4.259 C12.149 4.67 11.857 5.75 11.041 5.75 L4.959 5.75 C4.143 5.75 3.851 4.67 4.556 4.259 Z" />
      <path d="M4.5 8.25 V11.25 M8 8.25 V11.25 M11.5 8.25 V11.25" />
      <line x1="2" y1="13.75" x2="14" y2="13.75" />
    </g>,
  )
}

export function BarChart(props: IconProps): ReactElement {
  return renderIcon(
    props,
    "bar-chart",
    "-0.0437em",
    "-0.0437em",
    <g>
      <rect x="2.25" y="8.5" width="2" height="5" rx="0.6" />
      <rect x="7" y="2.5" width="2" height="11" rx="0.6" />
      <rect x="11.75" y="5.5" width="2" height="8" rx="0.6" />
    </g>,
  )
}

export function Bell(props: IconProps): ReactElement {
  return renderIcon(
    props,
    "bell",
    "-0.0750em",
    "-0.0750em",
    <g>
      <path d="M3.75 10.75 V6.5 A4.25 4.25 0 0 1 12.25 6.5 V10.75 L13.25 11.75 H2.75 Z" />
      <line x1="6.5" y1="13.75" x2="9.5" y2="13.75" />
    </g>,
  )
}

export function BellRing(props: IconProps): ReactElement {
  return renderIcon(
    props,
    "bell-ring",
    "-0.0106em",
    "-0.0106em",
    <g>
      <path d="M3.75 10.75 V6.5 A4.25 4.25 0 0 1 12.25 6.5 V10.75 L13.25 11.75 H2.75 Z" />
      <line x1="6.5" y1="13.75" x2="9.5" y2="13.75" />
      <path d="M1.72 4.82 A6.5 6.5 0 0 1 3.02 2.32" />
      <path d="M12.98 2.32 A6.5 6.5 0 0 1 14.28 4.82" />
    </g>,
  )
}

export function Bolt(props: IconProps): ReactElement {
  return renderIcon(
    props,
    "bolt",
    "-0.0974em",
    "-0.0974em",
    <g>
      <path d="M8.772 2.336 L3.183 8.753 C3.014 8.947 3.152 9.25 3.409 9.25 L7.137 9.25 C7.326 9.25 7.467 9.421 7.432 9.606 L6.708 13.41 C6.65 13.711 7.027 13.895 7.228 13.664 L12.817 7.247 C12.986 7.053 12.848 6.75 12.591 6.75 L8.863 6.75 C8.674 6.75 8.533 6.579 8.568 6.394 L9.292 2.59 C9.35 2.289 8.973 2.105 8.772 2.336 Z" />
    </g>,
  )
}

export function BookOpen(props: IconProps): ReactElement {
  return renderIcon(
    props,
    "book-open",
    "-0.0281em",
    "-0.0281em",
    <g>
      <path d="M8 4 C6.5 3 4.5 2.75 2 2.75 V12.25 C4.5 12.25 6.5 12.5 8 13.5 C9.5 12.5 11.5 12.25 14 12.25 V2.75 C11.5 2.75 9.5 3 8 4 Z" />
      <line x1="8" y1="4" x2="8" y2="13.5" />
    </g>,
  )
}

export function BookOpenText(props: IconProps): ReactElement {
  return renderIcon(
    props,
    "book-open-text",
    "-0.0281em",
    "-0.0281em",
    <g>
      <path d="M8 4 C6.5 3 4.5 2.75 2 2.75 V12.25 C4.5 12.25 6.5 12.5 8 13.5 C9.5 12.5 11.5 12.25 14 12.25 V2.75 C11.5 2.75 9.5 3 8 4 Z" />
      <line x1="4.25" y1="6.5" x2="6.5" y2="6.5" />
      <line x1="4.25" y1="9.5" x2="6.5" y2="9.5" />
      <line x1="9.5" y1="6.5" x2="11.75" y2="6.5" />
      <line x1="9.5" y1="9.5" x2="11.75" y2="9.5" />
    </g>,
  )
}

export function Bookmark(props: IconProps): ReactElement {
  return renderIcon(
    props,
    "bookmark",
    "-0.1375em",
    "-0.1375em",
    <g>
      <path d="M5.75 2.25 L10.25 2.25 C11.355 2.25 12.25 3.145 12.25 4.25 L12.25 13.75 L8 10.5 L3.75 13.75 L3.75 4.25 C3.75 3.145 4.645 2.25 5.75 2.25 Z" />
    </g>,
  )
}

export function Box(props: IconProps): ReactElement {
  return renderIcon(
    props,
    "box",
    "-0.0437em",
    "-0.0437em",
    <g>
      <path d="M8.37 1.943 L13.32 4.526 C13.584 4.664 13.75 4.937 13.75 5.235 L13.75 10.765 C13.75 11.063 13.584 11.336 13.32 11.474 L8.37 14.057 C8.138 14.178 7.862 14.178 7.63 14.057 L2.68 11.474 C2.416 11.336 2.25 11.063 2.25 10.765 L2.25 5.235 C2.25 4.937 2.416 4.664 2.68 4.526 L7.63 1.943 C7.862 1.822 8.138 1.822 8.37 1.943 Z" />
      <path d="M2.382 4.819 L8 7.75 L13.618 4.819" />
      <line x1="8" y1="7.75" x2="8" y2="14.125" />
    </g>,
  )
}

export function Briefcase(props: IconProps): ReactElement {
  return renderIcon(
    props,
    "briefcase",
    "-0.0125em",
    "-0.0125em",
    <g>
      <rect x="1.75" y="4.75" width="12.5" height="8.75" rx="2" />
      <path d="M5.75 4.75 L5.75 3.5 C5.75 2.948 6.198 2.5 6.75 2.5 L9.25 2.5 C9.802 2.5 10.25 2.948 10.25 3.5 L10.25 4.75" />
      <line x1="1.75" y1="8.75" x2="14.25" y2="8.75" />
    </g>,
  )
}

export function Browser(props: IconProps): ReactElement {
  return renderIcon(
    props,
    "browser",
    "-0.0437em",
    "-0.0437em",
    <g>
      <rect x="2.25" y="2.75" width="11.5" height="10.5" rx="2" />
      <line x1="2.25" y1="7.25" x2="13.75" y2="7.25" />
      <circle cx="4.75" cy="5" r="0.825" fill="currentColor" stroke="none" />
      <line x1="7.5" y1="5" x2="11.25" y2="5" />
    </g>,
  )
}

export function Building(props: IconProps): ReactElement {
  return renderIcon(
    props,
    "building",
    "-0.0906em",
    "-0.0906em",
    <g>
      <rect x="3" y="2" width="10" height="12" rx="2" />
      <path d="M5.75 5 H7 M9 5 H10.25 M5.75 8 H7 M9 8 H10.25" />
      <path d="M6.5 14 L6.5 11.8 C6.5 11.358 6.858 11 7.3 11 L8.7 11 C9.142 11 9.5 11.358 9.5 11.8 L9.5 14" />
    </g>,
  )
}

export function Calendar(props: IconProps): ReactElement {
  return renderIcon(
    props,
    "calendar",
    "-0.0437em",
    "-0.0437em",
    <g>
      <rect x="2.25" y="3.25" width="11.5" height="10.5" rx="2" />
      <line x1="5.5" y1="1.75" x2="5.5" y2="4.5" />
      <line x1="10.5" y1="1.75" x2="10.5" y2="4.5" />
      <line x1="2.25" y1="7" x2="13.75" y2="7" />
    </g>,
  )
}

export function Check(props: IconProps): ReactElement {
  return renderIcon(
    props,
    "check",
    "-0.0750em",
    "-0.0750em",
    <g>
      <path d="M2.75 8.5 L6.25 12 L13.25 4.5" />
    </g>,
  )
}

export function CheckboxChecked(props: IconProps): ReactElement {
  return renderIcon(
    props,
    "checkbox-checked",
    "-0.1062em",
    "-0.1062em",
    <g>
      <rect x="3.25" y="3.25" width="9.5" height="9.5" rx="1" />
      <path d="M5.5 8.25 L7.25 10 L10.5 6.5" />
    </g>,
  )
}

export function ChevronDown(props: IconProps): ReactElement {
  return renderIcon(
    props,
    "chevron-down",
    "-0.1375em",
    "-0.1375em",
    <g transform="rotate(90 8 8)">
      <path d="M5.875 3.75 L10.125 8 L5.875 12.25" />
    </g>,
  )
}

export function ChevronLeft(props: IconProps): ReactElement {
  return renderIcon(
    props,
    "chevron-left",
    "-0.2703em",
    "-0.2703em",
    <g transform="rotate(180 8 8)">
      <path d="M5.875 3.75 L10.125 8 L5.875 12.25" />
    </g>,
  )
}

export function ChevronRight(props: IconProps): ReactElement {
  return renderIcon(
    props,
    "chevron-right",
    "-0.2703em",
    "-0.2703em",
    <g>
      <path d="M5.875 3.75 L10.125 8 L5.875 12.25" />
    </g>,
  )
}

export function ChevronSquareDown(props: IconProps): ReactElement {
  return renderIcon(
    props,
    "chevron-square-down",
    "-0.0437em",
    "-0.0437em",
    <g transform="rotate(90 8 8)">
      <rect x="2.25" y="2.25" width="11.5" height="11.5" rx="2" />
      <path d="M6.875 5.25 L9.625 8 L6.875 10.75" />
    </g>,
  )
}

export function ChevronUp(props: IconProps): ReactElement {
  return renderIcon(
    props,
    "chevron-up",
    "-0.1375em",
    "-0.1375em",
    <g transform="rotate(-90 8 8)">
      <path d="M5.875 3.75 L10.125 8 L5.875 12.25" />
    </g>,
  )
}

export function ChevronsDown(props: IconProps): ReactElement {
  return renderIcon(
    props,
    "chevrons-down",
    "-0.1844em",
    "-0.1844em",
    <g transform="rotate(90 8 8)">
      <path d="M3.75 4.5 L7.25 8 L3.75 11.5" />
      <path d="M8.75 4.5 L12.25 8 L8.75 11.5" />
    </g>,
  )
}

export function ChevronsLeft(props: IconProps): ReactElement {
  return renderIcon(
    props,
    "chevrons-left",
    "-0.1375em",
    "-0.1375em",
    <g transform="rotate(180 8 8)">
      <path d="M3.75 4.5 L7.25 8 L3.75 11.5" />
      <path d="M8.75 4.5 L12.25 8 L8.75 11.5" />
    </g>,
  )
}

export function ChevronsLeftRight(props: IconProps): ReactElement {
  return renderIcon(
    props,
    "chevrons-left-right",
    "-0.0750em",
    "-0.0750em",
    <g transform="rotate(90 8 8)">
      <path d="M4.75 6 L8 2.75 L11.25 6" />
      <path d="M4.75 10 L8 13.25 L11.25 10" />
    </g>,
  )
}

export function ChevronsRight(props: IconProps): ReactElement {
  return renderIcon(
    props,
    "chevrons-right",
    "-0.1375em",
    "-0.1375em",
    <g>
      <path d="M3.75 4.5 L7.25 8 L3.75 11.5" />
      <path d="M8.75 4.5 L12.25 8 L8.75 11.5" />
    </g>,
  )
}

export function ChevronsUp(props: IconProps): ReactElement {
  return renderIcon(
    props,
    "chevrons-up",
    "-0.1844em",
    "-0.1844em",
    <g transform="rotate(-90 8 8)">
      <path d="M3.75 4.5 L7.25 8 L3.75 11.5" />
      <path d="M8.75 4.5 L12.25 8 L8.75 11.5" />
    </g>,
  )
}

export function ChevronsUpDown(props: IconProps): ReactElement {
  return renderIcon(
    props,
    "chevrons-up-down",
    "-0.2000em",
    "-0.2000em",
    <g>
      <path d="M4.75 6 L8 2.75 L11.25 6" />
      <path d="M4.75 10 L8 13.25 L11.25 10" />
    </g>,
  )
}

export function CircleCheck(props: IconProps): ReactElement {
  return renderIcon(
    props,
    "circle-check",
    "-0.0281em",
    "-0.0281em",
    <g>
      <circle cx="8" cy="8" r="6" />
      <path d="M5.25 8.25 L7.25 10.25 L10.75 6.25" />
    </g>,
  )
}

export function Click(props: IconProps): ReactElement {
  return renderIcon(
    props,
    "click",
    "-0.0281em",
    "-0.0982em",
    <g>
      <path d="M7.516 6.74 L12.496 8.668 C13.014 8.869 13.005 9.605 12.481 9.792 L10.768 10.404 C10.598 10.465 10.465 10.598 10.404 10.768 L9.792 12.481 C9.605 13.005 8.869 13.014 8.668 12.496 L6.74 7.516 C6.552 7.03 7.03 6.552 7.516 6.74 Z" />
      <line x1="6.25" y1="3.5" x2="6.25" y2="2" />
      <line x1="3.5" y1="6.25" x2="2" y2="6.25" />
      <line x1="4.3" y1="4.3" x2="3.25" y2="3.25" />
    </g>,
  )
}

export function ClipboardCheck(props: IconProps): ReactElement {
  return renderIcon(
    props,
    "clipboard-check",
    "-0.0906em",
    "-0.0906em",
    <g>
      <path d="M5.75 3 L4.375 3 C3.616 3 3 3.616 3 4.375 L3 12 C3 13.105 3.895 14 5 14 L11 14 C12.105 14 13 13.105 13 12 L13 4.375 C13 3.616 12.384 3 11.625 3 L10.25 3" />
      <rect x="5.75" y="1.75" width="4.5" height="2.5" rx="0.8" />
      <path d="M5.5 9.25 L7.25 11 L10.5 7.5" />
    </g>,
  )
}

export function ClipboardList(props: IconProps): ReactElement {
  return renderIcon(
    props,
    "clipboard-list",
    "-0.0906em",
    "-0.0906em",
    <g>
      <path d="M5.75 3 L4.375 3 C3.616 3 3 3.616 3 4.375 L3 12 C3 13.105 3.895 14 5 14 L11 14 C12.105 14 13 13.105 13 12 L13 4.375 C13 3.616 12.384 3 11.625 3 L10.25 3" />
      <rect x="5.75" y="1.75" width="4.5" height="2.5" rx="0.8" />
      <circle cx="5.5" cy="7.5" r="0.825" fill="currentColor" stroke="none" />
      <line x1="7.75" y1="7.5" x2="10.5" y2="7.5" />
      <circle cx="5.5" cy="10.75" r="0.825" fill="currentColor" stroke="none" />
      <line x1="7.75" y1="10.75" x2="10.5" y2="10.75" />
    </g>,
  )
}

export function Clock(props: IconProps): ReactElement {
  return renderIcon(
    props,
    "clock",
    "-0.0281em",
    "-0.0281em",
    <g>
      <circle cx="8" cy="8" r="6" />
      <path d="M8 4.75 L8 8 L10.5 9.5" />
    </g>,
  )
}

export function Close(props: IconProps): ReactElement {
  return renderIcon(
    props,
    "close",
    "-0.1375em",
    "-0.1375em",
    <g>
      <line x1="3.75" y1="3.75" x2="12.25" y2="12.25" />
      <line x1="12.25" y1="3.75" x2="3.75" y2="12.25" />
    </g>,
  )
}

export function CloudCheck(props: IconProps): ReactElement {
  return renderIcon(
    props,
    "cloud-check",
    "-0.0201em",
    "-0.0281em",
    <g>
      <path d="M4.75 12.5 A2.75 2.75 0 0 1 4.5 7 A3.5 3.5 0 0 1 11 6.5 A3 3 0 0 1 11 12.5 Z" />
      <path d="M5.75 9 L7.25 10.5 L10 7.75" />
    </g>,
  )
}

export function CloudUpload(props: IconProps): ReactElement {
  return renderIcon(
    props,
    "cloud-upload",
    "-0.0201em",
    "-0.0281em",
    <g>
      <path d="M4.092 9.951 A2.753 2.753 0 0 1 4.5 4.5 A3.5 3.5 0 0 1 11 4 A3 3 0 0 1 11.918 9.856" />
      <line x1="8" y1="14" x2="8" y2="6.5" />
      <path d="M5.75 8.75 L8 6.5 L10.25 8.75" />
    </g>,
  )
}

export function Code(props: IconProps): ReactElement {
  return renderIcon(
    props,
    "code",
    "-0.0125em",
    "-0.0125em",
    <g>
      <path d="M5.25 4 L1.75 8 L5.25 12" />
      <path d="M10.75 4 L14.25 8 L10.75 12" />
      <line x1="9.25" y1="2.75" x2="6.75" y2="13.25" />
    </g>,
  )
}

export function Columns2(props: IconProps): ReactElement {
  return renderIcon(
    props,
    "columns-2",
    "-0.0437em",
    "-0.0437em",
    <g>
      <line x1="2.25" y1="3.25" x2="6.75" y2="3.25" />
      <line x1="9.25" y1="3.25" x2="13.75" y2="3.25" />
      <line x1="2.25" y1="6.375" x2="6.75" y2="6.375" />
      <line x1="9.25" y1="6.375" x2="13.75" y2="6.375" />
      <line x1="2.25" y1="9.625" x2="6.75" y2="9.625" />
      <line x1="9.25" y1="9.625" x2="13.75" y2="9.625" />
      <line x1="2.25" y1="12.75" x2="6.75" y2="12.75" />
      <line x1="9.25" y1="12.75" x2="13.75" y2="12.75" />
    </g>,
  )
}

export function Columns3(props: IconProps): ReactElement {
  return renderIcon(
    props,
    "columns-3",
    "-0.0437em",
    "-0.0437em",
    <g>
      <rect x="2.25" y="2.75" width="11.5" height="10.5" rx="2" />
      <line x1="6" y1="2.75" x2="6" y2="13.25" />
      <line x1="10" y1="2.75" x2="10" y2="13.25" />
    </g>,
  )
}

export function Command(props: IconProps): ReactElement {
  return renderIcon(
    props,
    "command",
    "-0.0437em",
    "-0.0437em",
    <g>
      <path d="M9.75 4.25 V11.75 A2 2 0 1 0 11.75 9.75 H4.25 A2 2 0 1 0 6.25 11.75 V4.25 A2 2 0 1 0 4.25 6.25 H11.75 A2 2 0 1 0 9.75 4.25" />
    </g>,
  )
}

export function Compass(props: IconProps): ReactElement {
  return renderIcon(
    props,
    "compass",
    "-0.0281em",
    "-0.0281em",
    <g>
      <circle cx="8" cy="8" r="6" />
      <path d="M10.106 6.419 L9.063 8.853 C9.023 8.947 8.947 9.023 8.853 9.063 L6.419 10.106 C6.087 10.248 5.752 9.913 5.894 9.581 L6.937 7.147 C6.977 7.053 7.053 6.977 7.147 6.937 L9.581 5.894 C9.913 5.752 10.248 6.087 10.106 6.419 Z" />
    </g>,
  )
}

export function Component(props: IconProps): ReactElement {
  return renderIcon(
    props,
    "component",
    "-0.0281em",
    "-0.0280em",
    <g>
      <path d="M8.424 2.174 L9.576 3.326 C9.81 3.56 9.81 3.94 9.576 4.174 L8.424 5.326 C8.19 5.56 7.81 5.56 7.576 5.326 L6.424 4.174 C6.19 3.94 6.19 3.56 6.424 3.326 L7.576 2.174 C7.81 1.94 8.19 1.94 8.424 2.174 Z" />
      <path d="M12.674 6.424 L13.826 7.576 C14.06 7.81 14.06 8.19 13.826 8.424 L12.674 9.576 C12.44 9.81 12.06 9.81 11.826 9.576 L10.674 8.424 C10.44 8.19 10.44 7.81 10.674 7.576 L11.826 6.424 C12.06 6.19 12.44 6.19 12.674 6.424 Z" />
      <path d="M8.424 10.674 L9.576 11.826 C9.81 12.06 9.81 12.44 9.576 12.674 L8.424 13.826 C8.19 14.06 7.81 14.06 7.576 13.826 L6.424 12.674 C6.19 12.44 6.19 12.06 6.424 11.826 L7.576 10.674 C7.81 10.44 8.19 10.44 8.424 10.674 Z" />
      <path d="M4.174 6.424 L5.326 7.576 C5.56 7.81 5.56 8.19 5.326 8.424 L4.174 9.576 C3.94 9.81 3.56 9.81 3.326 9.576 L2.174 8.424 C1.94 8.19 1.94 7.81 2.174 7.576 L3.326 6.424 C3.56 6.19 3.94 6.19 4.174 6.424 Z" />
    </g>,
  )
}

export function Contact(props: IconProps): ReactElement {
  return renderIcon(
    props,
    "contact",
    "-0.0125em",
    "-0.0125em",
    <g>
      <rect x="1.75" y="3" width="12.5" height="10" rx="2" />
      <circle cx="5.75" cy="7" r="1.5" />
      <path d="M3.5 11 C3.8 9.9 4.7 9.25 5.75 9.25 C6.8 9.25 7.7 9.9 8 11" />
      <line x1="9.75" y1="6.5" x2="12.25" y2="6.5" />
      <line x1="9.75" y1="9.25" x2="12.25" y2="9.25" />
    </g>,
  )
}

export function Copy(props: IconProps): ReactElement {
  return renderIcon(
    props,
    "copy",
    "-0.0437em",
    "-0.0437em",
    <g>
      <rect x="5.25" y="5.25" width="8.5" height="8.5" rx="2" />
      <path d="M3.5 10.75 L2.875 10.75 C2.53 10.75 2.25 10.47 2.25 10.125 L2.25 4.25 C2.25 3.145 3.145 2.25 4.25 2.25 L10.125 2.25 C10.47 2.25 10.75 2.53 10.75 2.875 L10.75 3.5" />
    </g>,
  )
}

export function CornerDownRight(props: IconProps): ReactElement {
  return renderIcon(
    props,
    "corner-down-right",
    "-0.0906em",
    "-0.0750em",
    <g transform="rotate(180 8 8)">
      <path d="M13 13.25 L13 8.5 C13 7.119 11.881 6 10.5 6 L2.75 6" />
      <path d="M6 9.25 L2.75 6 L6 2.75" />
    </g>,
  )
}

export function CreditCard(props: IconProps): ReactElement {
  return renderIcon(
    props,
    "credit-card",
    "-0.0125em",
    "-0.0125em",
    <g>
      <rect x="1.75" y="3.25" width="12.5" height="9.5" rx="2" />
      <line x1="1.75" y1="6.5" x2="14.25" y2="6.5" />
      <line x1="4" y1="10" x2="6.5" y2="10" />
    </g>,
  )
}

export function Diamond(props: IconProps): ReactElement {
  return renderIcon(
    props,
    "diamond",
    "-0.0379em",
    "-0.0379em",
    <g>
      <path d="M4.809 2.75 L11.191 2.75 C11.385 2.75 11.567 2.844 11.679 3.001 L13.732 5.874 C13.89 6.096 13.879 6.396 13.706 6.606 L8.462 12.941 C8.222 13.231 7.778 13.231 7.538 12.941 L2.294 6.606 C2.121 6.396 2.11 6.096 2.268 5.874 L4.321 3.001 C4.433 2.844 4.615 2.75 4.809 2.75 Z" />
      <line x1="2.171" y1="6.25" x2="13.829" y2="6.25" />
      <path d="M6 2.75 L5.5 6.25 L8 13.25 L10.5 6.25 L10 2.75" />
    </g>,
  )
}

export function DistributeHorizontal(props: IconProps): ReactElement {
  return renderIcon(
    props,
    "distribute-horizontal",
    "-0.0281em",
    "-0.0281em",
    <g>
      <line x1="2" y1="1.75" x2="2" y2="14.25" />
      <line x1="14" y1="1.75" x2="14" y2="14.25" />
      <line x1="6" y1="4.5" x2="6" y2="11.5" />
      <line x1="10" y1="4.5" x2="10" y2="11.5" />
    </g>,
  )
}

export function Download(props: IconProps): ReactElement {
  return renderIcon(
    props,
    "download",
    "-0.0594em",
    "-0.0594em",
    <g>
      <line x1="8" y1="2.25" x2="8" y2="9.25" />
      <path d="M4.75 6 L8 9.25 L11.25 6" />
      <path d="M2.5 10.5 L2.5 12 C2.5 12.828 3.172 13.5 4 13.5 L12 13.5 C12.828 13.5 13.5 12.828 13.5 12 L13.5 10.5" />
    </g>,
  )
}

export function Edit(props: IconProps): ReactElement {
  return renderIcon(
    props,
    "edit",
    "-0.0594em",
    "-0.1009em",
    <g>
      <path d="M10.957 3.457 L12.543 5.043 C12.933 5.433 12.933 6.067 12.543 6.457 L5.793 13.207 C5.605 13.395 5.351 13.5 5.086 13.5 L2.5 13.5 L2.5 10.914 C2.5 10.649 2.605 10.395 2.793 10.207 L9.543 3.457 C9.933 3.067 10.567 3.067 10.957 3.457 Z" />
      <line x1="8.75" y1="4.25" x2="11.75" y2="7.25" />
    </g>,
  )
}

export function ExternalLink(props: IconProps): ReactElement {
  return renderIcon(
    props,
    "external-link",
    "-0.0750em",
    "-0.0750em",
    <g>
      <path d="M7 2.75 L4.75 2.75 C3.645 2.75 2.75 3.645 2.75 4.75 L2.75 11.25 C2.75 12.355 3.645 13.25 4.75 13.25 L11.25 13.25 C12.355 13.25 13.25 12.355 13.25 11.25 L13.25 9" />
      <line x1="7.5" y1="8.5" x2="13.25" y2="2.75" />
      <path d="M9.25 2.75 L13.25 2.75 L13.25 6.75" />
    </g>,
  )
}

export function Eye(props: IconProps): ReactElement {
  return renderIcon(
    props,
    "eye",
    "-0.0281em",
    "-0.0281em",
    <g>
      <path d="M2 8 C3.4 5.2 5.6 3.75 8 3.75 C10.4 3.75 12.6 5.2 14 8 C12.6 10.8 10.4 12.25 8 12.25 C5.6 12.25 3.4 10.8 2 8 Z" />
      <circle cx="8" cy="8" r="2.25" />
    </g>,
  )
}

export function EyeOff(props: IconProps): ReactElement {
  return renderIcon(
    props,
    "eye-off",
    "-0.0281em",
    "-0.0281em",
    <g>
      <path d="M6.908 3.853 C7.266 3.784 7.63 3.75 8 3.75 C10.4 3.75 12.6 5.2 14 8 C13.676 8.648 13.309 9.224 12.906 9.727 M9.092 12.147 C8.734 12.216 8.37 12.25 8 12.25 C5.6 12.25 3.4 10.8 2 8 C2.324 7.352 2.691 6.776 3.094 6.273" />
      <path d="M7.336 10.15 A2.25 2.25 0 0 1 5.85 8.664 M8.664 5.85 A2.25 2.25 0 0 1 10.15 7.336" />
      <line x1="2.75" y1="2.75" x2="13.25" y2="13.25" />
    </g>,
  )
}

export function File(props: IconProps): ReactElement {
  return renderIcon(
    props,
    "file",
    "-0.1062em",
    "-0.1062em",
    <g>
      <path d="M5.25 2 L9 2 L12.75 5.75 L12.75 12 C12.75 13.105 11.855 14 10.75 14 L5.25 14 C4.145 14 3.25 13.105 3.25 12 L3.25 4 C3.25 2.895 4.145 2 5.25 2 Z" />
      <path d="M9 2 L9 4.75 C9 5.302 9.448 5.75 10 5.75 L12.75 5.75" />
    </g>,
  )
}

export function FileDown(props: IconProps): ReactElement {
  return renderIcon(
    props,
    "file-down",
    "-0.1062em",
    "-0.0594em",
    <g>
      <path d="M6.5 14 L4.875 14 C3.978 14 3.25 13.272 3.25 12.375 L3.25 4 C3.25 2.895 4.145 2 5.25 2 L9 2 L12.75 5.75 L12.75 7" />
      <path d="M9 2 L9 4.75 C9 5.302 9.448 5.75 10 5.75 L12.75 5.75" />
      <line x1="11.75" y1="10" x2="11.75" y2="14" />
      <path d="M10 12.25 L11.75 14 L13.5 12.25" />
    </g>,
  )
}

export function FileImage(props: IconProps): ReactElement {
  return renderIcon(
    props,
    "file-image",
    "-0.1062em",
    "-0.1062em",
    <g>
      <path d="M5.25 2 L9 2 L12.75 5.75 L12.75 12 C12.75 13.105 11.855 14 10.75 14 L5.25 14 C4.145 14 3.25 13.105 3.25 12 L3.25 4 C3.25 2.895 4.145 2 5.25 2 Z" />
      <path d="M9 2 L9 4.75 C9 5.302 9.448 5.75 10 5.75 L12.75 5.75" />
      <circle cx="6.25" cy="6" r="0.375" />
      <path d="M5.25 12 L8 9.25 L10.75 12" />
    </g>,
  )
}

export function FilePlus(props: IconProps): ReactElement {
  return renderIcon(
    props,
    "file-plus",
    "-0.1062em",
    "-0.1062em",
    <g>
      <path d="M5.25 2 L9 2 L12.75 5.75 L12.75 12 C12.75 13.105 11.855 14 10.75 14 L5.25 14 C4.145 14 3.25 13.105 3.25 12 L3.25 4 C3.25 2.895 4.145 2 5.25 2 Z" />
      <path d="M9 2 L9 4.75 C9 5.302 9.448 5.75 10 5.75 L12.75 5.75" />
      <line x1="8" y1="7.75" x2="8" y2="11.75" />
      <line x1="6" y1="9.75" x2="10" y2="9.75" />
    </g>,
  )
}

export function FileSpreadsheet(props: IconProps): ReactElement {
  return renderIcon(
    props,
    "file-spreadsheet",
    "-0.1062em",
    "-0.1062em",
    <g>
      <path d="M5.25 2 L9 2 L12.75 5.75 L12.75 12 C12.75 13.105 11.855 14 10.75 14 L5.25 14 C4.145 14 3.25 13.105 3.25 12 L3.25 4 C3.25 2.895 4.145 2 5.25 2 Z" />
      <path d="M9 2 L9 4.75 C9 5.302 9.448 5.75 10 5.75 L12.75 5.75" />
      <line x1="3.25" y1="8" x2="12.75" y2="8" />
      <line x1="3.25" y1="11" x2="12.75" y2="11" />
      <line x1="7" y1="8" x2="7" y2="14" />
    </g>,
  )
}

export function FileText(props: IconProps): ReactElement {
  return renderIcon(
    props,
    "file-text",
    "-0.1062em",
    "-0.1062em",
    <g>
      <path d="M5.25 2 L9 2 L12.75 5.75 L12.75 12 C12.75 13.105 11.855 14 10.75 14 L5.25 14 C4.145 14 3.25 13.105 3.25 12 L3.25 4 C3.25 2.895 4.145 2 5.25 2 Z" />
      <path d="M9 2 L9 4.75 C9 5.302 9.448 5.75 10 5.75 L12.75 5.75" />
      <line x1="5.5" y1="5.75" x2="7" y2="5.75" />
      <line x1="5.5" y1="8.5" x2="10.5" y2="8.5" />
      <line x1="5.5" y1="11" x2="10.5" y2="11" />
    </g>,
  )
}

export function FileZip(props: IconProps): ReactElement {
  return renderIcon(
    props,
    "file-zip",
    "-0.1062em",
    "-0.1062em",
    <g>
      <path d="M5.25 2 L9 2 L12.75 5.75 L12.75 12 C12.75 13.105 11.855 14 10.75 14 L5.25 14 C4.145 14 3.25 13.105 3.25 12 L3.25 4 C3.25 2.895 4.145 2 5.25 2 Z" />
      <path d="M9 2 L9 4.75 C9 5.302 9.448 5.75 10 5.75 L12.75 5.75" />
      <line x1="6.5" y1="2" x2="6.5" y2="8.25" />
      <rect x="5.25" y="8.25" width="2.5" height="3.5" rx="0.8" />
    </g>,
  )
}

export function Filter(props: IconProps): ReactElement {
  return renderIcon(
    props,
    "filter",
    "-0.1121em",
    "-0.1121em",
    <g>
      <path d="M4.346 3 L11.654 3 C12.495 3 12.96 3.975 12.431 4.629 L9.723 7.975 C9.579 8.153 9.5 8.375 9.5 8.604 L9.5 11.382 C9.5 12.125 8.718 12.609 8.053 12.276 L7.053 11.776 C6.714 11.607 6.5 11.261 6.5 10.882 L6.5 8.604 C6.5 8.375 6.421 8.153 6.277 7.975 L3.569 4.629 C3.04 3.975 3.505 3 4.346 3 Z" />
    </g>,
  )
}

export function Flask(props: IconProps): ReactElement {
  return renderIcon(
    props,
    "flask",
    "-0.1136em",
    "-0.1136em",
    <g>
      <path d="M6.25 2 L6.25 6.264 C6.25 6.419 6.214 6.572 6.144 6.711 L3.474 12.053 C3.141 12.718 3.625 13.5 4.368 13.5 L11.632 13.5 C12.375 13.5 12.859 12.718 12.526 12.053 L9.856 6.711 C9.786 6.572 9.75 6.419 9.75 6.264 L9.75 2" />
      <line x1="5" y1="2" x2="11" y2="2" />
      <line x1="4.375" y1="10.25" x2="11.625" y2="10.25" />
    </g>,
  )
}

export function Folder(props: IconProps): ReactElement {
  return renderIcon(
    props,
    "folder",
    "-0.0437em",
    "-0.0437em",
    <g>
      <path d="M4.25 3.25 L5.33 3.25 C5.914 3.25 6.469 3.505 6.849 3.948 L7.151 4.302 C7.531 4.745 8.086 5 8.67 5 L11.75 5 C12.855 5 13.75 5.895 13.75 7 L13.75 10.75 C13.75 11.855 12.855 12.75 11.75 12.75 L4.25 12.75 C3.145 12.75 2.25 11.855 2.25 10.75 L2.25 5.25 C2.25 4.145 3.145 3.25 4.25 3.25 Z" />
    </g>,
  )
}

export function FolderOpen(props: IconProps): ReactElement {
  return renderIcon(
    props,
    "folder-open",
    "-0.0037em",
    "-0.0415em",
    <g>
      <path d="M1.609 13.188 L2.129 5.121 C2.197 4.069 3.071 3.25 4.125 3.25 L5.33 3.25 C5.914 3.25 6.469 3.505 6.849 3.948 L7.151 4.302 C7.531 4.745 8.086 5 8.67 5 L11.25 5 C11.802 5 12.25 5.448 12.25 6 L12.25 7" />
      <path d="M5.183 7 L12.785 7 C13.489 7 13.973 7.709 13.716 8.364 L12.249 12.114 C12.099 12.498 11.729 12.75 11.317 12.75 L3.715 12.75 C3.011 12.75 2.527 12.041 2.784 11.386 L4.251 7.636 C4.401 7.252 4.771 7 5.183 7 Z" />
    </g>,
  )
}

export function FolderTree(props: IconProps): ReactElement {
  return renderIcon(
    props,
    "folder-tree",
    "-0.0906em",
    "-0.0281em",
    <g>
      <path d="M8.5 2.25 L9.086 2.25 C9.351 2.25 9.605 2.355 9.793 2.543 L10.207 2.957 C10.395 3.145 10.649 3.25 10.914 3.25 L13 3.25 C13.552 3.25 14 3.698 14 4.25 L14 6 C14 6.552 13.552 7 13 7 L8.5 7 C7.948 7 7.5 6.552 7.5 6 L7.5 3.25 C7.5 2.698 7.948 2.25 8.5 2.25 Z" />
      <path d="M8.5 9.5 L9.086 9.5 C9.351 9.5 9.605 9.605 9.793 9.793 L10.207 10.207 C10.395 10.395 10.649 10.5 10.914 10.5 L13 10.5 C13.552 10.5 14 10.948 14 11.5 L14 13 C14 13.552 13.552 14 13 14 L8.5 14 C7.948 14 7.5 13.552 7.5 13 L7.5 10.5 C7.5 9.948 7.948 9.5 8.5 9.5 Z" />
      <path d="M3 1.75 L3 9.75 C3 10.855 3.895 11.75 5 11.75 L7.5 11.75" />
      <line x1="3" y1="4.75" x2="7.5" y2="4.75" />
    </g>,
  )
}

export function GitBranch(props: IconProps): ReactElement {
  return renderIcon(
    props,
    "git-branch",
    "-0.0906em",
    "-0.0906em",
    <g>
      <line x1="4.75" y1="2" x2="4.75" y2="9.5" />
      <circle cx="4.75" cy="11.25" r="1.75" />
      <circle cx="11.25" cy="4.75" r="1.75" />
      <path d="M11.25 6.5 A4.75 4.75 0 0 1 6.5 11.25" />
    </g>,
  )
}

export function GitCommit(props: IconProps): ReactElement {
  return renderIcon(
    props,
    "git-commit",
    "-0.0125em",
    "-0.0125em",
    <g>
      <circle cx="8" cy="8" r="2.5" />
      <line x1="1.75" y1="8" x2="5.5" y2="8" />
      <line x1="10.5" y1="8" x2="14.25" y2="8" />
    </g>,
  )
}

export function Grid(props: IconProps): ReactElement {
  return renderIcon(
    props,
    "grid",
    "-0.0437em",
    "-0.0437em",
    <g>
      <rect x="2.25" y="2.25" width="4.25" height="4.25" rx="1" />
      <rect x="9.5" y="2.25" width="4.25" height="4.25" rx="1" />
      <rect x="2.25" y="9.5" width="4.25" height="4.25" rx="1" />
      <rect x="9.5" y="9.5" width="4.25" height="4.25" rx="1" />
    </g>,
  )
}

export function Grid2x2(props: IconProps): ReactElement {
  return renderIcon(
    props,
    "grid-2x2",
    "-0.0437em",
    "-0.0437em",
    <g>
      <rect x="2.25" y="2.75" width="11.5" height="10.5" rx="2" />
      <line x1="8" y1="2.75" x2="8" y2="13.25" />
      <line x1="2.25" y1="8" x2="13.75" y2="8" />
    </g>,
  )
}

export function GripVertical(props: IconProps): ReactElement {
  return renderIcon(
    props,
    "grip-vertical",
    "-0.2266em",
    "-0.2266em",
    <g>
      <circle cx="6" cy="3.75" r="0.825" fill="currentColor" stroke="none" />
      <circle cx="10" cy="3.75" r="0.825" fill="currentColor" stroke="none" />
      <circle cx="6" cy="8" r="0.825" fill="currentColor" stroke="none" />
      <circle cx="10" cy="8" r="0.825" fill="currentColor" stroke="none" />
      <circle cx="6" cy="12.25" r="0.825" fill="currentColor" stroke="none" />
      <circle cx="10" cy="12.25" r="0.825" fill="currentColor" stroke="none" />
    </g>,
  )
}

export function Hash(props: IconProps): ReactElement {
  return renderIcon(
    props,
    "hash",
    "-0.0750em",
    "-0.0750em",
    <g>
      <line x1="2.75" y1="6" x2="13.25" y2="6" />
      <line x1="2.75" y1="10" x2="13.25" y2="10" />
      <line x1="7" y1="2.25" x2="5.75" y2="13.75" />
      <line x1="10.25" y1="2.25" x2="9" y2="13.75" />
    </g>,
  )
}

export function Headphones(props: IconProps): ReactElement {
  return renderIcon(
    props,
    "headphones",
    "-0.0437em",
    "-0.0437em",
    <g>
      <path d="M2.25 10 L2.25 8 A5.75 5.75 0 0 1 13.75 8 L13.75 10" />
      <rect x="2.25" y="9" width="3.25" height="4.75" rx="1" />
      <rect x="10.5" y="9" width="3.25" height="4.75" rx="1" />
    </g>,
  )
}

export function Heart(props: IconProps): ReactElement {
  return renderIcon(
    props,
    "heart",
    "-0.0281em",
    "-0.0281em",
    <g>
      <path d="M8 13.25 C5.5 11.75 2 9.25 2 5.75 C2 3.9 3.4 2.5 5.15 2.5 C6.45 2.5 7.45 3.25 8 4.35 C8.55 3.25 9.55 2.5 10.85 2.5 C12.6 2.5 14 3.9 14 5.75 C14 9.25 10.5 11.75 8 13.25 Z" />
    </g>,
  )
}

export function Help(props: IconProps): ReactElement {
  return renderIcon(
    props,
    "help",
    "-0.0281em",
    "-0.0281em",
    <g>
      <circle cx="8" cy="8" r="6" />
      <path d="M6.25 6.4 A1.75 1.75 0 1 1 8.6 8.05 C8.25 8.2 8 8.55 8 8.95 V9.25" />
      <circle cx="8" cy="11.1" r="0.825" fill="currentColor" stroke="none" />
    </g>,
  )
}

export function History(props: IconProps): ReactElement {
  return renderIcon(
    props,
    "history",
    "-0.0437em",
    "-0.0437em",
    <g>
      <path d="M2.25 8 A5.75 5.75 0 1 0 8 2.25 C6.4 2.25 4.9 2.9 3.75 4 L2.25 5.5" />
      <path d="M2.25 2.25 L2.25 5.5 L5.5 5.5" />
      <path d="M8 5.25 L8 8 L10 9.25" />
    </g>,
  )
}

export function Home(props: IconProps): ReactElement {
  return renderIcon(
    props,
    "home",
    "-0.0594em",
    "-0.0594em",
    <g>
      <path d="M3.234 6.15 L6.734 3.286 C7.47 2.683 8.53 2.683 9.266 3.286 L12.766 6.15 C13.231 6.53 13.5 7.098 13.5 7.698 L13.5 11.5 C13.5 12.605 12.605 13.5 11.5 13.5 L4.5 13.5 C3.395 13.5 2.5 12.605 2.5 11.5 L2.5 7.698 C2.5 7.098 2.769 6.53 3.234 6.15 Z" />
      <path d="M6.25 13.5 L6.25 11.2 C6.25 10.537 6.787 10 7.45 10 L8.55 10 C9.213 10 9.75 10.537 9.75 11.2 L9.75 13.5" />
    </g>,
  )
}

export function Image(props: IconProps): ReactElement {
  return renderIcon(
    props,
    "image",
    "-0.0281em",
    "-0.0281em",
    <g>
      <rect x="2" y="2.75" width="12" height="10.5" rx="2" />
      <circle cx="5.625" cy="5.875" r="1" />
      <path d="M2.25 12.25 L6 8.5 L9.25 11.75" />
      <path d="M8.25 10.75 L10.25 8.75 L13.75 12.25" />
    </g>,
  )
}

export function Inbox(props: IconProps): ReactElement {
  return renderIcon(
    props,
    "inbox",
    "-0.0437em",
    "-0.0437em",
    <g>
      <path d="M2.31 8.334 L4.011 3.658 C4.154 3.263 4.53 3 4.95 3 L11.05 3 C11.47 3 11.846 3.263 11.989 3.658 L13.69 8.334 C13.73 8.444 13.75 8.56 13.75 8.676 L13.75 12 C13.75 12.552 13.302 13 12.75 13 L3.25 13 C2.698 13 2.25 12.552 2.25 12 L2.25 8.676 C2.25 8.56 2.27 8.444 2.31 8.334 Z" />
      <path d="M2.25 8.5 L5.152 8.5 C5.367 8.5 5.566 8.615 5.673 8.802 L6.327 9.948 C6.434 10.135 6.633 10.25 6.848 10.25 L9.152 10.25 C9.367 10.25 9.566 10.135 9.673 9.948 L10.327 8.802 C10.434 8.615 10.633 8.5 10.848 8.5 L13.75 8.5" />
    </g>,
  )
}

export function Info(props: IconProps): ReactElement {
  return renderIcon(
    props,
    "info",
    "-0.0281em",
    "-0.0281em",
    <g>
      <circle cx="8" cy="8" r="6" />
      <line x1="8" y1="7.25" x2="8" y2="11" />
      <circle cx="8" cy="4.85" r="0.825" fill="currentColor" stroke="none" />
    </g>,
  )
}

export function Kanban(props: IconProps): ReactElement {
  return renderIcon(
    props,
    "kanban",
    "-0.0437em",
    "-0.0437em",
    <g>
      <rect x="2.25" y="2.75" width="11.5" height="10.5" rx="2" />
      <line x1="5.25" y1="5.5" x2="5.25" y2="10.25" />
      <line x1="8" y1="5.5" x2="8" y2="8.25" />
      <line x1="10.75" y1="5.5" x2="10.75" y2="10.75" />
    </g>,
  )
}

export function LayoutDashboard(props: IconProps): ReactElement {
  return renderIcon(
    props,
    "layout-dashboard",
    "-0.0437em",
    "-0.0437em",
    <g>
      <rect x="2.25" y="2.75" width="11.5" height="10.5" rx="2" />
      <line x1="7" y1="2.75" x2="7" y2="13.25" />
      <line x1="2.25" y1="9.5" x2="7" y2="9.5" />
      <line x1="7" y1="6.5" x2="13.75" y2="6.5" />
    </g>,
  )
}

export function LayoutSidebarInset(props: IconProps): ReactElement {
  return renderIcon(
    props,
    "layout-sidebar-inset",
    "-0.0437em",
    "-0.0437em",
    <g>
      <rect x="2.25" y="2.75" width="11.5" height="10.5" rx="2" />
      <rect x="7" y="5.25" width="4.25" height="5.5" rx="1" />
      <circle cx="4.5" cy="5.75" r="0.825" fill="currentColor" stroke="none" />
      <circle cx="4.5" cy="8.5" r="0.825" fill="currentColor" stroke="none" />
    </g>,
  )
}

export function LayoutTemplate(props: IconProps): ReactElement {
  return renderIcon(
    props,
    "layout-template",
    "-0.0437em",
    "-0.0437em",
    <g>
      <rect x="2.25" y="2.75" width="11.5" height="10.5" rx="2" />
      <line x1="2.25" y1="6.25" x2="13.75" y2="6.25" />
      <line x1="8.5" y1="6.25" x2="8.5" y2="13.25" />
      <line x1="8.5" y1="9.75" x2="13.75" y2="9.75" />
    </g>,
  )
}

export function Link(props: IconProps): ReactElement {
  return renderIcon(
    props,
    "link",
    "-0.0606em",
    "-0.0606em",
    <g transform="rotate(-45 8 8)">
      <path d="M7 5.75 H4.75 A2.25 2.25 0 0 0 4.75 10.25 H7" />
      <path d="M9 5.75 H11.25 A2.25 2.25 0 0 1 11.25 10.25 H9" />
      <line x1="5.75" y1="8" x2="10.25" y2="8" />
    </g>,
  )
}

export function LinkOff(props: IconProps): ReactElement {
  return renderIcon(
    props,
    "link-off",
    "-0.0750em",
    "-0.0750em",
    <g>
      <path d="M5.25 7.5 L4.111 8.707 A2.25 2.25 0 0 0 7.293 11.889 L8.5 10.75" />
      <path d="M7.5 5.25 L8.707 4.111 A2.25 2.25 0 0 1 11.889 7.293 L10.75 8.5" />
      <path d="M6.409 9.591 L9.591 6.409" />
      <line x1="2.75" y1="2.75" x2="13.25" y2="13.25" />
    </g>,
  )
}

export function List(props: IconProps): ReactElement {
  return renderIcon(
    props,
    "list",
    "-0.0234em",
    "-0.0750em",
    <g>
      <circle cx="2.75" cy="3.75" r="0.825" fill="currentColor" stroke="none" />
      <circle cx="2.75" cy="8" r="0.825" fill="currentColor" stroke="none" />
      <circle cx="2.75" cy="12.25" r="0.825" fill="currentColor" stroke="none" />
      <line x1="6" y1="3.75" x2="13.25" y2="3.75" />
      <line x1="6" y1="8" x2="13.25" y2="8" />
      <line x1="6" y1="12.25" x2="13.25" y2="12.25" />
    </g>,
  )
}

export function ListChecks(props: IconProps): ReactElement {
  return renderIcon(
    props,
    "list-checks",
    "-0.0281em",
    "-0.0437em",
    <g>
      <path d="M2 4.75 L3.5 6.25 L6 3.5" />
      <path d="M2 11.25 L3.5 12.75 L6 10" />
      <line x1="8.25" y1="3.25" x2="13.75" y2="3.25" />
      <line x1="8.25" y1="6.375" x2="11.75" y2="6.375" />
      <line x1="8.25" y1="9.625" x2="13.75" y2="9.625" />
      <line x1="8.25" y1="12.75" x2="11.75" y2="12.75" />
    </g>,
  )
}

export function ListFilter(props: IconProps): ReactElement {
  return renderIcon(
    props,
    "list-filter",
    "-0.0234em",
    "-0.0644em",
    <g>
      <circle cx="2.75" cy="2.75" r="0.825" fill="currentColor" stroke="none" />
      <circle cx="2.75" cy="6.25" r="0.825" fill="currentColor" stroke="none" />
      <circle cx="2.75" cy="9.75" r="0.825" fill="currentColor" stroke="none" />
      <line x1="6" y1="2.75" x2="13.25" y2="2.75" />
      <line x1="6" y1="6.25" x2="13.25" y2="6.25" />
      <line x1="6" y1="9.75" x2="7" y2="9.75" />
      <path d="M10.601 9.25 L12.649 9.25 C13.294 9.25 13.653 9.996 13.25 10.5 L12.425 11.531 C12.312 11.673 12.25 11.849 12.25 12.031 L12.25 13.521 C12.25 13.842 11.9 14.04 11.625 13.875 L11.388 13.733 C11.147 13.588 11 13.328 11 13.047 L11 12.031 C11 11.849 10.938 11.673 10.825 11.531 L10 10.5 C9.597 9.996 9.956 9.25 10.601 9.25 Z" />
    </g>,
  )
}

export function ListOrdered(props: IconProps): ReactElement {
  return renderIcon(
    props,
    "list-ordered",
    "-0.0437em",
    "-0.0437em",
    <g>
      <line x1="2.25" y1="3.25" x2="3.75" y2="3.25" />
      <line x1="2.25" y1="6.375" x2="3.75" y2="6.375" />
      <line x1="2.25" y1="9.625" x2="3.75" y2="9.625" />
      <line x1="2.25" y1="12.75" x2="3.75" y2="12.75" />
      <line x1="6.75" y1="3.25" x2="13.75" y2="3.25" />
      <line x1="6.75" y1="6.375" x2="13.75" y2="6.375" />
      <line x1="6.75" y1="9.625" x2="13.75" y2="9.625" />
      <line x1="6.75" y1="12.75" x2="13.75" y2="12.75" />
    </g>,
  )
}

export function LoaderCircle(props: IconProps): ReactElement {
  return renderIcon(
    props,
    "loader-circle",
    "-0.0281em",
    "-0.0281em",
    <g>
      <path d="M14 8 A6 6 0 1 1 8 2" />
    </g>,
  )
}

export function Lock(props: IconProps): ReactElement {
  return renderIcon(
    props,
    "lock",
    "-0.0906em",
    "-0.0906em",
    <g>
      <path d="M5.25 7 V5 A2.75 2.75 0 0 1 10.75 5 V7" />
      <rect x="3" y="7" width="10" height="7" rx="2" />
      <line x1="8" y1="9.75" x2="8" y2="11.25" />
    </g>,
  )
}

export function LogIn(props: IconProps): ReactElement {
  return renderIcon(
    props,
    "log-in",
    "-0.0594em",
    "-0.1062em",
    <g>
      <path d="M9.75 2.25 L11.25 2.25 C12.078 2.25 12.75 2.922 12.75 3.75 L12.75 12.25 C12.75 13.078 12.078 13.75 11.25 13.75 L9.75 13.75" />
      <line x1="2.5" y1="8" x2="9.25" y2="8" />
      <path d="M6.25 5 L9.25 8 L6.25 11" />
    </g>,
  )
}

export function LogOut(props: IconProps): ReactElement {
  return renderIcon(
    props,
    "log-out",
    "-0.1062em",
    "-0.0594em",
    <g>
      <path d="M6.25 2.25 L4.75 2.25 C3.922 2.25 3.25 2.922 3.25 3.75 L3.25 12.25 C3.25 13.078 3.922 13.75 4.75 13.75 L6.25 13.75" />
      <line x1="6.75" y1="8" x2="13.5" y2="8" />
      <path d="M10.5 5 L13.5 8 L10.5 11" />
    </g>,
  )
}

export function Mail(props: IconProps): ReactElement {
  return renderIcon(
    props,
    "mail",
    "-0.0281em",
    "-0.0281em",
    <g>
      <rect x="2" y="3.25" width="12" height="9.5" rx="2" />
      <path d="M2.064 4.76 L8 9 L13.936 4.76" />
    </g>,
  )
}

export function Menu(props: IconProps): ReactElement {
  return renderIcon(
    props,
    "menu",
    "-0.0750em",
    "-0.0750em",
    <g>
      <line x1="2.75" y1="3.75" x2="13.25" y2="3.75" />
      <line x1="2.75" y1="8" x2="13.25" y2="8" />
      <line x1="2.75" y1="12.25" x2="13.25" y2="12.25" />
    </g>,
  )
}

export function Message(props: IconProps): ReactElement {
  return renderIcon(
    props,
    "message",
    "-0.0437em",
    "-0.0437em",
    <g>
      <path d="M4.25 3 L11.75 3 C12.855 3 13.75 3.895 13.75 5 L13.75 9.25 C13.75 10.355 12.855 11.25 11.75 11.25 L7.25 11.25 L4.25 13.75 L4.25 11.25 L3.25 11.25 C2.698 11.25 2.25 10.802 2.25 10.25 L2.25 5 C2.25 3.895 3.145 3 4.25 3 Z" />
    </g>,
  )
}

export function MessageDots(props: IconProps): ReactElement {
  return renderIcon(
    props,
    "message-dots",
    "-0.0437em",
    "-0.0437em",
    <g>
      <path d="M4.25 3 L11.75 3 C12.855 3 13.75 3.895 13.75 5 L13.75 9.25 C13.75 10.355 12.855 11.25 11.75 11.25 L7.25 11.25 L4.25 13.75 L4.25 11.25 L3.25 11.25 C2.698 11.25 2.25 10.802 2.25 10.25 L2.25 5 C2.25 3.895 3.145 3 4.25 3 Z" />
      <circle cx="5.25" cy="7.1" r="0.825" fill="currentColor" stroke="none" />
      <circle cx="8" cy="7.1" r="0.825" fill="currentColor" stroke="none" />
      <circle cx="10.75" cy="7.1" r="0.825" fill="currentColor" stroke="none" />
    </g>,
  )
}

export function MessagePlus(props: IconProps): ReactElement {
  return renderIcon(
    props,
    "message-plus",
    "-0.0437em",
    "-0.0437em",
    <g>
      <path d="M4.25 3 L11.75 3 C12.855 3 13.75 3.895 13.75 5 L13.75 9.25 C13.75 10.355 12.855 11.25 11.75 11.25 L7.25 11.25 L4.25 13.75 L4.25 11.25 L3.25 11.25 C2.698 11.25 2.25 10.802 2.25 10.25 L2.25 5 C2.25 3.895 3.145 3 4.25 3 Z" />
      <line x1="8" y1="5.5" x2="8" y2="9" />
      <line x1="6.25" y1="7.25" x2="9.75" y2="7.25" />
    </g>,
  )
}

export function MessageText(props: IconProps): ReactElement {
  return renderIcon(
    props,
    "message-text",
    "-0.0437em",
    "-0.0437em",
    <g>
      <path d="M4.25 3 L11.75 3 C12.855 3 13.75 3.895 13.75 5 L13.75 9.25 C13.75 10.355 12.855 11.25 11.75 11.25 L7.25 11.25 L4.25 13.75 L4.25 11.25 L3.25 11.25 C2.698 11.25 2.25 10.802 2.25 10.25 L2.25 5 C2.25 3.895 3.145 3 4.25 3 Z" />
      <line x1="5.25" y1="5.75" x2="10.75" y2="5.75" />
      <line x1="5.25" y1="8.5" x2="8.75" y2="8.5" />
    </g>,
  )
}

export function MessagesSquare(props: IconProps): ReactElement {
  return renderIcon(
    props,
    "messages-square",
    "-0.0281em",
    "-0.0281em",
    <g>
      <path d="M4 2 L8.75 2 C9.855 2 10.75 2.895 10.75 4 L10.75 4.75 C10.75 5.855 9.855 6.75 8.75 6.75 L4.5 6.75 L2 8.5 L2 4 C2 2.895 2.895 2 4 2 Z" />
      <path d="M6.875 9 L12 9 C13.105 9 14 9.895 14 11 L14 14 L11.5 12.25 L6.875 12.25 C5.978 12.25 5.25 11.522 5.25 10.625 L5.25 10.625 C5.25 9.728 5.978 9 6.875 9 Z" />
    </g>,
  )
}

export function Minus(props: IconProps): ReactElement {
  return renderIcon(
    props,
    "minus",
    "-0.0750em",
    "-0.0750em",
    <g>
      <line x1="2.75" y1="8" x2="13.25" y2="8" />
    </g>,
  )
}

export function Monitor(props: IconProps): ReactElement {
  return renderIcon(
    props,
    "monitor",
    "-0.0125em",
    "-0.0125em",
    <g>
      <rect x="1.75" y="2.5" width="12.5" height="8.5" rx="2" />
      <line x1="8" y1="11" x2="8" y2="13.5" />
      <line x1="5.25" y1="13.5" x2="10.75" y2="13.5" />
    </g>,
  )
}

export function Moon(props: IconProps): ReactElement {
  return renderIcon(
    props,
    "moon",
    "-0.0394em",
    "-0.0594em",
    <g>
      <path d="M13.5 9.5 A5.75 5.75 0 1 1 6.5 2.5 A5 5 0 0 0 13.5 9.5 Z" />
    </g>,
  )
}

export function MoreHorizontal(props: IconProps): ReactElement {
  return renderIcon(
    props,
    "more-horizontal",
    "-0.0125em",
    "-0.0125em",
    <g>
      <circle cx="3" cy="8" r="1.25" fill="currentColor" fillRule="evenodd" stroke="none" />
      <circle cx="8" cy="8" r="1.25" fill="currentColor" fillRule="evenodd" stroke="none" />
      <circle cx="13" cy="8" r="1.25" fill="currentColor" fillRule="evenodd" stroke="none" />
    </g>,
  )
}

export function MoreVertical(props: IconProps): ReactElement {
  return renderIcon(
    props,
    "more-vertical",
    "-0.3516em",
    "-0.3516em",
    <g transform="rotate(90 8 8)">
      <circle cx="3.25" cy="8" r="0.825" fill="currentColor" stroke="none" />
      <circle cx="8" cy="8" r="0.825" fill="currentColor" stroke="none" />
      <circle cx="12.75" cy="8" r="0.825" fill="currentColor" stroke="none" />
    </g>,
  )
}

export function MoveVertical(props: IconProps): ReactElement {
  return renderIcon(
    props,
    "move-vertical",
    "-0.1219em",
    "-0.1219em",
    <g transform="rotate(90 8 8)">
      <line x1="8" y1="3.5" x2="8" y2="12.5" />
      <line x1="2.5" y1="8" x2="5.25" y2="8" />
      <path d="M4.75 5.75 L2.5 8 L4.75 10.25" />
      <line x1="10.75" y1="8" x2="13.5" y2="8" />
      <path d="M11.25 5.75 L13.5 8 L11.25 10.25" />
    </g>,
  )
}

export function Navigation(props: IconProps): ReactElement {
  return renderIcon(
    props,
    "navigation",
    "-0.1243em",
    "-0.0784em",
    <g>
      <path d="M13.143 3.647 L9.467 12.1 C9.237 12.629 8.467 12.561 8.333 12 L7.586 8.859 C7.533 8.639 7.361 8.467 7.141 8.414 L4 7.667 C3.439 7.533 3.371 6.763 3.9 6.533 L12.353 2.857 C12.853 2.64 13.36 3.147 13.143 3.647 Z" />
    </g>,
  )
}

export function Network(props: IconProps): ReactElement {
  return renderIcon(
    props,
    "network",
    "-0.0281em",
    "-0.0281em",
    <g>
      <circle cx="8" cy="8" r="1.75" />
      <circle cx="3.5" cy="3.5" r="1.5" />
      <circle cx="12.5" cy="3.5" r="1.5" />
      <circle cx="3.5" cy="12.5" r="1.5" />
      <circle cx="12.5" cy="12.5" r="1.5" />
      <line x1="6.75" y1="6.75" x2="4.56" y2="4.56" />
      <line x1="9.25" y1="6.75" x2="11.44" y2="4.56" />
      <line x1="6.75" y1="9.25" x2="4.56" y2="11.44" />
      <line x1="9.25" y1="9.25" x2="11.44" y2="11.44" />
    </g>,
  )
}

export function Newspaper(props: IconProps): ReactElement {
  return renderIcon(
    props,
    "newspaper",
    "-0.0281em",
    "-0.0281em",
    <g>
      <rect x="2" y="2.75" width="12" height="10.5" rx="2" />
      <rect x="4.25" y="5" width="3.25" height="3.5" rx="0.6" />
      <line x1="9.75" y1="5.25" x2="11.75" y2="5.25" />
      <line x1="9.75" y1="8.25" x2="11.75" y2="8.25" />
      <line x1="4.25" y1="11" x2="11.75" y2="11" />
    </g>,
  )
}

export function Palette(props: IconProps): ReactElement {
  return renderIcon(
    props,
    "palette",
    "-0.0281em",
    "-0.0281em",
    <g>
      <path d="M8 2 A6 6 0 0 0 8 14 C8.83 14 9.25 13.4 9.25 12.75 C9.25 12.2 8.75 11.85 8.75 11.25 C8.75 10.55 9.3 10 10 10 H11.25 A2.75 2.75 0 0 0 14 7.25 C14 4.35 11.3 2 8 2 Z" />
      <circle cx="4.5" cy="9" r="0.825" fill="currentColor" stroke="none" />
      <circle cx="5.25" cy="6" r="0.825" fill="currentColor" stroke="none" />
      <circle cx="7.75" cy="4.5" r="0.825" fill="currentColor" stroke="none" />
      <circle cx="10.5" cy="5.5" r="0.825" fill="currentColor" stroke="none" />
    </g>,
  )
}

export function PanelTop(props: IconProps): ReactElement {
  return renderIcon(
    props,
    "panel-top",
    "-0.0437em",
    "-0.0437em",
    <g>
      <rect x="2.25" y="2.75" width="11.5" height="10.5" rx="2" />
      <line x1="2.25" y1="6" x2="13.75" y2="6" />
    </g>,
  )
}

export function Pause(props: IconProps): ReactElement {
  return renderIcon(
    props,
    "pause",
    "-0.1219em",
    "-0.1219em",
    <g>
      <rect x="3.5" y="2.75" width="3" height="10.5" rx="0.8" />
      <rect x="9.5" y="2.75" width="3" height="10.5" rx="0.8" />
    </g>,
  )
}

export function PauseCircle(props: IconProps): ReactElement {
  return renderIcon(
    props,
    "pause-circle",
    "-0.0281em",
    "-0.0281em",
    <g>
      <circle cx="8" cy="8" r="6" />
      <line x1="6.5" y1="5.5" x2="6.5" y2="10.5" />
      <line x1="9.5" y1="5.5" x2="9.5" y2="10.5" />
    </g>,
  )
}

export function Pencil(props: IconProps): ReactElement {
  return renderIcon(
    props,
    "pencil",
    "-0.1189em",
    "-0.0717em",
    <g transform="rotate(45 8 8)">
      <path d="M6.25 10.028 L6.25 2.25 L9.75 2.25 L9.75 10.25 L8.875 12.125 C8.528 12.868 7.472 12.868 7.125 12.125 L6.344 10.451 C6.282 10.319 6.25 10.174 6.25 10.028 Z" />
      <line x1="6.25" y1="4.75" x2="9.75" y2="4.75" />
      <line x1="6.25" y1="10.25" x2="9.75" y2="10.25" />
    </g>,
  )
}

export function Pin(props: IconProps): ReactElement {
  return renderIcon(
    props,
    "pin",
    "-0.1062em",
    "-0.1062em",
    <g>
      <path d="M8 14 C8 14 3.25 10 3.25 6.75 A4.75 4.75 0 0 1 12.75 6.75 C12.75 10 8 14 8 14 Z" />
      <circle cx="8" cy="6.75" r="1.75" />
    </g>,
  )
}

export function Play(props: IconProps): ReactElement {
  return renderIcon(
    props,
    "play",
    "-0.2156em",
    "-0.1289em",
    <g>
      <path d="M6.537 3.728 L11.924 7.156 C12.542 7.549 12.542 8.451 11.924 8.844 L6.537 12.272 C5.871 12.696 5 12.217 5 11.428 L5 4.572 C5 3.783 5.871 3.304 6.537 3.728 Z" />
    </g>,
  )
}

export function Plus(props: IconProps): ReactElement {
  return renderIcon(
    props,
    "plus",
    "-0.0750em",
    "-0.0750em",
    <g>
      <line x1="8" y1="2.75" x2="8" y2="13.25" />
      <line x1="2.75" y1="8" x2="13.25" y2="8" />
    </g>,
  )
}

export function PlusSquare(props: IconProps): ReactElement {
  return renderIcon(
    props,
    "plus-square",
    "-0.0437em",
    "-0.0437em",
    <g>
      <rect x="2.25" y="2.25" width="11.5" height="11.5" rx="2" />
      <line x1="8" y1="5.25" x2="8" y2="10.75" />
      <line x1="5.25" y1="8" x2="10.75" y2="8" />
    </g>,
  )
}

export function Pointer(props: IconProps): ReactElement {
  return renderIcon(
    props,
    "pointer",
    "-0.0903em",
    "-0.0750em",
    <g>
      <path d="M3.042 3.824 L6.415 12.071 C6.623 12.578 7.345 12.565 7.534 12.051 L8.654 9.01 C8.715 8.845 8.845 8.715 9.01 8.654 L12.051 7.534 C12.565 7.345 12.578 6.623 12.071 6.415 L3.824 3.042 C3.332 2.84 2.84 3.332 3.042 3.824 Z" />
      <line x1="8.793" y1="8.793" x2="13.25" y2="13.25" />
    </g>,
  )
}

export function RadioButtonChecked(props: IconProps): ReactElement {
  return renderIcon(
    props,
    "radio-button-checked",
    "-0.1062em",
    "-0.1062em",
    <g>
      <circle cx="8" cy="8" r="4.75" />
      <circle cx="8" cy="8" r="1.25" />
      <circle cx="8" cy="7.5" r="0.825" fill="currentColor" stroke="none" />
    </g>,
  )
}

export function Refresh(props: IconProps): ReactElement {
  return renderIcon(
    props,
    "refresh",
    "-0.0437em",
    "-0.0437em",
    <g>
      <path d="M13.75 8 A5.75 5.75 0 1 1 8 2.25 C9.6 2.25 11.1 2.9 12.25 4 L13.75 5.5" />
      <path d="M13.75 2.25 L13.75 5.5 L10.5 5.5" />
    </g>,
  )
}

export function RotateCcw(props: IconProps): ReactElement {
  return renderIcon(
    props,
    "rotate-ccw",
    "-0.0594em",
    "-0.0594em",
    <g>
      <path d="M7 3 A5.5 5.5 0 1 1 2.5 8.5" />
      <path d="M9.5 1.75 L7 3 L9.5 4.25" />
    </g>,
  )
}

export function RotateCwSquare(props: IconProps): ReactElement {
  return renderIcon(
    props,
    "rotate-cw-square",
    "-0.0906em",
    "-0.0906em",
    <g>
      <path d="M10 4 L11.5 4 C12.328 4 13 4.672 13 5.5 L13 12 C13 13.105 12.105 14 11 14 L5 14 C3.895 14 3 13.105 3 12 L3 6 C3 4.895 3.895 4 5 4 L7 4" />
      <path d="M5 2 L7 4 L5 6" />
    </g>,
  )
}

export function Search(props: IconProps): ReactElement {
  return renderIcon(
    props,
    "search",
    "-0.0437em",
    "-0.0437em",
    <g>
      <circle cx="7" cy="7" r="4.75" />
      <line x1="10.375" y1="10.375" x2="13.75" y2="13.75" />
    </g>,
  )
}

export function Send(props: IconProps): ReactElement {
  return renderIcon(
    props,
    "send",
    "-0.1099em",
    "-0.0671em",
    <g>
      <path d="M13.343 3.421 L10.258 12.288 C10.078 12.806 9.356 12.831 9.14 12.327 L7.595 8.721 C7.534 8.579 7.421 8.466 7.279 8.405 L3.673 6.86 C3.169 6.644 3.194 5.922 3.712 5.742 L12.579 2.657 C13.053 2.493 13.507 2.947 13.343 3.421 Z" />
      <line x1="7.5" y1="8.5" x2="13.191" y2="2.81" />
    </g>,
  )
}

export function Settings(props: IconProps): ReactElement {
  return renderIcon(
    props,
    "settings",
    "-0.0467em",
    "-0.0467em",
    <g>
      <path d="M6.663 3.269 L6.631 2.646 C6.611 2.246 6.93 1.91 7.33 1.91 L8.67 1.91 C9.07 1.91 9.389 2.246 9.369 2.646 L9.337 3.269 C9.324 3.532 9.459 3.779 9.686 3.911 L10.698 4.495 C10.926 4.626 11.208 4.619 11.428 4.476 L11.953 4.137 C12.289 3.92 12.739 4.028 12.939 4.375 L13.609 5.535 C13.809 5.882 13.678 6.326 13.322 6.508 L12.766 6.793 C12.532 6.912 12.385 7.153 12.385 7.416 L12.385 8.584 C12.385 8.847 12.532 9.088 12.766 9.207 L13.322 9.492 C13.678 9.674 13.809 10.118 13.609 10.465 L12.939 11.625 C12.739 11.972 12.289 12.08 11.953 11.863 L11.428 11.524 C11.208 11.381 10.926 11.374 10.698 11.505 L9.686 12.089 C9.459 12.221 9.324 12.468 9.337 12.731 L9.369 13.354 C9.389 13.754 9.07 14.09 8.67 14.09 L7.33 14.09 C6.93 14.09 6.611 13.754 6.631 13.354 L6.663 12.731 C6.676 12.468 6.541 12.221 6.314 12.089 L5.302 11.505 C5.074 11.374 4.792 11.381 4.572 11.524 L4.047 11.863 C3.711 12.08 3.261 11.972 3.061 11.625 L2.391 10.465 C2.191 10.118 2.322 9.674 2.678 9.492 L3.234 9.207 C3.468 9.088 3.615 8.847 3.615 8.584 L3.615 7.416 C3.615 7.153 3.468 6.912 3.234 6.793 L2.678 6.508 C2.322 6.326 2.191 5.882 2.391 5.535 L3.061 4.375 C3.261 4.028 3.711 3.92 4.047 4.137 L4.572 4.476 C4.792 4.619 5.074 4.626 5.302 4.495 L6.314 3.911 C6.541 3.779 6.676 3.532 6.663 3.269 Z" />
      <circle cx="8" cy="8" r="2" />
    </g>,
  )
}

export function Shapes(props: IconProps): ReactElement {
  return renderIcon(
    props,
    "shapes",
    "-0.0437em",
    "-0.0437em",
    <g>
      <path d="M8.671 2.782 L10.447 5.514 C10.793 6.046 10.411 6.75 9.776 6.75 L6.224 6.75 C5.589 6.75 5.207 6.046 5.553 5.514 L7.329 2.782 C7.645 2.297 8.355 2.297 8.671 2.782 Z" />
      <rect x="2.25" y="9.25" width="4.5" height="4.5" rx="1" />
      <circle cx="11.5" cy="11.5" r="2.25" />
    </g>,
  )
}

export function Shield(props: IconProps): ReactElement {
  return renderIcon(
    props,
    "shield",
    "-0.0906em",
    "-0.0906em",
    <g>
      <path d="M5 2.5 L11 2.5 A2 2 0 0 1 13 4.5 L13 6.525 C13 8.02 13 9.805 8 14 C3 9.805 3 8.02 3 6.525 L3 4.5 A2 2 0 0 1 5 2.5 Z" />
    </g>,
  )
}

export function ShieldCheck(props: IconProps): ReactElement {
  return renderIcon(
    props,
    "shield-check",
    "-0.0906em",
    "-0.0906em",
    <g>
      <path d="M5 2.5 L11 2.5 A2 2 0 0 1 13 4.5 L13 6.525 C13 8.02 13 9.805 8 14 C3 9.805 3 8.02 3 6.525 L3 4.5 A2 2 0 0 1 5 2.5 Z" />
      <path d="M5.5 7.75 L7.25 9.5 L10.5 6.25" />
    </g>,
  )
}

export function SidebarLeft(props: IconProps): ReactElement {
  return renderIcon(
    props,
    "sidebar-left",
    "-0.0437em",
    "-0.0437em",
    <g>
      <rect x="2.25" y="2.75" width="11.5" height="10.5" rx="2" />
      <line x1="6" y1="2.75" x2="6" y2="13.25" />
    </g>,
  )
}

export function SidebarRight(props: IconProps): ReactElement {
  return renderIcon(
    props,
    "sidebar-right",
    "-0.0437em",
    "-0.0437em",
    <g>
      <rect x="2.25" y="2.75" width="11.5" height="10.5" rx="2" />
      <line x1="10" y1="2.75" x2="10" y2="13.25" />
    </g>,
  )
}

export function Sliders(props: IconProps): ReactElement {
  return renderIcon(
    props,
    "sliders",
    "-0.0437em",
    "-0.0437em",
    <g>
      <line x1="2.25" y1="4.75" x2="7.75" y2="4.75" />
      <circle cx="9.75" cy="4.75" r="2" />
      <line x1="11.75" y1="4.75" x2="13.75" y2="4.75" />
      <line x1="2.25" y1="11.25" x2="4.25" y2="11.25" />
      <circle cx="6.25" cy="11.25" r="2" />
      <line x1="8.25" y1="11.25" x2="13.75" y2="11.25" />
    </g>,
  )
}

export function Smartphone(props: IconProps): ReactElement {
  return renderIcon(
    props,
    "smartphone",
    "-0.1531em",
    "-0.1531em",
    <g>
      <rect x="4" y="1.75" width="8" height="12.5" rx="2" />
      <line x1="7" y1="11.75" x2="9" y2="11.75" />
    </g>,
  )
}

export function Sparkles(props: IconProps): ReactElement {
  return renderIcon(
    props,
    "sparkles",
    "-0.0281em",
    "-0.0125em",
    <g>
      <path d="M7 4 C7.5 7.25 8.75 8.5 12 9 C8.75 9.5 7.5 10.75 7 14 C6.5 10.75 5.25 9.5 2 9 C5.25 8.5 6.5 7.25 7 4 Z" />
      <path d="M12 1.75 C12.225 3.212 12.787 3.775 14.25 4 C12.787 4.225 12.225 4.787 12 6.25 C11.775 4.787 11.213 4.225 9.75 4 C11.213 3.775 11.775 3.212 12 1.75 Z" />
    </g>,
  )
}

export function SquareDashed(props: IconProps): ReactElement {
  return renderIcon(
    props,
    "square-dashed",
    "-0.0594em",
    "-0.0594em",
    <g>
      <path d="M2.5 4.5 L2.5 3 C2.5 2.724 2.724 2.5 3 2.5 L4.5 2.5" />
      <path d="M6.75 2.5 L9.25 2.5" />
      <path d="M11.5 2.5 L13 2.5 C13.276 2.5 13.5 2.724 13.5 3 L13.5 4.5" />
      <path d="M13.5 6.75 L13.5 9.25" />
      <path d="M13.5 11.5 L13.5 13 C13.5 13.276 13.276 13.5 13 13.5 L11.5 13.5" />
      <path d="M9.25 13.5 L6.75 13.5" />
      <path d="M4.5 13.5 L3 13.5 C2.724 13.5 2.5 13.276 2.5 13 L2.5 11.5" />
      <path d="M2.5 9.25 L2.5 6.75" />
    </g>,
  )
}

export function Star(props: IconProps): ReactElement {
  return renderIcon(
    props,
    "star",
    "-0.0713em",
    "-0.0713em",
    <g>
      <path d="M8.454 3.234 L9.646 5.819 C9.719 5.977 9.869 6.085 10.041 6.106 L12.868 6.441 C13.291 6.491 13.461 7.015 13.148 7.305 L11.059 9.237 C10.931 9.355 10.874 9.531 10.908 9.702 L11.462 12.493 C11.546 12.912 11.1 13.235 10.728 13.027 L8.244 11.637 C8.092 11.552 7.908 11.552 7.756 11.637 L5.272 13.027 C4.9 13.235 4.454 12.912 4.538 12.493 L5.092 9.702 C5.126 9.531 5.069 9.355 4.941 9.237 L2.852 7.305 C2.539 7.015 2.709 6.491 3.132 6.441 L5.959 6.106 C6.131 6.085 6.281 5.977 6.354 5.819 L7.546 3.234 C7.725 2.847 8.275 2.847 8.454 3.234 Z" />
    </g>,
  )
}

export function StickyNotes(props: IconProps): ReactElement {
  return renderIcon(
    props,
    "sticky-notes",
    "-0.0437em",
    "-0.0437em",
    <g>
      <path d="M6.75 4.75 L11.75 4.75 C12.855 4.75 13.75 5.645 13.75 6.75 L13.75 10.75 L10.75 13.75 L6.75 13.75 C5.645 13.75 4.75 12.855 4.75 11.75 L4.75 6.75 C4.75 5.645 5.645 4.75 6.75 4.75 Z" />
      <path d="M13.75 10.75 L11.55 10.75 C11.108 10.75 10.75 11.108 10.75 11.55 L10.75 13.75" />
      <path d="M2.25 11.25 L2.25 4.25 C2.25 3.145 3.145 2.25 4.25 2.25 L11.25 2.25" />
    </g>,
  )
}

export function Table(props: IconProps): ReactElement {
  return renderIcon(
    props,
    "table",
    "-0.0437em",
    "-0.0437em",
    <g>
      <rect x="2.25" y="2.75" width="11.5" height="10.5" rx="2" />
      <line x1="2.25" y1="6.25" x2="13.75" y2="6.25" />
      <line x1="2.25" y1="9.75" x2="13.75" y2="9.75" />
      <line x1="6.75" y1="2.75" x2="6.75" y2="13.25" />
    </g>,
  )
}

export function Tag(props: IconProps): ReactElement {
  return renderIcon(
    props,
    "tag",
    "-0.0437em",
    "-0.0955em",
    <g>
      <path d="M4.25 2.25 L7.172 2.25 C7.702 2.25 8.211 2.461 8.586 2.836 L12.336 6.586 C13.117 7.367 13.117 8.633 12.336 9.414 L9.414 12.336 C8.633 13.117 7.367 13.117 6.586 12.336 L2.836 8.586 C2.461 8.211 2.25 7.702 2.25 7.172 L2.25 4.25 C2.25 3.145 3.145 2.25 4.25 2.25 Z" />
      <circle cx="5.5" cy="5.5" r="0.825" fill="currentColor" stroke="none" />
    </g>,
  )
}

export function TextInput(props: IconProps): ReactElement {
  return renderIcon(
    props,
    "text-input",
    "-0.0125em",
    "-0.0125em",
    <g>
      <rect x="1.75" y="3.75" width="12.5" height="8.5" rx="2" />
      <line x1="5" y1="6.25" x2="5" y2="9.75" />
    </g>,
  )
}

export function ToggleOn(props: IconProps): ReactElement {
  return renderIcon(
    props,
    "toggle-on",
    "-0.0125em",
    "-0.0125em",
    <g>
      <rect x="1.75" y="3.75" width="12.5" height="8.5" rx="4.25" />
      <circle cx="10" cy="8" r="1.75" />
    </g>,
  )
}

export function Trash(props: IconProps): ReactElement {
  return renderIcon(
    props,
    "trash",
    "-0.0437em",
    "-0.0437em",
    <g>
      <path d="M3.5 4.25 L4.105 11.907 C4.187 12.948 5.055 13.75 6.098 13.75 L9.902 13.75 C10.945 13.75 11.813 12.948 11.895 11.907 L12.5 4.25" />
      <line x1="2.25" y1="4.25" x2="13.75" y2="4.25" />
      <path d="M6 4.25 L6 3.25 C6 2.698 6.448 2.25 7 2.25 L9 2.25 C9.552 2.25 10 2.698 10 3.25 L10 4.25" />
      <line x1="6.75" y1="7" x2="6.75" y2="11" />
      <line x1="9.25" y1="7" x2="9.25" y2="11" />
    </g>,
  )
}

export function Trophy(props: IconProps): ReactElement {
  return renderIcon(
    props,
    "trophy",
    "-0.0281em",
    "-0.0281em",
    <g>
      <path d="M4.5 2.25 H11.5 V5.75 A3.5 3.5 0 0 1 4.5 5.75 Z" />
      <path d="M4.5 3.75 H3.5 C2.6 3.75 2 4.35 2 5.25 C2 6.5 3.455 7.598 5.205 7.848 M11.5 3.75 H12.5 C13.4 3.75 14 4.35 14 5.25 C14 6.5 12.545 7.598 10.795 7.848" />
      <path d="M8 9.25 V13.25 M5 13.25 H11" />
    </g>,
  )
}

export function Type(props: IconProps): ReactElement {
  return renderIcon(
    props,
    "type",
    "-0.0750em",
    "-0.0750em",
    <g>
      <path d="M2.75 4.25 L2.75 3.35 C2.75 3.019 3.019 2.75 3.35 2.75 L12.65 2.75 C12.981 2.75 13.25 3.019 13.25 3.35 L13.25 4.25" />
      <line x1="8" y1="2.75" x2="8" y2="13.25" />
      <line x1="6" y1="13.25" x2="10" y2="13.25" />
    </g>,
  )
}

export function Upload(props: IconProps): ReactElement {
  return renderIcon(
    props,
    "upload",
    "-0.0594em",
    "-0.0594em",
    <g>
      <line x1="8" y1="9.25" x2="8" y2="2.25" />
      <path d="M4.75 5.5 L8 2.25 L11.25 5.5" />
      <path d="M2.5 10.5 L2.5 12 C2.5 12.828 3.172 13.5 4 13.5 L12 13.5 C12.828 13.5 13.5 12.828 13.5 12 L13.5 10.5" />
    </g>,
  )
}

export function Usb(props: IconProps): ReactElement {
  return renderIcon(
    props,
    "usb",
    "-0.1688em",
    "-0.1688em",
    <g>
      <path d="M5.75 6 L5.75 2.55 C5.75 2.108 6.108 1.75 6.55 1.75 L9.45 1.75 C9.892 1.75 10.25 2.108 10.25 2.55 L10.25 6" />
      <line x1="7.25" y1="3.75" x2="8.75" y2="3.75" />
      <rect x="4.25" y="6" width="7.5" height="8.25" rx="2" />
    </g>,
  )
}

export function User(props: IconProps): ReactElement {
  return renderIcon(
    props,
    "user",
    "-0.0750em",
    "-0.0750em",
    <g>
      <circle cx="8" cy="5" r="2.75" />
      <path d="M2.75 13.75 C3.3 11.15 5.4 9.5 8 9.5 C10.6 9.5 12.7 11.15 13.25 13.75" />
    </g>,
  )
}

export function UserCheck(props: IconProps): ReactElement {
  return renderIcon(
    props,
    "user-check",
    "-0.0125em",
    "-0.0125em",
    <g>
      <circle cx="6" cy="5.25" r="2.5" />
      <path d="M1.75 13.5 C2.25 11.25 3.9 9.75 6 9.75 C8.1 9.75 9.75 11.25 10.25 13.5" />
      <path d="M10.25 6.25 L11.5 7.5 L14.25 4.75" />
    </g>,
  )
}

export function UserCircle(props: IconProps): ReactElement {
  return renderIcon(
    props,
    "user-circle",
    "-0.0281em",
    "-0.0281em",
    <g>
      <circle cx="8" cy="8" r="6" />
      <circle cx="8" cy="6.25" r="2" />
      <path d="M4.25 12.75 C5.1 11.3 6.45 10.5 8 10.5 C9.55 10.5 10.9 11.3 11.75 12.75" />
    </g>,
  )
}

export function UserPlus(props: IconProps): ReactElement {
  return renderIcon(
    props,
    "user-plus",
    "-0.0125em",
    "-0.0281em",
    <g>
      <circle cx="6" cy="5.25" r="2.5" />
      <path d="M1.75 13.5 C2.25 11.25 3.9 9.75 6 9.75 C8.1 9.75 9.75 11.25 10.25 13.5" />
      <line x1="12" y1="4" x2="12" y2="8" />
      <line x1="10" y1="6" x2="14" y2="6" />
    </g>,
  )
}

export function UserSearch(props: IconProps): ReactElement {
  return renderIcon(
    props,
    "user-search",
    "-0.0125em",
    "-0.0125em",
    <g>
      <circle cx="6" cy="5.25" r="2.5" />
      <path d="M1.75 13.5 C2.25 11.25 3.9 9.75 6 9.75 C8.1 9.75 9.75 11.25 10.25 13.5" />
      <circle cx="11.75" cy="5.5" r="1.75" />
      <line x1="13" y1="6.75" x2="14.25" y2="8" />
    </g>,
  )
}

export function Users(props: IconProps): ReactElement {
  return renderIcon(
    props,
    "users",
    "-0.0125em",
    "-0.0281em",
    <g>
      <circle cx="6" cy="5.25" r="2.5" />
      <path d="M1.75 13.5 C2.25 11.25 3.9 9.75 6 9.75 C8.1 9.75 9.75 11.25 10.25 13.5" />
      <path d="M10.25 2.85 A2.5 2.5 0 0 1 10.25 7.65" />
      <path d="M11.75 10 C12.9 10.5 13.7 11.8 14 13.5" />
    </g>,
  )
}

export function Wallet(props: IconProps): ReactElement {
  return renderIcon(
    props,
    "wallet",
    "-0.0281em",
    "-0.0281em",
    <g>
      <rect x="2" y="4" width="12" height="9.5" rx="2" />
      <path d="M4 4 L10.5 2.25 C11.2 2.05 11.75 2.5 11.75 3.25 V4" />
      <circle cx="11" cy="8.75" r="0.825" fill="currentColor" stroke="none" />
    </g>,
  )
}

export function XCircle(props: IconProps): ReactElement {
  return renderIcon(
    props,
    "x-circle",
    "-0.0281em",
    "-0.0281em",
    <g>
      <circle cx="8" cy="8" r="6" />
      <line x1="5.75" y1="5.75" x2="10.25" y2="10.25" />
      <line x1="10.25" y1="5.75" x2="5.75" y2="10.25" />
    </g>,
  )
}

export function ZoomIn(props: IconProps): ReactElement {
  return renderIcon(
    props,
    "zoom-in",
    "-0.0437em",
    "-0.0437em",
    <g>
      <circle cx="7" cy="7" r="4.75" />
      <line x1="10.375" y1="10.375" x2="13.75" y2="13.75" />
      <line x1="7" y1="5" x2="7" y2="9" />
      <line x1="5" y1="7" x2="9" y2="7" />
    </g>,
  )
}

export function ZoomOut(props: IconProps): ReactElement {
  return renderIcon(
    props,
    "zoom-out",
    "-0.0437em",
    "-0.0437em",
    <g>
      <circle cx="7" cy="7" r="4.75" />
      <line x1="10.375" y1="10.375" x2="13.75" y2="13.75" />
      <line x1="5" y1="7" x2="9" y2="7" />
    </g>,
  )
}

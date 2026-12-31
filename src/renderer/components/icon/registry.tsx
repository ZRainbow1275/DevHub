import { createElement, type ComponentType, type CSSProperties, type ReactElement, type SVGProps } from 'react'
import AlertTriangle from 'lucide-react/dist/esm/icons/triangle-alert.mjs'
import AppWindow from 'lucide-react/dist/esm/icons/app-window.mjs'
import ArrowUpDown from 'lucide-react/dist/esm/icons/arrow-up-down.mjs'
import BarChart3 from 'lucide-react/dist/esm/icons/chart-column.mjs'
import Bell from 'lucide-react/dist/esm/icons/bell.mjs'
import Bolt from 'lucide-react/dist/esm/icons/bolt.mjs'
import Bookmark from 'lucide-react/dist/esm/icons/bookmark.mjs'
import Bot from 'lucide-react/dist/esm/icons/bot.mjs'
import Brain from 'lucide-react/dist/esm/icons/brain.mjs'
import Check from 'lucide-react/dist/esm/icons/check.mjs'
import CheckCircle2 from 'lucide-react/dist/esm/icons/circle-check.mjs'
import ChevronDown from 'lucide-react/dist/esm/icons/chevron-down.mjs'
import ChevronLeft from 'lucide-react/dist/esm/icons/chevron-left.mjs'
import ChevronRight from 'lucide-react/dist/esm/icons/chevron-right.mjs'
import ChevronUp from 'lucide-react/dist/esm/icons/chevron-up.mjs'
import Clock from 'lucide-react/dist/esm/icons/clock.mjs'
import Code from 'lucide-react/dist/esm/icons/code.mjs'
import Copy from 'lucide-react/dist/esm/icons/copy.mjs'
import Cpu from 'lucide-react/dist/esm/icons/cpu.mjs'
import Download from 'lucide-react/dist/esm/icons/download.mjs'
import Edit2 from 'lucide-react/dist/esm/icons/pen.mjs'
import Ellipsis from 'lucide-react/dist/esm/icons/ellipsis.mjs'
import ExternalLink from 'lucide-react/dist/esm/icons/external-link.mjs'
import Eye from 'lucide-react/dist/esm/icons/eye.mjs'
import FileText from 'lucide-react/dist/esm/icons/file-text.mjs'
import Filter from 'lucide-react/dist/esm/icons/funnel.mjs'
import Flame from 'lucide-react/dist/esm/icons/flame.mjs'
import Folder from 'lucide-react/dist/esm/icons/folder.mjs'
import GitBranch from 'lucide-react/dist/esm/icons/git-branch.mjs'
import Globe from 'lucide-react/dist/esm/icons/globe.mjs'
import Grid2X2 from 'lucide-react/dist/esm/icons/grid-2x2.mjs'
import HelpCircle from 'lucide-react/dist/esm/icons/circle-question-mark.mjs'
import Info from 'lucide-react/dist/esm/icons/info.mjs'
import Layers3 from 'lucide-react/dist/esm/icons/layers.mjs'
import LayoutDashboard from 'lucide-react/dist/esm/icons/layout-dashboard.mjs'
import List from 'lucide-react/dist/esm/icons/list.mjs'
import Lock from 'lucide-react/dist/esm/icons/lock.mjs'
import Maximize2 from 'lucide-react/dist/esm/icons/maximize-2.mjs'
import MemoryStick from 'lucide-react/dist/esm/icons/memory-stick.mjs'
import Menu from 'lucide-react/dist/esm/icons/menu.mjs'
import Minus from 'lucide-react/dist/esm/icons/minus.mjs'
import Monitor from 'lucide-react/dist/esm/icons/monitor.mjs'
import Network from 'lucide-react/dist/esm/icons/network.mjs'
import Package from 'lucide-react/dist/esm/icons/package.mjs'
import Palette from 'lucide-react/dist/esm/icons/palette.mjs'
import Pause from 'lucide-react/dist/esm/icons/pause.mjs'
import Pencil from 'lucide-react/dist/esm/icons/pencil.mjs'
import PictureInPicture2 from 'lucide-react/dist/esm/icons/picture-in-picture-2.mjs'
import Pin from 'lucide-react/dist/esm/icons/pin.mjs'
import Play from 'lucide-react/dist/esm/icons/play.mjs'
import Plus from 'lucide-react/dist/esm/icons/plus.mjs'
import RefreshCw from 'lucide-react/dist/esm/icons/refresh-cw.mjs'
import RotateCw from 'lucide-react/dist/esm/icons/rotate-cw.mjs'
import ScanLine from 'lucide-react/dist/esm/icons/scan-line.mjs'
import Search from 'lucide-react/dist/esm/icons/search.mjs'
import Settings from 'lucide-react/dist/esm/icons/settings.mjs'
import ShieldAlert from 'lucide-react/dist/esm/icons/shield-alert.mjs'
import Skull from 'lucide-react/dist/esm/icons/skull.mjs'
import Sparkles from 'lucide-react/dist/esm/icons/sparkles.mjs'
import Square from 'lucide-react/dist/esm/icons/square.mjs'
import Tag from 'lucide-react/dist/esm/icons/tag.mjs'
import Terminal from 'lucide-react/dist/esm/icons/terminal.mjs'
import Trash2 from 'lucide-react/dist/esm/icons/trash-2.mjs'
import Upload from 'lucide-react/dist/esm/icons/upload.mjs'
import Wrench from 'lucide-react/dist/esm/icons/wrench.mjs'
import X from 'lucide-react/dist/esm/icons/x.mjs'
import XCircle from 'lucide-react/dist/esm/icons/circle-x.mjs'
import Zap from 'lucide-react/dist/esm/icons/zap.mjs'
import IconAdjustments from '@tabler/icons-react/dist/esm/icons/IconAdjustments.mjs'
import IconBox from '@tabler/icons-react/dist/esm/icons/IconBox.mjs'
import IconCpu from '@tabler/icons-react/dist/esm/icons/IconCpu.mjs'
import IconDatabase from '@tabler/icons-react/dist/esm/icons/IconDatabase.mjs'
import IconForms from '@tabler/icons-react/dist/esm/icons/IconForms.mjs'
import IconLayoutDashboard from '@tabler/icons-react/dist/esm/icons/IconLayoutDashboard.mjs'
import IconPalette from '@tabler/icons-react/dist/esm/icons/IconPalette.mjs'
import IconSettings from '@tabler/icons-react/dist/esm/icons/IconSettings.mjs'
import {
  CheckIcon,
  ChevronDownIcon,
  Cross1Icon,
  DotFilledIcon,
  GearIcon,
  MagnifyingGlassIcon,
} from '@radix-ui/react-icons'
import {
  BellIcon,
  InformationCircleIcon,
  MegaphoneIcon,
  RocketLaunchIcon,
  SparklesIcon,
} from '@heroicons/react/24/outline'
import SiAnthropic, { defaultColor as SiAnthropicHex } from '@icons-pack/react-simple-icons/icons/SiAnthropic.mjs'
import SiClaude, { defaultColor as SiClaudeHex } from '@icons-pack/react-simple-icons/icons/SiClaude.mjs'
import SiGithub, { defaultColor as SiGithubHex } from '@icons-pack/react-simple-icons/icons/SiGithub.mjs'
import SiGoogle, { defaultColor as SiGoogleHex } from '@icons-pack/react-simple-icons/icons/SiGoogle.mjs'
import SiGooglegemini, { defaultColor as SiGooglegeminiHex } from '@icons-pack/react-simple-icons/icons/SiGooglegemini.mjs'
import SiNpm, { defaultColor as SiNpmHex } from '@icons-pack/react-simple-icons/icons/SiNpm.mjs'
import SiPnpm, { defaultColor as SiPnpmHex } from '@icons-pack/react-simple-icons/icons/SiPnpm.mjs'
import SiYarn, { defaultColor as SiYarnHex } from '@icons-pack/react-simple-icons/icons/SiYarn.mjs'
import SiPython, { defaultColor as SiPythonHex } from '@icons-pack/react-simple-icons/icons/SiPython.mjs'
import SiAnaconda, { defaultColor as SiAnacondaHex } from '@icons-pack/react-simple-icons/icons/SiAnaconda.mjs'
import SiPoetry, { defaultColor as SiPoetryHex } from '@icons-pack/react-simple-icons/icons/SiPoetry.mjs'
import SiRust, { defaultColor as SiRustHex } from '@icons-pack/react-simple-icons/icons/SiRust.mjs'
import SiGo, { defaultColor as SiGoHex } from '@icons-pack/react-simple-icons/icons/SiGo.mjs'
import SiApachemaven, { defaultColor as SiApachemavenHex } from '@icons-pack/react-simple-icons/icons/SiApachemaven.mjs'
import SiGradle, { defaultColor as SiGradleHex } from '@icons-pack/react-simple-icons/icons/SiGradle.mjs'
import type { IconLibrary } from '@shared/icon-library'
import openAILogoUrl from '../icons/brand-logos/openai-symbol.svg'

export type RendererIconToken = `${IconLibrary}:${string}`

export interface RendererIconRenderProps {
  className?: string
  color?: string
  size: number
  strokeWidth?: number
  style?: CSSProperties
}

export interface RendererIconEntry {
  kind: 'component' | 'asset'
  render?: (props: RendererIconRenderProps) => ReactElement
  src?: string
}

type SvgIconProps = SVGProps<SVGSVGElement> & {
  color?: string
  size?: number | string
  title?: string
}

type SvgIconComponent = ComponentType<SvgIconProps>

function svgIcon(Component: unknown, defaultColor?: string): RendererIconEntry {
  const SvgComponent = Component as SvgIconComponent

  return {
    kind: 'component',
    render: ({ className, color, size, strokeWidth, style }) => createElement(SvgComponent, {
      'aria-hidden': true,
      className,
      color: color ?? defaultColor,
      focusable: false,
      height: size,
      size,
      strokeWidth,
      style,
      width: size,
    }),
  }
}

function assetIcon(src: string): RendererIconEntry {
  return { kind: 'asset', src }
}

export const RENDERER_ICON_REGISTRY = {
  lucide: {
    AlertTriangle: svgIcon(AlertTriangle),
    AppWindow: svgIcon(AppWindow),
    ArrowUpDown: svgIcon(ArrowUpDown),
    BarChart3: svgIcon(BarChart3),
    Bell: svgIcon(Bell),
    Bolt: svgIcon(Bolt),
    Bookmark: svgIcon(Bookmark),
    Bot: svgIcon(Bot),
    Brain: svgIcon(Brain),
    Check: svgIcon(Check),
    CheckCircle2: svgIcon(CheckCircle2),
    ChevronDown: svgIcon(ChevronDown),
    ChevronLeft: svgIcon(ChevronLeft),
    ChevronRight: svgIcon(ChevronRight),
    ChevronUp: svgIcon(ChevronUp),
    Clock: svgIcon(Clock),
    Code: svgIcon(Code),
    Copy: svgIcon(Copy),
    Cpu: svgIcon(Cpu),
    Download: svgIcon(Download),
    Edit2: svgIcon(Edit2),
    Ellipsis: svgIcon(Ellipsis),
    ExternalLink: svgIcon(ExternalLink),
    Eye: svgIcon(Eye),
    FileText: svgIcon(FileText),
    Filter: svgIcon(Filter),
    Flame: svgIcon(Flame),
    Folder: svgIcon(Folder),
    GitBranch: svgIcon(GitBranch),
    Globe: svgIcon(Globe),
    Grid2X2: svgIcon(Grid2X2),
    HelpCircle: svgIcon(HelpCircle),
    Info: svgIcon(Info),
    Layers3: svgIcon(Layers3),
    LayoutDashboard: svgIcon(LayoutDashboard),
    List: svgIcon(List),
    Lock: svgIcon(Lock),
    Maximize2: svgIcon(Maximize2),
    MemoryStick: svgIcon(MemoryStick),
    Menu: svgIcon(Menu),
    Minus: svgIcon(Minus),
    Monitor: svgIcon(Monitor),
    Network: svgIcon(Network),
    Package: svgIcon(Package),
    Palette: svgIcon(Palette),
    Pause: svgIcon(Pause),
    Pencil: svgIcon(Pencil),
    PictureInPicture2: svgIcon(PictureInPicture2),
    Pin: svgIcon(Pin),
    Play: svgIcon(Play),
    Plus: svgIcon(Plus),
    RefreshCw: svgIcon(RefreshCw),
    RotateCw: svgIcon(RotateCw),
    ScanLine: svgIcon(ScanLine),
    Search: svgIcon(Search),
    Settings: svgIcon(Settings),
    ShieldAlert: svgIcon(ShieldAlert),
    Skull: svgIcon(Skull),
    Sparkles: svgIcon(Sparkles),
    Square: svgIcon(Square),
    Tag: svgIcon(Tag),
    Terminal: svgIcon(Terminal),
    Trash2: svgIcon(Trash2),
    Upload: svgIcon(Upload),
    Wrench: svgIcon(Wrench),
    X: svgIcon(X),
    XCircle: svgIcon(XCircle),
    Zap: svgIcon(Zap),
  },
  tabler: {
    Adjustments: svgIcon(IconAdjustments),
    Box: svgIcon(IconBox),
    Cpu: svgIcon(IconCpu),
    Database: svgIcon(IconDatabase),
    Forms: svgIcon(IconForms),
    LayoutDashboard: svgIcon(IconLayoutDashboard),
    Palette: svgIcon(IconPalette),
    Settings: svgIcon(IconSettings),
  },
  radix: {
    Check: svgIcon(CheckIcon),
    ChevronDown: svgIcon(ChevronDownIcon),
    Cross1: svgIcon(Cross1Icon),
    DotFilled: svgIcon(DotFilledIcon),
    Gear: svgIcon(GearIcon),
    MagnifyingGlass: svgIcon(MagnifyingGlassIcon),
  },
  heroicons: {
    Bell: svgIcon(BellIcon),
    InformationCircle: svgIcon(InformationCircleIcon),
    Megaphone: svgIcon(MegaphoneIcon),
    RocketLaunch: svgIcon(RocketLaunchIcon),
    Sparkles: svgIcon(SparklesIcon),
  },
  brand: {
    Anthropic: svgIcon(SiAnthropic, SiAnthropicHex),
    Claude: svgIcon(SiClaude, SiClaudeHex),
    GitHub: svgIcon(SiGithub, SiGithubHex),
    Google: svgIcon(SiGoogle, SiGoogleHex),
    GoogleGemini: svgIcon(SiGooglegemini, SiGooglegeminiHex),
    Npm: svgIcon(SiNpm, SiNpmHex),
    Pnpm: svgIcon(SiPnpm, SiPnpmHex),
    Yarn: svgIcon(SiYarn, SiYarnHex),
    Python: svgIcon(SiPython, SiPythonHex),
    Anaconda: svgIcon(SiAnaconda, SiAnacondaHex),
    Poetry: svgIcon(SiPoetry, SiPoetryHex),
    Rust: svgIcon(SiRust, SiRustHex),
    Go: svgIcon(SiGo, SiGoHex),
    ApacheMaven: svgIcon(SiApachemaven, SiApachemavenHex),
    Gradle: svgIcon(SiGradle, SiGradleHex),
    OpenAI: assetIcon(openAILogoUrl),
  },
} satisfies Record<IconLibrary, Record<string, RendererIconEntry>>

export function findRendererIconEntry(library: IconLibrary, name: string): RendererIconEntry | null {
  const entries = RENDERER_ICON_REGISTRY[library] as Record<string, RendererIconEntry>
  return entries[name] ?? null
}

export const BRAND_ICON_NAMES = Object.freeze(
  Object.keys(RENDERER_ICON_REGISTRY.brand),
)

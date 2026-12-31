import { useCallback, useEffect, useRef, useState, type MutableRefObject } from 'react'
import { Terminal } from '@xterm/xterm'
import { FitAddon } from '@xterm/addon-fit'
import '@xterm/xterm/css/xterm.css'
import type { AITask, AIToolType } from '@shared/types-extended'
import type {
  ManagedTerminalExitEvent,
  ManagedTerminalOutputEvent,
  ManagedTerminalSession
} from '@shared/schemas/external-terminal'
import { Icon } from '../icon'
import { useT } from '../../hooks/useT'

export interface ManagedTerminalPanelControls {
  copyOutput(): Promise<void>
  resync(): Promise<void>
}

interface AITerminalPanelProps {
  task?: AITask
  managedSessionId?: string
  cwd?: string
  active?: boolean
  presentation?: 'ai-task' | 'managed-shell'
  controlsRef?: MutableRefObject<ManagedTerminalPanelControls | null>
  onClose?: () => void
}

type ConnectionState = 'connecting' | 'connected' | 'read-only' | 'unavailable' | 'exited'
type TerminalMode = 'external' | 'managed'

const CONFIRMED_BY = 'ai-workspace-terminal'
const MAX_RENDERER_OUTPUT_CHARS = 64 * 1024
const MAX_MANAGED_REPLAY_CHARS = 200_000
const MANAGED_RESYNC_RETRY_MS = 150
const MAX_MANAGED_RESYNC_RETRIES = 2
const MAX_MANAGED_UNSUBSCRIBE_ATTEMPTS = 3
const RESIZE_DEBOUNCE_MS = 80
const MANAGED_AI_TOOL_TYPES = new Set<AIToolType>(['codex', 'claude-code', 'gemini-cli', 'antigravity'])

function readTerminalBuffer(terminal: Terminal): string {
  const selection = terminal.getSelection()
  if (selection) return selection
  const buffer = terminal.buffer.active
  let text = ''
  for (let index = 0; index < buffer.length; index += 1) {
    const line = buffer.getLine(index)
    if (!line) continue
    if (text && !line.isWrapped) text += '\n'
    text += line.translateToString(true)
  }
  return text.trimEnd()
}

function writeTerminal(terminal: Terminal, data: string): Promise<void> {
  if (!data) return Promise.resolve()
  return new Promise((resolve, reject) => {
    try {
      terminal.write(data, resolve)
    } catch (error) {
      reject(error)
    }
  })
}

function terminalExitText(exitCode: number | null): string {
  return exitCode === null
    ? '\r\n[DevHub managed PTY stopped]\r\n'
    : `\r\n[DevHub managed PTY exited: ${exitCode}]\r\n`
}

type ManagedTaskIdentity = Pick<AITask, 'id' | 'managedSessionId' | 'startTime'>

function isManagedSessionForTask(session: ManagedTerminalSession, task: ManagedTaskIdentity): boolean {
  if (session.status !== 'running') return false
  if (task.managedSessionId) return session.id === task.managedSessionId
  if (session.ownerTaskId) {
    return session.ownerTaskId === task.id
      && session.ownerTaskStartedAt === task.startTime
  }
  return false
}

function workingDirectoryName(cwd?: string): string | null {
  const normalized = cwd?.trim().replace(/[\\/]+$/, '')
  return normalized?.split(/[\\/]/).at(-1) || null
}

export function AITerminalPanel({
  task,
  managedSessionId,
  cwd,
  active = true,
  presentation = 'ai-task',
  controlsRef,
  onClose
}: AITerminalPanelProps) {
  const { t } = useT()
  const managedShellPresentation = presentation === 'managed-shell'
  const directManagedSessionId = managedSessionId?.trim() || null
  const containerRef = useRef<HTMLDivElement>(null)
  const terminalRef = useRef<Terminal | null>(null)
  const mountedRef = useRef(true)
  const translateRef = useRef(t)
  const modeRef = useRef<TerminalMode>(directManagedSessionId ? 'managed' : 'external')
  const managedSessionIdRef = useRef<string | null>(directManagedSessionId)
  const managedHydratedRef = useRef(false)
  const managedHydrationGenerationRef = useRef(0)
  const managedSequenceRef = useRef(0)
  const managedSessionRef = useRef<ManagedTerminalSession | null>(null)
  const managedExitMarkerRef = useRef<string | null>(null)
  const subscribedManagedSessionIdRef = useRef<string | null>(null)
  const managedSubscriptionPromisesRef = useRef(new Map<string, ReturnType<NonNullable<typeof window.devhub>['r8']['terminal']['managed']['subscribe']>>())
  const pendingManagedEventsRef = useRef<ManagedTerminalOutputEvent[]>([])
  const pendingManagedExitRef = useRef<ManagedTerminalExitEvent | null>(null)
  const pendingManagedCharsRef = useRef(0)
  const managedOutputBufferRef = useRef('')
  const managedOutputDrainScheduledRef = useRef(false)
  const managedOutputNeedsResyncRef = useRef(false)
  const managedPendingNeedsResyncRef = useRef(false)
  const managedFullReplayRequiredRef = useRef(false)
  const managedResyncRetryTimerRef = useRef<number | null>(null)
  const managedResyncRetryCountRef = useRef(0)
  const drainManagedOutputRef = useRef<(epoch: number) => void>(() => undefined)
  const hydrateManagedSessionRef = useRef<(session: ManagedTerminalSession, resync?: boolean) => Promise<void>>(async () => undefined)
  const managedInputBufferRef = useRef('')
  const managedInputTimerRef = useRef<number | null>(null)
  const terminalRenderEpochRef = useRef(0)
  const terminalWriteQueueRef = useRef<Promise<void>>(Promise.resolve())
  const terminalRenderPendingCountRef = useRef(0)
  const resizeTimerRef = useRef<number | null>(null)
  const dimensionsRef = useRef({ cols: 80, rows: 24 })
  const lastManagedResizeRef = useRef<{ sessionId: string; cols: number; rows: number } | null>(null)
  const terminalCleanupRef = useRef<(() => void) | null>(null)
  translateRef.current = t
  const taskId = task?.id
  const taskPid = task?.pid
  const taskStartTime = task?.startTime
  const taskManagedSessionId = task?.managedSessionId
  const panelIdentityKey = JSON.stringify([
    taskId ?? null,
    taskStartTime ?? null,
    taskManagedSessionId ?? null,
    directManagedSessionId
  ])
  const panelIdentityKeyRef = useRef(panelIdentityKey)
  panelIdentityKeyRef.current = panelIdentityKey

  const [mode, setMode] = useState<TerminalMode>(directManagedSessionId ? 'managed' : 'external')
  const [managedSession, setManagedSession] = useState<ManagedTerminalSession | null>(null)
  const [connection, setConnection] = useState<ConnectionState>(directManagedSessionId ? 'connecting' : 'read-only')
  const [message, setMessage] = useState<string | null>(null)
  const [creatingManaged, setCreatingManaged] = useState(false)
  const [relaunchingSaved, setRelaunchingSaved] = useState(false)
  const [documentVisible, setDocumentVisible] = useState(() => document.visibilityState !== 'hidden')
  const activeRef = useRef(active)
  const documentVisibleRef = useRef(documentVisible)
  activeRef.current = active
  documentVisibleRef.current = documentVisible

  const isCurrentPanelIdentity = useCallback((identity: string): boolean => (
    mountedRef.current && panelIdentityKeyRef.current === identity
  ), [])

  const resizeManagedSession = useCallback((
    sessionId: string,
    dimensions: { cols: number; rows: number }
  ) => {
    const api = window.devhub?.r8?.terminal?.managed
    if (!api) return
    lastManagedResizeRef.current = { sessionId, ...dimensions }
    const fail = (reason: unknown) => {
      const lastResize = lastManagedResizeRef.current
      if (
        !mountedRef.current
        || managedSessionIdRef.current !== sessionId
        || lastResize?.sessionId !== sessionId
        || lastResize.cols !== dimensions.cols
        || lastResize.rows !== dimensions.rows
      ) return
      lastManagedResizeRef.current = null
      setMessage(reason instanceof Error
        ? reason.message
        : (typeof reason === 'string' ? reason : translateRef.current('monitor.aiTerminal.managedResizeFailed')))
    }
    void api.resize({ sessionId, ...dimensions }).then(result => {
      if (!result.ok) fail(result.error)
    }, fail)
  }, [])

  const enqueueTerminalRender = useCallback((
    epoch: number,
    render: (terminal: Terminal) => Promise<void> | void
  ): Promise<void> => {
    terminalRenderPendingCountRef.current += 1
    const queued = terminalWriteQueueRef.current
      .catch(() => undefined)
      .then(async () => {
        if (terminalRenderEpochRef.current !== epoch) return
        const terminal = terminalRef.current
        if (!terminal) return
        await render(terminal)
      })
    terminalWriteQueueRef.current = queued
      .catch(error => {
        if (mountedRef.current) setMessage(error instanceof Error ? error.message : String(error))
      })
      .finally(() => {
        terminalRenderPendingCountRef.current = Math.max(0, terminalRenderPendingCountRef.current - 1)
      })
    return terminalWriteQueueRef.current
  }, [])

  const writeManagedFrame = useCallback(async (
    terminal: Terminal,
    output: string,
    exit?: { marker: string; code: number | null; force?: boolean }
  ): Promise<void> => {
    const appendExit = Boolean(exit && (exit.force || managedExitMarkerRef.current !== exit.marker))
    const previousMarker = managedExitMarkerRef.current
    if (appendExit && exit) managedExitMarkerRef.current = exit.marker
    try {
      await writeTerminal(terminal, `${output}${appendExit && exit ? terminalExitText(exit.code) : ''}`)
    } catch (error) {
      if (appendExit && exit && managedExitMarkerRef.current === exit.marker) {
        managedExitMarkerRef.current = previousMarker
      }
      throw error
    }
  }, [])

  const unsubscribeManagedStream = useCallback(async (
    sessionId = subscribedManagedSessionIdRef.current,
    forceCleanup = false
  ) => {
    if (!sessionId) return true
    const api = window.devhub?.r8?.terminal?.managed
    if (!api) return false
    let lastError: unknown
    for (let attempt = 0; attempt < MAX_MANAGED_UNSUBSCRIBE_ATTEMPTS; attempt += 1) {
      if (
        !forceCleanup
        && attempt > 0
        && activeRef.current
        && documentVisibleRef.current
        && modeRef.current === 'managed'
        && managedSessionIdRef.current === sessionId
      ) return false
      try {
        const result = await api.unsubscribe({ sessionId })
        if (!result.ok) throw new Error(result.error ?? 'E_MANAGED_TERMINAL_UNSUBSCRIBE_FAILED')
        if (subscribedManagedSessionIdRef.current === sessionId) {
          subscribedManagedSessionIdRef.current = null
        }
        if (
          activeRef.current
          && documentVisibleRef.current
          && modeRef.current === 'managed'
          && managedSessionIdRef.current === sessionId
        ) {
          const current = managedSessionRef.current
          if (current?.id === sessionId) void hydrateManagedSessionRef.current(current, true)
        }
        return true
      } catch (error) {
        lastError = error
        if (attempt + 1 < MAX_MANAGED_UNSUBSCRIBE_ATTEMPTS) {
          await new Promise(resolve => window.setTimeout(resolve, MANAGED_RESYNC_RETRY_MS))
        }
      }
    }
    if (mountedRef.current) setMessage(lastError instanceof Error ? lastError.message : String(lastError))
    return false
  }, [])

  const drainManagedOutput = useCallback((epoch: number) => {
    if (
      managedOutputDrainScheduledRef.current
      || terminalRenderEpochRef.current !== epoch
      || (!managedOutputBufferRef.current && !managedOutputNeedsResyncRef.current)
    ) return
    managedOutputDrainScheduledRef.current = true
    const rendered = enqueueTerminalRender(epoch, async terminal => {
      if (managedOutputNeedsResyncRef.current) return
      const output = managedOutputBufferRef.current
      managedOutputBufferRef.current = ''
      await writeTerminal(terminal, output)
    })
    void rendered.finally(() => {
      managedOutputDrainScheduledRef.current = false
      if (terminalRenderEpochRef.current !== epoch) {
        managedOutputBufferRef.current = ''
        managedOutputNeedsResyncRef.current = false
        return
      }
      if (managedOutputNeedsResyncRef.current) {
        managedOutputBufferRef.current = ''
        managedOutputNeedsResyncRef.current = false
        const session = managedSessionRef.current
        if (session) void hydrateManagedSessionRef.current(session, true)
        return
      }
      drainManagedOutputRef.current(epoch)
    })
  }, [enqueueTerminalRender])
  drainManagedOutputRef.current = drainManagedOutput

  const queueManagedOutput = useCallback((epoch: number, output: string) => {
    if (!output || terminalRenderEpochRef.current !== epoch) return
    managedOutputBufferRef.current += output
    if (managedOutputBufferRef.current.length > MAX_RENDERER_OUTPUT_CHARS) {
      managedOutputBufferRef.current = managedOutputBufferRef.current.slice(-MAX_RENDERER_OUTPUT_CHARS)
      managedOutputNeedsResyncRef.current = true
      managedFullReplayRequiredRef.current = true
    }
    drainManagedOutputRef.current(epoch)
  }, [])

  const flushManagedInput = useCallback(() => {
    if (managedInputTimerRef.current !== null) {
      window.clearTimeout(managedInputTimerRef.current)
      managedInputTimerRef.current = null
    }
    const sessionId = managedSessionIdRef.current
    const api = window.devhub?.r8?.terminal?.managed
    const data = managedInputBufferRef.current
    managedInputBufferRef.current = ''
    if (!sessionId || !api || !data) return
    for (let offset = 0; offset < data.length; offset += 100_000) {
      void api.write({ sessionId, data: data.slice(offset, offset + 100_000) }).then(result => {
        if (mountedRef.current && managedSessionIdRef.current === sessionId && !result.ok) {
          setMessage(result.error ?? translateRef.current('monitor.aiTerminal.managedWriteFailed'))
        }
      }).catch(error => {
        if (mountedRef.current && managedSessionIdRef.current === sessionId) {
          setMessage(error instanceof Error ? error.message : String(error))
        }
      })
    }
  }, [])

  const ensureTerminal = useCallback((): Terminal | null => {
    if (terminalRef.current) return terminalRef.current
    const container = containerRef.current
    if (!container) return null

    const terminal = new Terminal({
      convertEol: true,
      cursorBlink: false,
      cursorStyle: 'bar',
      disableStdin: true,
      fontFamily: "'Cascadia Mono', 'Cascadia Code', Consolas, 'Microsoft YaHei UI', monospace",
      fontSize: 15,
      fontWeight: '400',
      fontWeightBold: '600',
      letterSpacing: 0.15,
      lineHeight: 1.25,
      minimumContrastRatio: 4.5,
      scrollback: 3000,
      windowsPty: { backend: 'conpty' },
      theme: {
        background: '#25282f',
        foreground: '#c9cbd0',
        cursor: '#ef9a62',
        cursorAccent: '#25282f',
        selectionBackground: '#56607188',
        black: '#1e2127',
        red: '#e06c75',
        green: '#98c379',
        yellow: '#e5c07b',
        blue: '#61afef',
        magenta: '#c678dd',
        cyan: '#56b6c2',
        white: '#abb2bf',
        brightBlack: '#5c6370',
        brightWhite: '#d7dae0',
      },
    })
    const fitAddon = new FitAddon()
    terminal.loadAddon(fitAddon)
    terminal.open(container)
    terminalRef.current = terminal

    const dataDisposable = terminal.onData(data => {
      if (
        !activeRef.current
        || !documentVisibleRef.current
        || modeRef.current !== 'managed'
        || !managedSessionIdRef.current
      ) return
      managedInputBufferRef.current += data
      managedInputTimerRef.current ??= window.setTimeout(flushManagedInput, 12)
    })

    const resize = () => {
      if (resizeTimerRef.current !== null) window.clearTimeout(resizeTimerRef.current)
      resizeTimerRef.current = window.setTimeout(() => {
        resizeTimerRef.current = null
        if (!activeRef.current || !documentVisibleRef.current) return
        const proposed = fitAddon.proposeDimensions()
        if (!proposed) return
        const dimensions = {
          cols: Math.max(20, Math.min(500, proposed.cols)),
          rows: Math.max(4, Math.min(200, proposed.rows))
        }
        const dimensionsChanged = dimensions.cols !== dimensionsRef.current.cols || dimensions.rows !== dimensionsRef.current.rows
        if (dimensionsChanged) {
          dimensionsRef.current = dimensions
          terminal.resize(dimensions.cols, dimensions.rows)
        }
        const sessionId = managedSessionIdRef.current
        const lastResize = lastManagedResizeRef.current
        if (
          sessionId
          && modeRef.current === 'managed'
          && (
            lastResize?.sessionId !== sessionId
            || lastResize.cols !== dimensions.cols
            || lastResize.rows !== dimensions.rows
          )
        ) {
          resizeManagedSession(sessionId, dimensions)
        }
      }, RESIZE_DEBOUNCE_MS)
    }
    resize()
    const observer = typeof ResizeObserver === 'undefined' ? null : new ResizeObserver(resize)
    observer?.observe(container)

    terminalCleanupRef.current = () => {
      observer?.disconnect()
      dataDisposable.dispose()
      flushManagedInput()
      if (resizeTimerRef.current !== null) window.clearTimeout(resizeTimerRef.current)
      resizeTimerRef.current = null
      terminalRenderEpochRef.current += 1
      terminal.dispose()
      terminalRef.current = null
    }
    return terminal
  }, [flushManagedInput, resizeManagedSession])

  const hydrateManagedSession = useCallback(async (session: ManagedTerminalSession, resync = false) => {
    if (!mountedRef.current || !active || !documentVisible) return
    const hydrationPanelIdentity = panelIdentityKeyRef.current
    if (managedResyncRetryTimerRef.current !== null) {
      window.clearTimeout(managedResyncRetryTimerRef.current)
      managedResyncRetryTimerRef.current = null
    }
    if (!resync) managedResyncRetryCountRef.current = 0
    const api = window.devhub?.r8?.terminal?.managed
    if (!api) {
      setConnection('unavailable')
      setMessage(t('monitor.aiTerminal.managedUnavailable'))
      return
    }
    const terminal = ensureTerminal()
    if (!terminal) {
      setConnection('unavailable')
      setMessage(t('monitor.aiTerminal.managedUnavailable'))
      return
    }

    const hydrationGeneration = managedHydrationGenerationRef.current + 1
    managedHydrationGenerationRef.current = hydrationGeneration
    const replacingSession = (
      modeRef.current !== 'managed'
      || managedSessionRef.current?.id !== session.id
    )
    if (replacingSession) {
      managedFullReplayRequiredRef.current = true
      managedExitMarkerRef.current = null
    }
    modeRef.current = 'managed'
    managedSessionIdRef.current = session.id
    managedHydratedRef.current = false
    if (replacingSession) managedSequenceRef.current = 0
    pendingManagedEventsRef.current = []
    pendingManagedExitRef.current = null
    pendingManagedCharsRef.current = 0
    managedOutputBufferRef.current = ''
    managedOutputNeedsResyncRef.current = false
    managedPendingNeedsResyncRef.current = false
    lastManagedResizeRef.current = null
    setMode('managed')
    managedSessionRef.current = session
    setManagedSession(session)
    setConnection(session.status === 'running' ? 'connecting' : 'exited')
    setMessage(null)
    terminal.options.disableStdin = true
    terminal.options.cursorBlink = false
    const recoverPendingOverflow = (): boolean => {
      if (!managedPendingNeedsResyncRef.current) return false
      managedPendingNeedsResyncRef.current = false
      pendingManagedEventsRef.current = []
      pendingManagedExitRef.current = null
      pendingManagedCharsRef.current = 0
      managedHydratedRef.current = false
      managedFullReplayRequiredRef.current = true
      if (managedResyncRetryCountRef.current < MAX_MANAGED_RESYNC_RETRIES) {
        managedResyncRetryCountRef.current += 1
        managedResyncRetryTimerRef.current = window.setTimeout(() => {
          managedResyncRetryTimerRef.current = null
          const current = managedSessionRef.current
          if (
            current?.id === session.id
            && mountedRef.current
            && panelIdentityKeyRef.current === hydrationPanelIdentity
            && activeRef.current
            && documentVisibleRef.current
            && modeRef.current === 'managed'
          ) {
            void hydrateManagedSessionRef.current(current, true)
          }
        }, MANAGED_RESYNC_RETRY_MS)
      } else {
        setMessage(t('monitor.aiTerminal.managedReadFailed'))
      }
      return true
    }

    try {
      const isSessionDesired = () => (
        mountedRef.current
        && panelIdentityKeyRef.current === hydrationPanelIdentity
        && managedSessionIdRef.current === session.id
        && modeRef.current === 'managed'
        && active
        && documentVisible
      )
      const isCurrentHydration = () => (
        isSessionDesired()
        && managedHydrationGenerationRef.current === hydrationGeneration
      )
      if (!isCurrentHydration()) return
      const subscribedSessionId = subscribedManagedSessionIdRef.current
      if (subscribedSessionId && subscribedSessionId !== session.id) {
        await unsubscribeManagedStream(subscribedSessionId)
        if (!isCurrentHydration()) return
      }
      if (subscribedManagedSessionIdRef.current !== session.id) {
        let subscriptionPromise = managedSubscriptionPromisesRef.current.get(session.id)
        if (!subscriptionPromise) {
          subscriptionPromise = api.subscribe({ sessionId: session.id })
          managedSubscriptionPromisesRef.current.set(session.id, subscriptionPromise)
          void subscriptionPromise.then(
            () => {
              if (managedSubscriptionPromisesRef.current.get(session.id) === subscriptionPromise) {
                managedSubscriptionPromisesRef.current.delete(session.id)
              }
            },
            () => {
              if (managedSubscriptionPromisesRef.current.get(session.id) === subscriptionPromise) {
                managedSubscriptionPromisesRef.current.delete(session.id)
              }
            }
          )
        }
        const subscription = await subscriptionPromise
        if (!subscription.ok) throw new Error(subscription.error ?? t('monitor.aiTerminal.managedUnavailable'))
        if (!isSessionDesired()) {
          await unsubscribeManagedStream(session.id, true)
          return
        }
        subscribedManagedSessionIdRef.current = session.id
      }
      if (!isCurrentHydration()) return
      const replayFromStart = managedFullReplayRequiredRef.current
      const result = await api.read({
        sessionId: session.id,
        maxChars: MAX_MANAGED_REPLAY_CHARS,
        ...(replayFromStart ? {} : { afterSequence: managedSequenceRef.current })
      })
      if (
        !mountedRef.current
        || panelIdentityKeyRef.current !== hydrationPanelIdentity
        || managedSessionIdRef.current !== session.id
        || modeRef.current !== 'managed'
        || managedHydrationGenerationRef.current !== hydrationGeneration
      ) return
      if (recoverPendingOverflow()) return
      const pending = pendingManagedEventsRef.current
        .filter(event => event.sequence > result.sequence)
        .sort((left, right) => left.sequence - right.sequence)
      const pendingText = pending.map(event => event.data).join('')
      const pendingExit = pendingManagedExitRef.current as ManagedTerminalExitEvent | null
      const hydratedSession = result.session ?? session
      const exitCode = pendingExit
        ? pendingExit.exitCode
        : (hydratedSession.status === 'exited' ? hydratedSession.exitCode : undefined)
      const replayRequiresReset = replayFromStart || result.truncated === true
      const exitMarker = exitCode === undefined
        ? null
        : `${session.id}:${pendingExit?.exitedAt ?? hydratedSession.exitedAt ?? 'unknown'}:${exitCode ?? 'null'}`
      const exitFrame = exitCode !== undefined && exitMarker
        ? { marker: exitMarker, code: exitCode, force: replayRequiresReset }
        : undefined
      const hydratedOutputRaw = `${result.text}${pendingText}`
      const hydratedOutput = replayRequiresReset
        ? hydratedOutputRaw.slice(-MAX_MANAGED_REPLAY_CHARS)
        : hydratedOutputRaw
      const latestSequence = Math.max(
        managedSequenceRef.current,
        result.sequence,
        pending.at(-1)?.sequence ?? 0
      )
      const renderEpoch = terminalRenderEpochRef.current + 1
      terminalRenderEpochRef.current = renderEpoch
      managedSequenceRef.current = latestSequence
      managedHydratedRef.current = true
      managedResyncRetryCountRef.current = 0
      managedPendingNeedsResyncRef.current = false
      managedFullReplayRequiredRef.current = false
      pendingManagedEventsRef.current = []
      pendingManagedExitRef.current = null
      pendingManagedCharsRef.current = 0
      const stillRunning = hydratedSession.status === 'running' && !pendingExit
      managedSessionRef.current = hydratedSession
      setManagedSession(hydratedSession)
      setConnection(stillRunning ? 'connected' : 'exited')
      terminal.options.disableStdin = !stillRunning
      terminal.options.cursorBlink = stillRunning
      const rendered = enqueueTerminalRender(renderEpoch, async current => {
        if (replayRequiresReset) current.reset()
        await writeManagedFrame(current, hydratedOutput, exitFrame)
      })
      if (!result.ok) setMessage(result.error ?? t('monitor.aiTerminal.managedReadFailed'))
      else if (!stillRunning) setMessage(t('monitor.aiTerminal.managedExited'))
      if (stillRunning) {
        const dimensions = dimensionsRef.current
        resizeManagedSession(session.id, dimensions)
        void rendered.then(() => {
          if (mountedRef.current && terminalRef.current === terminal) terminal.focus()
        })
      }
    } catch (error) {
      if (
        !mountedRef.current
        || panelIdentityKeyRef.current !== hydrationPanelIdentity
        || managedSessionIdRef.current !== session.id
        || modeRef.current !== 'managed'
        || managedHydrationGenerationRef.current !== hydrationGeneration
      ) return
      if (recoverPendingOverflow()) return
      if (resync) {
        managedHydratedRef.current = false
        setMessage(error instanceof Error ? error.message : String(error))
        if (managedResyncRetryCountRef.current < MAX_MANAGED_RESYNC_RETRIES) {
          managedResyncRetryCountRef.current += 1
          managedResyncRetryTimerRef.current = window.setTimeout(() => {
            managedResyncRetryTimerRef.current = null
            const current = managedSessionRef.current
            if (
              current
              && current.id === session.id
              && mountedRef.current
              && panelIdentityKeyRef.current === hydrationPanelIdentity
              && active
              && documentVisible
              && modeRef.current === 'managed'
            ) {
              void hydrateManagedSessionRef.current(current, true)
            }
          }, MANAGED_RESYNC_RETRY_MS)
        }
        return
      }
      const pending = pendingManagedEventsRef.current
        .sort((left, right) => left.sequence - right.sequence)
      const pendingExit = pendingManagedExitRef.current as ManagedTerminalExitEvent | null
      const exitCode = pendingExit
        ? pendingExit.exitCode
        : (session.status === 'exited' ? session.exitCode : undefined)
      const exitMarker = exitCode === undefined
        ? null
        : `${session.id}:${pendingExit?.exitedAt ?? session.exitedAt ?? 'unknown'}:${exitCode ?? 'null'}`
      const exitFrame = exitCode !== undefined && exitMarker
        ? { marker: exitMarker, code: exitCode }
        : undefined
      const pendingText = pending.map(event => event.data).join('').slice(-MAX_RENDERER_OUTPUT_CHARS)
      managedSequenceRef.current = pending.at(-1)?.sequence ?? managedSequenceRef.current
      pendingManagedEventsRef.current = []
      pendingManagedExitRef.current = null
      pendingManagedCharsRef.current = 0
      managedPendingNeedsResyncRef.current = false
      managedHydratedRef.current = true
      if (pendingExit) {
        terminal.options.disableStdin = true
        terminal.options.cursorBlink = false
      }
      const renderEpoch = terminalRenderEpochRef.current
      if (pendingText || exitFrame) {
        void enqueueTerminalRender(renderEpoch, async current => {
          await writeManagedFrame(current, pendingText, exitFrame)
        })
      }
      setMessage(error instanceof Error ? error.message : String(error))
    }
  }, [active, documentVisible, enqueueTerminalRender, ensureTerminal, resizeManagedSession, t, unsubscribeManagedStream, writeManagedFrame])
  hydrateManagedSessionRef.current = hydrateManagedSession

  const activateManaged = useCallback(async () => {
    if (!task || creatingManaged) return
    const expectedPanelIdentity = panelIdentityKey
    const api = window.devhub?.r8?.terminal?.managed
    if (!api) {
      setMessage(t('monitor.aiTerminal.managedUnavailable'))
      return
    }
    setCreatingManaged(true)
    setMessage(null)
    try {
      const listed = await api.list()
      if (!isCurrentPanelIdentity(expectedPanelIdentity)) return
      const existing = listed.sessions.find(session => isManagedSessionForTask(session, {
        id: task.id,
        startTime: task.startTime,
        managedSessionId: task.managedSessionId
      }))
      if (existing) {
        await hydrateManagedSession(existing)
        return
      }
      if (task.toolType === 'codex') {
        const dimensions = dimensionsRef.current
        const result = await api.resumeCodex({
          ownerTaskId: task.id,
          ...dimensions,
          confirmedBy: CONFIRMED_BY
        })
        if (!isCurrentPanelIdentity(expectedPanelIdentity)) return
        if (!result.ok || !result.session) {
          setMessage(result.error?.startsWith('E_CODEX_')
            ? t('monitor.aiTerminal.resumeCodexFailed')
            : (result.error ?? t('monitor.aiTerminal.managedCreateFailed')))
          return
        }
        if (!isManagedSessionForTask(result.session, task)) {
          setMessage(t('monitor.aiTerminal.resumeCodexFailed'))
          return
        }
        await hydrateManagedSession(result.session)
        return
      }
      if (!cwd) {
        setMessage(t('monitor.aiTerminal.cwdUnavailable'))
        return
      }
      const dimensions = dimensionsRef.current
      const result = await api.create({
        cwd,
        ownerTaskId: task.id,
        toolType: task.toolType,
        title: task.alias ?? task.autoName ?? t('monitor.aiTerminal.managedTitle'),
        shell: 'default',
        ...dimensions,
        confirmedBy: CONFIRMED_BY
      })
      if (!isCurrentPanelIdentity(expectedPanelIdentity)) return
      if (!result.ok || !result.session) {
        setMessage(result.error ?? t('monitor.aiTerminal.managedCreateFailed'))
        return
      }
      if (!isManagedSessionForTask(result.session, task)) {
        setMessage(t('monitor.aiTerminal.managedCreateFailed'))
        return
      }
      await hydrateManagedSession(result.session)
    } catch (error) {
      if (isCurrentPanelIdentity(expectedPanelIdentity)) {
        setMessage(error instanceof Error ? error.message : String(error))
      }
    } finally {
      if (isCurrentPanelIdentity(expectedPanelIdentity)) setCreatingManaged(false)
    }
  }, [creatingManaged, cwd, hydrateManagedSession, isCurrentPanelIdentity, panelIdentityKey, t, task])

  const showExternal = useCallback(() => {
    flushManagedInput()
    managedHydrationGenerationRef.current += 1
    terminalRenderEpochRef.current += 1
    modeRef.current = 'external'
    managedSessionIdRef.current = null
    managedSessionRef.current = null
    managedExitMarkerRef.current = null
    void unsubscribeManagedStream()
    managedHydratedRef.current = false
    pendingManagedEventsRef.current = []
    pendingManagedExitRef.current = null
    pendingManagedCharsRef.current = 0
    managedOutputBufferRef.current = ''
    managedOutputDrainScheduledRef.current = false
    managedOutputNeedsResyncRef.current = false
    managedPendingNeedsResyncRef.current = false
    if (managedResyncRetryTimerRef.current !== null) {
      window.clearTimeout(managedResyncRetryTimerRef.current)
      managedResyncRetryTimerRef.current = null
    }
    managedResyncRetryCountRef.current = 0
    lastManagedResizeRef.current = null
    setMode('external')
    setManagedSession(null)
    setConnection('read-only')
    setMessage(null)
    terminalCleanupRef.current?.()
    terminalCleanupRef.current = null
    containerRef.current?.replaceChildren()
  }, [flushManagedInput, unsubscribeManagedStream])

  useEffect(() => {
    mountedRef.current = true
    return () => {
      mountedRef.current = false
      void unsubscribeManagedStream(undefined, true)
      if (managedResyncRetryTimerRef.current !== null) {
        window.clearTimeout(managedResyncRetryTimerRef.current)
        managedResyncRetryTimerRef.current = null
      }
      terminalCleanupRef.current?.()
      terminalCleanupRef.current = null
    }
  }, [unsubscribeManagedStream])

  useEffect(() => {
    const syncVisibility = () => setDocumentVisible(document.visibilityState !== 'hidden')
    document.addEventListener('visibilitychange', syncVisibility)
    return () => document.removeEventListener('visibilitychange', syncVisibility)
  }, [])

  useEffect(() => {
    setCreatingManaged(false)
    setRelaunchingSaved(false)
  }, [panelIdentityKey])

  useEffect(() => {
    if (active && documentVisible) return
    flushManagedInput()
    if (
      terminalRenderPendingCountRef.current > 0
      || managedOutputDrainScheduledRef.current
      || managedOutputBufferRef.current.length > 0
    ) managedFullReplayRequiredRef.current = true
    managedHydrationGenerationRef.current += 1
    managedHydratedRef.current = false
    pendingManagedEventsRef.current = []
    pendingManagedExitRef.current = null
    pendingManagedCharsRef.current = 0
    managedOutputBufferRef.current = ''
    managedOutputDrainScheduledRef.current = false
    managedOutputNeedsResyncRef.current = false
    managedPendingNeedsResyncRef.current = false
    if (managedResyncRetryTimerRef.current !== null) {
      window.clearTimeout(managedResyncRetryTimerRef.current)
      managedResyncRetryTimerRef.current = null
    }
    managedResyncRetryCountRef.current = 0
    terminalRenderEpochRef.current += 1
    if (terminalRef.current) {
      terminalRef.current.options.disableStdin = true
      terminalRef.current.options.cursorBlink = false
    }
    void unsubscribeManagedStream()
  }, [active, documentVisible, flushManagedInput, unsubscribeManagedStream])

  useEffect(() => {
    const api = window.devhub?.r8?.terminal?.managed
    if (!api || !active || !documentVisible) return
    const removeOutput = api.onOutput(event => {
      if (event.sessionId !== managedSessionIdRef.current || event.sequence <= managedSequenceRef.current) return
      if (!managedHydratedRef.current) {
        pendingManagedEventsRef.current.push(event)
        pendingManagedCharsRef.current += event.data.length
        while (
          pendingManagedCharsRef.current > MAX_RENDERER_OUTPUT_CHARS
          && pendingManagedEventsRef.current.length > 1
        ) {
          const removed = pendingManagedEventsRef.current.shift()
          if (removed) {
            pendingManagedCharsRef.current -= removed.data.length
            managedPendingNeedsResyncRef.current = true
            managedFullReplayRequiredRef.current = true
          }
        }
        return
      }
      managedSequenceRef.current = event.sequence
      const renderEpoch = terminalRenderEpochRef.current
      queueManagedOutput(renderEpoch, event.data)
    })
    const removeExit = api.onExit(event => {
      if (event.sessionId !== managedSessionIdRef.current) return
      setConnection('exited')
      setManagedSession(current => {
        const exited = current ? {
          ...current,
          status: 'exited' as const,
          exitedAt: event.exitedAt,
          exitCode: event.exitCode,
          signal: event.signal
        } : current
        managedSessionRef.current = exited
        return exited
      })
      if (terminalRef.current) {
        terminalRef.current.options.disableStdin = true
        terminalRef.current.options.cursorBlink = false
      }
      if (!managedHydratedRef.current) {
        pendingManagedExitRef.current = event
        setMessage(translateRef.current(managedShellPresentation
          ? 'drawer.output.panel.exited'
          : 'monitor.aiTerminal.managedExited'))
        return
      }
      const renderEpoch = terminalRenderEpochRef.current
      const exitMarker = `${event.sessionId}:${event.exitedAt}:${event.exitCode ?? 'null'}`
      void enqueueTerminalRender(renderEpoch, current => writeManagedFrame(current, '', {
        marker: exitMarker,
        code: event.exitCode
      }))
      setMessage(translateRef.current(managedShellPresentation
        ? 'drawer.output.panel.exited'
        : 'monitor.aiTerminal.managedExited'))
    })
    return () => {
      removeOutput()
      removeExit()
    }
  }, [active, documentVisible, enqueueTerminalRender, managedShellPresentation, queueManagedOutput, writeManagedFrame])

  useEffect(() => {
    let cancelled = false
    const expectedPanelIdentity = panelIdentityKey
    const api = window.devhub?.r8?.terminal?.managed
    if (!active || !documentVisible) return () => { cancelled = true }
    if (directManagedSessionId) {
      const previousManagedSessionId = managedSessionIdRef.current
      if (previousManagedSessionId && previousManagedSessionId !== directManagedSessionId) {
        flushManagedInput()
        managedHydratedRef.current = false
        managedSequenceRef.current = 0
        pendingManagedEventsRef.current = []
        pendingManagedExitRef.current = null
        pendingManagedCharsRef.current = 0
        managedOutputBufferRef.current = ''
        managedOutputDrainScheduledRef.current = false
        managedOutputNeedsResyncRef.current = false
        managedPendingNeedsResyncRef.current = false
        managedFullReplayRequiredRef.current = true
        managedExitMarkerRef.current = null
        terminalRenderEpochRef.current += 1
        if (terminalRef.current) {
          terminalRef.current.options.disableStdin = true
          terminalRef.current.options.cursorBlink = false
        }
      }
      managedHydrationGenerationRef.current += 1
      modeRef.current = 'managed'
      managedSessionIdRef.current = directManagedSessionId
      setMode('managed')
      setManagedSession(null)
      setConnection('connecting')
      setMessage(null)
    } else if (taskId) {
      if (modeRef.current !== 'managed') showExternal()
    } else {
      return () => { cancelled = true }
    }
    if (!api) {
      if (directManagedSessionId) {
        setConnection('unavailable')
        setMessage(t(managedShellPresentation
          ? 'drawer.output.panel.unavailable'
          : 'monitor.aiTerminal.managedUnavailable'))
      }
      return () => { cancelled = true }
    }
    void api.list()
      .then(listed => {
        if (cancelled || !isCurrentPanelIdentity(expectedPanelIdentity)) return
        const existing = directManagedSessionId
          ? listed.sessions.find(session => session.id === directManagedSessionId)
          : taskId && taskPid && taskStartTime
            ? listed.sessions.find(session => isManagedSessionForTask(session, {
                id: taskId,
                startTime: taskStartTime,
                managedSessionId: taskManagedSessionId
              }))
            : undefined
        if (existing) {
          void hydrateManagedSession(existing)
        } else if (directManagedSessionId) {
          setConnection('unavailable')
          setMessage(t(managedShellPresentation
            ? 'drawer.output.panel.unavailable'
            : 'monitor.aiTerminal.managedUnavailable'))
        } else if (modeRef.current === 'managed') {
          showExternal()
        }
      })
      .catch(error => {
        if (!cancelled && directManagedSessionId && isCurrentPanelIdentity(expectedPanelIdentity)) {
          setConnection('unavailable')
          setMessage(error instanceof Error ? error.message : String(error))
        }
      })
    return () => { cancelled = true }
  }, [
    active,
    directManagedSessionId,
    documentVisible,
    flushManagedInput,
    hydrateManagedSession,
    isCurrentPanelIdentity,
    panelIdentityKey,
    showExternal,
    t,
    taskId,
    taskManagedSessionId,
    taskPid,
    taskStartTime,
    managedShellPresentation,
  ])

  const focusExternalWindow = useCallback(async () => {
    if (!task) return
    const expectedPanelIdentity = panelIdentityKey
    const focus = window.devhub?.aiTask?.focus
    if (!focus) {
      setMessage(t('monitor.aiTerminal.focusExternalFailed'))
      return
    }
    try {
      const result = await focus({ taskId: task.id, taskStartedAt: task.startTime })
      if (!isCurrentPanelIdentity(expectedPanelIdentity)) return
      setMessage(result.success
        ? t('monitor.aiTerminal.focusedExternal')
        : (result.error ?? t('monitor.aiTerminal.focusExternalFailed')))
    } catch (error) {
      if (isCurrentPanelIdentity(expectedPanelIdentity)) {
        setMessage(error instanceof Error ? error.message : String(error))
      }
    }
  }, [isCurrentPanelIdentity, panelIdentityKey, t, task])

  const stopManaged = useCallback(async () => {
    const sessionId = managedSessionIdRef.current
    const expectedPanelIdentity = panelIdentityKey
    const api = window.devhub?.r8?.terminal?.managed
    if (!sessionId || !api) return
    try {
      const result = await api.close({
        sessionId,
        confirmedBy: managedShellPresentation ? 'terminal-drawer-stop' : CONFIRMED_BY
      })
      if (
        !isCurrentPanelIdentity(expectedPanelIdentity)
        || managedSessionIdRef.current !== sessionId
      ) return
      if (result.session) {
        setManagedSession(result.session)
        setConnection(result.session.status === 'running' ? 'connected' : 'exited')
      }
      setMessage(result.ok
        ? (result.session?.status === 'exited'
            ? t(managedShellPresentation ? 'drawer.output.panel.exited' : 'monitor.aiTerminal.managedExited')
            : t(managedShellPresentation ? 'drawer.output.panel.stopRequested' : 'monitor.aiTerminal.managedStopRequested'))
        : (result.error ?? t(managedShellPresentation ? 'drawer.output.panel.stopFailed' : 'monitor.aiTerminal.managedStopFailed')))
    } catch (error) {
      if (isCurrentPanelIdentity(expectedPanelIdentity)) {
        setMessage(error instanceof Error ? error.message : String(error))
      }
    }
  }, [isCurrentPanelIdentity, managedShellPresentation, panelIdentityKey, t])

  const relaunchSavedSession = useCallback(async () => {
    if (!task?.tabId || relaunchingSaved) return
    const expectedPanelIdentity = panelIdentityKey
    const tabId = task.tabId
    const api = window.devhub?.r8?.tab
    if (!api?.relaunch) {
      setMessage(t('monitor.aiTerminal.savedRelaunchUnavailable'))
      return
    }
    setRelaunchingSaved(true)
    setMessage(null)
    try {
      const result = await api.relaunch({
        id: tabId,
        reattachIfRunning: true,
        confirmedBy: CONFIRMED_BY
      })
      if (!isCurrentPanelIdentity(expectedPanelIdentity)) return
      const item = result.items.find(candidate => candidate.tabId === tabId) ?? result.items[0]
      if (item?.managedSessionId) {
        const managedApi = window.devhub?.r8?.terminal?.managed
        const listed = await managedApi?.list()
        if (!isCurrentPanelIdentity(expectedPanelIdentity)) return
        const session = listed?.sessions.find(candidate => candidate.id === item.managedSessionId)
        if (session) await hydrateManagedSession(session)
      }
      if (item?.outcome === 'reattached') {
        setMessage(t('monitor.aiTerminal.savedReattached'))
      } else if (item?.outcome === 'launched') {
        setMessage(t('monitor.aiTerminal.savedLaunched'))
      } else {
        setMessage(item?.error ?? t('monitor.aiTerminal.savedRelaunchFailed'))
      }
    } catch (error) {
      if (isCurrentPanelIdentity(expectedPanelIdentity)) {
        setMessage(error instanceof Error ? error.message : String(error))
      }
    } finally {
      if (isCurrentPanelIdentity(expectedPanelIdentity)) setRelaunchingSaved(false)
    }
  }, [hydrateManagedSession, isCurrentPanelIdentity, panelIdentityKey, relaunchingSaved, t, task])

  const copyOutput = useCallback(async () => {
    const terminal = terminalRef.current
    if (!terminal) return
    const output = readTerminalBuffer(terminal)
    if (!output) return
    try {
      await navigator.clipboard.writeText(output)
      setMessage(t(managedShellPresentation ? 'drawer.output.panel.copied' : 'monitor.aiTerminal.copied'))
    } catch (error) {
      setMessage(error instanceof Error ? error.message : String(error))
    }
  }, [managedShellPresentation, t])

  const resyncManagedOutput = useCallback(async () => {
    const session = managedSessionRef.current
    if (session) await hydrateManagedSession(session, true)
  }, [hydrateManagedSession])

  useEffect(() => {
    if (!controlsRef) return
    const controls: ManagedTerminalPanelControls = {
      copyOutput,
      resync: resyncManagedOutput
    }
    controlsRef.current = controls
    return () => {
      if (controlsRef.current === controls) controlsRef.current = null
    }
  }, [controlsRef, copyOutput, resyncManagedOutput])

  const statusLabel = connection === 'connecting'
    ? t(managedShellPresentation ? 'drawer.output.panel.status.connecting' : 'monitor.aiTerminal.status.connecting')
    : connection === 'connected'
      ? t(managedShellPresentation ? 'drawer.output.panel.status.connected' : 'monitor.aiTerminal.status.connected')
      : connection === 'read-only'
        ? t(managedShellPresentation ? 'drawer.output.panel.status.unavailable' : 'monitor.aiTerminal.status.external')
        : connection === 'exited'
          ? t(managedShellPresentation ? 'drawer.output.panel.status.exited' : 'monitor.aiTerminal.status.exited')
          : t(managedShellPresentation ? 'drawer.output.panel.status.unavailable' : 'monitor.aiTerminal.status.unavailable')

  const displayPid = mode === 'managed' ? managedSession?.pid : task?.pid
  const displayPidLabel = displayPid
    ? `PID ${displayPid}`
    : t(managedShellPresentation ? 'drawer.output.panel.pidPending' : 'monitor.aiTerminal.pidPending')
  const backendLabel = mode === 'managed'
    ? 'ConPTY / node-pty'
    : t('monitor.aiTerminal.externalBackend')
  const cwdName = workingDirectoryName(cwd ?? managedSession?.cwd)
  const displayTitle = task?.alias
    ?? task?.autoName
    ?? managedSession?.title
    ?? t(managedShellPresentation ? 'drawer.output.panel.title' : 'monitor.aiTerminal.title')
  const refreshLabel = t(managedShellPresentation ? 'drawer.output.panel.refresh' : 'monitor.aiTerminal.refresh')
  const copyLabel = t(managedShellPresentation ? 'drawer.output.panel.copy' : 'monitor.aiTerminal.copy')
  const stopLabel = t(managedShellPresentation ? 'drawer.output.panel.stop' : 'monitor.aiTerminal.stopManaged')
  const exactCodexMigrationAvailable = task?.toolType !== 'codex'
    || (
      task?.identitySource === 'launch-record'
      && Boolean(task?.profileId)
      && Boolean(task?.codexSessionId)
    )
  const managedToolLaunchAvailable = task?.toolType === 'codex'
    ? exactCodexMigrationAvailable
    : Boolean(task && MANAGED_AI_TOOL_TYPES.has(task.toolType))

  return (
    <section
      className="flex h-full min-h-0 flex-col border-b border-surface-700 bg-surface-900"
      data-testid={managedShellPresentation ? 'managed-shell-terminal-panel' : 'ai-terminal-panel'}
      data-terminal-mode={mode}
      data-terminal-connection={connection}
      data-terminal-session-id={managedSession?.id ?? directManagedSessionId ?? undefined}
      data-preview-mode={mode === 'managed' ? 'pty' : 'external-recall'}
    >
      {!managedShellPresentation ? <header className="flex min-w-0 shrink-0 items-center justify-between gap-2 border-b border-surface-700 px-4 py-2">
        <div className="flex min-w-0 items-center gap-3">
          <span className="inline-flex h-8 w-8 shrink-0 items-center justify-center border-l-2 border-gold bg-surface-800 text-gold">
            <Icon token="lucide:SquareTerminal" decorative size={16} />
          </span>
          <div className="min-w-0">
            <h3 className="truncate text-sm font-semibold text-text-primary">
              {displayTitle}
              {cwdName ? ` · ${cwdName}` : ''}
            </h3>
            <p className="truncate text-[11px] text-text-muted">
              {displayPidLabel}{` · ${backendLabel} · `}{statusLabel}
            </p>
          </div>
        </div>
        <div className="flex items-center gap-1">
          {mode === 'external' && task ? (
            <>
              <button
                type="button"
                className="inline-flex h-8 items-center gap-1 border border-surface-600 bg-surface-800 px-2 text-[11px] text-text-secondary transition-colors hover:border-gold/60 hover:text-gold"
                onClick={() => { void focusExternalWindow() }}
                title={t('monitor.aiTerminal.focusExternal')}
              >
                <Icon token="lucide:ExternalLink" decorative size={12} />
                {t('monitor.aiTerminal.focusExternal')}
              </button>
              <button
                type="button"
                className="inline-flex h-8 items-center gap-1 border border-accent/60 bg-accent/10 px-2 text-[11px] font-semibold text-accent transition-colors hover:bg-accent/20 disabled:cursor-not-allowed disabled:opacity-50"
                onClick={() => { void activateManaged() }}
                disabled={creatingManaged || !managedToolLaunchAvailable}
                title={task.toolType === 'codex'
                  ? t(exactCodexMigrationAvailable
                      ? 'monitor.aiTerminal.resumeCodexTitle'
                      : 'monitor.aiTerminal.resumeCodexUnavailable')
                  : t(
                      managedToolLaunchAvailable
                        ? 'monitor.aiTerminal.startManaged'
                        : 'monitor.aiTerminal.managedToolUnsupported',
                      'This AI tool cannot be started as a DevHub native session'
                    )}
              >
                <Icon token="lucide:Zap" decorative size={12} />
                {creatingManaged
                  ? t(task.toolType === 'codex'
                      ? 'monitor.aiTerminal.resumeCodexResolving'
                      : 'monitor.aiTerminal.managedStarting')
                  : t(task.toolType === 'codex'
                      ? 'monitor.aiTerminal.resumeCodex'
                      : 'monitor.aiTerminal.managedMode')}
              </button>
              {task.tabId && (
                <button
                  type="button"
                  data-testid="ai-terminal-relaunch-saved"
                  className="btn-icon"
                  onClick={() => { void relaunchSavedSession() }}
                  disabled={relaunchingSaved}
                  title={t('monitor.aiTerminal.relaunchSavedTitle')}
                  aria-label={t('monitor.aiTerminal.relaunchSaved')}
                >
                  <Icon token="lucide:RotateCw" decorative size={14} />
                </button>
              )}
            </>
          ) : (
            <>
              {!managedShellPresentation && task?.identitySource !== 'managed-terminal' && (
                <button
                  type="button"
                  className="inline-flex h-8 items-center gap-1 border border-surface-600 bg-surface-800 px-2 text-[11px] text-text-secondary transition-colors hover:border-gold/60 hover:text-gold"
                  onClick={() => { showExternal() }}
                  title={t('monitor.aiTerminal.showExternal')}
                >
                  <Icon token="lucide:PanelTop" decorative size={12} />
                  {t('monitor.aiTerminal.externalMode')}
                </button>
              )}
              <button
                type="button"
                className="btn-icon"
                onClick={() => {
                  if (managedSession) void hydrateManagedSession(managedSession)
                }}
                title={refreshLabel}
                aria-label={refreshLabel}
              >
                <Icon token="lucide:RefreshCw" decorative size={14} />
              </button>
              <button
                type="button"
                className="btn-icon"
                onClick={() => { void copyOutput() }}
                title={copyLabel}
                aria-label={copyLabel}
              >
                <Icon token="lucide:Copy" decorative size={14} />
              </button>
              {managedSession?.status === 'running' && (
                <button
                  type="button"
                  className="btn-icon text-danger"
                  onClick={() => { void stopManaged() }}
                  title={stopLabel}
                  aria-label={stopLabel}
                >
                  <Icon token="lucide:Square" decorative size={13} />
                </button>
              )}
            </>
          )}
          {onClose ? (
            <button
              type="button"
              className="btn-icon"
              onClick={onClose}
              title={t('monitor.aiTerminal.close')}
              aria-label={t('monitor.aiTerminal.close')}
            >
              <Icon token="lucide:X" decorative size={14} />
            </button>
          ) : null}
        </div>
      </header> : null}

      <div className={`relative min-h-0 flex-1 overflow-hidden ${
        mode === 'managed' ? 'bg-[#25282f]' : 'bg-surface-950'
      }`}>
        {mode === 'external' && task && (
          <div
            className="absolute inset-0 z-10 flex items-center justify-center bg-surface-950 px-6"
            data-testid="ai-terminal-external-handoff"
            onDoubleClick={() => { void focusExternalWindow() }}
          >
            <div className="flex w-full max-w-xl items-start gap-4 border-l-4 border-gold bg-surface-900 p-5 shadow-sm">
              <span className="inline-flex h-10 w-10 shrink-0 items-center justify-center bg-surface-800 text-gold">
                <Icon token="lucide:SquareTerminal" decorative size={18} />
              </span>
              <div className="min-w-0 flex-1">
                <h4 className="text-sm font-semibold text-text-primary">
                  {t('monitor.aiTerminal.externalTitle')}
                </h4>
                <p className="mt-1 text-xs leading-5 text-text-secondary">
                  {t('monitor.aiTerminal.externalDescription')}
                </p>
                <p className="mt-1 text-[11px] leading-5 text-text-muted">
                  {t(exactCodexMigrationAvailable
                    ? 'monitor.aiTerminal.externalHint'
                    : 'monitor.aiTerminal.externalHintUnavailable')}
                </p>
                <button
                  type="button"
                  className="mt-4 inline-flex h-8 items-center gap-2 border border-gold/60 bg-gold/10 px-3 text-xs font-semibold text-gold transition-colors hover:bg-gold/20"
                  onClick={(event) => {
                    event.stopPropagation()
                    void focusExternalWindow()
                  }}
                >
                  <Icon token="lucide:ExternalLink" decorative size={13} />
                  {t('monitor.aiTerminal.focusExternal')}
                </button>
              </div>
            </div>
          </div>
        )}
        <div
          className={`absolute inset-0 bg-[#25282f] px-3 py-2 ${
            mode === 'managed' ? 'opacity-100' : 'pointer-events-none opacity-0'
          }`}
          ref={containerRef}
          data-testid={managedShellPresentation ? 'managed-shell-terminal-output' : 'ai-terminal-output'}
          aria-hidden={mode !== 'managed'}
          onClick={() => terminalRef.current?.focus()}
        />
        {managedShellPresentation && message ? (
          <p
            className="pointer-events-none absolute bottom-2 right-3 z-10 max-w-[70%] truncate bg-[#1d1916]/90 px-2 py-1 text-[10px] text-[#d7c9b9]"
            data-testid="managed-shell-terminal-status"
            role="status"
          >
            {message}
          </p>
        ) : null}
      </div>

      {!managedShellPresentation && (mode === 'external' ? (
        message && (
          <div className="shrink-0 border-t border-[#40372f] bg-[#1d1916] px-3 py-2">
            <p className="text-xs text-[#d7c9b9]" role="status">{message}</p>
          </div>
        )
      ) : (
        <div className="shrink-0 border-t border-[#40372f] bg-[#1d1916] px-3 py-2">
          {message && <p className="mb-1 text-xs text-[#d7c9b9]" role="status">{message}</p>}
          <p className="text-[10px] text-[#8f8377]">
            {t(managedShellPresentation ? 'drawer.output.panel.hint' : 'monitor.aiTerminal.managedHint')}
          </p>
        </div>
      ))}
    </section>
  )
}

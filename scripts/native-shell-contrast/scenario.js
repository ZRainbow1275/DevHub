// Both hosts execute this exact file in the owned appearance page.
(async () => {
  const delay = ms => new Promise(resolve => setTimeout(resolve, ms))
  const wait = async (read, stage) => {
    const deadline = performance.now() + 8000
    do {
      const value = read()
      if (value) return value
      await delay(75)
    } while (performance.now() < deadline)
    throw new Error(stage)
  }
  const snapshot = () => {
    const { palette, density, radiusFamily, motionLevel } = document.documentElement.dataset
    return { palette, density, radiusFamily, motionLevel, color: getComputedStyle(document.body).backgroundColor }
  }
  const status = () => document.querySelector('.contrast')?.dataset.appearanceStatus
  try {
    const phase = window.__contrastPhase
    if (phase !== 'first' && phase !== 'reopen') throw new Error('phase')
    await wait(() => status() === 'ready', 'load persisted appearance')
    const readyMs = Math.round(performance.now())
    const initial = snapshot()
    const viewport = { width: innerWidth, height: innerHeight, scale: devicePixelRatio }
    if (initial.palette !== (phase === 'first' ? 'constructivism' : 'light')) throw new Error('initial palette')
    const changes = []
    if (phase === 'first') {
      window.__contrastIdleStarted = true
      await delay(12000)
      for (const palette of ['dark', 'light']) {
        const card = await wait(() => {
          const node = document.querySelector(`[data-testid="palette-option-${palette}"]`)
          if (!(node instanceof HTMLButtonElement) || node.disabled) return null
          node.scrollIntoView({ block: 'nearest', behavior: 'instant' })
          const r = node.getBoundingClientRect()
          return node.contains(document.elementFromPoint(r.x + r.width / 2, r.y + r.height / 2)) ? node : null
        }, 'visible palette button')
        card.click()
        await wait(() => status() === 'saved' && snapshot().palette === palette, 'acknowledged palette save')
        changes.push(snapshot())
      }
      if (changes[0].color === changes[1].color) throw new Error('palette surface did not repaint')
    } else {
      // Keep the persisted selection visible in the captured reopen frame.
      const selected = document.querySelector('[data-testid="palette-option-light"][data-recommended-state-active="true"]')
      if (!(selected instanceof HTMLButtonElement)) throw new Error('reopen selection')
      selected.scrollIntoView({ block: 'nearest', behavior: 'instant' })
    }
    window.__contrastResult = { ok: true, phase, readyMs, viewport, initial, changes }
  } catch (error) {
    window.__contrastResult = { ok: false, stage: String(error?.message ?? error).slice(0, 120) }
  }
})()

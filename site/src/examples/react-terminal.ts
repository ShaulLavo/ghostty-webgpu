'use client'

import { createElement, useEffect, useRef } from 'react'

export function TerminalPane() {
  const host = useRef<HTMLDivElement>(null)
  useEffect(() => {
    const element = host.current!
    const controller = new AbortController()
    async function start() {
      const { mountTerminal } = await import('./minimal.js')
      if (!controller.signal.aborted) await mountTerminal(element, controller.signal)
    }
    void start().catch((error: unknown) => {
      if (!controller.signal.aborted) console.error(error)
    })
    return () => controller.abort()
  }, [])
  return createElement('div', { ref: host, style: { height: '20rem' } })
}

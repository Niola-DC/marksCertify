// ============================================================
// MARKSCERTIFY — Hosted design editor (partner schools)
// File: /app/design/page.js
//
// Opened from a signed link a partner platform creates with
// POST /api/v1/editor-links: /design#t=<link token>&return=<https url>.
// The link token is swapped for a 2-hour editor session, then removed
// from the address bar. The session is kept in sessionStorage so a
// reload keeps working; closing the tab ends it. No MarksCertify
// branding: the page shows the school's name and logo.
// ============================================================

'use client'

import { useEffect, useRef, useState } from 'react'
import CustomDesignEditor from '../components/CustomDesignEditor'

const STORAGE_KEY = 'mc-design-session'

function safeReturnUrl(value) {
  try {
    const url = new URL(value)
    return url.protocol === 'https:' ? url.toString() : null
  } catch {
    return null
  }
}

function readStored() {
  try {
    const stored = JSON.parse(sessionStorage.getItem(STORAGE_KEY) || 'null')
    if (stored?.sessionToken && Date.parse(stored.expiresAt) > Date.now()) return stored
  } catch {}
  return null
}

export default function HostedDesignPage() {
  const [state, setState] = useState({ status: 'loading' })
  const [school, setSchool] = useState(null)
  const started = useRef(false)

  useEffect(() => {
    // Effects can run twice in development; the link token is single-read.
    if (started.current) return
    started.current = true
    async function start() {
      const params = new URLSearchParams(window.location.hash.slice(1))
      const linkToken = params.get('t')
      const returnUrl = safeReturnUrl(params.get('return'))

      if (!linkToken) {
        const stored = readStored()
        setState(stored ? { status: 'ready', ...stored } : { status: 'error', message: 'Open the certificate design editor from your school platform.' })
        return
      }

      // Drop the token from the address bar and history straight away.
      window.history.replaceState(null, '', window.location.pathname)

      try {
        const res = await fetch('/api/editor/session', {
          method: 'POST',
          headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify({ token: linkToken }),
        })
        const json = await res.json()
        if (!res.ok) throw new Error(json.error || 'Could not open the editor.')
        const session = { sessionToken: json.sessionToken, expiresAt: json.expiresAt, returnUrl }
        try { sessionStorage.setItem(STORAGE_KEY, JSON.stringify(session)) } catch {}
        setState({ status: 'ready', ...session })
      } catch (err) {
        setState({ status: 'error', message: err.message })
      }
    }
    start()
  }, [])

  return (
    <main className="min-h-screen bg-zinc-50">
      <header className="border-b border-zinc-200 bg-white">
        <div className="mx-auto max-w-6xl px-4 py-4 flex items-center gap-3">
          {school?.logoUrl && /^https:\/\//.test(school.logoUrl) && (
            // eslint-disable-next-line @next/next/no-img-element
            <img src={school.logoUrl} alt="" className="h-8 w-auto" />
          )}
          <div>
            <p className="text-sm font-semibold text-zinc-900">{school?.schoolName || 'Certificate design'}</p>
            {school?.schoolName && <p className="text-xs text-zinc-500">Certificate design</p>}
          </div>
        </div>
      </header>

      <div className="mx-auto max-w-6xl px-4 py-6">
        {state.status === 'loading' && <p className="text-sm text-zinc-400">Opening the editor…</p>}

        {state.status === 'error' && (
          <div className="max-w-lg bg-white rounded-xl border border-zinc-200 p-6">
            <h1 className="text-base font-semibold text-zinc-900">The editor couldn’t open</h1>
            <p className="text-sm text-zinc-500 mt-2">{state.message}</p>
          </div>
        )}

        {state.status === 'ready' && (
          <CustomDesignEditor
            authToken={state.sessionToken}
            backHref={state.returnUrl || null}
            backLabel="← Back"
            onLoad={setSchool}
          />
        )}
      </div>
    </main>
  )
}

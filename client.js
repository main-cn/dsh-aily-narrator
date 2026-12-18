window.__ModuleLoader__.load({
  id: 'dsh-aily-narrator',
  factory(require) {
    const React = require('react')
    const { useCallback, useEffect, useRef, useState } = React
    const h = React.createElement
    const NS = 'a11y-narrator'

    const zh = {
      toggle: '朗读稿',
      title: '朗读稿',
      close: '收起',
      refresh: '刷新',
      read: '朗读',
      stop: '停止朗读',
      latest: '最新回答',
      earlier: '更早的朗读稿',
      loading: '正在读取朗读稿…',
      empty: '还没有可朗读的完整回答。',
      loadError: '读取朗读稿失败，请稍后重试。',
      hint: '这里只展示朗读稿；工具步骤等内部信息不参与朗读。',
      skipped: '已跳过 {count} 个内部步骤。',
      unsupported: '这个浏览器没有可用的本地语音朗读功能。',
      speechFailed: '朗读失败，请再试一次。',
      speechMode: '播报方式',
      modeScreenReader: '屏幕阅读器',
      modeBrowser: '浏览器语音',
      screenReaderHint: '不会启动浏览器语音；请直接用读屏软件浏览下面的朗读稿。',
      browserHint: '会使用浏览器语音；使用读屏软件时请选择“屏幕阅读器”，避免双重播报。',
      'segment.speech': '要读',
      'segment.cue': '特殊处理',
      'segment.notice': '提醒',
    }

    const en = {
      toggle: 'Reading script',
      title: 'Reading script',
      close: 'Hide',
      refresh: 'Refresh',
      read: 'Read aloud',
      stop: 'Stop reading',
      latest: 'Latest reply',
      earlier: 'Earlier scripts',
      loading: 'Loading reading script…',
      empty: 'No completed reply is ready to read yet.',
      loadError: 'Could not load the reading script. Try again.',
      hint: 'Only the reading script appears here. Internal steps such as tool calls are not spoken.',
      skipped: '{count} internal steps were skipped.',
      unsupported: 'This browser does not provide local speech synthesis.',
      speechFailed: 'Reading failed. Try again.',
      speechMode: 'Speech output',
      modeScreenReader: 'Screen reader',
      modeBrowser: 'Browser voice',
      screenReaderHint: 'Browser speech is off. Use your screen reader to read the script below.',
      browserHint: 'Uses browser speech. If you use a screen reader, choose “Screen reader” to avoid double speech.',
      'segment.speech': 'Read',
      'segment.cue': 'Special handling',
      'segment.notice': 'Notice',
    }

    const text = { color: 'var(--dsw-alias-label-primary)' }
    const muted = { color: 'var(--dsw-alias-label-secondary)' }
    const border = '1px solid var(--dsw-alias-border-l1)'

    const baseButton = {
      appearance: 'none',
      border,
      background: 'transparent',
      color: 'var(--dsw-alias-label-primary)',
      borderRadius: 8,
      padding: '4px 10px',
      minHeight: 28,
      boxSizing: 'border-box',
      font: 'inherit',
      fontSize: 12,
      lineHeight: 1.5,
      cursor: 'pointer',
    }

    const badgeStyles = {
      speech: {
        color: 'var(--dsw-alias-brand-primary)',
        borderColor: 'var(--dsw-alias-brand-primary)',
      },
      cue: {
        color: 'var(--dsw-alias-state-warn-primary)',
        borderColor: 'var(--dsw-alias-state-warn-primary)',
      },
      notice: {
        color: 'var(--dsw-alias-state-error-primary)',
        borderColor: 'var(--dsw-alias-state-error-primary)',
      },
    }

    const focusCss = [
      '[data-a11y-narrator] button:focus-visible,',
      '[data-a11y-narrator] select:focus-visible,',
      '[data-a11y-narrator] summary:focus-visible,',
      '[data-a11y-narrator] h2:focus-visible {',
      '  outline: 2px solid var(--dsw-alias-brand-primary);',
      '  outline-offset: 2px;',
      '}',
    ].join('\n')

    function useTranslator(t) {
      return useCallback(
        (key, values) => {
          const fromHost = typeof t === 'function' ? t(key) : key
          let translated =
            typeof fromHost === 'string' && fromHost !== key && fromHost !== `${NS}.${key}`
              ? fromHost
              : undefined
          if (!translated) {
            const lang = (
              (typeof document !== 'undefined' && document.documentElement.lang) ||
              (typeof navigator !== 'undefined' && navigator.language) ||
              'en'
            ).toLowerCase()
            translated = (lang.startsWith('zh') ? zh : en)[key] || key
          }
          if (!values) return translated
          return translated.replace(/\{(\w+)\}/g, (_, name) =>
            Object.prototype.hasOwnProperty.call(values, name) ? String(values[name]) : `{${name}}`,
          )
        },
        [t],
      )
    }

    function formatTime(value) {
      if (!value) return ''
      const date = new Date(value)
      if (Number.isNaN(date.getTime())) return ''
      return date.toLocaleTimeString([], { hour: '2-digit', minute: '2-digit' })
    }

    function RecordView({ record, latest, speaking, onSpeak, tr, canSpeak }) {
      const when = formatTime(record.createdAt)
      const segments = Array.isArray(record.segments) ? record.segments : []
      const recordLabel = latest ? tr('latest') : when || tr('earlier')

      return h(
        'section',
        {
          style: {
            borderTop: latest ? 'none' : border,
            paddingTop: latest ? 0 : 8,
            marginTop: latest ? 0 : 8,
          },
        },
        h(
          'div',
          {
            style: {
              display: 'flex',
              alignItems: 'center',
              flexWrap: 'wrap',
              gap: 8,
              marginBottom: 4,
            },
          },
          h(
            'span',
            { style: { ...muted, fontSize: 11, fontWeight: 600 } },
            latest ? tr('latest') : when || tr('earlier'),
          ),
          when && latest
            ? h('span', { style: { ...muted, fontSize: 11 } }, when)
            : null,
          h('span', { style: { flex: '1 1 auto' } }),
          canSpeak
            ? h(
                'button',
                {
                  type: 'button',
                  onClick: () => onSpeak(record),
                  'aria-pressed': speaking,
                  'aria-label': `${speaking ? tr('stop') : tr('read')} · ${recordLabel}`,
                  style: {
                    ...baseButton,
                    borderColor: speaking
                      ? 'var(--dsw-alias-brand-primary)'
                      : 'var(--dsw-alias-border-l1)',
                    color: speaking
                      ? 'var(--dsw-alias-brand-primary)'
                      : 'var(--dsw-alias-label-primary)',
                  },
                },
                speaking ? tr('stop') : tr('read'),
              )
            : null,
        ),
        h(
          'ul',
          { style: { listStyle: 'none', margin: 0, padding: 0 } },
          ...segments.map((segment, index) =>
            h(
              'li',
              {
                key: `${record.sourceId}:${index}`,
                style: {
                  display: 'flex',
                  alignItems: 'flex-start',
                  gap: 8,
                  marginTop: 6,
                },
              },
              h(
                'span',
                {
                  style: {
                    flex: '0 0 auto',
                    border,
                    borderRadius: 999,
                    padding: '0 7px',
                    fontSize: 11,
                    lineHeight: '19px',
                    whiteSpace: 'nowrap',
                    ...badgeStyles[segment.type || 'speech'],
                  },
                },
                tr(`segment.${segment.type || 'speech'}`),
              ),
              h(
                'span',
                {
                  style: {
                    ...text,
                    flex: '1 1 auto',
                    minWidth: 0,
                    whiteSpace: 'pre-wrap',
                    overflowWrap: 'anywhere',
                  },
                },
                segment.text || '',
              ),
            ),
          ),
        ),
        record.silentCount > 0
          ? h(
              'div',
              { style: { ...muted, fontSize: 11, marginTop: 6 } },
              tr('skipped', { count: record.silentCount }),
            )
          : null,
      )
    }

    function A11yNarrator({ sessionId, t }) {
      const tr = useTranslator(t)
      const [open, setOpen] = useState(false)
      const [records, setRecords] = useState([])
      const [loading, setLoading] = useState(false)
      const [loadFailed, setLoadFailed] = useState(false)
      const [statusKey, setStatusKey] = useState(null)
      const [speakingId, setSpeakingId] = useState(null)
      const [refreshCount, setRefreshCount] = useState(0)
      const [speakMode, setSpeakMode] = useState(() => {
        try {
          if (typeof window !== 'undefined' && window.localStorage.getItem('a11y-narrator.speechMode') === 'browser') {
            return 'browser'
          }
        } catch {
          // Storage can be unavailable when the page is sandboxed.
        }
        return 'screen-reader'
      })
      const runIdRef = useRef(0)
      const speakingRef = useRef(null)
      const rootRef = useRef(null)
      const toggleRef = useRef(null)
      const titleRef = useRef(null)
      const wasOpenRef = useRef(false)

      const stopSpeaking = useCallback(() => {
        runIdRef.current += 1
        speakingRef.current = null
        setSpeakingId(null)
        try {
          if (
            typeof window !== 'undefined' &&
            'speechSynthesis' in window &&
            window.speechSynthesis
          ) {
            window.speechSynthesis.cancel()
          }
        } catch {
          // A browser without working speech synthesis should not break the panel.
        }
      }, [])

      const changeSpeakMode = useCallback(
        (next) => {
          const mode = next === 'browser' ? 'browser' : 'screen-reader'
          if (mode === 'screen-reader') stopSpeaking()
          setSpeakMode(mode)
          try {
            if (typeof window !== 'undefined') {
              window.localStorage.setItem('a11y-narrator.speechMode', mode)
            }
          } catch {
            // The mode still applies for this page view without localStorage.
          }
        },
        [stopSpeaking],
      )

      useEffect(() => {
        return () => stopSpeaking()
      }, [stopSpeaking])

      useEffect(() => {
        stopSpeaking()
        setRecords([])
        setLoadFailed(false)
        setStatusKey(null)
      }, [sessionId, stopSpeaking])

      useEffect(() => {
        if (open) {
          wasOpenRef.current = true
          titleRef.current?.focus()
        } else if (wasOpenRef.current) {
          wasOpenRef.current = false
          toggleRef.current?.focus()
        }
      }, [open])

      useEffect(() => {
        if (!open) return undefined

        const controller = new AbortController()
        let disposed = false
        let inFlight = false

        const load = async (first) => {
          if (inFlight) return
          inFlight = true
          if (first) {
            setLoading(true)
            setLoadFailed(false)
          }
          try {
            const address =
              `/a11y-narrator/feed?sessionId=${encodeURIComponent(sessionId)}&limit=5`
            const response = await fetch(address, {
              credentials: 'same-origin',
              cache: 'no-store',
              headers: { accept: 'application/json' },
              signal: controller.signal,
            })
            if (!response.ok) throw new Error(`HTTP ${response.status}`)
            const data = await response.json()
            if (disposed) return
            setRecords(Array.isArray(data.records) ? data.records : [])
            setLoadFailed(false)
          } catch (error) {
            if (disposed || error?.name === 'AbortError') return
            setLoadFailed(true)
          } finally {
            if (!disposed) {
              setLoading(false)
              inFlight = false
            }
          }
        }

        void load(true)
        const timer = window.setInterval(() => {
          if (typeof document !== 'undefined') {
            if (document.visibilityState === 'hidden') return
            if (rootRef.current && rootRef.current.contains(document.activeElement)) return
          }
          void load(false)
        }, 4000)

        return () => {
          disposed = true
          controller.abort()
          window.clearInterval(timer)
        }
      }, [open, sessionId, refreshCount])

      const speak = useCallback(
        (record) => {
          if (speakMode !== 'browser') return
          const speech =
            typeof window !== 'undefined' &&
            window.speechSynthesis &&
            typeof window.SpeechSynthesisUtterance === 'function'
              ? window.speechSynthesis
              : null

          if (speakingRef.current === record.sourceId) {
            stopSpeaking()
            return
          }
          if (!speech) {
            setStatusKey('unsupported')
            return
          }

          try {
            speech.cancel()
          } catch {
            // Continue with the new request if cancel is unavailable.
          }

          const parts = (Array.isArray(record.segments) ? record.segments : [])
            .map((segment) => (typeof segment.text === 'string' ? segment.text.trim() : ''))
            .filter((value) => value.length > 0)
          if (parts.length === 0) return

          const run = runIdRef.current + 1
          runIdRef.current = run
          speakingRef.current = record.sourceId
          setSpeakingId(record.sourceId)
          setStatusKey(null)
          let next = 0

          const speakNext = () => {
            if (runIdRef.current !== run) return
            if (next >= parts.length) {
              speakingRef.current = null
              setSpeakingId(null)
              return
            }
            try {
              const utterance = new window.SpeechSynthesisUtterance(parts[next])
              next += 1
              utterance.lang =
                (typeof document !== 'undefined' &&
                  (document.documentElement.lang || document.documentElement.getAttribute('lang'))) ||
                (typeof navigator !== 'undefined' && navigator.language) ||
                'en'
              utterance.onend = () => {
                if (runIdRef.current === run) speakNext()
              }
              utterance.onerror = (event) => {
                if (runIdRef.current !== run) return
                if (event?.error === 'canceled' || event?.error === 'interrupted') return
                speakingRef.current = null
                setSpeakingId(null)
                setStatusKey('speechFailed')
              }
              speech.speak(utterance)
            } catch {
              if (runIdRef.current === run) {
                speakingRef.current = null
                setSpeakingId(null)
                setStatusKey('speechFailed')
              }
            }
          }

          speakNext()
        },
        [speakMode, stopSpeaking],
      )

      const closePanel = useCallback(() => {
        stopSpeaking()
        setLoading(false)
        setOpen(false)
      }, [stopSpeaking])

      const toggleOpen = () => {
        if (open) closePanel()
        else {
          setLoadFailed(false)
          setLoading(true)
          setOpen(true)
        }
      }

      const handleKeyDown = useCallback(
        (event) => {
          if (event.key === 'Escape' && open) {
            event.preventDefault()
            event.stopPropagation()
            closePanel()
          }
        },
        [open, closePanel],
      )

      const latest = records.length > 0 ? records[records.length - 1] : null
      const older = records.slice(0, -1).reverse()
      const titleId = 'a11y-narrator-heading'
      const hintId = 'a11y-narrator-mode-hint'

      const toggle = h(
        'div',
        { style: { width: '100%', display: 'flex', justifyContent: 'flex-end' } },
        h(
          'button',
          {
            type: 'button',
            ref: toggleRef,
            onClick: toggleOpen,
            'aria-expanded': open,
            'aria-controls': 'a11y-narrator-panel',
            style: {
              ...baseButton,
              borderRadius: 999,
              padding: '4px 12px',
              background: 'var(--dsw-alias-bg-layer-1)',
            },
          },
          tr('toggle'),
        ),
      )

      const panel = open
        ? h(
            'section',
            {
              id: 'a11y-narrator-panel',
              'aria-labelledby': titleId,
              style: {
                border,
                borderRadius: 12,
                background: 'var(--dsw-alias-bg-layer-1)',
                color: 'var(--dsw-alias-label-primary)',
                padding: '10px 12px',
                fontSize: 12,
                lineHeight: 1.55,
                boxSizing: 'border-box',
                maxHeight: 360,
                overflowY: 'auto',
              },
            },
            h(
              'div',
              { style: { display: 'flex', alignItems: 'center', gap: 8, flexWrap: 'wrap' } },
              h(
                'h2',
                {
                  id: titleId,
                  ref: titleRef,
                  tabIndex: -1,
                  style: { fontSize: 13, fontWeight: 600, margin: 0 },
                },
                tr('title'),
              ),
              h('span', { style: { ...muted, flex: '1 1 auto' } }, tr('hint')),
              h(
                'button',
                {
                  type: 'button',
                  onClick: () => setRefreshCount((value) => value + 1),
                  style: baseButton,
                },
                tr('refresh'),
              ),
              h(
                'button',
                {
                  type: 'button',
                  onClick: closePanel,
                  style: baseButton,
                },
                tr('close'),
              ),
            ),
            h(
              'div',
              {
                style: {
                  display: 'flex',
                  alignItems: 'center',
                  flexWrap: 'wrap',
                  gap: 8,
                  marginTop: 6,
                },
              },
              h(
                'label',
                { style: { ...muted, fontSize: 11, display: 'inline-flex', alignItems: 'center', gap: 6 } },
                tr('speechMode'),
                h(
                  'select',
                  {
                    value: speakMode,
                    onChange: (event) => changeSpeakMode(event.target.value),
                    'aria-describedby': hintId,
                    style: {
                      border,
                      background: 'var(--dsw-alias-bg-layer-2)',
                      color: 'var(--dsw-alias-label-primary)',
                      borderRadius: 8,
                      padding: '3px 6px',
                      minHeight: 28,
                      font: 'inherit',
                      fontSize: 12,
                    },
                  },
                  h('option', { value: 'screen-reader' }, tr('modeScreenReader')),
                  h('option', { value: 'browser' }, tr('modeBrowser')),
                ),
              ),
              h(
                'span',
                { id: hintId, style: { ...muted, fontSize: 11 } },
                tr(speakMode === 'screen-reader' ? 'screenReaderHint' : 'browserHint'),
              ),
            ),
            statusKey
              ? h(
                  'div',
                  {
                    role: 'status',
                    style: { color: 'var(--dsw-alias-state-error-primary)', marginTop: 6 },
                  },
                  tr(statusKey),
                )
              : null,
            loading && records.length === 0
              ? h('div', { role: 'status', style: { ...muted, marginTop: 8 } }, tr('loading'))
              : null,
            loadFailed
              ? h(
                  'div',
                  {
                    role: 'status',
                    style: { color: 'var(--dsw-alias-state-error-primary)', marginTop: 8 },
                  },
                  tr('loadError'),
                )
              : null,
            !loading && !loadFailed && records.length === 0
              ? h('div', { style: { ...muted, marginTop: 8 } }, tr('empty'))
              : null,
            latest
              ? h(
                  'div',
                  { style: { marginTop: 8 } },
                  h(RecordView, {
                    record: latest,
                    latest: true,
                    speaking: speakingId === latest.sourceId,
                    onSpeak: speak,
                    tr,
                    canSpeak: speakMode === 'browser',
                  }),
                )
              : null,
            older.length > 0
              ? h(
                  'details',
                  { style: { marginTop: 8 } },
                  h(
                    'summary',
                    { style: { ...muted, cursor: 'pointer', fontSize: 12 } },
                    tr('earlier'),
                  ),
                  ...older.map((record) =>
                    h(RecordView, {
                      key: record.sourceId,
                      record,
                      latest: false,
                      speaking: speakingId === record.sourceId,
                      onSpeak: speak,
                      tr,
                      canSpeak: speakMode === 'browser',
                    }),
                  ),
                )
              : null,
          )
        : null

      return h(
        'div',
        {
          ref: rootRef,
          'data-a11y-narrator': 'true',
          onKeyDown: handleKeyDown,
          style: { width: '100%', display: 'flex', flexDirection: 'column', gap: 6 },
        },
        h('style', null, focusCss),
        toggle,
        panel,
      )
    }

    return {
      inject: ['slots', 'locale'],
      apply(ctx) {
        ctx.effect(() => ctx.locale.register(NS, 'zh', zh), 'a11y-narrator: zh locale')
        ctx.effect(() => ctx.locale.register(NS, 'en', en), 'a11y-narrator: en locale')
        ctx.slots.inject('conversation.composer.dock', () =>
          ctx.slots.register(
            {
              name: 'conversation.composer.dock',
              id: 'a11y-narrator',
              order: 30,
              label: () => 'A11y narrator',
              locale: NS,
            },
            A11yNarrator,
          ),
        )
      },
    }
  },
})

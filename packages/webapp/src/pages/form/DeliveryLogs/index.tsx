import {
  IconAlertCircle,
  IconCheck,
  IconClock,
  IconCopy,
  IconMinus,
  IconRefresh,
  IconRotateClockwise2,
  IconX
} from '@tabler/icons-react'
import { useEffect, useMemo, useRef, useState } from 'react'
import { useSearchParams } from 'react-router-dom'

import { IntegrationService } from '@/services'
import { cn, useParam } from '@/utils'
import { dayjs } from '@/utils/date'
import { date } from '@kyndform/utils'

import { Badge, Button, EmptyState, Loader, Tooltip, useToast } from '@/components'
import { useFormStore } from '@/store'

export interface DeliveryLogItem {
  id: string
  formId: string
  integrationId: string
  appId: string
  submissionId: string
  endpointUrl?: string
  requestMethod?: string
  requestPayload?: string
  responseStatus?: number
  responseBody?: string
  executionDurationMs?: number
  errorMessage?: string
  attempts: number
  status: string
  history?: Array<{
    at: string
    status: string
    responseStatus?: number
    executionDurationMs?: number
    errorMessage?: string
  }>
  isAlertSent: boolean
  createdAt: string
}

const PAGE_SIZE = 50

type Filter = 'all' | 'success' | 'failed' | 'pending' | 'paused' | 'skipped'

const FILTERS: Array<{
  value: Filter
  label: string
  dot?: string
  statuses: string[]
  hideEmpty?: boolean
}> = [
  { value: 'all', label: 'All', statuses: [] },
  { value: 'success', label: 'Success', dot: 'bg-emerald-500', statuses: ['success'] },
  { value: 'failed', label: 'Failed', dot: 'bg-rose-500', statuses: ['failed'] },
  {
    value: 'pending',
    label: 'In progress',
    dot: 'bg-sky-500',
    statuses: ['queued', 'retrying'],
    hideEmpty: true
  },
  {
    value: 'paused',
    label: 'Paused',
    dot: 'bg-amber-500',
    statuses: ['paused'],
    hideEmpty: true
  },
  {
    value: 'skipped',
    label: 'Skipped',
    dot: 'bg-slate-400',
    statuses: ['skipped'],
    hideEmpty: true
  }
]

const STATUS_BADGES: Record<string, { label: string; color: string }> = {
  success: { label: 'Delivered', color: 'green' },
  skipped: { label: 'Skipped', color: 'zinc' },
  paused: { label: 'Paused', color: 'amber' },
  queued: { label: 'Queued', color: 'sky' },
  retrying: { label: 'Retrying', color: 'sky' },
  failed: { label: 'Failed', color: 'red' }
}

function isPending(status: string) {
  return status === 'queued' || status === 'retrying'
}

function tryFormatJson(val?: string): string {
  if (!val) return ''
  try {
    const parsed = typeof val === 'string' ? JSON.parse(val) : val
    return JSON.stringify(parsed, null, 2)
  } catch {
    return String(val)
  }
}

export default function FormLogs() {
  const { formId } = useParam()
  const { form } = useFormStore()
  const [searchParams, setSearchParams] = useSearchParams()
  const toast = useToast()
  const retryRefreshTimer = useRef<ReturnType<typeof setTimeout> | null>(null)

  const targetFormId = formId || (form as any)?.id || (form as any)?._id
  const appIdFilter = searchParams.get('appId') || undefined

  const [loading, setLoading] = useState(false)
  const [loadingMore, setLoadingMore] = useState(false)
  const [retryingId, setRetryingId] = useState<string | null>(null)
  const [logs, setLogs] = useState<DeliveryLogItem[]>([])
  const [total, setTotal] = useState(0)
  const [selectedLog, setSelectedLog] = useState<DeliveryLogItem | null>(null)
  const [activeTab, setActiveTab] = useState<'request' | 'response' | 'details'>('request')
  const [filter, setFilter] = useState<Filter>('all')
  const [counts, setCounts] = useState<Record<string, number>>({})
  const [replayingAll, setReplayingAll] = useState(false)
  const requestId = useRef(0)
  const [copiedKey, setCopiedKey] = useState<string | null>(null)

  async function fetchLogs(append = false) {
    const id = targetFormId
    if (!id) return
    const currentRequest = ++requestId.current
    if (append) {
      setLoadingMore(true)
    } else {
      setLoading(true)
    }

    try {
      const skip = append ? logs.length : 0
      const res = await IntegrationService.getLogs(
        id,
        undefined,
        PAGE_SIZE,
        skip,
        appIdFilter,
        FILTERS.find(f => f.value === filter)?.statuses
      )
      // The filter may have changed while this request was running.
      if (res?.logs && currentRequest === requestId.current) {
        setLogs(prev =>
          append ? [...prev, ...(res.logs as DeliveryLogItem[])] : (res.logs as DeliveryLogItem[])
        )
        setTotal(res.total)
        setCounts(res.counts || {})
        setSelectedLog(
          prev => (prev && (res.logs as DeliveryLogItem[]).find(l => l.id === prev.id)) || prev
        )
      }
    } catch (err) {
      console.error('Failed to fetch delivery logs:', err)
    } finally {
      if (currentRequest === requestId.current) {
        setLoading(false)
        setLoadingMore(false)
      }
    }
  }

  // The delayed refresh after a replay must use the filter of that moment.
  const latestFetchLogs = useRef(fetchLogs)
  latestFetchLogs.current = fetchLogs

  useEffect(() => {
    setSelectedLog(null)
    setFilter('all')
    setActiveTab('request')
  }, [targetFormId, appIdFilter])

  useEffect(() => {
    fetchLogs(false)
  }, [targetFormId, appIdFilter, filter])

  useEffect(() => {
    return () => {
      if (retryRefreshTimer.current) {
        clearTimeout(retryRefreshTimer.current)
      }
    }
  }, [])

  async function handleRetry(log: DeliveryLogItem) {
    const id = targetFormId
    if (!id || retryingId) return
    setRetryingId(log.id)
    try {
      const res = await IntegrationService.retryDelivery(id, log.id)
      if (res) {
        toast({
          title: 'Retry Queued',
          message: `Re-queued ${log.appId} delivery for submission ${log.submissionId}.`
        })
        await refreshAfterReplay()
      }
    } catch (err: any) {
      toast({ title: 'Replay failed', message: err.message })
    } finally {
      setRetryingId(null)
    }
  }

  async function handleReplayAll() {
    if (!targetFormId || replayingAll) return
    setReplayingAll(true)
    try {
      const count = await IntegrationService.retryFailedDeliveries(targetFormId, appIdFilter)
      toast({
        title: count ? 'Replay queued' : 'Nothing to replay',
        message: count
          ? `${count} submission(s) are being sent again. Submissions that were already delivered are left out.`
          : 'Every submission was already delivered or belongs to a disabled integration.'
      })
      await refreshAfterReplay()
    } catch (err: any) {
      toast({ title: 'Replay failed', message: err.message })
    } finally {
      setReplayingAll(false)
    }
  }

  async function refreshAfterReplay() {
    await latestFetchLogs.current(false)
    if (retryRefreshTimer.current) {
      clearTimeout(retryRefreshTimer.current)
    }
    retryRefreshTimer.current = setTimeout(() => {
      latestFetchLogs.current(false)
    }, 1500)
  }

  function clearAppFilter() {
    const next = new URLSearchParams(searchParams)
    next.delete('appId')
    setSearchParams(next)
  }

  function copyToClipboard(text: string, key: string) {
    if (!text) return
    navigator.clipboard.writeText(text)
    setCopiedKey(key)
    setTimeout(() => {
      setCopiedKey(null)
    }, 2000)
  }

  const allCount = Object.values(counts).reduce((sum, count) => sum + count, 0)
  const undeliveredCount = (counts.failed || 0) + (counts.paused || 0)

  function getFilterCount(statuses: string[]) {
    return statuses.length
      ? statuses.reduce((sum, status) => sum + (counts[status] || 0), 0)
      : allCount
  }

  const resolvedSubmissions = useMemo(() => {
    const map = new Map<string, { resolvedAt: string; attempt: number }>()
    for (const log of logs) {
      if (log.status === 'success') {
        const key = `${log.submissionId}:${log.appId}`
        if (!map.has(key)) {
          map.set(key, { resolvedAt: log.createdAt, attempt: log.attempts })
        }
      }
    }
    return map
  }, [logs])

  return (
    <div className="mt-8 space-y-6 px-6">
      <div className="border-accent-light flex items-center justify-between border-b pb-4">
        <div>
          <h1 className="text-primary text-xl font-semibold">Delivery & Integration Logs</h1>
          <p className="text-secondary mt-1 text-xs">
            Inspect real-time outbound delivery payloads, HTTP responses, status codes, and retry
            failed submissions.
          </p>
        </div>
        <div className="flex items-center gap-2">
          {appIdFilter && (
            <Button.Ghost
              size="sm"
              onClick={clearAppFilter}
              className="flex items-center gap-1 text-xs"
            >
              App: <span className="font-semibold uppercase">{appIdFilter}</span>
              <IconX className="h-3.5 w-3.5" />
            </Button.Ghost>
          )}
          {undeliveredCount > 0 && (
            <Button.Ghost
              size="sm"
              loading={replayingAll}
              onClick={handleReplayAll}
              className="flex items-center gap-1.5"
            >
              <IconRotateClockwise2 className="h-4 w-4" />
              Replay all failed
            </Button.Ghost>
          )}
          <Button.Ghost
            size="sm"
            loading={loading}
            onClick={() => fetchLogs(false)}
            className="flex items-center gap-1.5"
          >
            <IconRefresh className="h-4 w-4" />
            Refresh Logs
          </Button.Ghost>
        </div>
      </div>

      <div className="space-y-4">
        {loading && logs.length === 0 ? (
          <div className="flex flex-col items-center justify-center py-16">
            <Loader className="text-primary h-8 w-8" />
            <p className="text-secondary mt-3 text-sm">Loading delivery logs...</p>
          </div>
        ) : allCount === 0 ? (
          <EmptyState
            icon={<IconClock className="text-secondary h-10 w-10" />}
            headline="No delivery logs found"
            subHeadline={
              appIdFilter
                ? `No outbound deliveries recorded for ${appIdFilter} yet.`
                : 'Outbound webhook and third-party deliveries will be recorded here whenever a form submission is processed.'
            }
          />
        ) : (
          <div className="space-y-4">
            <div className="flex flex-wrap items-center justify-between gap-3 px-1 text-xs">
              <div className="bg-accent-light text-secondary flex items-center gap-1 rounded-lg p-1">
                {FILTERS.filter(
                  f => !f.hideEmpty || f.value === filter || getFilterCount(f.statuses) > 0
                ).map(f => (
                  <button
                    key={f.value}
                    type="button"
                    onClick={() => setFilter(f.value)}
                    className={cn(
                      'flex items-center gap-1.5 rounded-md px-2.5 py-1 font-medium transition-colors',
                      filter === f.value
                        ? 'bg-foreground text-primary shadow-sm'
                        : 'text-secondary hover:text-primary'
                    )}
                  >
                    {f.dot && <span className={cn('inline-block h-2 w-2 rounded-full', f.dot)} />}
                    {f.label} ({getFilterCount(f.statuses)})
                  </button>
                ))}
              </div>

              <span className="text-secondary">
                Showing {logs.length} of {total} total
              </span>
            </div>

            <div className="border-accent-light overflow-hidden rounded-xl border">
              <table className="w-full text-left text-sm">
                <thead className="border-accent-light bg-accent-light/50 text-secondary border-b text-xs font-semibold uppercase">
                  <tr>
                    <th className="px-4 py-3">Timestamp</th>
                    <th className="px-4 py-3">Integration</th>
                    <th className="px-4 py-3">Status</th>
                    <th className="px-4 py-3">Latency</th>
                    <th className="px-4 py-3">Attempts</th>
                    <th className="px-4 py-3 text-right">Actions</th>
                  </tr>
                </thead>
                <tbody className="divide-accent-light divide-y">
                  {logs.map(log => {
                    const isSuccess = log.status === 'success'
                    const isSkipped = log.status === 'skipped'
                    const isPaused = log.status === 'paused'
                    const isRetrying = retryingId === log.id
                    const isSelected = selectedLog?.id === log.id

                    const submissionKey = `${log.submissionId}:${log.appId}`
                    const resolution = resolvedSubmissions.get(submissionKey)
                    const isResolvedByLaterAttempt =
                      !isSuccess &&
                      resolution &&
                      new Date(resolution.resolvedAt).getTime() > new Date(log.createdAt).getTime()

                    return (
                      <tr
                        key={log.id}
                        className={cn(
                          'hover:bg-accent-light/40 transition-colors',
                          isSelected && 'bg-accent-light/60'
                        )}
                      >
                        <td className="text-secondary whitespace-nowrap px-4 py-3 text-xs">
                          <Tooltip
                            label={
                              log.createdAt
                                ? date(log.createdAt).format('YYYY-MM-DD HH:mm:ss')
                                : '-'
                            }
                          >
                            <span className="cursor-help">
                              {log.createdAt ? dayjs(log.createdAt).fromNow() : '-'}
                            </span>
                          </Tooltip>
                        </td>
                        <td className="px-4 py-3">
                          <span className="bg-accent-light text-primary inline-flex items-center rounded-md px-2 py-0.5 text-xs font-medium uppercase">
                            {log.appId || 'webhook'}
                          </span>
                        </td>
                        <td className="whitespace-nowrap px-4 py-3">
                          {isPending(log.status) ? (
                            <Tooltip
                              label={
                                log.errorMessage
                                  ? `Will be tried again. Last error: ${log.errorMessage}`
                                  : 'Waiting to be sent'
                              }
                            >
                              <span className="inline-flex cursor-help items-center gap-1.5 rounded-full bg-sky-50 px-2 py-0.5 text-xs font-medium text-sky-700 dark:bg-sky-950/50 dark:text-sky-400">
                                <IconClock className="h-3 w-3" />
                                {STATUS_BADGES[log.status].label}
                              </span>
                            </Tooltip>
                          ) : isSuccess ? (
                            <span className="inline-flex items-center gap-1.5 rounded-full bg-emerald-50 px-2 py-0.5 text-xs font-medium text-emerald-700 dark:bg-emerald-950/50 dark:text-emerald-400">
                              <IconCheck className="h-3 w-3" />
                              Delivered {log.responseStatus ? `(${log.responseStatus})` : ''}
                            </span>
                          ) : isPaused && !isResolvedByLaterAttempt ? (
                            <Tooltip label={log.errorMessage || 'Integration is paused'}>
                              <span className="inline-flex cursor-help items-center gap-1.5 rounded-full bg-amber-50 px-2 py-0.5 text-xs font-medium text-amber-700 dark:bg-amber-950/50 dark:text-amber-400">
                                <IconClock className="h-3 w-3" />
                                Paused
                              </span>
                            </Tooltip>
                          ) : isSkipped ? (
                            <Tooltip
                              label={
                                log.errorMessage ||
                                'Delivery skipped (missing required submission data)'
                              }
                            >
                              <span className="inline-flex cursor-help items-center gap-1.5 rounded-full bg-slate-100 px-2 py-0.5 text-xs font-medium text-slate-600 dark:bg-slate-800 dark:text-slate-300">
                                <IconMinus className="h-3 w-3" />
                                Skipped
                              </span>
                            </Tooltip>
                          ) : isResolvedByLaterAttempt ? (
                            <div className="flex flex-col items-start gap-0.5">
                              <span className="inline-flex items-center gap-1.5 rounded-full bg-rose-50 px-2 py-0.5 text-xs font-medium text-rose-700 opacity-60 dark:bg-rose-950/50 dark:text-rose-400">
                                <IconAlertCircle className="h-3 w-3" />
                                {isPaused ? 'Paused' : 'Failed'}{' '}
                                {log.responseStatus ? `(${log.responseStatus})` : ''}
                              </span>
                              <span className="text-secondary text-[10px]">
                                Delivered on attempt #{resolution.attempt}
                              </span>
                            </div>
                          ) : (
                            <span className="inline-flex items-center gap-1.5 rounded-full bg-rose-50 px-2 py-0.5 text-xs font-medium text-rose-700 dark:bg-rose-950/50 dark:text-rose-400">
                              <IconAlertCircle className="h-3 w-3" />
                              Failed {log.responseStatus ? `(${log.responseStatus})` : ''}
                            </span>
                          )}
                        </td>
                        <td className="text-secondary whitespace-nowrap px-4 py-3 text-xs">
                          {log.executionDurationMs != null ? `${log.executionDurationMs}ms` : '-'}
                        </td>
                        <td className="text-secondary whitespace-nowrap px-4 py-3 text-xs">
                          {log.attempts || '-'}
                        </td>
                        <td className="whitespace-nowrap px-4 py-3 text-right">
                          <div className="flex items-center justify-end gap-1.5">
                            <Button.Ghost
                              size="sm"
                              className="!px-2.5 !py-1 text-xs"
                              onClick={() => {
                                setSelectedLog(isSelected ? null : log)
                                setActiveTab(isSuccess ? 'response' : 'details')
                              }}
                            >
                              {isSelected ? 'Close' : 'Details'}
                            </Button.Ghost>
                            {!isSuccess && !isPending(log.status) && !isResolvedByLaterAttempt && (
                              <Button.Ghost
                                size="sm"
                                loading={isRetrying}
                                onClick={() => handleRetry(log)}
                                className="text-primary hover:text-primary flex items-center gap-1 !px-2 !py-1 text-xs"
                              >
                                <IconRotateClockwise2 className="h-3.5 w-3.5" />
                                Replay
                              </Button.Ghost>
                            )}
                          </div>
                        </td>
                      </tr>
                    )
                  })}
                </tbody>
              </table>
            </div>

            {logs.length < total && (
              <div className="flex justify-center pt-2">
                <Button.Ghost
                  size="sm"
                  loading={loadingMore}
                  onClick={() => fetchLogs(true)}
                  className="text-xs"
                >
                  Load More ({total - logs.length} remaining)
                </Button.Ghost>
              </div>
            )}
          </div>
        )}
      </div>

      {/* Slide-over Diagnostic Drawer for Selected Log */}
      {selectedLog && (
        <div className="fixed inset-y-0 right-0 z-50 flex max-w-full pl-10">
          <div className="border-accent-light bg-foreground relative w-screen max-w-xl border-l shadow-2xl">
            <div className="border-accent-light flex items-center justify-between border-b px-6 py-4">
              <div className="space-y-0.5">
                <div className="flex items-center gap-2">
                  <h3 className="text-primary text-base font-semibold">
                    Diagnostic Payload Details
                  </h3>
                  <Badge
                    color={(STATUS_BADGES[selectedLog.status] || STATUS_BADGES.failed).color as any}
                  >
                    {(STATUS_BADGES[selectedLog.status] || STATUS_BADGES.failed).label}
                  </Badge>
                </div>
                <p className="text-secondary text-xs">
                  Log #{selectedLog.id} &bull; {selectedLog.requestMethod || 'POST'} &bull;{' '}
                  {selectedLog.executionDurationMs != null
                    ? `${selectedLog.executionDurationMs}ms`
                    : ''}
                </p>
              </div>
              <Button.Link size="sm" iconOnly onClick={() => setSelectedLog(null)}>
                <IconX className="h-5 w-5" />
              </Button.Link>
            </div>

            <div className="border-accent-light flex border-b px-6 text-xs font-medium">
              <button
                type="button"
                onClick={() => setActiveTab('request')}
                className={cn(
                  'border-b-2 px-3 py-2.5 transition-colors',
                  activeTab === 'request'
                    ? 'border-primary text-primary'
                    : 'text-secondary hover:text-primary border-transparent'
                )}
              >
                Outgoing Payload
              </button>
              <button
                type="button"
                onClick={() => setActiveTab('response')}
                className={cn(
                  'border-b-2 px-3 py-2.5 transition-colors',
                  activeTab === 'response'
                    ? 'border-primary text-primary'
                    : 'text-secondary hover:text-primary border-transparent'
                )}
              >
                Response Body
              </button>
              <button
                type="button"
                onClick={() => setActiveTab('details')}
                className={cn(
                  'border-b-2 px-3 py-2.5 transition-colors',
                  activeTab === 'details'
                    ? 'border-primary text-primary'
                    : 'text-secondary hover:text-primary border-transparent'
                )}
              >
                Failure & Info
              </button>
            </div>

            <div className="h-[calc(100vh-130px)] space-y-4 overflow-y-auto p-6">
              {activeTab === 'request' && (
                <div className="space-y-2">
                  <div className="flex items-center justify-between">
                    <span className="text-secondary text-xs font-semibold uppercase">
                      Request JSON ({selectedLog.endpointUrl || 'Target Endpoint'})
                    </span>
                    <Button.Ghost
                      size="sm"
                      onClick={() => copyToClipboard(selectedLog.requestPayload || '', 'req')}
                      className="flex items-center gap-1 !px-2 !py-1 text-xs"
                    >
                      <IconCopy className="h-3.5 w-3.5" />
                      {copiedKey === 'req' ? 'Copied!' : 'Copy Payload'}
                    </Button.Ghost>
                  </div>
                  <pre className="bg-accent-light/50 text-primary overflow-x-auto rounded-lg p-4 font-mono text-xs leading-relaxed">
                    {tryFormatJson(selectedLog.requestPayload) || '// No payload recorded'}
                  </pre>
                </div>
              )}

              {activeTab === 'response' && (
                <div className="space-y-2">
                  <div className="flex items-center justify-between">
                    <span className="text-secondary text-xs font-semibold uppercase">
                      Response Body (Status {selectedLog.responseStatus || 'N/A'})
                    </span>
                    <Button.Ghost
                      size="sm"
                      onClick={() => copyToClipboard(selectedLog.responseBody || '', 'res')}
                      className="flex items-center gap-1 !px-2 !py-1 text-xs"
                    >
                      <IconCopy className="h-3.5 w-3.5" />
                      {copiedKey === 'res' ? 'Copied!' : 'Copy Response'}
                    </Button.Ghost>
                  </div>
                  <pre className="bg-accent-light/50 text-primary overflow-x-auto rounded-lg p-4 font-mono text-xs leading-relaxed">
                    {tryFormatJson(selectedLog.responseBody) || '// No response body recorded'}
                  </pre>
                </div>
              )}

              {activeTab === 'details' && (
                <div className="space-y-4 text-xs">
                  {selectedLog.errorMessage && (
                    <div className="space-y-1">
                      <span className="text-secondary font-semibold uppercase">
                        {selectedLog.status === 'failed' ? 'Error Message' : 'Reason'}
                      </span>
                      <div className="rounded-lg border border-rose-200 bg-rose-50/50 p-3 font-mono text-rose-700 dark:border-rose-900/50 dark:bg-rose-950/30 dark:text-rose-300">
                        {selectedLog.errorMessage}
                      </div>
                    </div>
                  )}

                  <div className="space-y-1">
                    <span className="text-secondary font-semibold uppercase">Target URL</span>
                    <div className="bg-accent-light/50 text-primary break-all rounded-lg p-2.5 font-mono">
                      {selectedLog.endpointUrl || '-'}
                    </div>
                  </div>

                  <div className="grid grid-cols-2 gap-4">
                    <div className="space-y-1">
                      <span className="text-secondary font-semibold uppercase">Timestamp</span>
                      <div className="bg-accent-light/50 text-primary rounded-lg p-2.5">
                        {selectedLog.createdAt
                          ? date(selectedLog.createdAt).format('YYYY-MM-DD HH:mm:ss')
                          : '-'}
                      </div>
                    </div>
                    <div className="space-y-1">
                      <span className="text-secondary font-semibold uppercase">Submission ID</span>
                      <div className="bg-accent-light/50 text-primary truncate rounded-lg p-2.5 font-mono">
                        {selectedLog.submissionId || '-'}
                      </div>
                    </div>
                  </div>

                  {!!selectedLog.history?.length && (
                    <div className="space-y-1">
                      <span className="text-secondary font-semibold uppercase">Attempts</span>
                      <ol className="space-y-1.5">
                        {[...selectedLog.history].reverse().map((attempt, index) => (
                          <li
                            key={`${attempt.at}-${index}`}
                            className="bg-accent-light/50 text-primary rounded-lg p-2.5"
                          >
                            <div className="flex justify-between gap-2">
                              <span className="font-medium">
                                {STATUS_BADGES[attempt.status]?.label || attempt.status}
                                {attempt.responseStatus ? ` (${attempt.responseStatus})` : ''}
                              </span>
                              <span className="text-secondary">
                                {date(attempt.at).format('YYYY-MM-DD HH:mm:ss')}
                                {attempt.executionDurationMs != null
                                  ? `, ${attempt.executionDurationMs}ms`
                                  : ''}
                              </span>
                            </div>
                            {attempt.errorMessage && (
                              <p className="text-secondary mt-1 break-words">
                                {attempt.errorMessage}
                              </p>
                            )}
                          </li>
                        ))}
                      </ol>
                    </div>
                  )}

                  {selectedLog.status !== 'success' && !isPending(selectedLog.status) && (
                    <div className="pt-2">
                      <Button
                        size="sm"
                        loading={retryingId === selectedLog.id}
                        onClick={() => handleRetry(selectedLog)}
                        className="flex w-full items-center justify-center gap-1.5"
                      >
                        <IconRotateClockwise2 className="h-4 w-4" />
                        Replay Delivery Now
                      </Button>
                    </div>
                  )}
                </div>
              )}
            </div>
          </div>
        </div>
      )}
    </div>
  )
}

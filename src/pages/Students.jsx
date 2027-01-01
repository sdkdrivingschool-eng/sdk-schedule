import { useEffect, useMemo, useState } from 'react'
import { useSearchParams } from 'react-router-dom'
import { format } from 'date-fns'
import { StaffPage, StaffShell } from '../components/StaffShell'
import { PaidBadge } from '../components/ScheduleSegment'
import { ErrorNote, Spinner, inputClass } from '../components/ui'
import { useAuth } from '../context/AuthContext'
import { describeWriteError, fetchUsers, searchStudentLessons, setBookingPaid } from '../lib/api'
import {
  canWrite,
  durationLabel,
  fmtRange,
  minutesOf,
  paymentState,
  zoned,
} from '../lib/schedule'

/**
 * Look up a student by name: every lesson they've had or have booked, how
 * many hours, and which lessons are paid — the paper-diary "paid / not paid"
 * column, kept in the app. The Paid / Not paid filter works with or without a
 * name, so staff can list everyone who still owes.
 */
export default function Students() {
  return (
    <StaffShell>
      <StudentsScreen />
    </StaffShell>
  )
}

const MIN_CHARS = 2
const PAYMENT_FILTERS = [
  { value: 'all', label: 'All' },
  { value: 'paid', label: 'Paid' },
  { value: 'unpaid', label: 'Not paid' },
]

function StudentsScreen() {
  const { profile, isAdmin, ownScheduleOnly } = useAuth()
  const [params, setParams] = useSearchParams()
  const [query, setQuery] = useState(params.get('q') ?? '')
  // Instructors start on their own students; admins on everyone.
  const [who, setWho] = useState(() =>
    ownScheduleOnly
      ? profile.id
      : params.get('who') ?? (!isAdmin && profile?.role === 'instructor' ? profile.id : 'all'),
  )
  const [instructors, setInstructors] = useState([])
  const [payment, setPayment] = useState(() =>
    ['paid', 'unpaid'].includes(params.get('pay')) ? params.get('pay') : 'all',
  )
  const [taughtOnly, setTaughtOnly] = useState(params.get('taught') === '1')
  const [rows, setRows] = useState([])
  const [names, setNames] = useState(new Map())
  const [loading, setLoading] = useState(false)
  const [error, setError] = useState(null)
  const [savingId, setSavingId] = useState(null)

  useEffect(() => {
    fetchUsers()
      .then((users) => {
        setNames(new Map(users.map((u) => [u.id, u.name])))
        setInstructors(
          users.filter(
            (u) =>
              u.role === 'instructor' &&
              u.active !== false &&
              (!ownScheduleOnly || u.id === profile?.id),
          ),
        )
      })
      .catch(() => {})
  }, [ownScheduleOnly, profile?.id])

  const term = query.trim()
  const filtering = payment !== 'all'
  const instructorId = who === 'all' ? null : who
  const searching = term.length >= MIN_CHARS || filtering || Boolean(instructorId)

  // Search as you type, after a short pause; term and filter stay in the URL.
  useEffect(() => {
    const id = setTimeout(() => {
      const next = {}
      if (term) next.q = term
      if (filtering) next.pay = payment
      if (who !== 'all') next.who = who
      if (payment === 'unpaid' && taughtOnly) next.taught = '1'
      setParams(next, { replace: true })
      if (!searching) {
        setRows([])
        setError(null)
        return
      }
      setLoading(true)
      setError(null)
      searchStudentLessons({ query: term.length >= MIN_CHARS ? term : '', payment, instructorId })
        .then(setRows)
        .catch((err) => setError(describeWriteError(err)))
        .finally(() => setLoading(false))
    }, 300)
    return () => clearTimeout(id)
  }, [term, payment, taughtOnly, who, instructorId, filtering, searching, setParams])

  // One card per student; "Ali" may match "Ali Khan" and "Alice Smith".
  const students = useMemo(() => {
    const now = new Date()
    const groups = new Map()
    for (const r of rows) {
      if (payment === 'unpaid' && taughtOnly && new Date(r.end_time) > now) continue
      const key = r.student_name.trim().toLowerCase()
      if (!groups.has(key)) groups.set(key, { name: r.student_name.trim(), lessons: [] })
      groups.get(key).lessons.push(r)
    }
    const list = [...groups.values()]
    // Not paid: whoever owes for the most lessons first. Otherwise A-Z.
    if (payment === 'unpaid') {
      list.sort((a, b) => b.lessons.length - a.lessons.length || a.name.localeCompare(b.name))
    } else if (filtering || instructorId) {
      list.sort((a, b) => a.name.localeCompare(b.name))
    }
    return list
  }, [rows, payment, taughtOnly, filtering, instructorId])

  const lessonCount = students.reduce((n, st) => n + st.lessons.length, 0)

  async function togglePaid(row) {
    const next = !row.paid
    setSavingId(row.id)
    setError(null)
    setRows((list) => list.map((r) => (r.id === row.id ? { ...r, paid: next } : r)))
    try {
      await setBookingPaid(row.id, next)
    } catch (err) {
      setRows((list) => list.map((r) => (r.id === row.id ? { ...r, paid: row.paid } : r)))
      setError(describeWriteError(err))
    } finally {
      setSavingId(null)
    }
  }

  return (
    <StaffPage
      title="Students"
      subtitle="Search a name, or pick Paid / Not paid to list everyone, to see lessons and who has paid."
    >
      <div className="relative max-w-md">
        <input
          type="search"
          autoFocus
          value={query}
          onChange={(e) => setQuery(e.target.value)}
          placeholder="Search student name…"
          aria-label="Search student name"
          className={`${inputClass} pl-9`}
        />
        <svg
          viewBox="0 0 20 20"
          fill="none"
          stroke="currentColor"
          strokeWidth="1.6"
          className="pointer-events-none absolute top-1/2 left-3 h-4 w-4 -translate-y-1/2 text-fg-subtle"
        >
          <circle cx="9" cy="9" r="5.5" />
          <path d="M13.5 13.5L17 17" strokeLinecap="round" />
        </svg>
      </div>

      <div role="radiogroup" aria-label="Instructor" className="mt-3 flex flex-wrap gap-1.5">
        {!ownScheduleOnly && (
          <WhoChip active={who === 'all'} onClick={() => setWho('all')}>
            All instructors
          </WhoChip>
        )}
        {instructors.map((i) => (
          <WhoChip key={i.id} active={who === i.id} onClick={() => setWho(i.id)}>
            {i.id === profile?.id ? 'My students' : i.name}
          </WhoChip>
        ))}
      </div>

      <div className="mt-3 flex flex-wrap items-center gap-x-4 gap-y-2">
        <div role="radiogroup" aria-label="Payment" className="flex gap-1.5">
          {PAYMENT_FILTERS.map((f) => {
            const active = payment === f.value
            return (
              <button
                key={f.value}
                type="button"
                role="radio"
                aria-checked={active}
                onClick={() => setPayment(f.value)}
                className={`rounded-lg px-3 py-1.5 text-xs font-semibold transition-all duration-150 active:scale-95 ${
                  active
                    ? f.value === 'unpaid'
                      ? 'bg-amber-400 text-black'
                      : f.value === 'paid'
                        ? 'bg-emerald-400 text-black'
                        : 'bg-accent text-black'
                    : 'border border-line bg-surface text-fg-muted hover:border-line-strong hover:text-fg'
                }`}
              >
                {f.label}
              </button>
            )
          })}
        </div>
        {payment === 'unpaid' && (
          <label className="flex items-center gap-2 text-xs text-fg-muted">
            <input
              type="checkbox"
              checked={taughtOnly}
              onChange={(e) => setTaughtOnly(e.target.checked)}
              className="h-3.5 w-3.5 accent-white"
            />
            Only lessons already taught
          </label>
        )}
      </div>

      <div className="mt-3">
        <ErrorNote>{error}</ErrorNote>
      </div>

      {searching && !loading && students.length > 0 && (
        <p className="mt-3 text-sm text-fg-muted">
          <strong className="text-fg">{students.length}</strong>{' '}
          {students.length === 1 ? 'student' : 'students'} ·{' '}
          <strong className="text-fg">{lessonCount}</strong>{' '}
          {payment === 'unpaid' ? 'unpaid ' : payment === 'paid' ? 'paid ' : ''}
          {lessonCount === 1 ? 'lesson' : 'lessons'}
        </p>
      )}

      <div className="mt-4 space-y-4">
        {!searching ? (
          <p className="text-sm text-fg-subtle">
            Type at least {MIN_CHARS} letters of a name, or pick an instructor or Paid / Not paid.
          </p>
        ) : loading && rows.length === 0 ? (
          <div className="flex justify-center py-10 text-fg-subtle">
            <Spinner className="h-5 w-5" />
          </div>
        ) : students.length === 0 ? (
          <p className="rounded-xl bg-surface p-6 text-center text-sm text-fg-subtle ring-1 ring-line">
            {filtering || instructorId
              ? `No ${payment === 'unpaid' ? 'unpaid ' : payment === 'paid' ? 'paid ' : ''}lessons${
                  instructorId ? ` for ${who === profile?.id ? 'your students' : names.get(who) ?? 'this instructor'}` : ''
                }${term.length >= MIN_CHARS ? ` matching “${term}”` : ''}.`
              : `No lessons found for “${term}”.`}
          </p>
        ) : (
          students.map((s) => (
            <StudentCard
              key={s.name.toLowerCase()}
              student={s}
              names={names}
              profile={profile}
              savingId={savingId}
              onTogglePaid={togglePaid}
            />
          ))
        )}
      </div>
    </StaffPage>
  )
}

function StudentCard({ student, names, profile, savingId, onTogglePaid }) {
  const now = new Date()
  const { lessons } = student
  const done = lessons.filter((l) => new Date(l.end_time) <= now).length
  const upcoming = lessons.length - done
  const minutes = lessons.reduce((sum, l) => sum + minutesOf(new Date(l.start_time), new Date(l.end_time)), 0)
  const unpaid = lessons.filter((l) => paymentState(l) === 'unpaid')
  const unpaidDone = unpaid.filter((l) => new Date(l.end_time) <= now).length
  const phones = [...new Set(lessons.map((l) => l.student_phone).filter(Boolean))]

  return (
    <section className="overflow-hidden rounded-xl border border-line bg-surface">
      <header className="flex flex-wrap items-start justify-between gap-3 border-b border-line px-4 py-3">
        <div className="min-w-0">
          <h2 className="truncate text-base font-semibold text-fg">{student.name}</h2>
          {phones.length > 0 && (
            <div className="tabular mt-0.5 text-xs text-fg-muted">
              {phones.map((ph, i) => (
                <span key={ph}>
                  {i > 0 && ' · '}
                  <a href={`tel:${ph}`} className="hover:text-fg hover:underline">
                    {ph}
                  </a>
                </span>
              ))}
            </div>
          )}
        </div>
        <div className="flex flex-wrap gap-1.5 text-xs">
          <Stat>{done} done</Stat>
          {upcoming > 0 && <Stat>{upcoming} upcoming</Stat>}
          <Stat>{durationLabel(minutes)} total</Stat>
          {unpaid.length > 0 ? (
            <Stat tone="warn">
              {unpaid.length} not paid{unpaidDone > 0 && unpaidDone < unpaid.length ? ` (${unpaidDone} already taught)` : ''}
            </Stat>
          ) : (
            <Stat tone="ok">All paid</Stat>
          )}
        </div>
      </header>

      <ul className="divide-y divide-line">
        {lessons.map((l) => {
          const start = zoned(l.start_time)
          const end = zoned(l.end_time)
          const state = paymentState(l)
          const isUpcoming = new Date(l.end_time) > now
          const editable = state !== 'online' && canWrite(profile, l)
          return (
            <li key={l.id} className="flex flex-wrap items-center justify-between gap-x-4 gap-y-1.5 px-4 py-2.5 text-sm">
              <div className="min-w-0">
                <div className="flex items-center gap-2">
                  <span className="font-medium text-fg">{format(start, 'EEE d MMM yyyy')}</span>
                  {isUpcoming && (
                    <span className="rounded bg-blue-500/15 px-1.5 text-[10px] font-semibold leading-4 text-blue-300">
                      Upcoming
                    </span>
                  )}
                </div>
                <div className="tabular text-xs text-fg-muted">
                  {fmtRange(start, end)} · {durationLabel(minutesOf(start, end))}
                  {l.instructor_id && ` · ${names.get(l.instructor_id) ?? 'Instructor'}`}
                </div>
              </div>
              <div className="flex items-center gap-2">
                <PaidBadge state={state} />
                {editable && (
                  <button
                    type="button"
                    disabled={savingId === l.id}
                    onClick={() => onTogglePaid(l)}
                    className="rounded-md px-2 py-0.5 text-xs font-semibold text-fg-muted ring-1 ring-line transition-colors hover:text-fg hover:ring-line-strong disabled:opacity-50"
                  >
                    {state === 'paid' ? 'Mark not paid' : 'Mark paid'}
                  </button>
                )}
              </div>
            </li>
          )
        })}
      </ul>
    </section>
  )
}

function WhoChip({ active, onClick, children }) {
  return (
    <button
      type="button"
      role="radio"
      aria-checked={active}
      onClick={onClick}
      className={`rounded-lg px-3 py-1.5 text-xs font-semibold tracking-wide uppercase transition-all duration-150 active:scale-95 ${
        active
          ? 'bg-surface-3 text-fg ring-1 ring-line-strong'
          : 'border border-line bg-surface text-fg-subtle hover:text-fg-muted'
      }`}
    >
      {children}
    </button>
  )
}

function Stat({ tone, children }) {
  const tones = {
    warn: 'bg-amber-500/10 text-amber-200 ring-amber-500/25',
    ok: 'bg-emerald-500/10 text-emerald-300 ring-emerald-500/25',
  }
  return (
    <span className={`rounded-full px-2 py-0.5 font-medium ring-1 ${tones[tone] ?? 'bg-surface-2 text-fg-muted ring-line'}`}>
      {children}
    </span>
  )
}

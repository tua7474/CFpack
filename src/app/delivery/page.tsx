'use client'

import { Fragment, useState, useEffect, useCallback } from 'react'
import { truckName } from '@/lib/trucks'
import Link from 'next/link'
import { useRouter } from 'next/navigation'

interface DeliveryMethod { id: number; name: string }
interface Branch { id: number; name: string }
interface ScheduleEntry { id: number; week_start: string; day_of_week: number; truck_no: number; round: string; branch_id: number; branch_name: string }
interface SessionInfo { branch_name: string; phone: string; is_admin: boolean }


const DAYS_TH = ['จันทร์', 'อังคาร', 'พุธ', 'พฤหัสบดี', 'ศุกร์', 'เสาร์', 'อาทิตย์']
const ROUNDS = ['เช้า', 'บ่าย'] as const

// สีประจำวัน (ตามธรรมเนียมไทย)
const DAY_COLORS = [
  { dayCell: 'bg-yellow-400  text-white', truck1: 'bg-yellow-50',  truck2: 'bg-yellow-100' }, // จันทร์
  { dayCell: 'bg-pink-400    text-white', truck1: 'bg-pink-50',    truck2: 'bg-pink-100'   }, // อังคาร
  { dayCell: 'bg-green-500   text-white', truck1: 'bg-green-50',   truck2: 'bg-green-100'  }, // พุธ
  { dayCell: 'bg-orange-400  text-white', truck1: 'bg-orange-50',  truck2: 'bg-orange-100' }, // พฤหัสบดี
  { dayCell: 'bg-sky-400     text-white', truck1: 'bg-sky-50',     truck2: 'bg-sky-100'    }, // ศุกร์
  { dayCell: 'bg-purple-500  text-white', truck1: 'bg-purple-50',  truck2: 'bg-purple-100' }, // เสาร์
  { dayCell: 'bg-red-500     text-white', truck1: 'bg-red-50',     truck2: 'bg-red-100'    }, // อาทิตย์
]

const TRUCKS = [
  { no: 1, name: truckName(1), badge: 'bg-blue-600  text-white' },
  { no: 2, name: truckName(2), badge: 'bg-violet-600 text-white' },
]

// Returns ISO date string (YYYY-MM-DD) of the Monday of the current week + offset weeks
function getWeekStart(offsetWeeks = 0): string {
  const now = new Date()
  const day = now.getDay() // 0=Sun 1=Mon...
  const diff = day === 0 ? -6 : 1 - day
  const mon = new Date(now)
  mon.setDate(now.getDate() + diff + offsetWeeks * 7)
  mon.setHours(0, 0, 0, 0)
  return mon.toISOString().slice(0, 10)
}

function fmtWeekRange(weekStart: string): string {
  const start = new Date(weekStart + 'T00:00:00')
  const end = new Date(start)
  end.setDate(start.getDate() + 6) // Sunday
  const fmt = (d: Date) => d.toLocaleDateString('th-TH', { day: 'numeric', month: 'short' })
  return `${fmt(start)} – ${fmt(end)}`
}

function getDayDate(weekStart: string, dayIndex: number): string {
  const d = new Date(weekStart + 'T00:00:00')
  d.setDate(d.getDate() + dayIndex)
  return d.toLocaleDateString('th-TH', { day: 'numeric', month: 'short' })
}

// ── Cell component ────────────────────────────────────────────────────────────

function ScheduleCell({
  entries, branches, onAdd, onRemove, busy,
}: {
  entries: ScheduleEntry[]
  branches: Branch[]
  onAdd: (branchId: number) => void
  onRemove: (id: number) => void
  busy: boolean
}) {
  const [open, setOpen] = useState(false)
  const assignedIds = new Set(entries.map(e => e.branch_id))
  const available = branches.filter(b => !assignedIds.has(b.id))

  return (
    <div className="flex flex-wrap gap-1 items-start min-h-7 py-0.5">
      {entries.map(e => (
        <span key={e.id}
          className="inline-flex items-center gap-0.5 px-1.5 py-0.5 bg-orange-100 text-orange-800 text-[11px] rounded-full leading-none whitespace-nowrap">
          {e.branch_name}
          <button
            onClick={() => onRemove(e.id)}
            disabled={busy}
            className="ml-0.5 text-orange-400 hover:text-red-500 leading-none disabled:opacity-40">×</button>
        </span>
      ))}
      {available.length > 0 && (
        open ? (
          <select
            autoFocus
            className="text-[11px] border border-gray-300 rounded px-1 py-0.5 bg-white focus:outline-none focus:ring-1 focus:ring-orange-400 max-w-[120px]"
            defaultValue=""
            onBlur={() => setOpen(false)}
            onChange={e => {
              if (e.target.value) { onAdd(Number(e.target.value)); setOpen(false) }
            }}
          >
            <option value="" disabled>-- เลือกสาขา --</option>
            {available.map(b => (
              <option key={b.id} value={b.id}>{b.name}</option>
            ))}
          </select>
        ) : (
          <button
            onClick={() => setOpen(true)}
            disabled={busy}
            className="px-1.5 py-0.5 text-[11px] rounded bg-gray-100 hover:bg-orange-50 text-gray-400 hover:text-orange-500 border border-dashed border-gray-300 hover:border-orange-300 transition-colors leading-none disabled:opacity-40">
            + เพิ่ม
          </button>
        )
      )}
    </div>
  )
}

// ── Week schedule table ───────────────────────────────────────────────────────

function WeekTable({
  label, weekStart, schedule, branches, onAdd, onRemove, busy,
}: {
  label: string
  weekStart: string
  schedule: ScheduleEntry[]
  branches: Branch[]
  onAdd: (weekStart: string, dayOfWeek: number, truckNo: number, round: string, branchId: number) => void
  onRemove: (id: number) => void
  busy: boolean
}) {
  return (
    <div className="rounded-lg border border-gray-200 shadow-sm overflow-hidden bg-white">
      <div className="bg-[#9b9484] text-white px-4 py-2 flex items-center justify-between">
        <h2 className="text-sm font-bold">{label}</h2>
        <span className="text-xs text-orange-200">{fmtWeekRange(weekStart)}</span>
      </div>
      <div className="overflow-x-auto">
        <table className="min-w-full text-xs border-collapse">
          <thead>
            <tr className="bg-gray-50 border-b border-gray-200">
              <th className="px-3 py-2 text-left text-gray-500 font-semibold w-24">วัน</th>
              <th className="px-3 py-2 text-left text-gray-500 font-semibold w-28">คนขับ</th>
              <th className="px-3 py-2 text-left text-gray-500 font-semibold">รอบเช้า</th>
              <th className="px-3 py-2 text-left text-gray-500 font-semibold">รอบบ่าย</th>
            </tr>
          </thead>
          <tbody>
            {DAYS_TH.map((dayName, i) => {
              const dow      = i + 1
              const dc       = DAY_COLORS[i]
              const isLastDay = i === DAYS_TH.length - 1
              return (
                <Fragment key={dow}>
                  {TRUCKS.map((truck, ti) => {
                    const morning   = schedule.filter(e => e.day_of_week === dow && e.truck_no === truck.no && e.round === 'เช้า')
                    const afternoon = schedule.filter(e => e.day_of_week === dow && e.truck_no === truck.no && e.round === 'บ่าย')
                    const isLastRow = isLastDay && ti === TRUCKS.length - 1
                    const rowBg     = ti === 0 ? dc.truck1 : dc.truck2
                    return (
                      <tr key={truck.no}
                        className={`${rowBg} ${isLastRow ? '' : ti === TRUCKS.length - 1 ? 'border-b border-gray-300' : 'border-b border-white/60'}`}>
                        {ti === 0 && (
                          <td rowSpan={TRUCKS.length}
                            className={`px-3 py-2 font-bold whitespace-nowrap border-r border-white/40 align-middle ${dc.dayCell}`}>
                            <div className="text-sm">{dayName}</div>
                            <div className="text-[10px] opacity-80 font-normal">{getDayDate(weekStart, i)}</div>
                          </td>
                        )}
                        <td className="px-2 py-1.5 border-r border-white/40 whitespace-nowrap">
                          <span className={`inline-block px-2 py-0.5 rounded-full text-[11px] font-bold leading-none shadow-sm ${truck.badge}`}>
                            {truck.name}
                          </span>
                        </td>
                        <td className="px-3 py-1.5 border-r border-white/40">
                          <ScheduleCell
                            entries={morning} branches={branches} busy={busy}
                            onAdd={branchId => onAdd(weekStart, dow, truck.no, 'เช้า', branchId)}
                            onRemove={onRemove}
                          />
                        </td>
                        <td className="px-3 py-1.5">
                          <ScheduleCell
                            entries={afternoon} branches={branches} busy={busy}
                            onAdd={branchId => onAdd(weekStart, dow, truck.no, 'บ่าย', branchId)}
                            onRemove={onRemove}
                          />
                        </td>
                      </tr>
                    )
                  })}
                </Fragment>
              )
            })}
          </tbody>
        </table>
      </div>
    </div>
  )
}

// ── Trip interfaces & constants ───────────────────────────────────────────────

type TripStatus = 'pending' | 'in_progress' | 'completed' | 'cancelled'
type StopStatus = 'pending' | 'delivered' | 'skipped' | 'failed'

interface Trip {
  id: number
  truck_no: number
  trip_date: string
  round: string
  status: TripStatus
  departed_at: string | null
  completed_at: string | null
  total_distance_km: string | null
  total_distance_calc: string | null
  rescheduled_stop_count: number
  driver_note: string | null
  stops: TripStop[]
}

interface TripStop {
  id: number
  stop_order: number
  branch_id: number
  branch_name: string
  delivery_type: string
  order_nos: string[]
  status: StopStatus
  skip_reason_code: string | null
  skip_reason_note: string | null
}

const TRIP_STATUS: Record<TripStatus, { label: string; cls: string }> = {
  pending:     { label: 'รอออก',     cls: 'bg-gray-100 text-gray-600 border-gray-300' },
  in_progress: { label: 'กำลังวิ่ง', cls: 'bg-blue-100 text-blue-700 border-blue-300' },
  completed:   { label: 'เสร็จสิ้น', cls: 'bg-green-100 text-green-700 border-green-300' },
  cancelled:   { label: 'ยกเลิก',   cls: 'bg-red-50 text-red-500 border-red-200' },
}

const STOP_STATUS: Record<StopStatus, { label: string; cls: string }> = {
  pending:   { label: 'รอส่ง',    cls: 'bg-gray-100 text-gray-500' },
  delivered: { label: 'ส่งแล้ว',  cls: 'bg-green-100 text-green-700' },
  skipped:   { label: 'ข้ามสาขา', cls: 'bg-amber-100 text-amber-700' },
  failed:    { label: 'ล้มเหลว',  cls: 'bg-red-100 text-red-600' },
}

function fmtTime(ts: string | null): string {
  if (!ts) return '—'
  return new Date(ts).toLocaleTimeString('th-TH', { hour: '2-digit', minute: '2-digit' })
}

function fmtWeekRangeMSat(weekStart: string): string {
  const start = new Date(weekStart + 'T00:00:00')
  const end   = new Date(start); end.setDate(start.getDate() + 5)
  const fmt = (d: Date) => d.toLocaleDateString('th-TH', { day: 'numeric', month: 'short' })
  return `${fmt(start)} – ${fmt(end)}`
}

// ── TripStatusCell ────────────────────────────────────────────────────────────

function TripStatusCell({
  trip, isSelected, canCreate, onClick,
}: {
  trip: Trip | null
  isSelected: boolean
  canCreate: boolean
  onClick: () => void
}) {
  if (!trip) {
    if (!canCreate) return <span className="text-[10px] text-gray-200 select-none">—</span>
    return (
      <button onClick={onClick}
        className="text-[10px] text-gray-300 hover:text-orange-500 border border-dashed border-gray-200 hover:border-orange-300 rounded px-1.5 py-0.5 transition-colors whitespace-nowrap w-full text-left">
        + สร้าง
      </button>
    )
  }
  const { label, cls } = TRIP_STATUS[trip.status] ?? TRIP_STATUS.pending
  const delivered = trip.stops.filter(s => s.status === 'delivered').length
  const total     = trip.stops.length
  const calcKm    = trip.total_distance_calc ? parseFloat(String(trip.total_distance_calc)) : 0
  return (
    <button onClick={onClick}
      className={`flex flex-col items-start w-full rounded px-1.5 py-1 border text-left transition-all
        ${cls} ${isSelected ? 'ring-2 ring-orange-400' : 'hover:opacity-80'}
        ${trip.status === 'in_progress' ? 'animate-pulse' : ''}`}>
      <span className="text-[10px] font-bold leading-none whitespace-nowrap">{label}</span>
      {total > 0 && (
        <span className="text-[9px] mt-0.5 opacity-80 whitespace-nowrap">
          {delivered}/{total}{calcKm > 0 ? ` · ~${calcKm.toFixed(0)}km` : ''}
        </span>
      )}
    </button>
  )
}

// ── WeekTripTable ─────────────────────────────────────────────────────────────

function WeekTripTable({
  label, weekStart, trips, todayStr, canBook, selected, onSelect,
}: {
  label: string
  weekStart: string
  trips: Trip[]
  todayStr: string
  canBook: boolean
  selected: { date: string; truckNo: number; round: string } | null
  onSelect: (cell: { date: string; truckNo: number; round: string } | null) => void
}) {
  const days = Array.from({ length: 6 }, (_, i) => {
    const d = new Date(weekStart + 'T00:00:00'); d.setDate(d.getDate() + i)
    return d.toISOString().slice(0, 10)
  })
  return (
    <div className="rounded-lg border border-gray-200 shadow-sm overflow-hidden bg-white">
      <div className="bg-[#9b9484] text-white px-4 py-2 flex items-center justify-between">
        <h2 className="text-sm font-bold">{label}</h2>
        <span className="text-xs text-orange-200">{fmtWeekRangeMSat(weekStart)}</span>
      </div>
      <div className="overflow-x-auto">
        <table className="min-w-full text-xs border-collapse">
          <thead>
            <tr className="bg-gray-50 border-b border-gray-200">
              <th className="px-3 py-2 text-left text-gray-500 font-semibold w-24">วัน</th>
              <th className="px-2 py-2 text-left text-gray-500 font-semibold w-24">คนขับ</th>
              <th className="px-3 py-2 text-center text-gray-500 font-semibold w-28">รอบเช้า</th>
              <th className="px-3 py-2 text-center text-gray-500 font-semibold w-28">รอบบ่าย</th>
            </tr>
          </thead>
          <tbody>
            {days.map((dateStr, i) => {
              const dc      = DAY_COLORS[i]
              const isToday = dateStr === todayStr
              return (
                <Fragment key={dateStr}>
                  {TRUCKS.map((truck, ti) => (
                    <tr key={truck.no}
                      className={`${ti === 0 ? dc.truck1 : dc.truck2}
                        ${i === 5 && ti === TRUCKS.length - 1 ? '' : ti === TRUCKS.length - 1 ? 'border-b border-gray-300' : 'border-b border-white/60'}`}>
                      {ti === 0 && (
                        <td rowSpan={TRUCKS.length}
                          className={`px-3 py-2 font-bold whitespace-nowrap border-r border-white/40 align-middle ${dc.dayCell}
                            ${isToday ? 'ring-2 ring-inset ring-orange-300' : ''}`}>
                          <div className="text-sm">{DAYS_TH[i]}</div>
                          <div className="text-[10px] opacity-80 font-normal">{getDayDate(weekStart, i)}</div>
                          {isToday && <div className="text-[9px] mt-0.5 bg-white/30 rounded-sm px-1 w-fit leading-tight">วันนี้</div>}
                        </td>
                      )}
                      <td className="px-2 py-1.5 border-r border-white/40 whitespace-nowrap">
                        <span className={`inline-block px-2 py-0.5 rounded-full text-[11px] font-bold leading-none shadow-sm ${truck.badge}`}>
                          {truck.name}
                        </span>
                      </td>
                      {ROUNDS.map((round, ri) => {
                        const trip = trips.find(t =>
                          t.trip_date === dateStr && t.truck_no === truck.no &&
                          t.round === round && t.status !== 'cancelled'
                        ) ?? null
                        const isSelected =
                          selected?.date === dateStr &&
                          selected?.truckNo === truck.no &&
                          selected?.round === round
                        return (
                          <td key={round} className={`px-2 py-1.5 ${ri === 0 ? 'border-r border-white/40' : ''}`}>
                            <TripStatusCell
                              trip={trip}
                              isSelected={isSelected}
                              canCreate={canBook}
                              onClick={() => onSelect(isSelected ? null : { date: dateStr, truckNo: truck.no, round })}
                            />
                          </td>
                        )
                      })}
                    </tr>
                  ))}
                </Fragment>
              )
            })}
          </tbody>
        </table>
      </div>
    </div>
  )
}

// ── TripCard ──────────────────────────────────────────────────────────────────

function TripCard({
  trip, branches, onUpdateTrip, onUpdateStop, onAddStop, onRemoveStop, onOptimize, busy,
}: {
  trip: Trip
  branches: Branch[]
  onUpdateTrip: (id: number, patch: object) => Promise<void>
  onUpdateStop: (id: number, patch: object) => Promise<void>
  onAddStop: (tripId: number, branchId: number, deliveryType: string) => Promise<void>
  onRemoveStop: (id: number) => Promise<void>
  onOptimize: (tripId: number) => Promise<void>
  busy: boolean
}) {
  const [expanded,       setExpanded]       = useState(true)
  const [addingStop,     setAddingStop]     = useState(false)
  const [newBranchId,    setNewBranchId]    = useState<number | ''>('')
  const [newDelivType,   setNewDelivType]   = useState<'ส่งตรง' | 'รอพ่วง'>('รอพ่วง')
  const [skipTarget,     setSkipTarget]     = useState<number | null>(null)
  const [skipReason,     setSkipReason]     = useState('')
  const [distEdit,       setDistEdit]       = useState(false)
  const [distVal,        setDistVal]        = useState(trip.total_distance_km ?? '')

  const ts = TRIP_STATUS[trip.status] ?? TRIP_STATUS.pending
  const deliveredCount  = trip.stops.filter(s => s.status === 'delivered').length
  const pendingStops    = trip.stops.filter(s => s.status === 'pending')
  const usedBranchIds   = new Set(trip.stops.map(s => s.branch_id))
  const availBranches   = branches.filter(b => !usedBranchIds.has(b.id))

  const handleStart    = () => onUpdateTrip(trip.id, { status: 'in_progress', departed_at: new Date().toISOString() })
  const handleComplete = () => onUpdateTrip(trip.id, { status: 'completed',   completed_at: new Date().toISOString() })
  const handleCancel   = () => { if (confirm('ยืนยันยกเลิกรอบนี้?')) onUpdateTrip(trip.id, { status: 'cancelled' }) }

  const handleDelivered = (stopId: number) =>
    onUpdateStop(stopId, { status: 'delivered', arrived_at: new Date().toISOString() })

  const handleSkip = (stopId: number) => {
    onUpdateStop(stopId, { status: 'skipped', skip_reason_code: skipReason || 'other' })
    setSkipTarget(null); setSkipReason('')
  }

  const handleSaveDist = () => {
    onUpdateTrip(trip.id, { total_distance_km: distVal ? parseFloat(String(distVal)) : null })
    setDistEdit(false)
  }

  if (trip.status === 'cancelled') {
    return (
      <div className="rounded border border-dashed border-red-200 bg-red-50 px-3 py-2 text-xs text-red-400 italic">
        ยกเลิกรอบนี้แล้ว
      </div>
    )
  }

  const headerBg = trip.status === 'in_progress' ? 'bg-blue-50' : trip.status === 'completed' ? 'bg-green-50' : 'bg-gray-50'
  const cardBorder = trip.status === 'in_progress' ? 'border-blue-300' : trip.status === 'completed' ? 'border-green-300' : 'border-gray-200'

  return (
    <div className={`rounded-lg border shadow-sm bg-white overflow-hidden ${cardBorder}`}>
      {/* header */}
      <div className={`px-3 py-2 flex items-center gap-2 ${headerBg}`}>
        <span className={`px-2 py-0.5 rounded-full text-[10px] font-bold border ${ts.cls}`}>{ts.label}</span>
        <span className="text-[11px] text-gray-500">
          {trip.stops.length > 0 && <>{deliveredCount}/{trip.stops.length} สาขา</>}
          {trip.total_distance_km
            ? <> · {trip.total_distance_km} กม.</>
            : trip.total_distance_calc
              ? <> · ~{trip.total_distance_calc} กม.</>
              : null}
        </span>
        <div className="ml-auto flex items-center gap-1.5">
          {pendingStops.length >= 2 && trip.status !== 'completed' && (
            <button onClick={() => onOptimize(trip.id)} disabled={busy}
              className="px-2.5 py-0.5 text-[11px] rounded bg-white hover:bg-orange-50 text-orange-500 border border-orange-200 disabled:opacity-50">
              🔀 เรียงเส้นทาง
            </button>
          )}
          {trip.status === 'pending' && (
            <button onClick={handleStart} disabled={busy}
              className="px-2.5 py-0.5 text-[11px] rounded bg-blue-500 hover:bg-blue-600 text-white disabled:opacity-50">
              เริ่มออก
            </button>
          )}
          {trip.status === 'in_progress' && (
            <button onClick={handleComplete} disabled={busy}
              className="px-2.5 py-0.5 text-[11px] rounded bg-green-500 hover:bg-green-600 text-white disabled:opacity-50">
              เสร็จสิ้น
            </button>
          )}
          {(trip.status === 'pending' || trip.status === 'in_progress') && (
            <button onClick={handleCancel} disabled={busy}
              className="px-2 py-0.5 text-[11px] rounded bg-white hover:bg-red-50 text-red-400 border border-red-200 disabled:opacity-50">
              ยกเลิก
            </button>
          )}
          <button onClick={() => setExpanded(v => !v)}
            className="px-2 py-0.5 text-[11px] rounded bg-white border border-gray-200 text-gray-400 hover:bg-gray-50">
            {expanded ? '▲' : '▼'}
          </button>
        </div>
      </div>

      {expanded && (
        <>
          {/* timing + distance row */}
          {(trip.departed_at || trip.completed_at || trip.status !== 'pending') && (
            <div className="px-3 py-1.5 border-b border-gray-100 flex gap-4 text-[11px] text-gray-500 items-center">
              {trip.departed_at  && <span>ออก {fmtTime(trip.departed_at)}</span>}
              {trip.completed_at && <span>กลับ {fmtTime(trip.completed_at)}</span>}
              <div className="ml-auto flex items-center gap-1">
                {distEdit ? (
                  <>
                    <input type="number" step="0.1" min="0" value={distVal}
                      onChange={e => setDistVal(e.target.value)}
                      className="w-16 px-1 py-0.5 border border-gray-300 rounded text-[11px] focus:outline-none"
                      autoFocus
                      onKeyDown={e => { if (e.key === 'Enter') handleSaveDist(); if (e.key === 'Escape') setDistEdit(false) }}
                    />
                    <span className="text-gray-400">กม.</span>
                    <button onClick={handleSaveDist} className="text-green-600 text-[11px] hover:text-green-700">✓</button>
                    <button onClick={() => setDistEdit(false)} className="text-gray-400 text-[11px] hover:text-gray-600">✕</button>
                  </>
                ) : (
                  <button onClick={() => { setDistVal(trip.total_distance_km ?? ''); setDistEdit(true) }}
                    className="text-gray-400 hover:text-gray-600 text-[11px]">
                    {trip.total_distance_km ? `${trip.total_distance_km} กม. ✏️` : '+ บันทึกระยะทาง'}
                  </button>
                )}
              </div>
            </div>
          )}

          {/* stops list */}
          {trip.stops.length > 0 ? (
            <table className="w-full text-xs border-collapse">
              <tbody>
                {trip.stops.map((stop, si) => {
                  const ss = STOP_STATUS[stop.status] ?? STOP_STATUS.pending
                  return (
                    <Fragment key={stop.id}>
                      <tr className={`border-t border-gray-100 ${stop.status === 'delivered' ? 'bg-green-50/40' : stop.status === 'skipped' ? 'bg-amber-50/40' : ''}`}>
                        <td className="px-2 py-1.5 w-6 text-gray-300 text-[10px] text-center">{stop.stop_order}</td>
                        <td className="px-1 py-1.5">
                          <div className="font-medium text-gray-700">{stop.branch_name}</div>
                          {stop.order_nos.length > 0 && (
                            <div className="text-[10px] text-gray-400">{stop.order_nos.length} ใบจอง</div>
                          )}
                        </td>
                        <td className="px-1 py-1.5 text-center">
                          <span className={`px-1.5 py-0.5 rounded text-[9px] font-medium ${stop.delivery_type === 'ส่งตรง' ? 'bg-orange-100 text-orange-700' : 'bg-gray-100 text-gray-500'}`}>
                            {stop.delivery_type}
                          </span>
                        </td>
                        <td className="px-1 py-1.5 text-center">
                          <span className={`px-1.5 py-0.5 rounded-full text-[10px] ${ss.cls}`}>{ss.label}</span>
                        </td>
                        <td className="px-2 py-1.5 text-right">
                          {stop.status === 'pending' && trip.status !== 'completed' && (
                            <div className="flex gap-1 justify-end">
                              <button onClick={() => handleDelivered(stop.id)} disabled={busy}
                                className="px-2 py-0.5 text-[10px] rounded bg-green-500 hover:bg-green-600 text-white disabled:opacity-50">
                                ✓ ส่งแล้ว
                              </button>
                              <button onClick={() => setSkipTarget(id => id === stop.id ? null : stop.id)}
                                className="px-2 py-0.5 text-[10px] rounded bg-amber-100 hover:bg-amber-200 text-amber-700 border border-amber-200">
                                ข้าม
                              </button>
                              <button onClick={() => onRemoveStop(stop.id)} disabled={busy}
                                className="px-1.5 py-0.5 text-[10px] rounded text-gray-300 hover:text-red-400 hover:bg-red-50">
                                ✕
                              </button>
                            </div>
                          )}
                          {stop.status === 'skipped' && stop.skip_reason_code && (
                            <span className="text-[9px] text-amber-500 italic">{stop.skip_reason_code}</span>
                          )}
                        </td>
                      </tr>
                      {skipTarget === stop.id && (
                        <tr className="bg-amber-50 border-t border-amber-100">
                          <td colSpan={5} className="px-3 py-2">
                            <div className="flex items-center gap-2 flex-wrap">
                              <span className="text-[11px] text-amber-700 font-medium">เหตุผล:</span>
                              <select value={skipReason} onChange={e => setSkipReason(e.target.value)}
                                className="text-xs border border-amber-300 rounded px-1.5 py-0.5 bg-white focus:outline-none">
                                <option value="">— เลือก —</option>
                                <option value="full_truck">รถเต็ม</option>
                                <option value="branch_closed">สาขาปิด</option>
                                <option value="road_blocked">ถนนปิด</option>
                                <option value="other">อื่นๆ</option>
                              </select>
                              <button onClick={() => handleSkip(stop.id)} disabled={busy || !skipReason}
                                className="px-2 py-0.5 text-xs rounded bg-amber-500 hover:bg-amber-600 text-white disabled:opacity-50">
                                ยืนยัน
                              </button>
                              <button onClick={() => { setSkipTarget(null); setSkipReason('') }}
                                className="px-2 py-0.5 text-xs rounded bg-white border border-gray-200 text-gray-500">
                                ยกเลิก
                              </button>
                            </div>
                          </td>
                        </tr>
                      )}
                    </Fragment>
                  )
                })}
              </tbody>
            </table>
          ) : (
            <div className="px-3 py-3 text-[11px] text-gray-300 italic">ยังไม่มีสาขาในรอบนี้</div>
          )}

          {/* add stop */}
          {trip.status !== 'completed' && (
            <div className="border-t border-gray-100 px-3 py-2">
              {addingStop ? (
                <div className="flex gap-2 items-center flex-wrap">
                  <select value={newBranchId} onChange={e => setNewBranchId(e.target.value ? Number(e.target.value) : '')}
                    className="text-xs border border-gray-300 rounded px-2 py-1 bg-white focus:outline-none focus:ring-1 focus:ring-orange-300">
                    <option value="">— เลือกสาขา —</option>
                    {availBranches.map(b => <option key={b.id} value={b.id}>{b.name}</option>)}
                  </select>
                  <select value={newDelivType} onChange={e => setNewDelivType(e.target.value as 'ส่งตรง' | 'รอพ่วง')}
                    className="text-xs border border-gray-300 rounded px-2 py-1 bg-white focus:outline-none">
                    <option value="รอพ่วง">รอพ่วง</option>
                    <option value="ส่งตรง">ส่งตรง</option>
                  </select>
                  <button onClick={() => { if (newBranchId) { onAddStop(trip.id, Number(newBranchId), newDelivType); setNewBranchId(''); setAddingStop(false) } }}
                    disabled={!newBranchId || busy}
                    className="px-2.5 py-1 text-xs rounded bg-[#9b9484] hover:bg-[#857e72] text-white disabled:opacity-50">
                    + เพิ่ม
                  </button>
                  <button onClick={() => setAddingStop(false)}
                    className="px-2 py-1 text-xs rounded bg-white border border-gray-200 text-gray-500">
                    ยกเลิก
                  </button>
                </div>
              ) : (
                <button onClick={() => setAddingStop(true)}
                  className="text-[11px] text-gray-400 hover:text-orange-500 transition-colors">
                  + เพิ่มสาขา
                </button>
              )}
            </div>
          )}
        </>
      )}
    </div>
  )
}

// ── DriverSettings ────────────────────────────────────────────────────────────

function DriverSettings() {
  const [vals,   setVals]   = useState({ cf01: '', cf02: '' })
  const [saved,  setSaved]  = useState({ cf01: false, cf02: false })
  const [loaded, setLoaded] = useState(false)

  useEffect(() => {
    fetch('/api/delivery/settings')
      .then(r => r.json())
      .then(d => { setVals({ cf01: d.driver_cf01 ?? '', cf02: d.driver_cf02 ?? '' }); setLoaded(true) })
      .catch(() => setLoaded(true))
  }, [])

  const save = async (k: 'cf01' | 'cf02') => {
    const key = k === 'cf01' ? 'driver_line_id_truck_1' : 'driver_line_id_truck_2'
    await fetch('/api/delivery/settings', {
      method: 'PATCH', headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ key, value: vals[k] }),
    })
    setSaved(p => ({ ...p, [k]: true }))
    setTimeout(() => setSaved(p => ({ ...p, [k]: false })), 2000)
  }

  if (!loaded) return null

  return (
    <div className="rounded-lg border border-gray-200 shadow-sm overflow-hidden bg-white max-w-lg">
      <div className="bg-[#9b9484] text-white px-4 py-2">
        <h2 className="text-sm font-bold">🔑 LINE ID คนขับ</h2>
      </div>
      <div className="p-3 flex flex-col gap-2.5">
        {([
          { k: 'cf01' as const, label: truckName(1) },
          { k: 'cf02' as const, label: truckName(2) },
        ]).map(({ k, label }) => (
          <div key={k} className="flex items-center gap-2">
            <span className="text-xs font-medium text-gray-600 w-24 shrink-0">{label}</span>
            <input
              value={vals[k]}
              onChange={e => setVals(p => ({ ...p, [k]: e.target.value }))}
              onKeyDown={e => e.key === 'Enter' && save(k)}
              placeholder="Uxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxx"
              className="flex-1 text-[11px] border border-gray-300 rounded px-2 py-1 focus:outline-none focus:ring-1 focus:ring-orange-300 font-mono min-w-0"
            />
            <button onClick={() => save(k)}
              className={`px-2.5 py-1 text-xs rounded whitespace-nowrap transition-colors ${saved[k] ? 'bg-green-500 text-white' : 'bg-[#9b9484] hover:bg-[#857e72] text-white'}`}>
              {saved[k] ? '✓ บันทึก' : 'บันทึก'}
            </button>
          </div>
        ))}
        <p className="text-[10px] text-gray-400 mt-0.5">LINE User ID คนขับแต่ละคัน สำหรับส่งการ์ดคิวรถอัตโนมัติ</p>
      </div>
    </div>
  )
}

// ── TripWeekView ──────────────────────────────────────────────────────────────

function TripWeekView({ branches }: { branches: Branch[] }) {
  const [weekA] = useState(() => getWeekStart(0))
  const [weekB] = useState(() => getWeekStart(1))

  const todayStr = new Date().toISOString().slice(0, 10)
  const todayDow = new Date().getDay() // 0=Sun
  const canBookNextWeek = todayDow === 0 || todayDow >= 4 // Thu, Fri, Sat, Sun

  const [trips,       setTrips]      = useState<Trip[]>([])
  const [loading,     setLoading]    = useState(true)
  const [busy,        setBusy]       = useState(false)
  const [pastTables,  setPastTables] = useState<{ weekStart: string; trips: Trip[] }[]>([])
  const [loadingPast, setLoadingPast]= useState(false)
  const [pastCount,   setPastCount]  = useState(0)
  const [selected,    setSelected]   = useState<{ date: string; truckNo: number; round: string } | null>(null)

  const loadTrips = useCallback(async () => {
    setLoading(true)
    const sat = new Date(weekB + 'T00:00:00'); sat.setDate(sat.getDate() + 5)
    const to  = sat.toISOString().slice(0, 10)
    const r = await fetch(`/api/delivery/trips?from=${weekA}&to=${to}`)
    setTrips(r.ok ? await r.json() : [])
    setLoading(false)
  }, [weekA, weekB])

  useEffect(() => { loadTrips() }, [loadTrips])

  const patch = async (body: object) => {
    setBusy(true)
    await fetch('/api/delivery/trips', {
      method: 'PATCH', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(body),
    })
    await loadTrips()
    setBusy(false)
  }

  const handleCreateTrip = async (truckNo: number, round: string, date: string) => {
    setBusy(true)
    const r = await fetch('/api/delivery/trips', {
      method: 'POST', headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ truck_no: truckNo, trip_date: date, round }),
    })
    if (r.ok) {
      const trip = await r.json()
      await fetch('/api/delivery/trips', {
        method: 'PATCH', headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ action: 'populate_from_schedule', trip_id: trip.id }),
      })
      await loadTrips()
      setSelected({ date, truckNo, round })
    }
    setBusy(false)
  }

  const handleUpdateTrip = (id: number, p: object) => patch({ action: 'update_trip', id, ...p })
  const handleUpdateStop = (id: number, p: object) => patch({ action: 'update_stop', id, ...p })
  const handleAddStop    = (tripId: number, branchId: number, deliveryType: string) =>
    patch({ action: 'add_stop', trip_id: tripId, branch_id: branchId, delivery_type: deliveryType, order_nos: [] })
  const handleRemoveStop = (id: number) => patch({ action: 'remove_stop', id })
  const handleOptimize   = (tripId: number) => patch({ action: 'optimize_route', trip_id: tripId })

  const loadPastWeek = async () => {
    if (loadingPast) return
    const next = pastCount + 1
    setLoadingPast(true)
    const pastMon = getWeekStart(-next)
    const pastSat = (() => { const d = new Date(pastMon + 'T00:00:00'); d.setDate(d.getDate() + 5); return d.toISOString().slice(0, 10) })()
    const r = await fetch(`/api/delivery/trips?from=${pastMon}&to=${pastSat}`)
    if (r.ok) {
      const data: Trip[] = await r.json()
      setPastTables(prev => [...prev, { weekStart: pastMon, trips: data }])
    }
    setPastCount(next)
    setLoadingPast(false)
  }

  const allTrips     = [...trips, ...pastTables.flatMap(w => w.trips)]
  const selectedTrip = selected
    ? allTrips.find(t =>
        t.trip_date === selected.date && t.truck_no === selected.truckNo &&
        t.round === selected.round && t.status !== 'cancelled'
      ) ?? null
    : null
  const selectedLabel = selected
    ? `${new Date(selected.date + 'T00:00:00').toLocaleDateString('th-TH', { weekday: 'long', day: 'numeric', month: 'long' })} · ${TRUCKS.find(t => t.no === selected.truckNo)?.name ?? ''} · รอบ${selected.round}`
    : ''

  return (
    <div className="flex flex-col gap-4">
      {loading ? (
        <div className="text-gray-400 text-sm py-12 text-center">กำลังโหลด...</div>
      ) : (<>
        <WeekTripTable label="สัปดาห์นี้"  weekStart={weekA} trips={trips} canBook={true}            todayStr={todayStr} selected={selected} onSelect={setSelected} />
        <WeekTripTable label="สัปดาห์หน้า" weekStart={weekB} trips={trips} canBook={canBookNextWeek} todayStr={todayStr} selected={selected} onSelect={setSelected} />

        {/* detail panel */}
        {selected && (
          <div className="rounded-lg border border-orange-200 bg-orange-50/30 p-3">
            <div className="flex items-center justify-between mb-2.5">
              <span className="text-sm font-semibold text-gray-700">{selectedLabel}</span>
              <button onClick={() => setSelected(null)} className="text-gray-400 hover:text-gray-600 leading-none text-lg">✕</button>
            </div>
            {selectedTrip ? (
              <TripCard
                trip={selectedTrip} branches={branches} busy={busy}
                onUpdateTrip={handleUpdateTrip} onUpdateStop={handleUpdateStop}
                onAddStop={handleAddStop} onRemoveStop={handleRemoveStop} onOptimize={handleOptimize}
              />
            ) : (
              <div className="flex flex-col items-center gap-3 py-5">
                <p className="text-sm text-gray-400">ยังไม่มีรอบวิ่งสำหรับช่วงเวลานี้</p>
                <button onClick={() => handleCreateTrip(selected.truckNo, selected.round, selected.date)} disabled={busy}
                  className="px-4 py-2 text-sm rounded bg-[#9b9484] hover:bg-[#857e72] text-white disabled:opacity-50">
                  + สร้างรอบวิ่ง
                </button>
              </div>
            )}
          </div>
        )}

        {/* past weeks */}
        {pastTables.map((pw, pi) => (
          <WeekTripTable key={pw.weekStart} label={`สัปดาห์ก่อน (${pi + 1})`}
            weekStart={pw.weekStart} trips={pw.trips} canBook={false}
            todayStr={todayStr} selected={selected} onSelect={setSelected} />
        ))}

        <div className="flex justify-center pt-1">
          <button onClick={loadPastWeek} disabled={loadingPast}
            className="px-4 py-1.5 text-xs rounded border border-gray-300 bg-white hover:bg-gray-50 text-gray-500 disabled:opacity-50 transition-colors">
            {loadingPast ? 'กำลังโหลด...' : '↓ ดูสัปดาห์ก่อน'}
          </button>
        </div>

        <RunSummary />
      </>)}
    </div>
  )
}

// ── สรุปรอบวิ่ง (อา.–ส.) เทียบ 2 คัน แยกเช้า/บ่าย ─────────────────────────────
type SumCell = { trips: number; pool: number; km: number }
interface RunSum { from: string; to: string; unassigned: number; noKm: number; trucks: { truck_no: number; name: string; morning: SumCell; afternoon: SumCell; total: SumCell }[] }
interface PmStopT { kind: 'รับ' | 'ส่ง'; name: string; key: string }
interface PmJobT { id: number; job_date: string; stops: PmStopT[]; distance_km: number | null; truck_no: number | null; status: string; created_by_name: string | null; assigned_by_name: string | null }
interface PmPlace { id: number; name: string; lat: number | null; lng: number | null }

const TH_MON_SHORT = ['ม.ค.','ก.พ.','มี.ค.','เม.ย.','พ.ค.','มิ.ย.','ก.ค.','ส.ค.','ก.ย.','ต.ค.','พ.ย.','ธ.ค.']
const TH_MON_LONG  = ['มกราคม','กุมภาพันธ์','มีนาคม','เมษายน','พฤษภาคม','มิถุนายน','กรกฎาคม','สิงหาคม','กันยายน','ตุลาคม','พฤศจิกายน','ธันวาคม']
const TH_DOW_SHORT = ['อา.','จ.','อ.','พ.','พฤ.','ศ.','ส.']
function ymdAdd(ymd: string, n: number) { const d = new Date(ymd + 'T00:00:00Z'); d.setUTCDate(d.getUTCDate() + n); return d.toISOString().slice(0, 10) }
function bkkTodayStr() { return new Date(Date.now() + 7 * 3600_000).toISOString().slice(0, 10) }
function sundayOf(ymd: string) { const d = new Date(ymd + 'T00:00:00Z'); return ymdAdd(ymd, -d.getUTCDay()) }
function thDate(ymd: string, withYear = false) {
  const d = new Date(ymd + 'T00:00:00Z')
  return `${d.getUTCDate()} ${TH_MON_SHORT[d.getUTCMonth()]}${withYear ? ' ' + String(d.getUTCFullYear() + 543).slice(2) : ''}`
}
function thDow(ymd: string) { const d = new Date(ymd + 'T00:00:00Z'); return `${TH_DOW_SHORT[d.getUTCDay()]} ${d.getUTCDate()} ${TH_MON_SHORT[d.getUTCMonth()]}` }
const kmFmt = (n: number | null | undefined) => n == null ? '–' : (Math.round(Number(n) * 10) / 10).toLocaleString('th-TH')
const routeOf = (stops: PmStopT[]) => stops.map(s => `${s.kind} ${s.name}`).join(' → ')

function SumCellView({ c, showPool }: { c: SumCell; showPool: boolean }) {
  if (!c.trips) return <span className="text-gray-300">–</span>
  return <span>{c.trips} เที่ยว{showPool && c.pool ? ` · พ่วง ${c.pool}` : ''} · <b className="font-medium">{kmFmt(c.km)}</b> กม.</span>
}

function SumTable({ title, data }: { title: string; data: RunSum | null }) {
  const rows: { label: string; key: 'morning' | 'afternoon' | 'total'; pool: boolean }[] = [
    { label: 'รอบเช้า', key: 'morning', pool: true },
    { label: 'รอบบ่าย', key: 'afternoon', pool: false },
    { label: 'รวม', key: 'total', pool: true },
  ]
  return (
    <div className="rounded-lg border border-gray-200 bg-white overflow-x-auto">
      <div className="px-3 py-2 text-xs text-gray-600 bg-gray-50 border-b border-gray-200">{title}</div>
      {!data ? <div className="p-4 text-xs text-gray-400 text-center">กำลังโหลด...</div> : (
        <table className="w-full text-xs">
          <thead>
            <tr className="text-gray-500">
              <th className="text-left font-normal px-3 py-1.5 w-20"></th>
              {data.trucks.map(t => <th key={t.truck_no} className="text-left font-normal px-3 py-1.5">{t.name}</th>)}
            </tr>
          </thead>
          <tbody>
            {rows.map(r => (
              <tr key={r.key} className={`border-t border-gray-100 ${r.key === 'total' ? 'bg-gray-50' : r.key === 'afternoon' ? 'bg-amber-50/30' : ''}`}>
                <td className="px-3 py-1.5 text-gray-500">{r.label}</td>
                {data.trucks.map(t => <td key={t.truck_no} className="px-3 py-1.5 text-gray-700"><SumCellView c={t[r.key]} showPool={r.pool} /></td>)}
              </tr>
            ))}
          </tbody>
        </table>
      )}
      {data && (data.unassigned > 0 || data.noKm > 0) && (
        <div className="px-3 py-1.5 text-[11px] text-amber-700 border-t border-gray-100">
          {data.unassigned > 0 && <>งานบ่ายยังไม่มีคนรับ {data.unassigned} งาน (ยังไม่นับ) </>}
          {data.noKm > 0 && <>· {data.noKm} เที่ยวยังไม่มีระยะ</>}
        </div>
      )}
    </div>
  )
}

function RunSummary() {
  const [weekSun, setWeekSun] = useState(() => sundayOf(bkkTodayStr()))
  const [week, setWeek]   = useState<RunSum | null>(null)
  const [month, setMonth] = useState<RunSum | null>(null)
  const weekSat = ymdAdd(weekSun, 6)
  const ym = weekSat.slice(0, 7)
  const mFrom = ym + '-01'
  const mTo = ymdAdd(ymdAdd(mFrom, 32).slice(0, 7) + '-01', -1)
  useEffect(() => {
    setWeek(null)
    fetch(`/api/delivery/summary?from=${weekSun}&to=${weekSat}`).then(r => r.ok ? r.json() : null).then(setWeek).catch(() => {})
  }, [weekSun, weekSat])
  useEffect(() => {
    setMonth(null)
    fetch(`/api/delivery/summary?from=${mFrom}&to=${mTo}`).then(r => r.ok ? r.json() : null).then(setMonth).catch(() => {})
  }, [mFrom, mTo])
  const mIdx = Number(ym.slice(5, 7)) - 1
  return (
    <div className="flex flex-col gap-3 pt-2">
      <div className="flex items-center gap-2">
        <span className="text-sm text-gray-600">📈 สรุปรอบวิ่ง</span>
        <button onClick={() => setWeekSun(ymdAdd(weekSun, -7))} className="px-2 py-0.5 text-xs rounded border border-gray-300 bg-white hover:bg-gray-50 text-gray-500">◀</button>
        <span className="text-xs text-gray-600">อา. {thDate(weekSun, true)} – ส. {thDate(weekSat, true)}</span>
        <button onClick={() => setWeekSun(ymdAdd(weekSun, 7))} className="px-2 py-0.5 text-xs rounded border border-gray-300 bg-white hover:bg-gray-50 text-gray-500">▶</button>
        {weekSun !== sundayOf(bkkTodayStr()) && (
          <button onClick={() => setWeekSun(sundayOf(bkkTodayStr()))} className="text-xs text-orange-600 hover:underline">สัปดาห์นี้</button>
        )}
      </div>
      <div className="grid grid-cols-1 xl:grid-cols-2 gap-3">
        <SumTable title={`สัปดาห์ อา. ${thDate(weekSun)} – ส. ${thDate(weekSat)}`} data={week} />
        <SumTable title={`รวมเดือน ${TH_MON_LONG[mIdx]} ${Number(ym.slice(0, 4)) + 543}`} data={month} />
      </div>
      <p className="text-[11px] text-gray-400">เที่ยว = รอบที่วิ่ง (ไม่นับรอบยกเลิก) · พ่วง = จำนวนจุดพ่วงในเที่ยวเหล่านั้น · กม. ใช้ระยะจริงถ้ากรอก ไม่มีใช้ระยะคำนวณ · รอบบ่ายนับเฉพาะงานที่มีคนรับแล้ว</p>
    </div>
  )
}

// ── แท็บรอบบ่าย: งานที่ลงทางไลน์ + สถานที่ + ผู้จัดการรถ ─────────────────────────
function PlaceRow({ p, onSaved }: { p: PmPlace; onSaved: () => void }) {
  const [name, setName] = useState(p.name)
  const [ll, setLl] = useState(p.lat != null && p.lng != null ? `${p.lat},${p.lng}` : '')
  const [msg, setMsg] = useState('')
  const dirty = name !== p.name || ll !== (p.lat != null && p.lng != null ? `${p.lat},${p.lng}` : '')
  const save = async () => {
    const m = ll.trim().match(/^(-?\d+(?:\.\d+)?)\s*[,\s]\s*(-?\d+(?:\.\d+)?)$/)
    if (ll.trim() && !m) { setMsg('พิกัดต้องเป็น lat,lng'); return }
    const r = await fetch('/api/delivery/afternoon', { method: 'PATCH', headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ action: 'place', id: p.id, name, lat: m ? m[1] : null, lng: m ? m[2] : null }) })
    const j = await r.json().catch(() => ({}))
    if (!r.ok) { setMsg(j.error ?? 'บันทึกไม่ได้'); return }
    setMsg('บันทึกแล้ว'); onSaved()
  }
  return (
    <tr className="border-t border-gray-100">
      <td className="px-2 py-1"><input value={name} onChange={e => setName(e.target.value)} className="w-full border border-gray-200 rounded px-1.5 py-0.5 text-xs" /></td>
      <td className="px-2 py-1"><input value={ll} onChange={e => setLl(e.target.value)} placeholder="13.7563,100.5018" className="w-full border border-gray-200 rounded px-1.5 py-0.5 text-xs" /></td>
      <td className="px-2 py-1 whitespace-nowrap">
        {p.lat != null && p.lng != null && <a href={`https://www.google.com/maps?q=${p.lat},${p.lng}`} target="_blank" rel="noreferrer" className="text-xs text-blue-600 hover:underline mr-2">แผนที่</a>}
        <button onClick={save} disabled={!dirty} className="px-2 py-0.5 text-xs rounded bg-[#9b9484] text-white disabled:opacity-40">บันทึก</button>
        {msg && <span className="ml-2 text-[11px] text-gray-500">{msg}</span>}
      </td>
    </tr>
  )
}

function AfternoonTab() {
  const [weekSun, setWeekSun] = useState(() => sundayOf(bkkTodayStr()))
  const [data, setData] = useState<{ jobs: PmJobT[]; places: PmPlace[]; managers: { id: string; name: string }[] } | null>(null)
  const weekSat = ymdAdd(weekSun, 6)
  const load = useCallback(() => {
    fetch(`/api/delivery/afternoon?from=${weekSun}&to=${weekSat}`).then(r => r.ok ? r.json() : null).then(setData).catch(() => {})
  }, [weekSun, weekSat])
  useEffect(() => { setData(null); load() }, [load])
  const removeMgr = async (id: string, name: string) => {
    if (!confirm(`เอา ${name} ออกจากผู้จัดการรถ?`)) return
    await fetch('/api/delivery/afternoon', { method: 'PATCH', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ action: 'remove_manager', id }) })
    load()
  }
  const statusText = (j: PmJobT) =>
    j.status === 'assigned' ? <span className="text-green-700">รับแล้ว</span>
    : j.status === 'cancelled' ? <span className="text-gray-400">ยกเลิก</span>
    : j.status === 'need_coords' ? <span className="text-amber-700">รอพิกัด</span>
    : <span className="text-orange-600">รอคนรับ</span>
  return (
    <div className="flex flex-col gap-5">
      <div className="flex items-center gap-2">
        <span className="text-sm text-gray-600">🌤 งานรอบบ่าย</span>
        <button onClick={() => setWeekSun(ymdAdd(weekSun, -7))} className="px-2 py-0.5 text-xs rounded border border-gray-300 bg-white hover:bg-gray-50 text-gray-500">◀</button>
        <span className="text-xs text-gray-600">อา. {thDate(weekSun, true)} – ส. {thDate(weekSat, true)}</span>
        <button onClick={() => setWeekSun(ymdAdd(weekSun, 7))} className="px-2 py-0.5 text-xs rounded border border-gray-300 bg-white hover:bg-gray-50 text-gray-500">▶</button>
      </div>
      {!data ? <div className="text-xs text-gray-400 py-6 text-center">กำลังโหลด...</div> : (<>
        <div className="rounded-lg border border-gray-200 bg-white overflow-x-auto">
          <table className="w-full text-xs">
            <thead className="bg-[#faf7ef] text-gray-500">
              <tr>
                <th className="text-left font-normal px-3 py-1.5">วัน</th>
                <th className="text-left font-normal px-3 py-1.5">#</th>
                <th className="text-left font-normal px-3 py-1.5">รถ</th>
                <th className="text-left font-normal px-3 py-1.5">เส้นทาง</th>
                <th className="text-right font-normal px-3 py-1.5">กม.</th>
                <th className="text-left font-normal px-3 py-1.5">ลงงาน / กดโดย</th>
                <th className="text-left font-normal px-3 py-1.5">สถานะ</th>
              </tr>
            </thead>
            <tbody>
              {data.jobs.length === 0 && <tr><td colSpan={7} className="px-3 py-4 text-center text-gray-400">ยังไม่มีงานรอบบ่ายในสัปดาห์นี้</td></tr>}
              {data.jobs.map(j => (
                <tr key={j.id} className={`border-t border-gray-100 ${j.status === 'cancelled' ? 'text-gray-400 line-through' : 'text-gray-700'}`}>
                  <td className="px-3 py-1.5 whitespace-nowrap">{thDow(j.job_date)}</td>
                  <td className="px-3 py-1.5 text-gray-400">{j.id}</td>
                  <td className="px-3 py-1.5 whitespace-nowrap">{j.truck_no ? truckName(j.truck_no) : '–'}</td>
                  <td className="px-3 py-1.5">{routeOf(j.stops)}</td>
                  <td className="px-3 py-1.5 text-right">{kmFmt(j.distance_km)}</td>
                  <td className="px-3 py-1.5 text-gray-500">{j.created_by_name ?? '–'}{j.assigned_by_name ? ` / ${j.assigned_by_name}` : ''}</td>
                  <td className="px-3 py-1.5 no-underline">{statusText(j)}</td>
                </tr>
              ))}
            </tbody>
          </table>
        </div>

        <div className="rounded-lg border border-gray-200 bg-white p-3 text-xs text-gray-600">
          <div className="mb-1.5">👥 ผู้จัดการรถ (กดการ์ดรอบบ่ายได้) — ลงทะเบียนโดยพิมพ์ <b className="font-medium">ตั้งผู้จัดการรถ</b> ในไลน์ แล้วแอดมินกดยืนยัน</div>
          {data.managers.length === 0 ? <span className="text-gray-400">ยังไม่มี</span> : data.managers.map(m => (
            <span key={m.id} className="inline-flex items-center gap-1 mr-3 px-2 py-0.5 rounded bg-gray-100">
              {m.name}<button onClick={() => removeMgr(m.id, m.name)} className="text-gray-400 hover:text-red-500">✕</button>
            </span>
          ))}
          <div className="mt-1.5 text-gray-400">คนขับใช้คำสั่ง "ตั้งคนขับ" เดิม · แอดมินกดได้เสมอ</div>
        </div>

        <div className="rounded-lg border border-gray-200 bg-white overflow-x-auto">
          <div className="px-3 py-2 text-xs text-gray-600 bg-gray-50 border-b border-gray-200">📍 สถานที่รอบบ่าย (จำพิกัดไว้ใช้คำนวณระยะ · แก้แล้วระยะของงานที่ใช้ที่นี้คำนวณใหม่)</div>
          <table className="w-full text-xs">
            <thead className="text-gray-500"><tr>
              <th className="text-left font-normal px-2 py-1.5">ชื่อ</th>
              <th className="text-left font-normal px-2 py-1.5">พิกัด (lat,lng)</th>
              <th className="px-2 py-1.5"></th>
            </tr></thead>
            <tbody>
              {data.places.length === 0 && <tr><td colSpan={3} className="px-3 py-4 text-center text-gray-400">ยังไม่มีสถานที่ (จะเพิ่มเองเมื่อลงงานทางไลน์)</td></tr>}
              {data.places.map(p => <PlaceRow key={`${p.id}-${p.name}-${p.lat}-${p.lng}`} p={p} onSaved={load} />)}
            </tbody>
          </table>
        </div>
      </>)}
    </div>
  )
}

// ── HistoryTable ──────────────────────────────────────────────────────────────

interface PivotRow {
  week_start: string
  truck_no: number
  branch_id: number
  branch_name: string
  color_group: string | null
  order_count: number
  total_amount: string
}

const COL_GROUP_ORDER = ['orange', 'yellow', 'red']
const BRANCH_COL_COLOR: Record<string, { header: string }> = {
  orange: { header: 'bg-orange-200 text-orange-900' },
  yellow: { header: 'bg-yellow-200 text-yellow-900' },
  red:    { header: 'bg-red-200    text-red-900'    },
}
const DEFAULT_COL_COLOR = { header: 'bg-gray-200 text-gray-700' }
function getColColor(cg: string | null) {
  return BRANCH_COL_COLOR[cg ?? ''] ?? DEFAULT_COL_COLOR
}

function HistoryTable() {
  const [rows,    setRows]    = useState<PivotRow[]>([])
  const [loading, setLoading] = useState(true)
  const [weeks,   setWeeks]   = useState(8)

  useEffect(() => {
    setLoading(true)
    const to   = new Date()
    const from = new Date()
    from.setDate(from.getDate() - weeks * 7)
    const fmt = (d: Date) => d.toISOString().slice(0, 10)
    fetch(`/api/delivery/trips?pivot=1&from=${fmt(from)}&to=${fmt(to)}`)
      .then(r => r.json())
      .then(d => { setRows(Array.isArray(d) ? d : []); setLoading(false) })
      .catch(() => setLoading(false))
  }, [weeks])

  // ── build branch columns (sorted by color group) ──────────────────────
  const branchMap = new Map<number, { name: string; color_group: string | null }>()
  for (const r of rows) {
    if (!branchMap.has(r.branch_id))
      branchMap.set(r.branch_id, { name: r.branch_name, color_group: r.color_group })
  }
  const branchCols = [...branchMap.entries()]
    .sort(([, a], [, b]) => {
      const ai = COL_GROUP_ORDER.indexOf(a.color_group ?? '')
      const bi = COL_GROUP_ORDER.indexOf(b.color_group ?? '')
      const ao = ai === -1 ? 99 : ai
      const bo = bi === -1 ? 99 : bi
      return ao !== bo ? ao - bo : a.name.localeCompare(b.name, 'th')
    })
    .map(([id, info]) => ({ id, ...info }))

  // group cols by color for colspan header
  const colorGroups: { key: string; branches: typeof branchCols }[] = []
  for (const cg of COL_GROUP_ORDER) {
    const bs = branchCols.filter(b => b.color_group === cg)
    if (bs.length) colorGroups.push({ key: cg, branches: bs })
  }
  const others = branchCols.filter(b => !COL_GROUP_ORDER.includes(b.color_group ?? ''))
  if (others.length) colorGroups.push({ key: 'other', branches: others })

  // ── unique weeks (desc) ───────────────────────────────────────────────
  const weekSet = [...new Set(rows.map(r => r.week_start))].sort((a, b) => b.localeCompare(a))

  // ── helper: sum per week+truck ────────────────────────────────────────
  const getWkTruck = (week: string, truck: number) => {
    const filtered = rows.filter(r => r.week_start === week && r.truck_no === truck)
    return {
      totalOrders: filtered.reduce((s, r) => s + Number(r.order_count), 0),
      totalAmount: filtered.reduce((s, r) => s + parseFloat(r.total_amount), 0),
      byBranch: Object.fromEntries(
        filtered.map(r => [r.branch_id, { orders: Number(r.order_count), amount: parseFloat(r.total_amount) }])
      ) as Record<number, { orders: number; amount: number }>,
    }
  }

  const fmtAmt = (n: number) =>
    n > 0 ? n.toLocaleString('th-TH', { maximumFractionDigits: 0 }) : ''

  return (
    <div className="flex flex-col gap-3">
      {/* controls */}
      <div className="flex items-center gap-2">
        <span className="text-xs text-gray-500">แสดงย้อนหลัง</span>
        {[4, 8, 12, 24].map(w => (
          <button key={w} onClick={() => setWeeks(w)}
            className={`px-2.5 py-1 text-xs rounded border transition-colors ${weeks === w ? 'bg-[#9b9484] text-white border-[#9b9484]' : 'bg-white text-gray-500 border-gray-300 hover:border-gray-400'}`}>
            {w} สัปดาห์
          </button>
        ))}
      </div>

      {loading ? (
        <div className="text-gray-400 text-sm py-12 text-center">กำลังโหลด...</div>
      ) : !weekSet.length ? (
        <div className="text-gray-400 text-sm py-12 text-center">ยังไม่มีข้อมูลประวัติการวิ่ง</div>
      ) : (
        <div className="rounded-lg border border-gray-200 shadow-sm overflow-hidden bg-white">
          <div className="overflow-x-auto">
            <table className="text-xs border-collapse w-auto">
              <thead>
                {/* row 1 — group headers */}
                <tr className="bg-[#9b9484] text-white">
                  <th rowSpan={2} className="px-3 py-2 border-r border-gray-500 whitespace-nowrap align-bottom text-left">สัปดาห์</th>
                  <th rowSpan={2} className="px-2 py-2 border-r border-gray-500 whitespace-nowrap align-bottom text-center">รถ</th>
                  <th rowSpan={2} className="px-2 py-2 border-r border-gray-500 whitespace-nowrap align-bottom text-center">ใบจอง</th>
                  <th rowSpan={2} className="px-2 py-2 border-r border-gray-500 whitespace-nowrap align-bottom text-center">มูลค่า (฿)</th>
                  {colorGroups.map(cg => (
                    <th key={cg.key} colSpan={cg.branches.length}
                      className={`px-2 py-1.5 border-r border-gray-500 text-center font-bold text-[11px] ${getColColor(cg.key === 'other' ? null : cg.key).header}`}>
                      {cg.key === 'orange' ? '🟠 ส้ม' : cg.key === 'yellow' ? '🟡 เหลือง' : cg.key === 'red' ? '🔴 แดง' : '—'}
                    </th>
                  ))}
                </tr>
                {/* row 2 — branch names */}
                <tr className="bg-gray-50">
                  {branchCols.map((b, i) => (
                    <th key={b.id}
                      className={`px-2 py-1 ${i < branchCols.length - 1 ? 'border-r' : ''} border-gray-200 text-center whitespace-nowrap font-semibold text-[10px] ${getColColor(b.color_group).header}`}>
                      {b.name}
                    </th>
                  ))}
                </tr>
              </thead>
              <tbody>
                {weekSet.map((week, wi) => {
                  const t1 = getWkTruck(week, 1)
                  const t2 = getWkTruck(week, 2)
                  const total = {
                    totalOrders: t1.totalOrders + t2.totalOrders,
                    totalAmount: t1.totalAmount + t2.totalAmount,
                    byBranch: Object.fromEntries(
                      branchCols.map(bc => {
                        const a = t1.byBranch[bc.id] ?? { orders: 0, amount: 0 }
                        const b = t2.byBranch[bc.id] ?? { orders: 0, amount: 0 }
                        return [bc.id, { orders: a.orders + b.orders, amount: a.amount + b.amount }]
                      })
                    ) as Record<number, { orders: number; amount: number }>,
                  }

                  return (
                    <Fragment key={week}>
                      {[{ truck: TRUCKS[0], data: t1 }, { truck: TRUCKS[1], data: t2 }].map(({ truck, data }, ti) => (
                        <tr key={truck.no}
                          className={`hover:bg-gray-50/50 ${ti === 0 ? (wi === 0 ? 'border-t-2 border-gray-400' : 'border-t-2 border-gray-300') : 'border-t border-gray-100'}`}>
                          {ti === 0 && (
                            <td rowSpan={3} className="px-3 py-2 border-r border-gray-200 font-semibold text-gray-600 whitespace-nowrap align-middle text-[11px]">
                              {fmtWeekRange(week)}
                            </td>
                          )}
                          <td className="px-2 py-1.5 border-r border-gray-200 text-center whitespace-nowrap">
                            <span className={`inline-block px-1.5 py-0.5 rounded-full text-[10px] font-bold leading-none ${truck.badge}`}>
                              {truck.name}
                            </span>
                          </td>
                          <td className="px-2 py-1.5 border-r border-gray-200 text-center font-mono font-bold text-gray-700">
                            {data.totalOrders > 0 ? data.totalOrders : <span className="text-gray-200">—</span>}
                          </td>
                          <td className="px-2 py-1.5 border-r border-gray-200 text-right font-mono text-gray-600 whitespace-nowrap">
                            {fmtAmt(data.totalAmount) || <span className="text-gray-200">—</span>}
                          </td>
                          {branchCols.map((bc, bci) => {
                            const cell = data.byBranch[bc.id]
                            return (
                              <td key={bc.id}
                                className={`px-1.5 py-1 ${bci < branchCols.length - 1 ? 'border-r' : ''} border-gray-200 text-center`}>
                                {cell?.orders > 0 ? (
                                  <div className="flex flex-col items-center leading-tight">
                                    <span className="text-[12px] font-bold text-gray-700">{cell.orders}</span>
                                    {cell.amount > 0 && <span className="text-[9px] text-gray-400">{fmtAmt(cell.amount)}</span>}
                                  </div>
                                ) : <span className="text-gray-200">—</span>}
                              </td>
                            )
                          })}
                        </tr>
                      ))}
                      {/* รวม row */}
                      <tr className="bg-orange-50 border-t border-orange-200 font-bold">
                        <td className="px-2 py-1 border-r border-orange-200 text-center text-orange-700 text-[10px] whitespace-nowrap">รวม</td>
                        <td className="px-2 py-1 border-r border-orange-200 text-center font-mono text-orange-800">
                          {total.totalOrders > 0 ? total.totalOrders : <span className="text-orange-200">—</span>}
                        </td>
                        <td className="px-2 py-1 border-r border-orange-200 text-right font-mono text-orange-700 whitespace-nowrap">
                          {fmtAmt(total.totalAmount) || <span className="text-orange-200">—</span>}
                        </td>
                        {branchCols.map((bc, bci) => {
                          const cell = total.byBranch[bc.id]
                          return (
                            <td key={bc.id}
                              className={`px-1.5 py-1 ${bci < branchCols.length - 1 ? 'border-r' : ''} border-orange-200 text-center`}>
                              {cell?.orders > 0 ? (
                                <div className="flex flex-col items-center leading-tight">
                                  <span className="text-[11px] font-bold text-orange-700">{cell.orders}</span>
                                  {cell.amount > 0 && <span className="text-[9px] text-orange-400">{fmtAmt(cell.amount)}</span>}
                                </div>
                              ) : <span className="text-orange-200">—</span>}
                            </td>
                          )
                        })}
                      </tr>
                    </Fragment>
                  )
                })}
              </tbody>
            </table>
          </div>
        </div>
      )}
    </div>
  )
}

// ── Main component ────────────────────────────────────────────────────────────

export default function DeliveryPage() {
  const router = useRouter()

  // ── delivery methods ──────────────────────────────────────────────────────
  const [deliveries, setDeliveries]   = useState<DeliveryMethod[]>([])
  const [loadingDel, setLoadingDel]   = useState(true)
  const [newDelivery, setNewDelivery] = useState('')
  const [editDelivery, setEditDelivery] = useState<DeliveryMethod | null>(null)
  const [busyDel, setBusyDel]         = useState(false)
  const [confirmDel, setConfirmDel]   = useState<number | null>(null)

  // ── schedule ──────────────────────────────────────────────────────────────
  const [branches, setBranches]         = useState<Branch[]>([])
  const [scheduleThis, setScheduleThis] = useState<ScheduleEntry[]>([])
  const [scheduleNext, setScheduleNext] = useState<ScheduleEntry[]>([])
  const [loadingSched, setLoadingSched] = useState(true)
  const [busySched, setBusySched]       = useState(false)

  const [activeTab, setActiveTab] = useState<'schedule' | 'trips' | 'afternoon' | 'history'>('trips')

  const weekThis = getWeekStart(0)
  const weekNext = getWeekStart(1)

  // ── session guard ─────────────────────────────────────────────────────────
  const [session, setSession] = useState<SessionInfo | null>(null)
  useEffect(() => {
    try {
      const s = localStorage.getItem('branch_session')
      if (s) {
        const parsed: SessionInfo = JSON.parse(s)
        if (!parsed.is_admin) { window.location.replace('/booking2'); return }
        setSession(parsed)
      }
    } catch { /* ignore */ }
  }, [])

  const handleLogout = () => {
    localStorage.removeItem('branch_session')
    router.replace('/branches')
  }

  // ── load delivery methods ─────────────────────────────────────────────────
  const loadDeliveries = useCallback(async () => {
    setLoadingDel(true)
    const r = await fetch('/api/delivery')
    if (r.ok) setDeliveries(await r.json())
    setLoadingDel(false)
  }, [])

  // ── load schedule ─────────────────────────────────────────────────────────
  const loadSchedule = useCallback(async () => {
    setLoadingSched(true)
    const [r1, r2, rb] = await Promise.all([
      fetch(`/api/delivery/schedule?week=${weekThis}`),
      fetch(`/api/delivery/schedule?week=${weekNext}`),
      fetch('/api/branches'),
    ])
    if (r1.ok) setScheduleThis(await r1.json())
    if (r2.ok) setScheduleNext(await r2.json())
    if (rb.ok) {
      const data = await rb.json()
      setBranches((data as { id: number; name: string }[]).map(b => ({ id: b.id, name: b.name })))
    }
    setLoadingSched(false)
  }, [weekThis, weekNext])

  useEffect(() => { loadDeliveries() }, [loadDeliveries])
  useEffect(() => { loadSchedule() }, [loadSchedule])

  // ── schedule actions ──────────────────────────────────────────────────────
  const handleAddSlot = async (weekStart: string, dayOfWeek: number, truckNo: number, round: string, branchId: number) => {
    setBusySched(true)
    const res = await fetch('/api/delivery/schedule', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ week_start: weekStart, day_of_week: dayOfWeek, truck_no: truckNo, round, branch_id: branchId }),
    })
    if (res.ok) {
      const entry: ScheduleEntry = await res.json()
      if (weekStart === weekThis) setScheduleThis(prev => [...prev, entry])
      else setScheduleNext(prev => [...prev, entry])
    }
    setBusySched(false)
  }

  const handleRemoveSlot = async (id: number) => {
    setBusySched(true)
    await fetch('/api/delivery/schedule', {
      method: 'DELETE',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ id }),
    })
    setScheduleThis(prev => prev.filter(e => e.id !== id))
    setScheduleNext(prev => prev.filter(e => e.id !== id))
    setBusySched(false)
  }

  // ── delivery method actions ───────────────────────────────────────────────
  const addDelivery = async () => {
    if (!newDelivery.trim()) return
    setBusyDel(true)
    await fetch('/api/delivery', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ name: newDelivery.trim() }),
    })
    setNewDelivery('')
    setBusyDel(false)
    loadDeliveries()
  }

  const saveDelivery = async () => {
    if (!editDelivery?.name.trim()) return
    setBusyDel(true)
    await fetch('/api/delivery', {
      method: 'PATCH',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ id: editDelivery.id, name: editDelivery.name.trim() }),
    })
    setEditDelivery(null)
    setBusyDel(false)
    loadDeliveries()
  }

  const deleteDelivery = async (id: number) => {
    await fetch('/api/delivery', {
      method: 'DELETE',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ id }),
    })
    setConfirmDel(null)
    loadDeliveries()
  }

  return (
    <div className="min-h-screen bg-gray-100">

      {/* Header */}
      <header className="bg-[#9b9484] text-white px-6 py-3 shadow flex items-center justify-between gap-4">
        <div>
          <h1 className="text-xl font-bold">CF ระบบจัดการข้อมูล</h1>
          {session && <p className="text-orange-200 text-xs mt-0.5">เข้าสู่ระบบ: {session.branch_name} · {session.phone}</p>}
        </div>
        {session && (
          <button onClick={handleLogout}
            className="px-3 py-1.5 text-sm rounded bg-white/20 hover:bg-white/30 text-white border border-white/30 transition-colors whitespace-nowrap">
            ออกจากระบบ
          </button>
        )}
      </header>

      {/* Tab bar */}
      <div className="bg-white border-b border-gray-200 px-4 shadow-sm flex overflow-x-auto">
        <Link href="/"
          className="inline-block px-4 py-3 text-sm font-medium text-gray-500 hover:text-green-400 hover:bg-green-50 transition-colors whitespace-nowrap">
          📦 สต็อค
        </Link>
        <Link href="/stock"
          className="inline-block px-4 py-3 text-sm font-medium text-gray-500 hover:text-green-400 hover:bg-green-50 transition-colors whitespace-nowrap">
          🌿 สต็อคฝอย
        </Link>
        <Link href="/orders"
          className="inline-block px-4 py-3 text-sm font-medium text-gray-500 hover:text-green-400 hover:bg-green-50 transition-colors whitespace-nowrap">
          📋 ใบจอง
        </Link>
        <Link href="/branches"
          className="inline-block px-4 py-3 text-sm font-medium text-gray-500 hover:text-green-400 hover:bg-green-50 transition-colors whitespace-nowrap">
          🏪 สาขาและตัวแทน
        </Link>
        <span className="inline-block px-4 py-3 text-sm font-medium border-b-2 border-gray-500 text-green-400 bg-green-50 whitespace-nowrap">
          🚚 จัดส่ง
        </span>
        <Link href="/withdrawal"
          className="inline-block px-4 py-3 text-sm font-medium text-gray-500 hover:text-green-400 hover:bg-green-50 transition-colors whitespace-nowrap">
          📤 เบิกของ
        </Link>
        <Link href="/restock"
          className="inline-block px-4 py-3 text-sm font-medium text-gray-500 hover:text-green-400 hover:bg-green-50 transition-colors whitespace-nowrap">
          📥 ใบPO
        </Link>
        <Link href="/suppliers"
          className="inline-block px-4 py-3 text-sm font-medium text-gray-500 hover:text-green-400 hover:bg-green-50 transition-colors whitespace-nowrap">
          🏭 ซัพพลายเออร์
        </Link>
        <Link href="/foy-line"
          className="inline-block px-4 py-3 text-sm font-medium text-gray-500 hover:text-green-400 hover:bg-green-50 transition-colors whitespace-nowrap">
          🌀 ไลน์ผลิตกระดาษฝอย
        </Link>
        <Link href="/finance"
          className="inline-block px-4 py-3 text-sm font-medium text-gray-500 hover:text-green-400 hover:bg-green-50 transition-colors whitespace-nowrap">
          💰 การเงิน
        </Link>
        <Link href="/branch-stock"
          className="inline-block px-4 py-3 text-sm font-medium text-gray-500 hover:text-green-400 hover:bg-green-50 transition-colors whitespace-nowrap">
          🏬 สต็อคสาขา
        </Link>
        <Link href="/branch-foy-stock"
          className="inline-block px-4 py-3 text-sm font-medium text-gray-500 hover:text-green-400 hover:bg-green-50 transition-colors whitespace-nowrap">
          🌿 สต็อคฝอยสาขา
        </Link>
        <Link href="/ocha-import" className="inline-block px-4 py-3 text-sm font-medium text-gray-500 hover:text-green-400 hover:bg-green-50 transition-colors whitespace-nowrap">📊 นำเข้า Ocha</Link>
        <Link href="/retail-prices" className="inline-block px-4 py-3 text-sm font-medium text-gray-500 hover:text-green-400 hover:bg-green-50 transition-colors whitespace-nowrap">🏷️ ราคาขายปลีก</Link>
        <Link href="/reviews" className="inline-block px-4 py-3 text-sm font-medium text-gray-500 hover:text-green-400 hover:bg-green-50 transition-colors whitespace-nowrap">⭐ รีวิว</Link>
        <Link href="/web-orders" className="inline-block px-4 py-3 text-sm font-medium text-gray-500 hover:text-green-400 hover:bg-green-50 transition-colors whitespace-nowrap">🛒 ออเดอร์เว็บ</Link>
        <Link href="/foy-bot" className="inline-block px-4 py-3 text-sm font-medium text-gray-500 hover:text-green-400 hover:bg-green-50 transition-colors whitespace-nowrap">🤖 บอทฝอย</Link>
      </div>

      {/* Sub-tab switcher */}
      <div className="bg-white border-b border-gray-200 px-4 flex gap-1 items-center">
        <button
          onClick={() => setActiveTab('schedule')}
          className={`px-4 py-2.5 text-sm font-medium transition-colors whitespace-nowrap border-b-2 ${activeTab === 'schedule' ? 'border-orange-500 text-orange-600' : 'border-transparent text-gray-500 hover:text-gray-700'}`}>
          📅 ตารางคิวรถ
        </button>
        <button
          onClick={() => setActiveTab('trips')}
          className={`px-4 py-2.5 text-sm font-medium transition-colors whitespace-nowrap border-b-2 ${activeTab === 'trips' ? 'border-orange-500 text-orange-600' : 'border-transparent text-gray-500 hover:text-gray-700'}`}>
          🚛 รอบวิ่ง
        </button>
        <button
          onClick={() => setActiveTab('afternoon')}
          className={`px-4 py-2.5 text-sm font-medium transition-colors whitespace-nowrap border-b-2 ${activeTab === 'afternoon' ? 'border-orange-500 text-orange-600' : 'border-transparent text-gray-500 hover:text-gray-700'}`}>
          🌤 รอบบ่าย
        </button>
        <button
          onClick={() => setActiveTab('history')}
          className={`px-4 py-2.5 text-sm font-medium transition-colors whitespace-nowrap border-b-2 ${activeTab === 'history' ? 'border-orange-500 text-orange-600' : 'border-transparent text-gray-500 hover:text-gray-700'}`}>
          📊 ประวัติการวิ่ง
        </button>
      </div>

      {/* Main */}
      <main className="p-4 flex flex-col gap-6">

        {activeTab === 'history' && <HistoryTable />}

        {activeTab === 'trips' && <TripWeekView branches={branches} />}

        {activeTab === 'afternoon' && <AfternoonTab />}

        {activeTab === 'schedule' && <>
        <DriverSettings />
        <div>
          <h2 className="text-sm font-bold text-gray-600 mb-3">📅 ตารางคิวรถจัดส่ง</h2>
          {loadingSched ? (
            <div className="flex items-center justify-center h-24 text-gray-400 text-sm">กำลังโหลด...</div>
          ) : (
            <div className="grid grid-cols-1 xl:grid-cols-2 gap-4">
              <WeekTable
                label="สัปดาห์นี้"
                weekStart={weekThis}
                schedule={scheduleThis}
                branches={branches}
                onAdd={handleAddSlot}
                onRemove={handleRemoveSlot}
                busy={busySched}
              />
              <WeekTable
                label="สัปดาห์หน้า"
                weekStart={weekNext}
                schedule={scheduleNext}
                branches={branches}
                onAdd={handleAddSlot}
                onRemove={handleRemoveSlot}
                busy={busySched}
              />
            </div>
          )}
        </div>

        {/* ── รูปแบบการจัดส่ง ── */}
        <div>
          <h2 className="text-sm font-bold text-gray-600 mb-3">🚛 รูปแบบการจัดส่ง</h2>
          <div className="rounded-lg border border-gray-200 shadow-sm overflow-hidden bg-white max-w-lg">
            {loadingDel ? (
              <div className="flex items-center justify-center h-24 text-gray-400 text-sm">กำลังโหลด...</div>
            ) : (
              <table className="min-w-full text-xs">
                <thead>
                  <tr className="bg-gray-50 border-b border-gray-200 text-left text-gray-500">
                    <th className="px-4 py-2 w-8">#</th>
                    <th className="px-4 py-2">รูปแบบการจัดส่ง</th>
                    <th className="px-4 py-2 w-44"></th>
                  </tr>
                </thead>
                <tbody>
                  {deliveries.map((d, i) => (
                    <tr key={d.id} className="border-b border-gray-100 hover:bg-gray-50 transition-colors">
                      <td className="px-4 py-2 text-gray-400">{i + 1}</td>
                      <td className="px-4 py-2">
                        {editDelivery?.id === d.id ? (
                          <input
                            value={editDelivery.name}
                            onChange={e => setEditDelivery({ ...editDelivery, name: e.target.value })}
                            onKeyDown={e => e.key === 'Enter' && saveDelivery()}
                            className="w-full px-2 py-0.5 border border-gray-300 rounded text-xs focus:outline-none focus:ring-1 focus:ring-gray-400"
                            autoFocus
                          />
                        ) : (
                          <span className="font-medium text-gray-700">{d.name}</span>
                        )}
                      </td>
                      <td className="px-4 py-2">
                        {confirmDel === d.id ? (
                          <div className="flex gap-1 items-center">
                            <span className="text-[10px] text-red-500">ยืนยันลบ?</span>
                            <button onClick={() => deleteDelivery(d.id)}
                              className="px-2 py-0.5 text-xs rounded bg-red-500 hover:bg-red-600 text-white">ลบ</button>
                            <button onClick={() => setConfirmDel(null)}
                              className="px-2 py-0.5 text-xs rounded bg-gray-100 hover:bg-gray-200 text-gray-500">ยกเลิก</button>
                          </div>
                        ) : editDelivery?.id === d.id ? (
                          <div className="flex gap-1">
                            <button onClick={saveDelivery} disabled={busyDel}
                              className="px-2 py-0.5 text-xs rounded bg-green-500 hover:bg-green-600 text-white disabled:opacity-50">บันทึก</button>
                            <button onClick={() => setEditDelivery(null)}
                              className="px-2 py-0.5 text-xs rounded bg-gray-100 hover:bg-gray-200 text-gray-500">ยกเลิก</button>
                          </div>
                        ) : (
                          <div className="flex gap-1">
                            <button onClick={() => setEditDelivery({ id: d.id, name: d.name })}
                              className="px-2 py-0.5 text-xs rounded bg-blue-50 hover:bg-blue-100 text-blue-600 border border-blue-200">แก้ไข</button>
                            <button onClick={() => setConfirmDel(d.id)}
                              className="px-2 py-0.5 text-xs rounded bg-red-50 hover:bg-red-100 text-red-600 border border-red-200">ลบ</button>
                          </div>
                        )}
                      </td>
                    </tr>
                  ))}
                </tbody>
              </table>
            )}
            <div className="px-4 py-3 border-t border-gray-100 flex items-center gap-2">
              <input
                value={newDelivery}
                onChange={e => setNewDelivery(e.target.value)}
                onKeyDown={e => e.key === 'Enter' && addDelivery()}
                placeholder="ชื่อรูปแบบการจัดส่งใหม่..."
                className="flex-1 px-3 py-1.5 text-xs border border-gray-300 rounded focus:outline-none focus:ring-1 focus:ring-gray-400"
              />
              <button onClick={addDelivery} disabled={busyDel || !newDelivery.trim()}
                className="px-3 py-1.5 text-xs rounded bg-[#9b9484] hover:bg-[#857e72] text-white font-medium disabled:opacity-50 whitespace-nowrap">
                + เพิ่ม
              </button>
            </div>
          </div>
        </div>
        </>}

      </main>
    </div>
  )
}

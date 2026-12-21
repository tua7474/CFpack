'use client'

import { useState, useEffect, useCallback, useRef, Fragment } from 'react'
import Link from 'next/link'

// ── Config ─────────────────────────────────────────────────────────────────────
// ชื่อรุ่นตรงกับ model_name ใน paper_stock table
const MODELS = ['สีอ่อน', 'พิเศษ B', 'พิเศษ A', 'ปุยนุ่น', 'ครีเอท']

const CUT_TYPES = ['2 มิล', '4 มิล', '1.5 มิล', 'ฝอยหยัก'] as const

// ── Types ──────────────────────────────────────────────────────────────────────

interface Session {
  kg?: number
  cut_type?: string
  date?: string
}

interface ProductionRow {
  id?: number
  lot_number?: string   // YYMMDDHHMM generated at creation
  paper_cost?: number   // ราคากระดาษ
  transport_cost?: number // ค่ารถ
  model_name?: string   // stored in product_name in DB
  color_name?: string
  product_id?: number   // catalog product id (for color reference)
  raw_kg?: number       // stored in new_job_kg in DB
  raw_date?: string     // stored in new_job_date in DB
  sessions: Session[]
  is_done?: boolean
}

interface StockColor {
  id: number
  model_name: string
  color_name: string
}

// ── Helpers ────────────────────────────────────────────────────────────────────

function todayStr() {
  return new Date().toLocaleDateString('en-CA', { timeZone: 'Asia/Bangkok' })
}

function genLotNumber(): string {
  const bkk = new Date().toLocaleString('sv-SE', { timeZone: 'Asia/Bangkok' })
  // sv-SE → "YYYY-MM-DD HH:MM:SS"
  const [date, time] = bkk.split(' ')
  const [y, m, d] = date.split('-')
  const [h, min] = time.split(':')
  return `${y.slice(2)}${m}${d}${h}${min}`
}

function fmtDateShort(d?: string) {
  if (!d) return ''
  return new Date(d + 'T12:00:00').toLocaleDateString('th-TH', {
    day: 'numeric', month: 'short', timeZone: 'Asia/Bangkok',
  })
}

function emptyRow(): ProductionRow {
  return { sessions: [{}] }
}

// ตัด trailing empty sessions เวลา load จาก DB
function trimSessions(sessions: Session[]): Session[] {
  const arr = [...sessions]
  while (arr.length > 1) {
    const last = arr[arr.length - 1]
    if (!last?.kg && !last?.cut_type) arr.pop()
    else break
  }
  return arr
}

function hasData(row: ProductionRow) {
  return (
    !!row.model_name || !!row.color_name ||
    row.raw_kg != null ||
    row.sessions.some(s => s?.kg != null)
  )
}

// ── Page ───────────────────────────────────────────────────────────────────────

export default function FoyLinePage() {
  const [rows,       setRows]     = useState<ProductionRow[]>([emptyRow()])
  const [stockColors, setStockColors] = useState<StockColor[]>([])
  const [loading,    setLoading]  = useState(true)
  const [savingAll,  setSavingAll] = useState(false)
  const [saveMsg,    setSaveMsg]  = useState<string | null>(null)
  const [confirmDeleteIdx, setConfirmDeleteIdx] = useState<number | null>(null)
  const timers = useRef<Map<number, ReturnType<typeof setTimeout>>>(new Map())
  const confirmDeleteTimer = useRef<ReturnType<typeof setTimeout> | null>(null)

  // ── Load ────────────────────────────────────────────────────────────────────

  useEffect(() => {
    Promise.all([
      fetch('/api/stock').then(r => r.json()),
      fetch('/api/foy-production').then(r => r.json()).catch(() => []),
    ]).then(([stockRes, production]: [{ items: StockColor[] }, ProductionRow[]]) => {
      // /api/stock คืน { items, categoryVis, modelVis }
      setStockColors((stockRes.items ?? []).filter((s: StockColor) => s.color_name))
      const dbRows = (production as ProductionRow[]).map(r => ({
        ...r,
        sessions: trimSessions(r.sessions?.length ? r.sessions : [{}]),
      }))
      setRows(dbRows.length ? dbRows : [emptyRow()])
      setLoading(false)
    })
  }, [])

  // ── Save ────────────────────────────────────────────────────────────────────

  const saveRow = useCallback(async (row: ProductionRow, rowIdx: number, syncStock = false) => {
    if (!row.id) {
      const res = await fetch('/api/foy-production', {
        method: 'POST', headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify(row),
      })
      const saved = await res.json()
      setRows(prev => prev.map((r, i) => i === rowIdx ? { ...r, id: saved.id } : r))
    } else {
      const res = await fetch('/api/foy-production', {
        method: 'PATCH', headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ ...row, syncStock }),
      })
      if (syncStock) {
        const data = await res.json()
        if (data.synced_kg !== undefined) {
          setRows(prev => prev.map((r, i) => i === rowIdx ? { ...r, synced_kg: data.synced_kg } : r))
        }
      }
    }
  }, [])

  const scheduleSave = useCallback((row: ProductionRow, rowIdx: number) => {
    if (!hasData(row)) return
    const prev = timers.current.get(rowIdx)
    if (prev) clearTimeout(prev)
    timers.current.set(rowIdx, setTimeout(() => saveRow(row, rowIdx, false), 800))
  }, [saveRow])

  const handleSaveAll = useCallback(async () => {
    setSavingAll(true)
    setSaveMsg(null)
    try {
      // ยกเลิก auto-save ที่ค้างอยู่ทุก row
      timers.current.forEach(t => clearTimeout(t))
      timers.current.clear()
      // บันทึกทุก row พร้อม syncStock
      const currentRows = rows
      for (let rowIdx = 0; rowIdx < currentRows.length; rowIdx++) {
        const row = currentRows[rowIdx]
        if (!hasData(row)) continue
        await saveRow(row, rowIdx, true)
      }
      setSaveMsg('✅ บันทึกและอัพเดทสต็อคแล้ว')
      setTimeout(() => setSaveMsg(null), 3000)
    } catch {
      setSaveMsg('❌ เกิดข้อผิดพลาด')
    } finally {
      setSavingAll(false)
    }
  }, [rows, saveRow])

  // ── Color options: กรอง paper_stock ตาม model_name ที่เลือก ──────────────────

  const colorOptions = useCallback((modelName: string) => {
    if (!modelName) return []
    return stockColors.filter(s => s.model_name === modelName)
  }, [stockColors])

  // ── Update helpers ──────────────────────────────────────────────────────────

  const updateModel = useCallback((rowIdx: number, model: string) => {
    setRows(prev => {
      const updated: ProductionRow = {
        ...prev[rowIdx],
        model_name: model || undefined,
        color_name: undefined,
        product_id: undefined,
      }
      const next = [...prev]; next[rowIdx] = updated
      scheduleSave(updated, rowIdx)
      return next
    })
  }, [scheduleSave])

  const updateColor = useCallback((rowIdx: number, colorName: string) => {
    setRows(prev => {
      const updated: ProductionRow = {
        ...prev[rowIdx],
        color_name: colorName || undefined,
        product_id: undefined,
      }
      const next = [...prev]; next[rowIdx] = updated
      scheduleSave(updated, rowIdx)
      return next
    })
  }, [scheduleSave])

  const updateRawDate = useCallback((rowIdx: number, val: string) => {
    setRows(prev => {
      const updated = { ...prev[rowIdx], raw_date: val || undefined }
      const next = [...prev]; next[rowIdx] = updated
      scheduleSave(updated, rowIdx)
      return next
    })
  }, [scheduleSave])

  const updateRawKg = useCallback((rowIdx: number, raw: string) => {
    const val = raw === '' ? undefined : Number(raw)
    setRows(prev => {
      const row = prev[rowIdx]
      const patch: Partial<ProductionRow> = { raw_kg: val }
      if (val != null && !row.raw_date) patch.raw_date = todayStr()
      const updated = { ...row, ...patch }
      const next = [...prev]; next[rowIdx] = updated
      scheduleSave(updated, rowIdx)
      return next
    })
  }, [scheduleSave])

  const updateCost = useCallback((rowIdx: number, field: 'paper_cost' | 'transport_cost', raw: string) => {
    const val = raw === '' ? undefined : Number(raw)
    setRows(prev => {
      const updated = { ...prev[rowIdx], [field]: val }
      const next = [...prev]; next[rowIdx] = updated
      scheduleSave(updated, rowIdx)
      return next
    })
  }, [scheduleSave])

  const updateSessionKg = useCallback((rowIdx: number, si: number, raw: string) => {
    const val = raw === '' ? undefined : Number(raw)
    setRows(prev => {
      const row = prev[rowIdx]
      const sessions = row.sessions.map((s, i) => {
        if (i !== si) return s
        const ns = { ...s, kg: val }
        if (val != null && !ns.date) ns.date = todayStr()
        return ns
      })
      const updated = { ...row, sessions }
      const next = [...prev]; next[rowIdx] = updated
      scheduleSave(updated, rowIdx)
      return next
    })
  }, [scheduleSave])

  const updateSessionType = useCallback((rowIdx: number, si: number, val: string) => {
    setRows(prev => {
      const row = prev[rowIdx]
      const sessions = row.sessions.map((s, i) =>
        i !== si ? s : { ...s, cut_type: val || undefined }
      )
      const updated = { ...row, sessions }
      const next = [...prev]; next[rowIdx] = updated
      scheduleSave(updated, rowIdx)
      return next
    })
  }, [scheduleSave])

  const deleteRow = useCallback(async (rowIdx: number) => {
    const row = rows[rowIdx]
    if (row.id) {
      await fetch('/api/foy-production', {
        method: 'DELETE', headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ id: row.id }),
      })
    }
    setRows(prev => prev.filter((_, i) => i !== rowIdx))
  }, [rows])

  const handleDeleteClick = useCallback((rowIdx: number) => {
    if (confirmDeleteIdx === rowIdx) {
      if (confirmDeleteTimer.current) clearTimeout(confirmDeleteTimer.current)
      setConfirmDeleteIdx(null)
      deleteRow(rowIdx)
    } else {
      if (confirmDeleteTimer.current) clearTimeout(confirmDeleteTimer.current)
      setConfirmDeleteIdx(rowIdx)
      confirmDeleteTimer.current = setTimeout(() => setConfirmDeleteIdx(null), 2000)
    }
  }, [confirmDeleteIdx, deleteRow])

  const setDone = useCallback(async (rowIdx: number, done: boolean) => {
    const row = rows[rowIdx]
    if (!row.id) return
    setRows(prev => prev.map((r, i) => i === rowIdx ? { ...r, is_done: done } : r))
    await fetch('/api/foy-production', {
      method: 'PATCH', headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ id: row.id, is_done: done }),
    })
  }, [rows])

  const addRow = () => setRows(prev => [{ ...emptyRow(), lot_number: genLotNumber() }, ...prev])

  const addSession = useCallback((rowIdx: number) => {
    setRows(prev => {
      const updated = { ...prev[rowIdx], sessions: [...prev[rowIdx].sessions, {}] }
      const next = [...prev]; next[rowIdx] = updated
      scheduleSave(updated, rowIdx)
      return next
    })
  }, [scheduleSave])

  // ── Computed ─────────────────────────────────────────────────────────────────

  // เรียงใหม่สุด (raw_date มากที่สุด) อยู่บน, ไม่มีวันที่ (ล็อตใหม่) อยู่บนสุด
  const sortedRows = rows
    .map((row, idx) => ({ row, idx }))
    .sort((a, b) => {
      if (!a.row.raw_date && !b.row.raw_date) return 0
      if (!a.row.raw_date) return -1
      if (!b.row.raw_date) return 1
      return b.row.raw_date.localeCompare(a.row.raw_date)
    })

  const maxSessions = Math.max(1, ...rows.map(r => r.sessions.length))

  const totalKg = (row: ProductionRow) =>
    row.sessions.reduce((s, sess) => s + (Number(sess?.kg) || 0), 0)

  // ── Styles ───────────────────────────────────────────────────────────────────

  const numCls = 'w-full px-0.5 py-0.5 text-[10px] border border-gray-200 rounded focus:outline-none focus:ring-1 focus:ring-[#9b9484] text-center text-black bg-white [appearance:textfield] [&::-webkit-outer-spin-button]:appearance-none [&::-webkit-inner-spin-button]:appearance-none'

  const dateLbl = (d?: string) => (
    <div className="text-[9px] text-blue-400 text-center leading-none h-3 mb-0.5 truncate">
      {fmtDateShort(d)}
    </div>
  )

  // ── Render ───────────────────────────────────────────────────────────────────

  if (loading) return (
    <div className="min-h-screen bg-gray-100 flex items-center justify-center text-gray-400">
      กำลังโหลด...
    </div>
  )

  return (
    <div className="min-h-screen bg-gray-100">

      {/* Header */}
      <header className="bg-[#9b9484] text-white px-6 py-3 shadow">
        <h1 className="text-xl font-bold">CF ระบบจัดการข้อมูล</h1>
      </header>

      {/* Tab bar */}
      <div className="bg-white border-b border-gray-200 px-4 shadow-sm flex overflow-x-auto">
        <Link href="/"           className="inline-block px-4 py-3 text-sm font-medium text-gray-500 hover:text-green-400 hover:bg-green-50 transition-colors whitespace-nowrap">📦 สต็อค</Link>
        <Link href="/stock"      className="inline-block px-4 py-3 text-sm font-medium text-gray-500 hover:text-green-400 hover:bg-green-50 transition-colors whitespace-nowrap">🌿 สต็อคฝอย</Link>
        <Link href="/orders"
          className="inline-block px-4 py-3 text-sm font-medium text-gray-500 hover:text-green-400 hover:bg-green-50 transition-colors whitespace-nowrap">
          📋 ใบจอง
        </Link>
        <Link href="/branches"   className="inline-block px-4 py-3 text-sm font-medium text-gray-500 hover:text-green-400 hover:bg-green-50 transition-colors whitespace-nowrap">🏪 สาขาและตัวแทน</Link>
        <Link href="/delivery"   className="inline-block px-4 py-3 text-sm font-medium text-gray-500 hover:text-green-400 hover:bg-green-50 transition-colors whitespace-nowrap">🚚 จัดส่ง</Link>
        <Link href="/withdrawal" className="inline-block px-4 py-3 text-sm font-medium text-gray-500 hover:text-green-400 hover:bg-green-50 transition-colors whitespace-nowrap">📤 เบิกของ</Link>
        <Link href="/restock"    className="inline-block px-4 py-3 text-sm font-medium text-gray-500 hover:text-green-400 hover:bg-green-50 transition-colors whitespace-nowrap">📥 ใบPO</Link>
        <span className="inline-block px-4 py-3 text-sm font-medium border-b-2 border-gray-500 text-green-400 bg-green-50 whitespace-nowrap">🌀 ไลน์ผลิตกระดาษฝอย</span>
        <Link href="/finance" className="inline-block px-4 py-3 text-sm font-medium text-gray-500 hover:text-green-400 hover:bg-green-50 transition-colors whitespace-nowrap">💰 การเงิน</Link>
        <Link href="/branch-stock" className="inline-block px-4 py-3 text-sm font-medium text-gray-500 hover:text-green-400 hover:bg-green-50 transition-colors whitespace-nowrap">🏬 สต็อคสาขา</Link>
        <Link href="/branch-foy-stock" className="inline-block px-4 py-3 text-sm font-medium text-gray-500 hover:text-green-400 hover:bg-green-50 transition-colors whitespace-nowrap">🌿 สต็อคฝอยสาขา</Link>
        <Link href="/ocha-import" className="inline-block px-4 py-3 text-sm font-medium text-gray-500 hover:text-green-400 hover:bg-green-50 transition-colors whitespace-nowrap">📊 นำเข้า Ocha</Link>
        <Link href="/retail-prices" className="inline-block px-4 py-3 text-sm font-medium text-gray-500 hover:text-green-400 hover:bg-green-50 transition-colors whitespace-nowrap">🏷️ ราคาขายปลีก</Link>
        <Link href="/reviews" className="inline-block px-4 py-3 text-sm font-medium text-gray-500 hover:text-green-400 hover:bg-green-50 transition-colors whitespace-nowrap">⭐ รีวิว</Link>
        <Link href="/web-orders" className="inline-block px-4 py-3 text-sm font-medium text-gray-500 hover:text-green-400 hover:bg-green-50 transition-colors whitespace-nowrap">🛒 ออเดอร์เว็บ</Link>
        <Link href="/foy-bot" className="inline-block px-4 py-3 text-sm font-medium text-gray-500 hover:text-green-400 hover:bg-green-50 transition-colors whitespace-nowrap">🤖 บอทฝอย</Link>
      </div>

      {/* Table */}
      <main className="p-4">
        <div className="overflow-x-auto rounded-lg border border-gray-200 shadow-sm">
          <table className="text-xs border-collapse bg-white" style={{ minWidth: 'max-content' }}>

            <thead>
              {/* Row 1 */}
              <tr className="bg-[#9b9484] text-white">
                <th rowSpan={3} className="px-2 py-2 border border-white/20 text-center font-semibold whitespace-nowrap" style={{ minWidth: 80 }}>
                  ชื่อล็อต
                </th>
                <th rowSpan={3} className="px-2 py-2 border border-white/20 text-center font-semibold" style={{ minWidth: 120 }}>
                  ต้นทุนล็อต
                </th>
                <th rowSpan={3} className="px-3 py-2 border border-white/20 text-left" style={{ minWidth: 210 }}>
                  <div className="flex flex-col justify-between h-full">
                    <div className="font-semibold">รุ่น / สี · วันที่ / กก.</div>
                    <div className="mt-2 flex flex-col gap-1">
                      <button
                        onClick={addRow}
                        className="px-3 py-1 text-xs rounded bg-white/20 hover:bg-white/30 text-white font-medium transition-colors self-start"
                      >
                        +ล็อตใหม่
                      </button>
                      <button
                        onClick={handleSaveAll}
                        disabled={savingAll}
                        className="px-3 py-1 text-xs rounded bg-green-600 hover:bg-green-500 disabled:opacity-60 text-white font-medium transition-colors self-start"
                      >
                        {savingAll ? 'กำลังบันทึก...' : '💾 บันทึก'}
                      </button>
                      {saveMsg && (
                        <div className="text-[10px] text-white/90 font-medium">{saveMsg}</div>
                      )}
                    </div>
                  </div>
                </th>
                <th colSpan={maxSessions * 2} className="px-3 py-1.5 border border-white/20 text-center font-semibold">
                  บันทึกการตัด
                </th>
                <th rowSpan={3} className="px-1 py-2 border border-white/20 text-center bg-[#6b7280]" style={{ minWidth: 32 }} />
                <th rowSpan={3} className="px-3 py-2 border border-white/20 text-center whitespace-nowrap bg-green-700" style={{ minWidth: 64 }}>
                  รวม<br/>กก.
                </th>
                <th rowSpan={3} className="px-2 py-2 border border-white/20 text-center whitespace-nowrap bg-amber-700" style={{ minWidth: 64 }}>
                  ทุน<br/>:กิโล
                </th>
                <th rowSpan={3} className="px-3 py-2 border border-white/20 text-center whitespace-nowrap bg-blue-700" style={{ minWidth: 64 }}>
                  เหลือ<br/>กก.
                </th>
                <th rowSpan={3} className="px-2 py-2 border border-white/20 bg-red-900/50" style={{ minWidth: 40 }} />
              </tr>

              {/* Row 2 */}
              <tr className="bg-[#9b9484] text-white">
                {Array.from({ length: maxSessions }, (_, i) => (
                  <th key={i} colSpan={2} className="px-2 py-1 border border-white/20 text-center whitespace-nowrap text-[11px]">
                    ครั้งที่ {i + 1}
                  </th>
                ))}
              </tr>

              {/* Row 3 */}
              <tr className="bg-[#7a7568] text-white text-[10px]">
                {Array.from({ length: maxSessions }, (_, i) => (
                  <Fragment key={i}>
                    <th className="px-0.5 py-1 border border-white/20 text-center" style={{ width: 48, maxWidth: 48 }}>กก.</th>
                    <th className="px-0.5 py-1 border border-white/20 text-center bg-amber-900/40" style={{ width: 48, maxWidth: 48 }}>หมวด</th>
                  </Fragment>
                ))}
              </tr>
            </thead>

            <tbody>
              {sortedRows.map(({ row, idx: rowIdx }, displayIdx) => {
                const total     = totalKg(row)
                const remaining = row.raw_kg != null ? row.raw_kg - total : null
                const colors    = colorOptions(row.model_name ?? '')

                return (
                  <tr key={rowIdx} className={`border-b border-gray-100 align-top ${row.is_done ? 'bg-green-100' : displayIdx % 2 === 0 ? 'bg-white hover:bg-yellow-50/30' : 'bg-gray-200 hover:bg-yellow-50/30'}`}>

                    {/* ── Col 0: ชื่อล็อต ── */}
                    <td className="px-2 py-1.5 border-r border-gray-200 align-middle text-center">
                      <div className="text-[11px] font-mono font-semibold text-gray-600 whitespace-nowrap">
                        {row.lot_number ?? '—'}
                      </div>
                    </td>

                    {/* ── Col 0b: ต้นทุนล็อต ── */}
                    <td className="px-2 py-1.5 border-r border-gray-200 align-top">
                      <div className="flex flex-col gap-0.5">
                        {/* บรรทัด 1: กระดาษ + ค่ารถ บรรทัดเดียวกัน */}
                        <div className="flex items-center gap-1">
                          <span className="text-[9px] text-gray-400 shrink-0">กระดาษ</span>
                          <input
                            type="number" inputMode="decimal" step="1"
                            value={row.paper_cost ?? ''}
                            onChange={e => updateCost(rowIdx, 'paper_cost', e.target.value)}
                            disabled={!!row.is_done}
                            className="w-[52px] px-0.5 py-0.5 text-[10px] border border-gray-200 rounded focus:outline-none focus:ring-1 focus:ring-[#9b9484] text-right text-black bg-white disabled:opacity-50 disabled:cursor-not-allowed [appearance:textfield] [&::-webkit-outer-spin-button]:appearance-none [&::-webkit-inner-spin-button]:appearance-none"
                            placeholder="0"
                          />
                          <span className="text-[9px] text-gray-400 shrink-0">รถ</span>
                          <input
                            type="number" inputMode="decimal" step="1"
                            value={row.transport_cost ?? ''}
                            onChange={e => updateCost(rowIdx, 'transport_cost', e.target.value)}
                            disabled={!!row.is_done}
                            className="w-[52px] px-0.5 py-0.5 text-[10px] border border-gray-200 rounded focus:outline-none focus:ring-1 focus:ring-[#9b9484] text-right text-black bg-white disabled:opacity-50 disabled:cursor-not-allowed [appearance:textfield] [&::-webkit-outer-spin-button]:appearance-none [&::-webkit-inner-spin-button]:appearance-none"
                            placeholder="0"
                          />
                        </div>
                        {/* บรรทัด 2: รวม */}
                        <div className="flex items-center gap-1 border-t border-gray-100 pt-0.5 mt-0.5">
                          <span className="text-[9px] text-gray-500 shrink-0 font-medium">รวม</span>
                          <span className="text-[10px] font-bold text-orange-600">
                            {((row.paper_cost ?? 0) + (row.transport_cost ?? 0)) > 0
                              ? ((row.paper_cost ?? 0) + (row.transport_cost ?? 0)).toLocaleString('th-TH', { maximumFractionDigits: 0 })
                              : '—'}
                          </span>
                        </div>
                      </div>
                    </td>

                    {/* ── Col 1: วัตถุดิบ ── */}
                    <td className="px-2 py-1.5 border-r border-gray-200 align-top">
                      {/* บรรทัด 1: รุ่น + สี */}
                      <div className="flex gap-1 mb-1">
                        <select
                          value={row.model_name ?? ''}
                          onChange={e => updateModel(rowIdx, e.target.value)}
                          disabled={!!row.is_done}
                          className="w-[90px] shrink-0 px-1 py-0.5 text-[11px] border border-gray-200 rounded focus:outline-none focus:ring-1 focus:ring-[#9b9484] bg-white text-black disabled:opacity-50 disabled:cursor-not-allowed"
                        >
                          <option value="">-- รุ่น --</option>
                          {MODELS.map(m => (
                            <option key={m} value={m}>{m}</option>
                          ))}
                        </select>
                        <select
                          value={row.color_name ?? ''}
                          onChange={e => updateColor(rowIdx, e.target.value)}
                          disabled={!!row.is_done || !row.model_name || colors.length === 0}
                          className="flex-1 min-w-0 px-1 py-0.5 text-[11px] border border-gray-200 rounded focus:outline-none focus:ring-1 focus:ring-[#9b9484] bg-white text-black disabled:opacity-40"
                        >
                          <option value="">-- สี --</option>
                          {colors.map(s => (
                            <option key={s.id} value={s.color_name}>{s.color_name}</option>
                          ))}
                        </select>
                      </div>

                      {/* บรรทัด 2: วันที่ + กก. */}
                      <div className="flex gap-1 items-center">
                        <input
                          type="date"
                          value={row.raw_date ?? ''}
                          onChange={e => updateRawDate(rowIdx, e.target.value)}
                          disabled={!!row.is_done}
                          className="w-[112px] shrink-0 px-1 py-0.5 text-[10px] border border-gray-200 rounded focus:outline-none focus:ring-1 focus:ring-[#9b9484] text-black bg-white disabled:opacity-50 disabled:cursor-not-allowed"
                        />
                        <input
                          type="number" inputMode="decimal" step="0.1"
                          value={row.raw_kg ?? ''}
                          onChange={e => updateRawKg(rowIdx, e.target.value)}
                          disabled={!!row.is_done}
                          className="flex-1 min-w-0 px-1 py-0.5 text-[11px] border border-gray-200 rounded focus:outline-none focus:ring-1 focus:ring-[#9b9484] text-center text-black bg-white disabled:opacity-50 disabled:cursor-not-allowed [appearance:textfield] [&::-webkit-outer-spin-button]:appearance-none [&::-webkit-inner-spin-button]:appearance-none"
                          placeholder="กก."
                        />
                      </div>

                    </td>

                    {/* ── Sessions ── */}
                    {Array.from({ length: maxSessions }, (_, si) => {
                      const sess = row.sessions[si]
                      const active = si < row.sessions.length
                      return (
                        <Fragment key={si}>
                          {/* กก. */}
                          <td className="px-0.5 py-1 border-r border-gray-100 align-top" style={{ width: 48, maxWidth: 48 }}>
                            {dateLbl(active && sess?.kg != null ? sess?.date : undefined)}
                            <input
                              type="number" inputMode="decimal" step="0.1"
                              value={active ? (sess?.kg ?? '') : ''}
                              onChange={e => updateSessionKg(rowIdx, si, e.target.value)}
                              disabled={!active || !!row.is_done}
                              className={numCls + (!active || row.is_done ? ' opacity-20 cursor-not-allowed' : '')}
                              placeholder="กก."
                            />
                          </td>
                          {/* หมวด */}
                          <td className="px-0 py-1 border-r border-gray-200 align-top bg-amber-50/40" style={{ width: 48, maxWidth: 48 }}>
                            <div className="h-3 mb-0.5" />
                            <select
                              value={active ? (sess?.cut_type ?? '') : ''}
                              onChange={e => updateSessionType(rowIdx, si, e.target.value)}
                              disabled={!active || !!row.is_done}
                              className={'w-full px-0 py-0.5 text-[9px] border border-gray-200 rounded focus:outline-none focus:ring-1 focus:ring-[#9b9484] bg-white text-black' + (!active || row.is_done ? ' opacity-20 cursor-not-allowed' : '')}
                            >
                              <option value="">--</option>
                              {CUT_TYPES.map(t => (
                                <option key={t} value={t}>{t}</option>
                              ))}
                            </select>
                          </td>
                        </Fragment>
                      )
                    })}

                    {/* ── + เพิ่มครั้ง ── */}
                    <td className="px-1 py-2 border-r border-gray-200 text-center align-middle bg-gray-50">
                      <button
                        onClick={() => addSession(rowIdx)}
                        disabled={!!row.is_done}
                        title="เพิ่มครั้งตัด"
                        className="w-6 h-6 rounded-full bg-gray-200 hover:bg-[#9b9484] hover:text-white text-gray-600 font-bold text-sm leading-none transition-colors flex items-center justify-center mx-auto disabled:opacity-30 disabled:cursor-not-allowed"
                      >
                        +
                      </button>
                    </td>

                    {/* ── รวม กก. ── */}
                    <td className="px-3 py-2 text-center font-bold bg-green-50 border-l border-gray-200 align-middle">
                      <div className={`whitespace-nowrap text-sm ${total > 0 ? 'text-green-700' : 'text-gray-300'}`}>
                        {total > 0 ? total.toLocaleString('th-TH', { maximumFractionDigits: 2 }) : '—'}
                      </div>
                      {total > 0 && (
                        <div className="text-[10px] text-green-400 font-normal">
                          {row.sessions.filter(s => s?.kg != null).length} ครั้ง
                        </div>
                      )}
                    </td>

                    {/* ── ทุน:กิโล ── */}
                    {(() => {
                      const totalCost = (row.paper_cost ?? 0) + (row.transport_cost ?? 0)
                      const costPerKg = totalCost > 0 && total > 0 ? totalCost / total : null
                      return (
                        <td className="px-2 py-2 text-center font-bold bg-amber-50 border-l border-gray-200 align-middle">
                          {costPerKg !== null ? (
                            <div className="whitespace-nowrap text-sm text-amber-700">
                              {costPerKg.toLocaleString('th-TH', { maximumFractionDigits: 2 })}
                            </div>
                          ) : (
                            <span className="text-gray-300 text-sm">—</span>
                          )}
                        </td>
                      )
                    })()}

                    {/* ── เหลือ กก. ── */}
                    <td className="px-3 py-2 text-center font-bold bg-blue-50 border-l border-gray-200 align-middle">
                      {remaining !== null ? (
                        <div className={`whitespace-nowrap text-sm ${remaining < 0 ? 'text-red-500' : remaining === 0 ? 'text-gray-400' : 'text-blue-600'}`}>
                          {remaining.toLocaleString('th-TH', { maximumFractionDigits: 2 })}
                        </div>
                      ) : (
                        <span className="text-gray-300 text-sm">—</span>
                      )}
                    </td>

                    {/* ── ครบ / ลบ ── */}
                    <td className="px-2 py-2 border-l border-gray-200 text-center align-middle">
                      {row.is_done ? (
                        <button
                          onClick={() => setDone(rowIdx, false)}
                          className="text-[9px] text-gray-400 hover:text-gray-600 underline leading-tight"
                        >
                          รีเซ็ต
                        </button>
                      ) : (
                        <div className="flex flex-col gap-1 items-center">
                          <button
                            onClick={() => setDone(rowIdx, true)}
                            className="px-2 py-0.5 text-[10px] rounded bg-green-50 hover:bg-green-100 text-green-600 border border-green-200 transition-colors"
                          >
                            ครบ
                          </button>
                          <button
                            onClick={() => handleDeleteClick(rowIdx)}
                            className={`px-2 py-0.5 text-[10px] rounded border transition-colors ${
                              confirmDeleteIdx === rowIdx
                                ? 'bg-red-500 text-white border-red-600'
                                : 'bg-red-50 hover:bg-red-100 text-red-500 border-red-200'
                            }`}
                          >
                            {confirmDeleteIdx === rowIdx ? 'กดอีกครั้ง' : 'ลบ'}
                          </button>
                        </div>
                      )}
                    </td>

                  </tr>
                )
              })}
            </tbody>

          </table>
        </div>

      </main>
    </div>
  )
}

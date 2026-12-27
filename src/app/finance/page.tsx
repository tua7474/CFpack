'use client'

import { useState, useEffect, useCallback } from 'react'
import Link from 'next/link'

// ── Color group logic ─────────────────────────────────────────────────────────

const GREEN_BRANCHES  = ['โกดัง', 'โกดังCF']
const YELLOW_BRANCHES = ['ท่าฉลอม', 'หนองแขม', 'ไทรม้า', 'อ้อมน้อย', 'นครชัยศรี', 'ศรีนครินทร์']
const RED_BRANCHES    = ['สนามบินน้ำ', 'ตลาดรังสิต']

type ColorGroup = 'black' | 'editor' | 'green' | 'yellow' | 'red' | 'orange'

function getBranchColor(name: string, colorGroup?: string | null): ColorGroup {
  if (colorGroup === 'black' || colorGroup === 'editor' || colorGroup === 'yellow' || colorGroup === 'red' || colorGroup === 'orange') return colorGroup
  if (GREEN_BRANCHES.some(n => name.includes(n)))  return 'green'
  if (YELLOW_BRANCHES.some(n => name.includes(n))) return 'yellow'
  if (RED_BRANCHES.some(n => name.includes(n)))    return 'red'
  return 'orange'
}

const GROUP_ORDER: ColorGroup[] = ['black', 'editor', 'green', 'yellow', 'red', 'orange']

const GROUP_HEADER_BG: Record<ColorGroup, string> = {
  black:  'bg-black      text-white',
  editor: 'bg-green-600  text-white',
  green:  'bg-green-200  text-green-900',
  yellow: 'bg-yellow-200 text-yellow-900',
  red:    'bg-red-200    text-red-900',
  orange: 'bg-orange-200 text-orange-900',
}
const ROW_BG: Record<ColorGroup, string> = {
  black:  'bg-gray-900 text-white',
  editor: 'bg-green-50',
  green:  'bg-green-50',
  yellow: 'bg-yellow-50',
  red:    'bg-red-50',
  orange: 'bg-orange-50',
}
const GROUP_LABEL: Record<ColorGroup, string> = {
  black:  'ทีมงาน',
  editor: 'กลุ่ม Editor',
  green:  'โกดังCF',
  yellow: 'กลุ่มสีเหลือง',
  red:    'กลุ่มสีแดง',
  orange: 'กลุ่มสีส้ม',
}

// ── Types ─────────────────────────────────────────────────────────────────────

interface SlipEntry { date: string; amount: number; order_no?: string; payment_status?: string; slip_id?: number; deducted?: boolean; category?: string }
interface BranchFinance {
  id: number; name: string; color_group: string | null
  pay: SlipEntry[]; store: SlipEntry[]; vat: SlipEntry[]; fee: SlipEntry[]
  order_entries: SlipEntry[]
  order_total: number; order_paid: number; order_pending: number
  held_count: number
}

type Period = 'week' | 'month' | 'all'

// ── Helpers ───────────────────────────────────────────────────────────────────

function fmtAmt(n: number): string {
  return n.toLocaleString('th-TH', { minimumFractionDigits: 2, maximumFractionDigits: 2 })
}

function fmtDateShort(iso: string): string {
  // "2026-10-02" → "2 ต.ค."
  const d = new Date(iso + 'T12:00:00')
  return d.toLocaleDateString('th-TH', { day: 'numeric', month: 'short' })
}

function fmtTotal(n: number): string {
  if (n === 0) return '-'
  return n.toLocaleString('th-TH', { minimumFractionDigits: 2, maximumFractionDigits: 2 })
}

// ── Week boundaries (Bangkok time) ───────────────────────────────────────────

function getWeekBounds() {
  const bkk     = new Date(new Date().toLocaleString('en-US', { timeZone: 'Asia/Bangkok' }))
  const dow     = bkk.getDay()  // 0=อาทิตย์ … 6=เสาร์
  // สัปดาห์เริ่มอาทิตย์ — ลบ dow วันเพื่อย้อนกลับไปอาทิตย์ต้นสัปดาห์
  const thisSun = new Date(bkk); thisSun.setDate(bkk.getDate() - dow); thisSun.setHours(0,0,0,0)
  const lastSun = new Date(thisSun); lastSun.setDate(thisSun.getDate() - 7)
  const twoSun  = new Date(thisSun); twoSun.setDate(thisSun.getDate() - 14)
  // ใช้ local date parts โดยตรง — ไม่ใช้ toISOString() เพราะจะแปลงเป็น UTC ทำให้ผิดสัปดาห์
  const fmt = (d: Date) => `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, '0')}-${String(d.getDate()).padStart(2, '0')}`
  // ตรวจว่าถึงวันพุธหรือยัง (อาทิตย์=0 จันทร์=1 อังคาร=2 พุธ=3)
  const isoDow = dow
  return { thisMondayStr: fmt(thisSun), lastMondayStr: fmt(lastSun), twoMondaysStr: fmt(twoSun), isoDow }
}

// ── MonthlySlipCell — vat/fee: 3 month groups ────────────────────────────────

function getMonthBounds() {
  const bkk = new Date(new Date().toLocaleString('en-US', { timeZone: 'Asia/Bangkok' }))
  const y = bkk.getFullYear(), m = bkk.getMonth() + 1
  const thisKey = `${y}-${String(m).padStart(2, '0')}`
  const lm = m === 1 ? 12 : m - 1
  const ly = m === 1 ? y - 1 : y
  const lastKey = `${ly}-${String(lm).padStart(2, '0')}`
  return { thisKey, lastKey, thisNum: m, lastNum: lm }
}

function MonthlySlipCell({ entries, amtColor, title, onDetail }: {
  entries: SlipEntry[]; amtColor: string; title: string
  onDetail: (info: ModalInfo) => void
}) {
  if (entries.length === 0) return <span className="text-gray-300 text-[10px]">-</span>
  const { thisKey, lastKey, thisNum, lastNum } = getMonthBounds()

  const thisMonth = entries.filter(e => e.date.slice(0, 7) === thisKey)
  const lastMonth = entries.filter(e => e.date.slice(0, 7) === lastKey)
  const older     = entries.filter(e => e.date.slice(0, 7) < lastKey)

  const sum = (arr: SlipEntry[]) => arr.reduce((s, e) => s + e.amount, 0)
  const fmt = (n: number) => n === 0 ? '0' : n.toLocaleString('th-TH', { maximumFractionDigits: 0 })

  const groups = [
    { key: 'older', label: `ก่อนๆ`, num: null,     items: older },
    { key: 'last',  label: `${lastNum}`,  num: lastNum, items: lastMonth },
    { key: 'this',  label: `${thisNum}`,  num: thisNum, items: thisMonth },
  ].filter(g => g.items.length > 0)

  if (groups.length === 0) return <span className="text-gray-300 text-[10px]">-</span>

  return (
    <div className="flex flex-col gap-0.5">
      {groups.map(g => (
        <button key={g.key}
          onClick={() => onDetail({ title: `${title} (${g.label})`, entries: g.items })}
          className={`text-left text-[11px] font-mono font-semibold ${amtColor} hover:underline leading-tight`}
        >
          {g.label}/{fmt(sum(g.items))}
        </button>
      ))}
    </div>
  )
}

// ── SlipCell — (unused, kept for reference) ───────────────────────────────────

function SlipCell({ entries, amtColor }: { entries: SlipEntry[]; amtColor: string }) {
  if (entries.length === 0) return <span className="text-gray-300 text-[10px]">-</span>
  const total = entries.reduce((s, e) => s + e.amount, 0)
  return (
    <div className="flex flex-col gap-0.5">
      {entries.map((e, i) => (
        <div key={i} className="flex flex-col leading-tight">
          <span className="text-[9px] text-gray-400">{fmtDateShort(e.date)}</span>
          <span className={`text-[11px] font-semibold font-mono ${amtColor}`}>{fmtAmt(e.amount)}</span>
        </div>
      ))}
      {entries.length > 1 && (
        <div className="border-t border-gray-300 mt-0.5 pt-0.5">
          <span className={`text-[10px] font-bold font-mono ${amtColor}`}>รวม {fmtAmt(total)}</span>
        </div>
      )}
    </div>
  )
}

// ── WeeklyCompactCell — order/paid: last 3 weeks breakdown ───────────────────

interface ModalInfo { title: string; entries: SlipEntry[]; storeSlips?: SlipEntry[] }

function WeeklyCompactCell({ entries, amtColor, title, onDetail, storeEntries, creditEntries, onReload, showCount }: {
  entries: SlipEntry[]; amtColor: string; title: string
  onDetail: (info: ModalInfo) => void
  storeEntries?: SlipEntry[]
  creditEntries?: SlipEntry[]  // b.store เท่านั้น (applied=false) — สำหรับปุ่มเคลียร์เครดิต
  onReload?: () => void
  showCount?: boolean
}) {
  const { thisMondayStr, lastMondayStr, twoMondaysStr, isoDow } = getWeekBounds()
  const fmt = (n: number) => n.toLocaleString('th-TH', { maximumFractionDigits: 0 })
  const [clearing, setClearing] = useState<string | null>(null)

  const handleClearCredit = async (label: string, slipIds: number[]) => {
    if (!confirm(`เคลียร์ยอดเครดิต ${slipIds.length} รายการ (${label})?`)) return
    setClearing(label)
    await fetch('/api/slips', {
      method: 'PATCH',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ ids: slipIds, deducted: true }),
    })
    setClearing(null)
    onReload?.()
  }

  // เครดิตรวมทุกสัปดาห์ — ใช้ร่วมกัน ไม่แยกรายสัปดาห์
  const allStoreEntries = storeEntries ?? []
  const allCreditIds    = (creditEntries ?? []).map(e => e.slip_id).filter((id): id is number => id != null)
  const isClearing      = clearing === 'all'

  const groups = [
    {
      label: 'ก่อนหน้า',
      items:   entries.filter(e => e.date < twoMondaysStr),
      stores:  (storeEntries ?? []).filter(e => e.date < twoMondaysStr),
      pastSat: true,
    },
    {
      label: '2 สัปดาห์ก่อน',
      items:   entries.filter(e => e.date >= twoMondaysStr && e.date < lastMondayStr),
      stores:  (storeEntries ?? []).filter(e => e.date >= twoMondaysStr && e.date < lastMondayStr),
      pastSat: true,
    },
    {
      label: 'สัปดาห์ที่แล้ว',
      items:   entries.filter(e => e.date >= lastMondayStr && e.date < thisMondayStr),
      stores:  (storeEntries ?? []).filter(e => e.date >= lastMondayStr && e.date < thisMondayStr),
      pastSat: isoDow === 6,
    },
    {
      label: 'สัปดาห์นี้',
      items:   entries.filter(e => e.date >= thisMondayStr),
      stores:  (storeEntries ?? []).filter(e => e.date >= thisMondayStr),
      pastSat: false,
    },
  ].filter(g => g.items.length > 0)
  if (groups.length === 0) return <span className="text-gray-300 text-[10px]">-</span>
  return (
    <div className="flex flex-col gap-0.5">
      {groups.map(({ label, items, stores, pastSat }) => {
        const orderTotal  = items.reduce((s, e) => s + e.amount, 0)
        const allPaid     = items.length > 0 && items.every(e => e.payment_status === 'paid')
        const noSlips     = stores.length === 0
        const suspended   = storeEntries !== undefined && !allPaid && noSlips && pastSat
        const dynColor    = storeEntries !== undefined
          ? (allPaid ? 'text-green-600' : 'text-red-500')
          : amtColor
        return (
          <div key={label} className="flex items-center gap-1">
            <button
              onClick={() => onDetail({ title: `${title} (${label})`, entries: items, storeSlips: allCreditIds.length > 0 ? (creditEntries ?? []) : undefined })}
              className={`text-left text-[11px] font-mono font-semibold ${dynColor} hover:underline leading-tight flex items-center gap-1`}
            >
              <span>{showCount ? `${items.length}/` : ''}{fmt(orderTotal)}</span>
              {suspended && (
                <span className="text-[9px] font-bold px-1 py-0.5 rounded bg-red-100 text-red-600 border border-red-300 leading-none whitespace-nowrap">
                  🚫 ระงับ
                </span>
              )}
            </button>
          </div>
        )
      })}
      {allCreditIds.length > 0 && (
        <button
          onClick={() => handleClearCredit('all', allCreditIds)}
          disabled={isClearing}
          className="text-[9px] px-1 py-0.5 rounded bg-gray-100 text-gray-400 hover:bg-red-100 hover:text-red-500 border border-gray-200 leading-none disabled:opacity-40 self-start"
          title="เคลียร์ยอดเครดิตทั้งหมด"
        >
          {isClearing ? '…' : '× เคลียร์เครดิต'}
        </button>
      )}
    </div>
  )
}

function OverallPendingCell({ orderEntries, paidEntries, storeEntries, title, onDetail }: {
  orderEntries: SlipEntry[]; paidEntries: SlipEntry[]
  storeEntries?: SlipEntry[]
  title: string; onDetail: (info: ModalInfo) => void
}) {
  const orderTotal = orderEntries.reduce((s, x) => s + x.amount, 0)
  const paidTotal  = paidEntries.reduce((s, x) => s + x.amount, 0)
  const pending    = Math.max(0, orderTotal - paidTotal)
  const fmt = (n: number) => n.toLocaleString('th-TH', { maximumFractionDigits: 0 })
  if (orderEntries.length === 0) return <span className="text-gray-300 text-[10px]">-</span>
  if (pending === 0) return <span className="text-gray-300 text-[11px] font-mono font-semibold">-</span>
  return (
    <button
      onClick={() => onDetail({ title: `${title} — ค้างชำระ`, entries: orderEntries, storeSlips: storeEntries && storeEntries.length > 0 ? storeEntries : undefined })}
      className="text-left text-[11px] font-mono font-semibold text-red-600 hover:underline leading-tight"
    >
      {fmt(pending)}
    </button>
  )
}

// ── DetailModal — modal with ตัดยอด buttons ────────────────────────────────────

function DetailModal({ modal, onClose, onSaved }: {
  modal: ModalInfo; onClose: () => void; onSaved?: () => void
}) {
  const sorted     = [...modal.entries].sort((a, b) => a.date.localeCompare(b.date))
  // Pre-populate already-paid entries; these are locked and won't be re-saved
  const paidSet    = new Set(sorted.flatMap((e, i) => e.payment_status === 'paid' ? [i] : []))
  const [cutSet,  setCutSet]  = useState<Set<number>>(() => new Set(paidSet))
  const [saving,  setSaving]  = useState(false)
  const [cancellingSlipId, setCancellingSlipId] = useState<number | null>(null)
  const [resetting, setResetting] = useState<Set<string>>(() => new Set())

  const handleResetPaid = async (order_no: string) => {
    if (!confirm(`รีเซ็ตสถานะชำระของ ${order_no} กลับเป็น "ยังไม่ชำระ"?`)) return
    setResetting(prev => new Set(prev).add(order_no))
    await fetch('/api/orders', {
      method: 'PATCH',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ order_no, payment_status: 'unpaid' }),
    })
    setResetting(prev => { const n = new Set(prev); n.delete(order_no); return n })
    onSaved?.()
    onClose()
  }

  const storeTotal      = (modal.storeSlips ?? []).reduce((s, e) => s + e.amount, 0)
  const cutTotal        = sorted.reduce((s, e, i) => s + (cutSet.has(i) ? e.amount : 0), 0)
  const remaining       = Math.max(0, storeTotal - cutTotal)
  const showStoreCredit = storeTotal > 0
  // ตัดยอด: แสดงเฉพาะเมื่อมีเครดิต (store slips) มาหัก
  const showCut    = storeTotal > 0 && sorted.some(e => e.order_no)
  // Only newly-cut entries (not pre-paid) need saving
  const newlyCut   = sorted.filter((e, i) => cutSet.has(i) && !paidSet.has(i) && e.order_no)
  const hasCut     = newlyCut.length > 0

  const toggleCut = (i: number) => {
    if (paidSet.has(i)) return // locked — already paid
    setCutSet(prev => {
      const next = new Set(prev)
      if (next.has(i)) next.delete(i); else next.add(i)
      return next
    })
  }

  const handleDirectCut = async (order_no: string) => {
    if (!confirm(`ยืนยันตัดบิล ${order_no}?\n(ชำระแล้ว — ไม่หักเครดิต)`)) return
    setSaving(true)
    await fetch('/api/orders', {
      method: 'PATCH',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ order_no, payment_status: 'paid' }),
    })
    setSaving(false)
    onSaved?.()
    onClose()
  }

  const handleCancelSlip = async (slip_id: number) => {
    if (!confirm('ยืนยันยกเลิกสลิปนี้?')) return
    setCancellingSlipId(slip_id)
    await fetch('/api/slips', {
      method: 'DELETE',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ id: slip_id }),
    })
    setCancellingSlipId(null)
    onSaved?.()
    onClose()
  }

  const handleSave = async () => {
    const toSave = newlyCut.map(e => e.order_no!)
    if (toSave.length === 0) return
    setSaving(true)
    await Promise.all(toSave.map(order_no =>
      fetch('/api/orders', {
        method: 'PATCH',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ order_no, payment_status: 'paid' }),
      })
    ))
    setSaving(false)
    onSaved?.()
    onClose()
  }

  return (
    <div className="fixed inset-0 z-50 flex items-center justify-center bg-black/50"
      onClick={onClose}>
      <div className="bg-white rounded-xl shadow-2xl w-full max-w-xs mx-4 max-h-[80vh] flex flex-col"
        onClick={e => e.stopPropagation()}>

        {/* Header */}
        <div className="flex justify-between items-center px-4 py-3 border-b border-gray-200">
          <span className="font-bold text-sm text-gray-800 leading-tight">{modal.title}</span>
          <button onClick={onClose} className="text-gray-400 hover:text-gray-600 text-lg leading-none">✕</button>
        </div>

        {/* Store credit balance */}
        {showStoreCredit && (
          <div className={`flex justify-between items-center px-4 py-2 border-b ${remaining > 0 ? 'bg-amber-50 border-amber-200' : 'bg-green-50 border-green-200'}`}>
            <span className={`text-xs font-semibold ${remaining > 0 ? 'text-amber-700' : 'text-green-700'}`}>
              ยอดหักค่าของรอตัดบิล
            </span>
            <span className={`text-sm font-bold font-mono ${remaining > 0 ? 'text-amber-700' : 'text-green-700'}`}>
              {fmtAmt(remaining)}
            </span>
          </div>
        )}

        {/* Entries */}
        <div className="overflow-y-auto flex-1 px-4 py-2">
          {sorted.map((e, i) => {
            const isCut   = cutSet.has(i)
            const isPaid  = paidSet.has(i)
            return (
              <div key={i} className="flex justify-between items-center py-1.5 border-b border-gray-100 last:border-0 gap-2">
                <div className="flex flex-col leading-tight flex-1 min-w-0">
                  <span className={`text-xs ${isCut ? 'text-green-600' : 'text-gray-500'}`}>{fmtDateShort(e.date)}</span>
                  {e.order_no && <span className={`text-[10px] font-mono ${isCut ? 'text-green-500' : 'text-gray-400'}`}>#{e.order_no}</span>}
                </div>
                <span className={`text-xs font-mono font-semibold flex-shrink-0 ${isCut ? 'text-green-600' : 'text-gray-800'}`}>
                  {fmtAmt(e.amount)}
                </span>
                {e.slip_id && (
                  <button
                    onClick={() => handleCancelSlip(e.slip_id!)}
                    disabled={cancellingSlipId === e.slip_id}
                    className="text-[10px] font-bold px-2 py-0.5 rounded flex-shrink-0 bg-gray-100 text-gray-500 hover:bg-red-100 hover:text-red-600 border border-gray-200 hover:border-red-300 transition-colors"
                  >
                    {cancellingSlipId === e.slip_id ? '...' : 'ยกเลิก'}
                  </button>
                )}
                {isPaid ? (
                  <div className="flex flex-col items-end gap-0.5 flex-shrink-0">
                    <span className="text-[10px] font-bold px-2 py-0.5 rounded bg-green-100 text-green-600 border border-green-300">
                      ✓ ชำระแล้ว
                    </span>
                    {e.order_no && (
                      <button
                        onClick={() => handleResetPaid(e.order_no!)}
                        disabled={resetting.has(e.order_no)}
                        className="text-[9px] px-1.5 py-0.5 rounded text-red-400 hover:text-red-600 hover:bg-red-50 border border-red-200 hover:border-red-400 transition-colors disabled:opacity-40"
                      >
                        {resetting.has(e.order_no) ? '...' : '↺ รีเซ็ต'}
                      </button>
                    )}
                  </div>
                ) : e.order_no ? (
                  <div className="flex flex-col gap-0.5 flex-shrink-0">
                    {showCut && (
                      <button
                        onClick={() => toggleCut(i)}
                        className={`text-[10px] font-bold px-2 py-0.5 rounded transition-colors ${
                          isCut ? 'bg-green-500 text-white' : 'bg-red-500 text-white hover:bg-red-600'
                        }`}
                      >
                        {isCut ? '✓ ตัดแล้ว' : 'ตัดยอด'}
                      </button>
                    )}
                    <button
                      onClick={() => toggleCut(i)}
                      className={`text-[10px] font-bold px-2 py-0.5 rounded transition-colors ${
                        isCut ? 'bg-green-500 text-white' : 'bg-blue-500 text-white hover:bg-blue-600'
                      }`}
                    >
                      {isCut ? '✓ ตัดแล้ว' : 'ตัดบิลนี้'}
                    </button>
                  </div>
                ) : null}
              </div>
            )
          })}
        </div>

        {/* Footer */}
        <div className="px-4 py-3 border-t border-gray-200 bg-gray-50 rounded-b-xl flex flex-col gap-1.5">
          <div className="flex justify-between items-center">
            <span className="text-xs text-gray-500">{modal.entries.length} รายการ</span>
            <span className="text-sm font-bold font-mono text-gray-800">
              {fmtAmt(modal.entries.reduce((s, e) => s + e.amount, 0))}
            </span>
          </div>
          {showStoreCredit && (() => {
            const orderTotal = modal.entries.reduce((s, e) => s + e.amount, 0)
            const net = orderTotal - storeTotal
            const isOwed = net > 0
            return (
              <div className={`flex justify-between items-center pt-1 border-t ${isOwed ? 'border-red-200' : 'border-green-200'}`}>
                <span className={`text-[11px] font-mono ${isOwed ? 'text-red-500' : 'text-green-600'}`}>
                  {fmtAmt(orderTotal)} - {fmtAmt(storeTotal)}
                </span>
                <span className={`text-sm font-bold font-mono ${isOwed ? 'text-red-500' : 'text-green-600'}`}>
                  = {isOwed ? fmtAmt(net) : `เครดิต ${fmtAmt(Math.abs(net))}`}
                </span>
              </div>
            )
          })()}
          {hasCut && (
            <button
              onClick={handleSave}
              disabled={saving}
              className="mt-1 w-full py-2 rounded-lg bg-green-600 hover:bg-green-700 text-white text-sm font-semibold disabled:opacity-50 transition-colors"
            >
              {saving ? 'กำลังบันทึก...' : `✅ บันทึก (${newlyCut.length} รายการ)`}
            </button>
          )}
        </div>
      </div>
    </div>
  )
}

// ── GroupedSlipCell — pay/store: 3 time-period groups ─────────────────────────

function GroupedSlipCell({ entries, amtColor, title, onDetail, compact }: {
  entries: SlipEntry[]; amtColor: string; title: string
  onDetail: (info: ModalInfo) => void
  compact?: boolean
}) {
  if (entries.length === 0) return <span className="text-gray-300 text-[10px]">-</span>
  const { thisMondayStr, lastMondayStr } = getWeekBounds()
  const groups = [
    { label: 'เกิน 2 สัปดาห์', items: entries.filter(e => e.date < lastMondayStr) },
    { label: 'สัปดาห์ที่แล้ว',  items: entries.filter(e => e.date >= lastMondayStr && e.date < thisMondayStr) },
    { label: 'สัปดาห์นี้',       items: entries.filter(e => e.date >= thisMondayStr) },
  ]
  const fmt = (n: number) => n === 0 ? '0' : n.toLocaleString('th-TH', { maximumFractionDigits: 0 })
  if (compact) {
    const active = groups.filter(g => g.items.length > 0)
    if (active.length === 0) return <span className="text-gray-300 text-[10px]">-</span>
    return (
      <div className="flex flex-col gap-0.5">
        {active.map(({ label, items }) => (
          <button key={label}
            onClick={() => onDetail({ title: `${title} (${label})`, entries: items })}
            className={`text-left text-[11px] font-mono font-semibold ${amtColor} hover:underline leading-tight`}
          >
            {items.length}/{fmt(items.reduce((s, e) => s + e.amount, 0))}
          </button>
        ))}
      </div>
    )
  }
  return (
    <div className="flex flex-col gap-1 min-w-[88px]">
      {groups.map(({ label, items }) => {
        if (items.length === 0) return null
        const total = items.reduce((s, e) => s + e.amount, 0)
        return (
          <div key={label} className="border border-gray-200 rounded px-1.5 py-0.5 bg-white/60">
            <div className="text-[8px] text-gray-400 leading-tight">{label}</div>
            <button
              onClick={() => onDetail({ title: `${title} (${label})`, entries: items })}
              className={`text-[11px] font-bold font-mono ${amtColor} hover:underline leading-tight`}
            >
              {items.length} รายการ
            </button>
            <div className={`text-[10px] font-semibold font-mono ${amtColor} leading-tight`}>
              {fmtAmt(total)}
            </div>
          </div>
        )
      })}
    </div>
  )
}

// ── StoreSummaryCell — แสดงยอด store slips ในตาราง ───────────────────────────

function StoreSummaryCell({ entries, onWeekClick }: { entries: SlipEntry[]; onWeekClick: (items: SlipEntry[]) => void }) {
  if (entries.length === 0) return <span className="text-gray-300 text-[10px]">-</span>
  const { thisMondayStr, lastMondayStr, twoMondaysStr } = getWeekBounds()
  const groups = [
    { label: 'ก่อน', items: entries.filter(e => e.date < twoMondaysStr) },
    { label: '2wk',  items: entries.filter(e => e.date >= twoMondaysStr && e.date < lastMondayStr) },
    { label: '1wk',  items: entries.filter(e => e.date >= lastMondayStr && e.date < thisMondayStr) },
    { label: 'now',  items: entries.filter(e => e.date >= thisMondayStr) },
  ].filter(g => g.items.length > 0)
  const fmt = (n: number) => n.toLocaleString('th-TH', { maximumFractionDigits: 0 })
  if (groups.length === 0) return (
    <button onClick={() => onWeekClick(entries)} className="text-[9px] text-gray-400 hover:text-gray-600 leading-tight">
      ดูประวัติ
    </button>
  )
  return (
    <div className="flex flex-col gap-0.5">
      {groups.map(({ label, items }) => {
        const total = items.reduce((s, e) => s + e.amount, 0)
        return (
          <button key={label} onClick={() => onWeekClick(items)}
            className="text-left text-[11px] font-mono font-semibold text-amber-700 hover:underline leading-tight">
            {label}/{fmt(total)}
          </button>
        )
      })}
    </div>
  )
}

// ── StoreDeductModal — ดู/toggle deducted ของ store slips ────────────────────

function StoreDeductModal({ branch, entries, onClose, onReload }: {
  branch: string; entries: SlipEntry[]; onClose: () => void; onReload: () => void
}) {
  const [localEntries, setLocalEntries] = useState<SlipEntry[]>(() =>
    [...entries].sort((a, b) => a.date.localeCompare(b.date))
  )
  const [toggling, setToggling] = useState<Set<number>>(new Set())
  const [deleting, setDeleting] = useState<Set<number>>(new Set())

  const sorted = localEntries

  const handleDelete = async (entry: SlipEntry) => {
    if (!entry.slip_id) return
    if (!confirm('ยืนยันลบสลิปนี้? ไม่สามารถกู้คืนได้')) return
    const id = entry.slip_id
    setDeleting(prev => new Set(prev).add(id))
    await fetch('/api/slips', {
      method: 'DELETE',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ id }),
    })
    setDeleting(prev => { const n = new Set(prev); n.delete(id); return n })
    onReload()
    onClose()
  }

  const handleToggle = async (entry: SlipEntry) => {
    if (!entry.slip_id) return
    const id = entry.slip_id
    // Optimistic update — flip deducted ทันที ไม่รอ API
    setLocalEntries(prev => prev.map(e => e.slip_id === id ? { ...e, deducted: !e.deducted } : e))
    setToggling(prev => new Set(prev).add(id))
    await fetch('/api/slips', {
      method: 'PATCH',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ id, deducted: !entry.deducted }),
    })
    setToggling(prev => { const n = new Set(prev); n.delete(id); return n })
    onReload() // refresh ตารางหลัก แต่ไม่ปิด modal
  }

  const nonDeducted = sorted.filter(e => !e.deducted)
  const deductedList = sorted.filter(e => e.deducted)

  return (
    <div className="fixed inset-0 z-50 flex items-center justify-center bg-black/50"
      onClick={onClose}>
      <div className="bg-white rounded-xl shadow-2xl w-full max-w-xs mx-4 max-h-[80vh] flex flex-col"
        onClick={e => e.stopPropagation()}>

        {/* Header */}
        <div className="flex justify-between items-center px-4 py-3 border-b border-gray-200">
          <span className="font-bold text-sm text-gray-800">{branch} — หักค่าของ</span>
          <button onClick={onClose} className="text-gray-400 hover:text-gray-600 text-lg leading-none">✕</button>
        </div>

        {/* List */}
        <div className="overflow-y-auto flex-1 px-4 py-2">
          {sorted.length === 0 && (
            <p className="text-gray-400 text-xs py-6 text-center">ไม่มีรายการ</p>
          )}
          {sorted.map((e, i) => {
            const isDeducted = !!e.deducted
            const isLoading  = e.slip_id != null && toggling.has(e.slip_id)
            return (
              <div key={i} className={`flex items-center gap-2 py-2 border-b border-gray-100 last:border-0`}>
                {/* สัญลักษณ์สี */}
                <div className={`w-2.5 h-2.5 rounded-full flex-shrink-0 ${isDeducted ? 'bg-gray-300' : 'bg-green-500'}`} />
                <div className="flex flex-col leading-tight flex-1 min-w-0">
                  <span className={`text-[10px] ${isDeducted ? 'text-gray-400' : 'text-gray-500'}`}>
                    {fmtDateShort(e.date)}
                  </span>
                  <div className="flex items-center gap-1">
                    <span className={`text-xs font-mono font-semibold ${isDeducted ? 'text-gray-400 line-through' : 'text-amber-700'}`}>
                      {fmtAmt(e.amount)}
                    </span>
                    {e.category && (
                      <span className={`text-[9px] font-bold px-1 py-0.5 rounded leading-none ${isDeducted ? 'bg-gray-100 text-gray-400' : 'bg-amber-100 text-amber-700'}`}>
                        {e.category}
                      </span>
                    )}
                  </div>
                </div>
                <div className="flex flex-col items-end gap-0.5 flex-shrink-0">
                  <button
                    onClick={() => handleToggle(e)}
                    disabled={isLoading}
                    className={`text-[10px] font-bold px-2 py-0.5 rounded transition-colors border disabled:opacity-40 ${
                      isDeducted
                        ? 'bg-gray-100 text-gray-500 hover:bg-gray-200 border-gray-300'
                        : 'bg-green-100 text-green-700 hover:bg-green-200 border-green-300'
                    }`}
                  >
                    {isLoading ? '...' : isDeducted ? 'ยกเลิก' : 'หักค่าของ'}
                  </button>
                  {e.slip_id && (
                    <button
                      onClick={() => handleDelete(e)}
                      disabled={deleting.has(e.slip_id!)}
                      className="text-[9px] px-1.5 py-0.5 rounded bg-red-50 text-red-400 hover:bg-red-100 hover:text-red-600 border border-red-200 hover:border-red-400 transition-colors disabled:opacity-40"
                    >
                      {deleting.has(e.slip_id!) ? '...' : '🗑 ลบ'}
                    </button>
                  )}
                </div>
              </div>
            )
          })}
        </div>

        {/* Footer */}
        <div className="px-4 py-3 border-t border-gray-200 bg-gray-50 rounded-b-xl flex flex-col gap-0.5">
          <div className="flex justify-between text-xs">
            <span className="text-gray-600 font-medium">รอหัก {nonDeducted.length} รายการ</span>
            <span className="font-mono font-bold text-green-600">
              {fmtAmt(nonDeducted.reduce((s, e) => s + e.amount, 0))}
            </span>
          </div>
          {deductedList.length > 0 && (
            <div className="flex justify-between text-xs">
              <span className="text-gray-400">หักแล้ว {deductedList.length} รายการ</span>
              <span className="font-mono text-gray-400">
                {fmtAmt(deductedList.reduce((s, e) => s + e.amount, 0))}
              </span>
            </div>
          )}
        </div>
      </div>
    </div>
  )
}

// ── Component ─────────────────────────────────────────────────────────────────

export default function FinancePage() {
  const [data, setData]         = useState<BranchFinance[]>([])
  const [loading, setLoading]   = useState(true)
  const [period, setPeriod]     = useState<Period>('month')
  const [modal, setModal]       = useState<ModalInfo | null>(null)
  const [storeModal, setStoreModal] = useState<{ branch: string; entries: SlipEntry[] } | null>(null)

  const load = useCallback(() => {
    setLoading(true)
    fetch(`/api/finance?period=${period}`)
      .then(r => r.json())
      .then((rows: BranchFinance[]) => { setData(rows); setLoading(false) })
      .catch(() => setLoading(false))
  }, [period])

  useEffect(() => { load() }, [load])

  type GroupedItem = { color: ColorGroup; items: BranchFinance[] }
  const grouped: GroupedItem[] = (() => {
    const map: Record<ColorGroup, BranchFinance[]> = { black: [], editor: [], green: [], yellow: [], red: [], orange: [] }
    for (const b of data) map[getBranchColor(b.name, b.color_group)].push(b)
    return GROUP_ORDER.filter(g => map[g].length > 0).map(g => ({ color: g, items: map[g] }))
  })()

  const sumEntries = (rows: BranchFinance[], key: 'pay' | 'store' | 'vat' | 'fee') =>
    rows.reduce((s, b) => s + b[key].reduce((ss, e) => ss + e.amount, 0), 0)

  const grand = {
    pay:     (rows: BranchFinance[]) => sumEntries(rows, 'pay'),
    store:   (rows: BranchFinance[]) => sumEntries(rows, 'store'),
    vat:     (rows: BranchFinance[]) => sumEntries(rows, 'vat'),
    fee:     (rows: BranchFinance[]) => sumEntries(rows, 'fee'),
    total:   (rows: BranchFinance[]) => rows.reduce((s, b) => s + b.order_total, 0),
    paid:    (rows: BranchFinance[]) => rows.reduce((s, b) => s + b.pay.reduce((ss, e) => ss + e.amount, 0) + b.store.reduce((ss, e) => ss + e.amount, 0), 0),
    pending: (rows: BranchFinance[]) => rows.reduce((s, b) => {
      const orderTotal = b.order_entries.reduce((ss, e) => ss + e.amount, 0)
      const slipPaid   = b.pay.reduce((ss, e) => ss + e.amount, 0) + b.store.reduce((ss, e) => ss + e.amount, 0)
      return s + Math.max(0, orderTotal - slipPaid)
    }, 0),
  }

  const periodLabel: Record<Period, string> = { week: 'สัปดาห์นี้', month: 'เดือนนี้', all: 'ทั้งหมด' }

  const thBase = 'px-3 py-2 border-r border-gray-500 whitespace-nowrap text-right'

  return (
    <div className="min-h-screen bg-gray-100">

      {/* Header */}
      <header className="bg-[#9b9484] text-white px-6 py-3 shadow flex items-center gap-4">
        <h1 className="text-xl font-bold">CF ระบบจัดการข้อมูล</h1>
      </header>

      {/* Tab bar */}
      <div className="bg-white border-b border-gray-200 px-4 shadow-sm flex overflow-x-auto">
        <Link href="/"          className="inline-block px-4 py-3 text-sm font-medium text-gray-500 hover:text-green-400 hover:bg-green-50 transition-colors whitespace-nowrap">📦 สต็อค</Link>
        <Link href="/stock"     className="inline-block px-4 py-3 text-sm font-medium text-gray-500 hover:text-green-400 hover:bg-green-50 transition-colors whitespace-nowrap">🌿 สต็อคฝอย</Link>
        <Link href="/orders"    className="inline-block px-4 py-3 text-sm font-medium text-gray-500 hover:text-green-400 hover:bg-green-50 transition-colors whitespace-nowrap">📋 ใบจอง</Link>
        <Link href="/branches"  className="inline-block px-4 py-3 text-sm font-medium text-gray-500 hover:text-green-400 hover:bg-green-50 transition-colors whitespace-nowrap">🏪 สาขาและตัวแทน</Link>
        <Link href="/delivery"  className="inline-block px-4 py-3 text-sm font-medium text-gray-500 hover:text-green-400 hover:bg-green-50 transition-colors whitespace-nowrap">🚚 จัดส่ง</Link>
        <Link href="/withdrawal" className="inline-block px-4 py-3 text-sm font-medium text-gray-500 hover:text-green-400 hover:bg-green-50 transition-colors whitespace-nowrap">📤 เบิกของ</Link>
        <Link href="/restock"   className="inline-block px-4 py-3 text-sm font-medium text-gray-500 hover:text-green-400 hover:bg-green-50 transition-colors whitespace-nowrap">📥 ใบPO</Link>
        <Link href="/suppliers" className="inline-block px-4 py-3 text-sm font-medium text-gray-500 hover:text-green-400 hover:bg-green-50 transition-colors whitespace-nowrap">🏭 ซัพพลายเออร์</Link>
        <Link href="/foy-line"  className="inline-block px-4 py-3 text-sm font-medium text-gray-500 hover:text-green-400 hover:bg-green-50 transition-colors whitespace-nowrap">🌀 ไลน์ผลิตกระดาษฝอย</Link>
        <span className="inline-block px-4 py-3 text-sm font-medium border-b-2 border-gray-500 text-green-400 bg-green-50 whitespace-nowrap">💰 การเงิน</span>
        <Link href="/branch-stock" className="inline-block px-4 py-3 text-sm font-medium text-gray-500 hover:text-green-400 hover:bg-green-50 transition-colors whitespace-nowrap">🏬 สต็อคสาขา</Link>
        <Link href="/branch-foy-stock" className="inline-block px-4 py-3 text-sm font-medium text-gray-500 hover:text-green-400 hover:bg-green-50 transition-colors whitespace-nowrap">🌿 สต็อคฝอยสาขา</Link>
        <Link href="/ocha-import" className="inline-block px-4 py-3 text-sm font-medium text-gray-500 hover:text-green-400 hover:bg-green-50 transition-colors whitespace-nowrap">📊 นำเข้า Ocha</Link>
        <Link href="/retail-prices" className="inline-block px-4 py-3 text-sm font-medium text-gray-500 hover:text-green-400 hover:bg-green-50 transition-colors whitespace-nowrap">🏷️ ราคาขายปลีก</Link>
        <Link href="/reviews" className="inline-block px-4 py-3 text-sm font-medium text-gray-500 hover:text-green-400 hover:bg-green-50 transition-colors whitespace-nowrap">⭐ รีวิว</Link>
        <Link href="/web-orders" className="inline-block px-4 py-3 text-sm font-medium text-gray-500 hover:text-green-400 hover:bg-green-50 transition-colors whitespace-nowrap">🛒 ออเดอร์เว็บ</Link>
        <Link href="/foy-bot" className="inline-block px-4 py-3 text-sm font-medium text-gray-500 hover:text-green-400 hover:bg-green-50 transition-colors whitespace-nowrap">🤖 บอทฝอย</Link>
      </div>

      {/* Period selector */}
      <div className="px-4 pt-4 flex gap-2 items-center">
        {(['week', 'month', 'all'] as Period[]).map(p => (
          <button key={p} onClick={() => setPeriod(p)}
            className={`px-4 py-1.5 text-xs rounded-full font-semibold border transition-colors ${
              period === p ? 'bg-[#9b9484] text-white border-[#9b9484]' : 'bg-white text-gray-500 border-gray-300 hover:bg-gray-50'
            }`}>
            {periodLabel[p]}
          </button>
        ))}
        <button onClick={load} className="px-3 py-1.5 text-xs rounded-full border border-gray-300 bg-white text-gray-500 hover:bg-gray-50">
          🔄 รีเฟรช
        </button>
      </div>

      {/* Main table */}
      <main className="p-4">
        {loading ? (
          <div className="flex items-center justify-center h-40 text-gray-400">กำลังโหลดข้อมูล...</div>
        ) : (
          <div className="rounded-lg border border-gray-200 shadow-sm overflow-hidden">
            <div className="overflow-auto" style={{ maxHeight: 'calc(100vh - 155px)' }}>
              <table className="text-xs border-collapse" style={{ tableLayout: 'auto' }}>
                <thead className="sticky top-0 z-20">
                  {/* Group headers */}
                  <tr className="bg-[#7a7568] text-white text-center text-[10px]">
                    <th className="px-3 py-1 border-r border-gray-500 text-left whitespace-nowrap">สาขา / ตัวแทน</th>
                    <th colSpan={4} className="px-3 py-1 border-r border-gray-500 whitespace-nowrap">สลิปจาก LINE</th>
                    <th colSpan={3} className="px-3 py-1 whitespace-nowrap">ยอดใบจอง</th>
                  </tr>
                  <tr className="bg-[#9b9484] text-white text-left">
                    <th className="px-3 py-2 border-r border-gray-500 whitespace-nowrap">ชื่อสาขา</th>
                    <th className={`${thBase} bg-amber-600`}>ยอดหักค่าของรอตัดบิล</th>
                    <th className={`${thBase} bg-amber-700`}>สลิปหักค่าของ</th>
                    <th className={`${thBase} bg-blue-700`}>แวต</th>
                    <th className={`${thBase} bg-purple-700 border-r-2 border-white/40`}>Fee</th>
                    <th className={`${thBase}`}>ยอดรวมใบจอง</th>
                    <th className={`${thBase} bg-green-600`}>
                      ชำระแล้ว
                      <div className="text-[8px] font-normal opacity-75 leading-tight">ไม่รวมยอดแวต กับ Fee</div>
                    </th>
                    <th className="px-3 py-2 whitespace-nowrap text-right bg-red-700">ค้างชำระ</th>
                  </tr>
                </thead>
                <tbody>
                  {grouped.map(({ color, items }) => {
                    const gStoreRemaining = items.reduce((s, b) => s + b.store.filter(e => !e.deducted).reduce((ss, e) => ss + e.amount, 0), 0)
                    const gStore   = sumEntries(items, 'store')
                    const gVat     = sumEntries(items, 'vat')
                    const gFee     = sumEntries(items, 'fee')
                    const gTotal   = items.reduce((s, b) => s + b.order_total, 0)
                    const gPaid    = items.reduce((s, b) => s + b.pay.reduce((ss, e) => ss + e.amount, 0) + b.store.reduce((ss, e) => ss + e.amount, 0), 0)
                    const gPending = items.reduce((s, b) => {
                      const orderTotal = b.order_entries.reduce((ss, e) => ss + e.amount, 0)
                      const slipPaid   = b.pay.reduce((ss, e) => ss + e.amount, 0) + b.store.reduce((ss, e) => ss + e.amount, 0)
                      return s + Math.max(0, orderTotal - slipPaid)
                    }, 0)
                    return [
                      <tr key={`g-${color}`} className={GROUP_HEADER_BG[color]}>
                        <td colSpan={8} className="px-3 py-1.5 font-bold text-sm">{GROUP_LABEL[color]}</td>
                      </tr>,

                      ...items.map(b => {
                        const bPaid    = b.pay.reduce((s, e) => s + e.amount, 0) + b.store.reduce((s, e) => s + e.amount, 0)
                        const bPending = Math.max(0, b.order_total - bPaid)
                        return (
                        <tr key={b.id} className={`border-b border-gray-100 hover:brightness-95 transition-all align-top ${ROW_BG[color]}`}>
                          <td className="px-3 py-2 border-r border-gray-200 font-medium whitespace-nowrap">
                            <div className="flex flex-col gap-0.5">
                              <span>{b.name}</span>
                              {b.held_count > 0 && (
                                <span className="text-[9px] font-bold text-indigo-600 bg-indigo-50 border border-indigo-200 px-1 py-0.5 rounded w-fit whitespace-nowrap">
                                  ⏸ พักบิล {b.held_count} รายการ
                                </span>
                              )}
                            </div>
                          </td>
                          <td className="px-3 py-2 border-r border-gray-200 text-right">
                            {(() => {
                              const remaining = b.store.filter(e => !e.deducted)
                              const total = remaining.reduce((s, e) => s + e.amount, 0)
                              if (total === 0) return <span className="text-gray-300 text-[10px]">-</span>
                              return (
                                <button
                                  onClick={() => setStoreModal({ branch: b.name, entries: b.store })}
                                  className="text-left text-[11px] font-mono font-semibold text-amber-600 hover:underline"
                                >
                                  {fmtAmt(total)}
                                </button>
                              )
                            })()}
                          </td>
                          <td className="px-3 py-2 border-r border-gray-200 text-right">
                            <StoreSummaryCell
                              entries={b.store}
                              onWeekClick={(items) => setStoreModal({ branch: b.name, entries: items })}
                            />
                          </td>
                          <td className="px-3 py-2 border-r border-gray-200 text-right">
                            <MonthlySlipCell entries={b.vat} amtColor="text-blue-700"   title={`${b.name} — แวต`} onDetail={setModal} />
                          </td>
                          <td className="px-3 py-2 border-r border-gray-200 text-right">
                            <MonthlySlipCell entries={b.fee} amtColor="text-purple-700" title={`${b.name} — Fee`}  onDetail={setModal} />
                          </td>
                          <td className="px-3 py-2 border-r border-gray-200 text-right">
                            <WeeklyCompactCell entries={b.order_entries} amtColor="text-gray-700" title={`ตัดยอด — ${b.name}`} onDetail={setModal} storeEntries={[...b.pay, ...b.store]} creditEntries={b.store.filter(e => !e.deducted)} onReload={load} showCount />
                          </td>
                          <td className="px-3 py-2 border-r border-gray-200 text-right">
                            <WeeklyCompactCell entries={[...b.pay, ...b.store].sort((a, x) => a.date.localeCompare(x.date))} amtColor="text-green-700" title={`${b.name} — ชำระแล้ว`} onDetail={setModal} />
                          </td>
                          <td className="px-3 py-2 text-right">
                            <OverallPendingCell orderEntries={b.order_entries} paidEntries={[...b.pay, ...b.store]} storeEntries={[...b.pay, ...b.store]} title={b.name} onDetail={setModal} />
                          </td>
                        </tr>
                        )
                      }),

                      <tr key={`gt-${color}`} className={`border-b-2 border-gray-300 text-[10px] font-semibold ${GROUP_HEADER_BG[color]} opacity-80`}>
                        <td className="px-3 py-1 text-right border-r border-gray-300 whitespace-nowrap">รวมกลุ่ม</td>
                        <td className="px-3 py-1 text-right font-mono border-r border-gray-300 whitespace-nowrap">{fmtTotal(gStoreRemaining)}</td>
                        <td className="px-3 py-1 text-right font-mono border-r border-gray-300 whitespace-nowrap">{fmtTotal(gStore)}</td>
                        <td className="px-3 py-1 text-right font-mono border-r border-gray-300 whitespace-nowrap">{fmtTotal(gVat)}</td>
                        <td className="px-3 py-1 text-right font-mono border-r border-gray-300 whitespace-nowrap">{fmtTotal(gFee)}</td>
                        <td className="px-3 py-1 text-right font-mono border-r border-gray-300 whitespace-nowrap">{fmtTotal(gTotal)}</td>
                        <td className="px-3 py-1 text-right font-mono border-r border-gray-300 whitespace-nowrap">{fmtTotal(gPaid)}</td>
                        <td className="px-3 py-1 text-right font-mono whitespace-nowrap">{fmtTotal(gPending)}</td>
                      </tr>,
                    ]
                  })}
                </tbody>
                <tfoot>
                  <tr className="bg-[#9b9484] text-white font-bold text-xs">
                    <td className="px-3 py-2 border-r border-gray-500 whitespace-nowrap">รวมทั้งหมด ({periodLabel[period]})</td>
                    <td className="px-3 py-2 border-r border-gray-500 text-right font-mono whitespace-nowrap">{fmtTotal(data.reduce((s, b) => s + b.store.filter(e => !e.deducted).reduce((ss, e) => ss + e.amount, 0), 0))}</td>
                    <td className="px-3 py-2 border-r border-gray-500 text-right font-mono whitespace-nowrap">{fmtTotal(grand.store(data))}</td>
                    <td className="px-3 py-2 border-r border-gray-500 text-right font-mono whitespace-nowrap">{fmtTotal(grand.vat(data))}</td>
                    <td className="px-3 py-2 border-r border-gray-500 text-right font-mono whitespace-nowrap">{fmtTotal(grand.fee(data))}</td>
                    <td className="px-3 py-2 border-r border-gray-500 text-right font-mono whitespace-nowrap">{fmtTotal(grand.total(data))}</td>
                    <td className="px-3 py-2 border-r border-gray-500 text-right font-mono whitespace-nowrap">{fmtTotal(grand.paid(data))}</td>
                    <td className="px-3 py-2 text-right font-mono whitespace-nowrap">{fmtTotal(grand.pending(data))}</td>
                  </tr>
                </tfoot>
              </table>
            </div>
          </div>
        )}
      </main>

      {/* Detail modal */}
      {modal && <DetailModal modal={modal} onClose={() => setModal(null)} onSaved={() => { setModal(null); load() }} />}

      {/* Store deduct modal */}
      {storeModal && (
        <StoreDeductModal
          branch={storeModal.branch}
          entries={storeModal.entries}
          onClose={() => setStoreModal(null)}
          onReload={() => load()}
        />
      )}
    </div>
  )
}

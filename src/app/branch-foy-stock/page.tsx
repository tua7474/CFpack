'use client'

import { Fragment, useState, useEffect, useCallback, useMemo, useRef } from 'react'
import Link from 'next/link'
import { useRouter } from 'next/navigation'

interface SessionInfo { branch_name: string; phone: string; is_admin: boolean }
interface FoyItem   { id: number; category: string; model_name: string; color_name: string }
interface BSBranch  { id: number; name: string; color_group: string | null }

// ── Color group logic (เหมือนหน้าสาขาและตัวแทน) ──────────────────────────────
const GREEN_BRANCHES  = ['โกดัง', 'โกดังCF']
const YELLOW_BRANCHES = ['ท่าฉลอม', 'หนองแขม', 'ไทรม้า', 'อ้อมน้อย', 'นครชัยศรี', 'ศรีนครินทร์']
const RED_BRANCHES    = ['สนามบินน้ำ', 'ตลาดรังสิต']

type ColorGroup = 'orange' | 'yellow' | 'red' | 'green' | 'black' | 'editor'

function getBranchColor(name: string, colorGroup: string | null): ColorGroup {
  if (colorGroup === 'black' || colorGroup === 'editor' || colorGroup === 'yellow' || colorGroup === 'red' || colorGroup === 'orange') return colorGroup
  if (GREEN_BRANCHES.some(n => name.includes(n)))  return 'green'
  if (YELLOW_BRANCHES.some(n => name.includes(n))) return 'yellow'
  if (RED_BRANCHES.some(n => name.includes(n)))    return 'red'
  return 'orange'
}

const COL_ORDER: ColorGroup[] = ['orange', 'yellow', 'red', 'green', 'black', 'editor']

// ── Category order + colors (เหมือนหน้าสต็อคฝอย) ──────────────────────
const CAT_ORDER = ['2 มิล', '4 มิล', '1.5 มิล', 'ฝอยหยัก']
const CAT_HEADER_BG: Record<string, string> = {
  '2 มิล':   'bg-[#F7DC6F] text-gray-800',
  '4 มิล':   'bg-[#F0B27A] text-gray-800',
  '1.5 มิล': 'bg-[#F1948A] text-gray-800',
  'ฝอยหยัก': 'bg-[#C39BD3] text-gray-800',
}
const CAT_ROW_BG: Record<string, string> = {
  '2 มิล':   'bg-[#F7DC6F] text-gray-800',
  '4 มิล':   'bg-[#F0B27A] text-gray-800',
  '1.5 มิล': 'bg-[#F1948A] text-gray-800',
  'ฝอยหยัก': 'bg-[#C39BD3] text-gray-800',
}
const CAT_DATA_BG: Record<string, string> = {
  '2 มิล':   'bg-[#FCF3CF]',
  '4 มิล':   'bg-[#FAE5D3]',
  '1.5 มิล': 'bg-[#FADBD8]',
  'ฝอยหยัก': 'bg-[#FBDEF0]',
}
const COL_HEADER: Record<ColorGroup, string> = {
  orange: 'bg-orange-200 text-orange-900',
  yellow: 'bg-yellow-200 text-yellow-900',
  red:    'bg-red-200    text-red-900',
  green:  'bg-green-200  text-green-900',
  black:  'bg-gray-700   text-white',
  editor: 'bg-blue-200   text-blue-900',
}

// ── FoyStockCell ──────────────────────────────────────────────────────────────
function FoyStockCell({ branchId, itemId, currentQty, onSave }: {
  branchId: number; itemId: number; currentQty: number
  onSave: (branchId: number, itemId: number, qty: number) => void
}) {
  const [editing, setEditing] = useState(false)
  const [val, setVal] = useState('')
  const inputRef = useRef<HTMLInputElement>(null)

  const startEdit = () => { setVal(currentQty > 0 ? String(currentQty) : ''); setEditing(true) }
  useEffect(() => { if (editing) inputRef.current?.select() }, [editing])

  const commit = () => {
    setEditing(false)
    const num = parseFloat(val) || 0
    if (num !== currentQty) onSave(branchId, itemId, num)
  }

  if (editing) {
    return (
      <input ref={inputRef} type="number" value={val}
        onChange={e => setVal(e.target.value)}
        onBlur={commit}
        onKeyDown={e => { if (e.key === 'Enter') commit(); if (e.key === 'Escape') setEditing(false) }}
        className="w-full min-w-[48px] text-center text-xs border border-blue-400 rounded px-1 py-0.5 focus:outline-none bg-white"
      />
    )
  }
  return (
    <div onClick={startEdit}
      className={`text-center cursor-pointer rounded px-1 py-0.5 hover:bg-blue-50 min-w-[48px] text-xs select-none ${currentQty > 0 ? 'font-semibold text-gray-800' : 'text-gray-300'}`}>
      {currentQty > 0 ? currentQty.toLocaleString('th-TH', { maximumFractionDigits: 2 }) : '—'}
    </div>
  )
}

// ── Main component ────────────────────────────────────────────────────────────

export default function BranchFoyStockPage() {
  const router = useRouter()

  const [items,    setItems]    = useState<FoyItem[]>([])
  const [branches, setBranches] = useState<BSBranch[]>([])
  const [stockMap,    setStockMap]    = useState<Record<string, number>>({})
  const [lastUpdated, setLastUpdated] = useState<Record<number, string>>({})
  const [loading,     setLoading]     = useState(true)
  const [session,     setSession]     = useState<SessionInfo | null>(null)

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

  const load = useCallback(async () => {
    setLoading(true)
    const r = await fetch('/api/branch-foy-stock')
    if (!r.ok) { setLoading(false); return }
    const data = await r.json()
    setItems(data.items)
    setBranches(data.branches)
    const map: Record<string, number> = {}
    for (const s of data.stock) map[`${s.branch_id}_${s.paper_stock_id}`] = Number(s.quantity)
    setStockMap(map)
    setLastUpdated(data.last_updated ?? {})
    setLoading(false)
  }, [])

  useEffect(() => { load() }, [load])

  const sortedBranches = useMemo(
    () => [...branches].sort((a, b) => {
      const ca = COL_ORDER.indexOf(getBranchColor(a.name, a.color_group))
      const cb = COL_ORDER.indexOf(getBranchColor(b.name, b.color_group))
      return ca !== cb ? ca - cb : a.name.localeCompare(b.name, 'th')
    }),
    [branches]
  )

  // จัดกลุ่ม: category → model_name → items[] เรียงตาม CAT_ORDER
  const grouped = useMemo(() => {
    const catMap = new Map<string, Map<string, FoyItem[]>>()
    for (const item of items) {
      const cat = item.category || '2 มิล'
      if (!catMap.has(cat)) catMap.set(cat, new Map())
      const modelMap = catMap.get(cat)!
      if (!modelMap.has(item.model_name)) modelMap.set(item.model_name, [])
      modelMap.get(item.model_name)!.push(item)
    }
    // เรียงตาม CAT_ORDER ก่อน แล้วค่อยตามด้วยหมวดที่ไม่รู้จัก
    const knownCats  = CAT_ORDER.filter(c => catMap.has(c))
    const unknownCats = Array.from(catMap.keys()).filter(c => !CAT_ORDER.includes(c))
    return [...knownCats, ...unknownCats].map(cat => ({
      cat,
      models: Array.from(catMap.get(cat)!.entries()).map(([model, rows]) => ({ model, rows })),
    }))
  }, [items])

  const handleSave = useCallback(async (branchId: number, itemId: number, qty: number) => {
    setStockMap(prev => ({ ...prev, [`${branchId}_${itemId}`]: qty }))
    await fetch('/api/branch-foy-stock', {
      method: 'PATCH',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ branch_id: branchId, paper_stock_id: itemId, quantity: qty }),
    })
  }, [])

  return (
    <div className="min-h-screen bg-gray-100">

      {/* Header */}
      <header className="bg-[#9b9484] text-white px-6 py-3 shadow flex items-center justify-between gap-4">
        <div>
          <h1 className="text-xl font-bold">CF ระบบจัดการข้อมูล</h1>
          {session && <p className="text-orange-200 text-xs mt-0.5">เข้าสู่ระบบ: {session.branch_name} · {session.phone}</p>}
          {Object.keys(lastUpdated).length > 0 && (() => {
            const latest = Object.values(lastUpdated).sort().at(-1)!
            const d = new Date(latest)
            return (
              <p className="text-white/60 text-xs mt-0.5">
                อัปเดตล่าสุด: {d.toLocaleDateString('th-TH', { day: 'numeric', month: 'short', year: '2-digit', timeZone: 'Asia/Bangkok' })} {d.toLocaleTimeString('th-TH', { hour: '2-digit', minute: '2-digit', timeZone: 'Asia/Bangkok' })}
              </p>
            )
          })()}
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
        <Link href="/delivery"
          className="inline-block px-4 py-3 text-sm font-medium text-gray-500 hover:text-green-400 hover:bg-green-50 transition-colors whitespace-nowrap">
          🚚 จัดส่ง
        </Link>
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
        <span className="inline-block px-4 py-3 text-sm font-medium border-b-2 border-gray-500 text-green-400 bg-green-50 whitespace-nowrap">
          🌿 สต็อคฝอยสาขา
        </span>
        <Link href="/ocha-import" className="inline-block px-4 py-3 text-sm font-medium text-gray-500 hover:text-green-400 hover:bg-green-50 transition-colors whitespace-nowrap">📊 นำเข้า Ocha</Link>
        <Link href="/retail-prices" className="inline-block px-4 py-3 text-sm font-medium text-gray-500 hover:text-green-400 hover:bg-green-50 transition-colors whitespace-nowrap">🏷️ ราคาขายปลีก</Link>
        <Link href="/reviews" className="inline-block px-4 py-3 text-sm font-medium text-gray-500 hover:text-green-400 hover:bg-green-50 transition-colors whitespace-nowrap">⭐ รีวิว</Link>
        <Link href="/web-orders" className="inline-block px-4 py-3 text-sm font-medium text-gray-500 hover:text-green-400 hover:bg-green-50 transition-colors whitespace-nowrap">🛒 ออเดอร์เว็บ</Link>
        <Link href="/foy-bot" className="inline-block px-4 py-3 text-sm font-medium text-gray-500 hover:text-green-400 hover:bg-green-50 transition-colors whitespace-nowrap">🤖 บอทฝอย</Link>
      </div>

      {/* Main */}
      <main className="p-4">
        <h2 className="text-sm font-bold text-gray-600 mb-3">🌿 สต็อคฝอยสาขา</h2>
        {loading ? (
          <div className="flex items-center justify-center h-24 text-gray-400 text-sm">กำลังโหลด...</div>
        ) : (
          <div className="rounded-lg border border-gray-200 shadow-sm overflow-hidden bg-white">
            <div className="overflow-x-auto max-h-[75vh] overflow-y-auto">
              <table className="text-xs border-collapse" style={{ minWidth: `${200 + sortedBranches.length * 80}px` }}>
                <thead className="sticky top-0 z-20">
                  <tr>
                    <th className="sticky left-0 z-30 bg-[#9b9484] text-white text-left px-3 py-2 font-bold min-w-[200px] border-r border-white/30">
                      กระดาษฝอย
                    </th>
                    {sortedBranches.map(b => (
                      <th key={b.id}
                        className={`px-2 py-2 text-center font-semibold whitespace-nowrap border-l border-white/30 ${COL_HEADER[getBranchColor(b.name, b.color_group)]}`}>
                        {b.name}
                      </th>
                    ))}
                  </tr>
                </thead>
                <tbody>
                  {grouped.map(({ cat, models }) => {
                    const catHeaderCls = CAT_HEADER_BG[cat] ?? 'bg-gray-400 text-white'
                    const modelRowCls  = CAT_ROW_BG[cat]    ?? 'bg-gray-200 text-gray-800'
                    const dataRowCls   = CAT_DATA_BG[cat]   ?? 'bg-white'
                    return (
                    <Fragment key={cat}>
                      {/* Category header */}
                      <tr>
                        <td colSpan={sortedBranches.length + 1}
                          className={`sticky left-0 text-[12px] font-bold px-3 py-1.5 ${catHeaderCls}`}>
                          {cat}
                        </td>
                      </tr>
                      {models.map(({ model, rows }) => (
                        <Fragment key={model}>
                          {/* Model header */}
                          <tr>
                            <td colSpan={sortedBranches.length + 1}
                              className={`sticky left-0 text-[11px] font-semibold px-3 py-1 pl-5 ${modelRowCls}`}>
                              {model}
                            </td>
                          </tr>
                          {/* Color rows */}
                          {rows.map(item => (
                            <tr key={item.id} className={`border-b border-white/60 ${dataRowCls}`}>
                              <td className={`sticky left-0 z-10 px-3 py-1 pl-7 text-gray-700 border-r border-gray-200 min-w-[200px] ${dataRowCls}`}>
                                {item.color_name || '—'}
                              </td>
                              {sortedBranches.map(b => (
                                <td key={b.id} className="px-1 py-0.5 border-l border-gray-100 text-center">
                                  <FoyStockCell
                                    branchId={b.id} itemId={item.id}
                                    currentQty={stockMap[`${b.id}_${item.id}`] ?? 0}
                                    onSave={handleSave}
                                  />
                                </td>
                              ))}
                            </tr>
                          ))}
                        </Fragment>
                      ))}
                    </Fragment>
                  )
                  })}
                </tbody>
              </table>
            </div>
          </div>
        )}
      </main>
    </div>
  )
}

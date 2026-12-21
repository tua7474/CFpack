'use client'

import React, { Fragment, useState, useEffect, useCallback } from 'react'
import Link from 'next/link'
import { useRouter } from 'next/navigation'

// ── Types ─────────────────────────────────────────────────────────────────────

interface StockItem {
  id: number
  model_name: string
  category: string
  color_code: string
  color_name: string
  stock_qty: string
  last_added_qty: string
  last_added_at: string | null
  last_booked_qty: string
  last_booked_at: string | null
  warehouse_price: string
  retail_price: string
  show_in_booking: boolean
  prev_warehouse_price: string | null
  price_updated_at: string | null
}

const CATEGORIES = ['2 มิล', '4 มิล', '1.5 มิล', 'ฝอยหยัก'] as const

const MODEL_ORDER = ['สีอ่อน', 'พิเศษ B', 'พิเศษ A', 'ครีเอท']

const CATEGORY_MODELS: Record<string, string[]> = {
  '2 มิล':   ['สีอ่อน', 'พิเศษ B', 'พิเศษ A', 'ปุยนุ่น', 'ครีเอท'],
  '4 มิล':   ['สีอ่อน', 'พิเศษ B', 'พิเศษ A', 'ครีเอท'],
  '1.5 มิล': ['สีอ่อน', 'พิเศษ B', 'พิเศษ A', 'ครีเอท'],
  'ฝอยหยัก': ['สีอ่อน', 'พิเศษ B', 'พิเศษ A', 'ครีเอท'],
}

const CATEGORY_BG: Record<string, string> = {
  '2 มิล':   'bg-[#9b9484] text-white',
  '4 มิล':   'bg-[#9b9484] text-white',
  '1.5 มิล': 'bg-[#9b9484] text-white',
  'ฝอยหยัก': 'bg-[#9b9484] text-white',
}

// ── Helpers ───────────────────────────────────────────────────────────────────

function fmtQty(n: string | number): string {
  const v = parseFloat(String(n))
  return isNaN(v) ? '0' : v.toLocaleString('th-TH', { maximumFractionDigits: 2 })
}

function fmtMoney(n: number): string {
  return n.toLocaleString('th-TH', { minimumFractionDigits: 2, maximumFractionDigits: 2 })
}

function fmtDate(iso: string | null): string {
  if (!iso) return '-'
  return new Date(iso).toLocaleString('th-TH', {
    day: '2-digit', month: '2-digit', year: '2-digit',
    hour: '2-digit', minute: '2-digit',
    timeZone: 'Asia/Bangkok',
  })
}

// ── Component ─────────────────────────────────────────────────────────────────

const EMPTY_NEW = { model_name: '', color_code: '', color_name: '', category: '' }

interface SessionInfo { branch_name: string; phone: string; is_admin: boolean }

export default function StockPage() {
  const router = useRouter()
  const [items, setItems]               = useState<StockItem[]>([])
  const [categoryVis, setCategoryVis]   = useState<Record<string, boolean>>({})
  const [modelVis, setModelVis]         = useState<Record<string, boolean>>({})
  const [loading, setLoading]           = useState(true)
  const [modelOptions, setModelOptions] = useState<string[]>([])
  const [newRow, setNewRow]             = useState(EMPTY_NEW)
  const [addInputs, setAddInputs]         = useState<Record<number, string>>({})
  const [bookInputs, setBookInputs]       = useState<Record<number, string>>({})
  const [rowEdits, setRowEdits]           = useState<Record<number, Partial<StockItem>>>({})
  const [modelPriceEdits, setModelPriceEdits] = useState<Record<string, { warehouse_price?: string; retail_price?: string }>>({})
  const [busy, setBusy]                   = useState<Record<number | string, boolean>>({})
  const [msg, setMsg]                   = useState<string | null>(null)
  const [now, setNow]                   = useState<Date | null>(null)
  const [pageAllowed, setPageAllowed]   = useState<boolean | null>(null)
  const [session, setSession]           = useState<SessionInfo | null>(null)

  // Check page access via branch_session
  useEffect(() => {
    try {
      const s = JSON.parse(localStorage.getItem('branch_session') ?? 'null')
      if (!s) { setPageAllowed(true); return }  // no session = public/admin mode
      setSession(s)
      if (s.is_admin || s.is_manager) { setPageAllowed(true); return }
      setPageAllowed((s.allowed_pages ?? []).includes('stock-paper'))
    } catch { setPageAllowed(true) }
  }, [])

  const handleLogout = () => {
    localStorage.removeItem('branch_session')
    router.replace('/branches')
  }

  const load = useCallback(() => {
    setLoading(true)
    fetch('/api/stock')
      .then(r => r.json())
      .then((data: { items: StockItem[]; categoryVis: Record<string, boolean>; modelVis: Record<string, boolean> }) => {
        setItems(data.items)
        setCategoryVis(data.categoryVis)
        setModelVis(data.modelVis)
        setLoading(false)
        setNow(new Date())
      })
      .catch(() => setLoading(false))
  }, [])

  useEffect(() => { load() }, [load])

  useEffect(() => {
    fetch('/api/catalog')
      .then(r => r.json())
      .then((data: { group_name: string; product_name: string }[]) => {
        const names = data
          .filter(p => p.group_name === 'กระดาษฝอย')
          .map(p => p.product_name)
        setModelOptions(names)
      })
      .catch(() => {})
  }, [])

  const showMsg = (text: string) => {
    setMsg(text)
    setTimeout(() => setMsg(null), 2500)
  }

  // ── Duplicate check ──────────────────────────────────────────────────────────

  const isDuplicate = (category: string, model_name: string, color_name: string, excludeId?: number) =>
    items.some(it =>
      it.id !== excludeId &&
      it.category.trim() === category.trim() &&
      it.model_name.trim() === model_name.trim() &&
      it.color_name.trim() === color_name.trim()
    )

  // ── Add new row ──────────────────────────────────────────────────────────────

  const handleAddRow = async () => {
    if (!newRow.category || !newRow.model_name.trim()) return
    if (isDuplicate(newRow.category, newRow.model_name, newRow.color_name)) {
      showMsg('❌ ชื่อรุ่น + ชื่อสี ซ้ำกับที่มีอยู่แล้ว (ในหมวดเดียวกัน)')
      return
    }
    // Inherit prices from existing items in the same category + model
    const sibling = items.find(it => it.category === newRow.category && it.model_name === newRow.model_name)
    const warehouse_price = sibling ? (parseFloat(sibling.warehouse_price) || 0) : 0
    const retail_price    = sibling ? (parseFloat(sibling.retail_price) || 0) : 0
    setBusy(b => ({ ...b, new: true }))
    const res = await fetch('/api/stock', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({
        model_name: newRow.model_name,
        color_code: newRow.color_code,
        color_name: newRow.color_name,
        category:   newRow.category,
        warehouse_price,
        retail_price,
      }),
    })
    setBusy(b => ({ ...b, new: false }))
    if (res.ok) { setNewRow(EMPTY_NEW); load(); showMsg('เพิ่มรุ่นสำเร็จ') }
  }

  // ── Save model-level price (updates all items in the model) ─────────────────

  const handleSaveModelPrice = async (cat: string, modelName: string, modelItems: StockItem[]) => {
    const key = `${cat}__${modelName}`
    const edits = modelPriceEdits[key]
    if (!edits || Object.keys(edits).length === 0) return
    setBusy(b => ({ ...b, [`model-${key}`]: true }))
    await Promise.all(modelItems.map(item => {
      const payload: Record<string, unknown> = { id: item.id }
      if (edits.warehouse_price !== undefined) payload.warehouse_price = parseFloat(edits.warehouse_price) || 0
      if (edits.retail_price    !== undefined) payload.retail_price    = parseFloat(edits.retail_price) || 0
      return fetch('/api/stock', {
        method: 'PATCH',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify(payload),
      })
    }))
    setBusy(b => ({ ...b, [`model-${key}`]: false }))
    setModelPriceEdits(p => { const n = { ...p }; delete n[key]; return n })
    load()
    showMsg(`อัพเดทราคา ${modelName} (${modelItems.length} รายการ) สำเร็จ`)
  }

  // ── Stock operations (add / book) ────────────────────────────────────────────

  const handleStock = async (id: number, action: 'add' | 'book') => {
    const raw = action === 'add' ? addInputs[id] : bookInputs[id]
    const qty = parseFloat(raw ?? '')
    if (!qty || qty <= 0) return
    setBusy(b => ({ ...b, [`${action}-${id}`]: true }))
    const res = await fetch('/api/stock', {
      method: 'PATCH',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ id, action, qty, branch_name: action === 'book' ? (session?.branch_name ?? null) : undefined }),
    })
    setBusy(b => ({ ...b, [`${action}-${id}`]: false }))
    if (res.ok) {
      if (action === 'add') setAddInputs(p => ({ ...p, [id]: '' }))
      else setBookInputs(p => ({ ...p, [id]: '' }))
      load()
      showMsg(action === 'add' ? 'เพิ่มสต็อคสำเร็จ' : 'บันทึกจองสำเร็จ')
    }
  }

  // ── Bulk update: add stock + save all pending price/info edits ───────────────

  const handleAddAll = async () => {
    const stockEntries = Object.entries(addInputs).filter(([, v]) => parseFloat(v) > 0)
    // กรอง infoEntries ที่ไม่ซ้ำกันออก (duplicate จะไม่บันทึก)
    const infoEntries  = Object.entries(rowEdits).filter(([idStr, edits]) => {
      if (!Object.keys(edits).length) return false
      const item = items.find(it => it.id === Number(idStr))
      if (!item) return false
      const newModel = String(edits.model_name ?? item.model_name)
      const newColor = String(edits.color_name  ?? item.color_name)
      return !isDuplicate(item.category, newModel, newColor, item.id)
    })
    if (!stockEntries.length && !infoEntries.length) return
    setBusy(b => ({ ...b, addAll: true }))
    await Promise.all([
      ...stockEntries.map(([idStr, v]) =>
        fetch('/api/stock', {
          method: 'PATCH',
          headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify({ id: Number(idStr), action: 'add', qty: parseFloat(v) }),
        })
      ),
      ...infoEntries.map(([idStr, edits]) => {
        const payload: Record<string, unknown> = { id: Number(idStr) }
        for (const [k, v] of Object.entries(edits)) {
          payload[k] = (k === 'warehouse_price' || k === 'retail_price') ? parseFloat(String(v)) || 0 : v
        }
        return fetch('/api/stock', {
          method: 'PATCH',
          headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify(payload),
        })
      }),
    ])
    setAddInputs({})
    setRowEdits({})
    load()
    const parts: string[] = []
    if (stockEntries.length) parts.push(`เพิ่มสต็อค ${stockEntries.length} รายการ`)
    if (infoEntries.length)  parts.push(`อัพเดทราคา ${infoEntries.length} รายการ`)
    showMsg(parts.join(' · '))
    setBusy(b => ({ ...b, addAll: false }))
  }

  // ── Save info edits ──────────────────────────────────────────────────────────

  const handleSaveInfo = async (id: number) => {
    const edits = rowEdits[id]
    if (!edits || Object.keys(edits).length === 0) return
    const item = items.find(it => it.id === id)
    if (item) {
      const newModel = edits.model_name ?? item.model_name
      const newColor = edits.color_name ?? item.color_name
      if (isDuplicate(item.category, String(newModel), String(newColor), id)) {
        showMsg('❌ ชื่อรุ่น + ชื่อสี ซ้ำกับที่มีอยู่แล้ว (ในหมวดเดียวกัน)')
        return
      }
    }
    setBusy(b => ({ ...b, [`info-${id}`]: true }))
    const payload: Record<string, unknown> = { id }
    for (const [k, v] of Object.entries(edits)) {
      payload[k] = (k === 'warehouse_price' || k === 'retail_price') ? parseFloat(String(v)) || 0 : v
    }
    const res = await fetch('/api/stock', {
      method: 'PATCH',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify(payload),
    })
    setBusy(b => ({ ...b, [`info-${id}`]: false }))
    if (res.ok) {
      setRowEdits(p => { const n = { ...p }; delete n[id]; return n })
      load()
      showMsg('บันทึกสำเร็จ')
    }
  }

  // ── Toggle show_in_booking (per item) ───────────────────────────────────────

  const handleToggleBooking = useCallback(async (id: number, newVal: boolean) => {
    setItems(prev => prev.map(it => it.id === id ? { ...it, show_in_booking: newVal } : it))
    await fetch('/api/stock', {
      method: 'PATCH',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ id, show_in_booking: newVal }),
    })
  }, [])

  // ── Toggle show_in_booking (per category) ────────────────────────────────────

  const handleToggleCategoryVis = useCallback(async (category: string, newVal: boolean) => {
    setCategoryVis(prev => ({ ...prev, [category]: newVal }))
    await fetch('/api/stock', {
      method: 'PATCH',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ action: 'category_vis', category, show_in_booking: newVal }),
    })
  }, [])

  // ── Toggle show_in_booking (per model) ───────────────────────────────────────

  const handleToggleModelVis = useCallback(async (model_name: string, newVal: boolean) => {
    setModelVis(prev => ({ ...prev, [model_name]: newVal }))
    await fetch('/api/stock', {
      method: 'PATCH',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ action: 'model_vis', model_name, show_in_booking: newVal }),
    })
  }, [])

  const setEdit = (id: number, key: string, val: string) => {
    setRowEdits(p => ({ ...p, [id]: { ...p[id], [key]: val } }))
  }

  const editVal = (item: StockItem, key: keyof StockItem) =>
    rowEdits[item.id]?.[key] !== undefined ? String(rowEdits[item.id][key]) : String(item[key])

  // ── Delete ───────────────────────────────────────────────────────────────────

  const handleDelete = async (id: number, name: string) => {
    if (!confirm(`ลบ "${name}" ใช่หรือไม่?`)) return
    await fetch('/api/stock', {
      method: 'DELETE',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ id }),
    })
    load()
  }

  // ── Stock total value ────────────────────────────────────────────────────────

  const totalValue = items.reduce((sum, item) => {
    const qty   = parseFloat(item.stock_qty)
    const price = parseFloat(item.warehouse_price)
    return sum + (isNaN(qty) || isNaN(price) ? 0 : qty * price)
  }, 0)

  const dateBE  = now ? now.toLocaleDateString('th-TH', { day: 'numeric', month: 'long', year: 'numeric', timeZone: 'Asia/Bangkok' }) : ''
  const dateCEY = now ? now.toLocaleDateString('th-TH-u-ca-gregory', { year: 'numeric', timeZone: 'Asia/Bangkok' }) : ''
  const dateStr = now ? `${dateBE} (ค.ศ. ${dateCEY})` : ''

  const handlePrint = () => window.print()

  // ── Render ───────────────────────────────────────────────────────────────────

  const inputCls = (pending: boolean) =>
    `w-full px-1.5 py-1 text-xs rounded border focus:outline-none focus:ring-1 focus:ring-gray-400 ${pending ? 'border-yellow-400 bg-yellow-50' : 'border-gray-200 bg-white'}`

  const printItems = items.filter(it => it.show_in_booking)
  const printTotal = printItems.reduce((sum, it) => {
    const qty = parseFloat(it.stock_qty)
    const pr  = parseFloat(it.warehouse_price)
    return sum + (isNaN(qty) || isNaN(pr) ? 0 : qty * pr)
  }, 0)

  if (pageAllowed === false) return (
    <div className="flex flex-col items-center justify-center min-h-screen bg-gray-100 gap-4 text-center px-6">
      <div className="text-5xl select-none">🔒</div>
      <div className="text-lg font-bold text-gray-500">ไม่มีสิทธิ์เข้าถึงหน้านี้</div>
      <div className="text-sm text-gray-400">กรุณาติดต่อผู้ดูแลระบบ</div>
    </div>
  )

  return (
    <>
    <div className="min-h-screen bg-gray-100 print:hidden">

      {/* Header */}
      <header className="bg-[#9b9484] text-white px-6 py-3 shadow flex items-center justify-between gap-4">
        <div>
          <h1 className="text-xl font-bold">CF ระบบจัดการข้อมูล</h1>
          {session && <p className="text-orange-200 text-xs mt-0.5">เข้าสู่ระบบ: {session.branch_name} · {session.phone}</p>}
        </div>
        {msg && (
          <span className={`text-sm px-3 py-1 rounded-full text-white ${msg.startsWith('❌') ? 'bg-red-500' : 'bg-green-500'}`}>{msg}</span>
        )}
        <div className="ml-auto flex items-center gap-2">
          <button onClick={handleAddAll} disabled={!!busy.addAll}
            className="px-4 py-1.5 text-sm rounded bg-green-500 hover:bg-green-400 text-white font-semibold transition-colors disabled:opacity-50 whitespace-nowrap">
            {busy.addAll ? 'กำลังอัพเดท...' : '🔄 อัพเดทสต็อค/ราคา'}
          </button>
          <button onClick={handlePrint}
            className="px-4 py-1.5 text-sm rounded bg-white hover:bg-gray-100 text-green-400 font-semibold transition-colors border border-white/50 whitespace-nowrap">
            🖨️ พิมพ์
          </button>
          <Link href="/booking-foy"
            className="px-4 py-1.5 text-sm rounded bg-[#F2E9D3] hover:bg-[#E8DFC9] text-[#2baf2b] font-semibold transition-colors">
            📋 ใบจองกระดาษฝอย
          </Link>
          {session && (
            <button onClick={handleLogout}
              className="px-3 py-1.5 text-sm rounded bg-white/20 hover:bg-white/30 text-white border border-white/30 transition-colors whitespace-nowrap">
              ออกจากระบบ
            </button>
          )}
        </div>
      </header>

      {/* Tab bar */}
      <div className="bg-white border-b border-gray-200 px-4 shadow-sm flex overflow-x-auto">
        <Link href="/"
          className="inline-block px-4 py-3 text-sm font-medium text-gray-500 hover:text-green-400 hover:bg-green-50 transition-colors whitespace-nowrap">
          📦 สต็อค
        </Link>
        <span className="inline-block px-4 py-3 text-sm font-medium border-b-2 border-gray-500 text-green-400 bg-green-50 whitespace-nowrap">
          🌿 สต็อคฝอย
        </span>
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

      {/* Main */}
      <main className="p-4">
        {/* ── Add new item card ── */}
        {(() => {
          const addDup = !!(newRow.category && newRow.model_name && isDuplicate(newRow.category, newRow.model_name, newRow.color_name))
          return (
            <div className="mb-3 bg-blue-50 border border-blue-200 rounded px-2 py-1.5 flex items-center gap-1.5 flex-wrap">
              <span className="text-[10px] font-semibold text-blue-500 whitespace-nowrap">+ เพิ่มใหม่</span>
              <select value={newRow.category}
                onChange={e => setNewRow(p => ({ ...p, category: e.target.value, model_name: '' }))}
                className="px-1.5 py-1 text-xs rounded border border-blue-300 bg-white focus:outline-none focus:ring-1 focus:ring-blue-400">
                <option value="">-- หมวด --</option>
                {CATEGORIES.map(c => <option key={c} value={c}>{c}</option>)}
              </select>
              <select value={newRow.model_name}
                onChange={e => setNewRow(p => ({ ...p, model_name: e.target.value }))}
                disabled={!newRow.category}
                className="px-1.5 py-1 text-xs rounded border border-blue-300 bg-white focus:outline-none focus:ring-1 focus:ring-blue-400 disabled:opacity-40 disabled:bg-gray-50">
                <option value="">-- รุ่น --</option>
                {(CATEGORY_MODELS[newRow.category] ?? modelOptions).map(m => <option key={m} value={m}>{m}</option>)}
              </select>
              <input type="text" placeholder="ชื่อสี" value={newRow.color_name}
                list="stock-color-names"
                onChange={e => {
                  const val = e.target.value
                  // Auto-fill: พิมพ์ 3 หลักตัวเลข → หาชื่อสีที่ขึ้นต้นด้วยรหัสนั้น
                  if (/^\d{3}$/.test(val.trim())) {
                    const match = items.find(it => it.color_name.trimStart().startsWith(val.trim()))
                    if (match) { setNewRow(p => ({ ...p, color_name: match.color_name })); return }
                  }
                  setNewRow(p => ({ ...p, color_name: val }))
                }}
                className={`w-32 px-1.5 py-1 text-xs rounded border focus:outline-none focus:ring-1 ${addDup ? 'border-red-400 bg-red-50 text-red-600 focus:ring-red-400' : 'border-blue-300 bg-white focus:ring-blue-400'}`} />
              <datalist id="stock-color-names">
                {[...new Set(items.map(it => it.color_name).filter(Boolean))].map(n => (
                  <option key={n} value={n} />
                ))}
              </datalist>
              <button onClick={handleAddRow} disabled={!!busy.new || addDup}
                className="px-3 py-1 text-xs rounded bg-blue-600 hover:bg-blue-700 text-white font-semibold transition-colors disabled:opacity-50 whitespace-nowrap">
                + เพิ่ม
              </button>
              {addDup && <span className="text-[10px] text-red-600 font-semibold">ชื่อนี้ซ้ำ</span>}
            </div>
          )
        })()}

        {loading ? (
          <div className="flex items-center justify-center h-40 text-gray-400">กำลังโหลด...</div>
        ) : (
          <div className="rounded-lg border border-gray-200 shadow-sm overflow-hidden">
            <div className="overflow-auto" style={{ maxHeight: 'calc(100vh - 96px)' }}>
            <table className="min-w-full text-xs">
              <thead className="sticky top-0 z-20">
                <tr className="bg-[#9b9484] text-white text-left">
                  <th className="px-2 py-2 border-r border-gray-500 whitespace-nowrap w-40">ชื่อสี ✎</th>
                  <th className="px-3 py-2 border-r border-gray-500 whitespace-nowrap text-center min-w-[90px]">สต็อคล่าสุด</th>
                  <th className="px-3 py-2 border-r border-gray-500 whitespace-nowrap text-center min-w-[154px]">เพิ่มเข้าสต็อค</th>
                  <th className="px-3 py-2 border-r border-gray-500 whitespace-nowrap text-center min-w-[190px]">จำนวนจอง</th>
                  <th className="px-3 py-2 border-r border-orange-400 whitespace-nowrap text-right min-w-[90px] bg-orange-500 text-white">ราคาโกดัง ✎</th>
                  <th className="px-3 py-2 border-r border-gray-500 whitespace-nowrap text-right min-w-[90px]">ราคาลูกค้า ✎</th>
                  <th className="px-3 py-2 border-r border-yellow-400 whitespace-nowrap text-right bg-yellow-500 text-gray-500 min-w-[80px]">+9%</th>
                  <th className="px-3 py-2 border-r border-red-500 whitespace-nowrap text-right bg-red-600 min-w-[90px]">+9%+7%</th>
                  <th className="px-3 py-2 border-r border-gray-500 whitespace-nowrap text-center min-w-[80px]">ใบจองฝอย</th>
                  <th className="px-3 py-2 whitespace-nowrap text-center min-w-[60px]">จัดการ</th>
                </tr>

              </thead>
              <tbody>

                {/* ── Data rows ── */}
                {items.length === 0 ? (
                  <tr>
                    <td colSpan={10} className="text-center py-10 text-gray-400">ยังไม่มีข้อมูล กรอกแถวด้านบนเพื่อเพิ่มรุ่น</td>
                  </tr>
                ) : (() => {
                  // Group: category → model_name → items
                  const grouped = new Map<string, Map<string, StockItem[]>>()
                  for (const item of items) {
                    const cat = item.category || '2 มิล'
                    if (!grouped.has(cat)) grouped.set(cat, new Map())
                    const byModel = grouped.get(cat)!
                    if (!byModel.has(item.model_name)) byModel.set(item.model_name, [])
                    byModel.get(item.model_name)!.push(item)
                  }
                  const orderedCats = [
                    ...CATEGORIES.filter(c => grouped.has(c)),
                    ...[...grouped.keys()].filter(c => !(CATEGORIES as readonly string[]).includes(c)),
                  ]
                  let rowIdx = 0
                  return orderedCats.flatMap(cat => {
                    const byModel = grouped.get(cat)!
                    const catShown = categoryVis[cat] !== false
                    const catRows: React.ReactNode[] = [
                      <tr key={`cat-${cat}`} className={CATEGORY_BG[cat] ?? 'bg-gray-700 text-white'}>
                        <td colSpan={8} className="px-3 py-1 text-xs font-bold tracking-wider">
                          กระดาษฝอย {cat}
                        </td>
                        <td className="px-2 py-1 text-center whitespace-nowrap">
                          <button
                            onClick={() => handleToggleCategoryVis(cat, !catShown)}
                            className={`px-2 py-0.5 text-[11px] text-white rounded-full font-semibold transition-colors ${catShown ? 'bg-green-500 hover:bg-green-400' : 'bg-red-500 hover:bg-red-400'}`}>
                            {catShown ? '● โชว์' : '● ซ่อน'}
                          </button>
                        </td>
                        <td className="px-2 py-1" />
                      </tr>,
                    ]
                    const orderedModels = [
                      ...MODEL_ORDER.filter(m => byModel.has(m)),
                      ...[...byModel.keys()].filter(m => !MODEL_ORDER.includes(m)),
                    ]
                    for (const modelName of orderedModels) {
                      const modelItems = byModel.get(modelName)!
                      const modelShown = modelVis[modelName] !== false
                      const fi = modelItems[0]
                      const mWp   = fi ? (parseFloat(fi.warehouse_price) || 0) : 0
                      const mRp   = fi ? (parseFloat(fi.retail_price) || 0) : 0
                      const mP9   = mWp > 0 ? mWp * 1.09 : null
                      const mP9p7 = mWp > 0 ? mWp * 1.09 * 1.07 : null
                      const modelRowCls = cat === '2 มิล' ? 'bg-[#F7DC6F]' : cat === '4 มิล' ? 'bg-[#F0B27A]' : cat === '1.5 มิล' ? 'bg-[#F1948A]' : cat === 'ฝอยหยัก' ? 'bg-[#C39BD3]' : 'bg-gray-200'
                      const mKey = `${cat}__${modelName}`
                      const mpedit = modelPriceEdits[mKey]
                      const mWpDisplay = mpedit?.warehouse_price ?? (mWp > 0 ? String(mWp) : '')
                      const mRpDisplay = mpedit?.retail_price    ?? (mRp > 0 ? String(mRp) : '')
                      const mHasPending = !!(mpedit && Object.keys(mpedit).length > 0)
                      // Recompute preview prices from edited value
                      const mWpPreview = mpedit?.warehouse_price !== undefined ? (parseFloat(mpedit.warehouse_price) || 0) : mWp
                      const mP9preview   = mWpPreview > 0 ? mWpPreview * 1.09 : null
                      const mP9p7preview = mWpPreview > 0 ? mWpPreview * 1.09 * 1.07 : null
                      catRows.push(
                        <tr key={`model-${cat}-${modelName}`} className={modelRowCls}>
                          <td colSpan={4} className="px-4 py-0.5 text-[11px] font-semibold text-gray-600 tracking-wide">
                            {modelName}
                          </td>
                          {/* ราคาโกดัง — editable ส้ม */}
                          <td className="px-1 py-0.5 w-14">
                            <input
                              type="text" inputMode="numeric"
                              value={mWpDisplay}
                              onChange={e => setModelPriceEdits(p => ({ ...p, [mKey]: { ...p[mKey], warehouse_price: e.target.value } }))}
                              className={`w-full px-1 py-0.5 text-[11px] rounded border text-right font-semibold text-orange-500 focus:outline-none focus:ring-1 focus:ring-orange-400 ${mpedit?.warehouse_price !== undefined ? 'border-orange-400 bg-orange-50' : 'border-transparent bg-transparent'}`}
                            />
                          </td>
                          {/* ราคาลูกค้า — editable ดำ */}
                          <td className="px-1 py-0.5 w-14">
                            <input
                              type="text" inputMode="numeric"
                              value={mRpDisplay}
                              onChange={e => setModelPriceEdits(p => ({ ...p, [mKey]: { ...p[mKey], retail_price: e.target.value } }))}
                              className={`w-full px-1 py-0.5 text-[11px] rounded border text-right font-semibold text-gray-800 focus:outline-none focus:ring-1 focus:ring-gray-400 ${mpedit?.retail_price !== undefined ? 'border-gray-400 bg-gray-50' : 'border-transparent bg-transparent'}`}
                            />
                          </td>
                          {/* +9% — เหลืองเข้ม (preview) */}
                          <td className="px-2 py-0.5 text-right text-[11px] font-semibold text-yellow-600 w-14">
                            {mP9preview !== null ? fmtMoney(mP9preview) : ''}
                          </td>
                          {/* +9%+7% — แดง (preview) */}
                          <td className="px-2 py-0.5 text-right text-[11px] font-semibold text-red-600 w-14">
                            {mP9p7preview !== null ? fmtMoney(mP9p7preview) : ''}
                          </td>
                          <td className="px-2 py-0.5 text-center whitespace-nowrap">
                            <button
                              onClick={() => handleToggleModelVis(modelName, !modelShown)}
                              className={`px-2 py-0.5 text-[11px] text-white rounded-full font-semibold transition-colors ${modelShown ? 'bg-green-500 hover:bg-green-400' : 'bg-red-500 hover:bg-red-400'}`}>
                              {modelShown ? '● โชว์' : '● ซ่อน'}
                            </button>
                          </td>
                          <td className="px-2 py-0.5 text-center">
                            {mHasPending && (
                              <button
                                onClick={() => handleSaveModelPrice(cat, modelName, modelItems)}
                                disabled={!!busy[`model-${mKey}`]}
                                className="px-2 py-0.5 text-[10px] rounded bg-[#F2E9D3] hover:bg-[#E8DFC9] text-[#2baf2b] font-semibold whitespace-nowrap disabled:opacity-50">
                                {busy[`model-${mKey}`] ? '...' : '💾'}
                              </button>
                            )}
                          </td>
                        </tr>
                      )
                      for (const item of modelItems) {
                        const rowBg = cat === '2 มิล' ? 'bg-[#FCF3CF]' : cat === '4 มิล' ? 'bg-[#FAE5D3]' : cat === '1.5 มิล' ? 'bg-[#FADBD8]' : cat === 'ฝอยหยัก' ? 'bg-[#FBDEF0]' : (rowIdx % 2 === 0 ? 'bg-white' : 'bg-gray-50')
                        rowIdx++
                  const hasPending = !!rowEdits[item.id] && Object.keys(rowEdits[item.id]!).length > 0
                  const stock      = parseFloat(item.stock_qty)
                  const editModel  = String(rowEdits[item.id]?.model_name ?? item.model_name)
                  const editColor  = String(rowEdits[item.id]?.color_name ?? item.color_name)
                  const editDup    = hasPending && isDuplicate(item.category, editModel, editColor, item.id)

                  const wPrice   = parseFloat(item.warehouse_price) || 0
                  const price9   = wPrice > 0 ? wPrice * 1.09 : null
                  const price9p7 = wPrice > 0 ? wPrice * 1.09 * 1.07 : null

                  catRows.push(
                    <Fragment key={item.id}>
                    <tr className={rowBg}>

                      {/* 1. ชื่อสี */}
                      <td className="px-2 py-1.5 border-r border-gray-200 w-40">
                        <input type="text" value={editVal(item, 'color_name')}
                          onChange={e => setEdit(item.id, 'color_name', e.target.value)}
                          className={editDup ? 'w-full px-1.5 py-1 text-xs rounded border border-red-400 bg-red-50 text-red-600 focus:outline-none focus:ring-1 focus:ring-red-400' : inputCls(!!rowEdits[item.id]?.color_name)} />
                        {editDup && <div className="text-[10px] text-red-600 mt-0.5 font-semibold">ชื่อนี้ซ้ำกับที่มีอยู่แล้ว</div>}
                      </td>

                      {/* 4. สต็อคล่าสุด */}
                      <td className="px-3 py-1.5 border-r border-gray-200 text-center">
                        <div className={`text-base font-bold ${stock < 0 ? 'text-red-600' : 'text-green-400'}`}>
                          {fmtQty(item.stock_qty)}
                        </div>
                        <div className="text-[10px] text-gray-400">หน่วย</div>
                      </td>

                      {/* 5. เพิ่มเข้าสต็อค */}
                      <td className="px-2 py-1.5 border-r border-gray-200 min-w-[134px]">
                        <div className="text-[10px] text-gray-500 mb-1">
                          ล่าสุด: <span className="font-semibold text-green-400">{fmtQty(item.last_added_qty)}</span>
                          <span className="ml-1 text-gray-400">({fmtDate(item.last_added_at)})</span>
                        </div>
                        <div className="flex gap-1">
                          <input type="text" inputMode="numeric" placeholder="จำนวน"
                            value={addInputs[item.id] ?? ''}
                            onChange={e => setAddInputs(p => ({ ...p, [item.id]: e.target.value }))}
                            className="w-16 px-1.5 py-1 text-xs rounded border border-gray-200 bg-white focus:outline-none focus:ring-1 focus:ring-gray-400 text-right" />
                          <Link href={`/stock-history?id=${item.id}&type=add&name=${encodeURIComponent(item.model_name + ' ' + item.color_name)}&model=${encodeURIComponent(item.model_name)}&color=${encodeURIComponent(item.color_name)}&category=${encodeURIComponent(item.category)}`}
                            className="px-2 py-1 text-xs rounded bg-gray-100 hover:bg-gray-200 text-gray-500 border border-gray-300 transition-colors whitespace-nowrap">
                            ประวัติ
                          </Link>
                        </div>
                      </td>

                      {/* 6. จำนวนจอง */}
                      <td className="px-2 py-1.5 border-r border-gray-200 min-w-[160px]">
                        <div className="text-[10px] text-gray-500 mb-1">
                          ล่าสุด: <span className="font-semibold text-green-400">{fmtQty(item.last_booked_qty)}</span>
                          <span className="ml-1 text-gray-400">({fmtDate(item.last_booked_at)})</span>
                        </div>
                        <div className="flex gap-1">
                          <input type="text" inputMode="numeric" placeholder="จำนวน"
                            value={bookInputs[item.id] ?? ''}
                            onChange={e => setBookInputs(p => ({ ...p, [item.id]: e.target.value }))}
                            className="w-16 px-1.5 py-1 text-xs rounded border border-gray-200 bg-white focus:outline-none focus:ring-1 focus:ring-orange-400 text-right" />
                          <button onClick={() => handleStock(item.id, 'book')}
                            disabled={!!busy[`book-${item.id}`]}
                            className="px-2 py-1 text-xs rounded bg-orange-100 hover:bg-orange-200 text-orange-800 border border-orange-400 transition-colors disabled:opacity-50 whitespace-nowrap">
                            − จอง
                          </button>
                          <Link href={`/stock-history?id=${item.id}&type=book&name=${encodeURIComponent(item.model_name + ' ' + item.color_name)}&model=${encodeURIComponent(item.model_name)}&color=${encodeURIComponent(item.color_name)}&category=${encodeURIComponent(item.category)}`}
                            className="px-2 py-1 text-xs rounded bg-gray-100 hover:bg-gray-200 text-gray-500 border border-gray-300 transition-colors whitespace-nowrap">
                            ประวัติ
                          </Link>
                        </div>
                      </td>

                      {/* 7. ราคาโกดัง */}
                      <td className="px-2 py-1.5 border-r border-gray-200 w-14">
                        {item.price_updated_at && item.prev_warehouse_price !== null && (
                          <div className="text-[9px] text-gray-400 leading-tight mb-0.5 whitespace-nowrap">
                            {fmtDate(item.price_updated_at)}
                            <span className="ml-0.5 text-gray-400">({fmtMoney(parseFloat(item.prev_warehouse_price))})</span>
                          </div>
                        )}
                        <input type="text" inputMode="numeric"
                          value={editVal(item, 'warehouse_price')}
                          onChange={e => setEdit(item.id, 'warehouse_price', e.target.value)}
                          className={`${inputCls(!!rowEdits[item.id]?.warehouse_price)} text-right`} />
                      </td>

                      {/* 8. ราคาลูกค้า */}
                      <td className="px-2 py-1.5 border-r border-gray-200 w-14">
                        <input type="text" inputMode="numeric"
                          value={editVal(item, 'retail_price')}
                          onChange={e => setEdit(item.id, 'retail_price', e.target.value)}
                          className={`${inputCls(!!rowEdits[item.id]?.retail_price)} text-right`} />
                      </td>

                      {/* 9. ราคา+9% */}
                      <td className="px-3 py-1.5 border-r border-yellow-200 bg-yellow-50 text-right text-gray-500 whitespace-nowrap font-medium">
                        {price9 !== null ? fmtMoney(price9) : '-'}
                      </td>

                      {/* 10. ราคา+9%+7% */}
                      <td className="px-3 py-1.5 border-r border-red-200 bg-red-50 text-right text-red-700 whitespace-nowrap font-medium">
                        <div>{price9p7 !== null ? fmtMoney(price9p7) : '-'}</div>
                        {hasPending && (
                          <button onClick={() => handleSaveInfo(item.id)}
                            disabled={!!busy[`info-${item.id}`] || editDup}
                            className={`mt-0.5 px-2 py-0.5 text-[10px] rounded font-semibold transition-colors disabled:opacity-50 whitespace-nowrap ${editDup ? 'bg-red-100 text-red-700 border border-red-300 cursor-not-allowed' : 'bg-[#F2E9D3] hover:bg-[#E8DFC9] text-[#2baf2b]'}`}>
                            {editDup ? '⛔ ชื่อซ้ำ' : '💾 บันทึก'}
                          </button>
                        )}
                      </td>

                      {/* 11. ใบจองฝอย toggle */}
                      <td className="px-2 py-1.5 border-r border-gray-200 text-center whitespace-nowrap">
                        <button
                          onClick={() => handleToggleBooking(item.id, !item.show_in_booking)}
                          className={`px-2 py-0.5 text-[11px] text-white rounded-full font-semibold transition-colors ${item.show_in_booking ? 'bg-green-500 hover:bg-green-400' : 'bg-red-500 hover:bg-red-400'}`}>
                          {item.show_in_booking ? '● โชว์' : '● ซ่อน'}
                        </button>
                      </td>

                      {/* 12. จัดการ */}
                      <td className="px-2 py-1.5 text-center">
                        <button onClick={() => handleDelete(item.id, item.color_name || item.model_name)}
                          className="px-2 py-1 text-xs rounded bg-red-50 hover:bg-red-100 text-red-700 border border-red-200 transition-colors">
                          ลบ
                        </button>
                      </td>

                    </tr>
                    </Fragment>
                  )
                      } // end for item
                    }   // end for modelName
                    return catRows
                  }) // end flatMap
                })()}
              </tbody>
              <tfoot>
                <tr className="bg-[#9b9484] text-white text-xs">
                  <td colSpan={7} className="px-3 py-2 text-right font-semibold">
                    มูลค่าสต็อครวมทั้งหมด
                  </td>
                  <td colSpan={3} className="px-3 py-2 text-right font-bold text-base whitespace-nowrap">
                    ฿{totalValue.toLocaleString('th-TH', { minimumFractionDigits: 2, maximumFractionDigits: 2 })}
                  </td>
                </tr>
                {dateStr && (
                  <tr className="bg-[#9b9484] text-orange-200 text-[11px]">
                    <td colSpan={10} className="px-3 py-1 text-right">{dateStr}</td>
                  </tr>
                )}
              </tfoot>
            </table>
            </div>
          </div>
        )}
      </main>
    </div>

    {/* ── Print view (A4) ── */}
    <div className="hidden print:block p-10 font-sans text-black bg-white">
      <h1 className="text-xl font-bold mb-0.5">รายงานสต็อคฝอย</h1>
      <p className="text-sm text-gray-500 mb-5">{dateStr}</p>
      <table className="w-full text-sm border-collapse">
        <thead>
          <tr className="border-b-2 border-black">
            <th className="text-left py-1.5 pr-4">ชื่อรุ่น</th>
            <th className="text-left py-1.5 pr-4">ชื่อสี</th>
            <th className="text-right py-1.5 pr-4">จำนวนสต็อค</th>
            <th className="text-right py-1.5 pr-4">ราคาโกดัง (฿)</th>
            <th className="text-right py-1.5">มูลค่า (฿)</th>
          </tr>
        </thead>
        <tbody>
          {printItems.map(item => {
            const qty = parseFloat(item.stock_qty)
            const pr  = parseFloat(item.warehouse_price)
            const val = isNaN(qty) || isNaN(pr) ? 0 : qty * pr
            return (
              <tr key={item.id} className="border-b border-gray-200">
                <td className="py-1 pr-4">{item.model_name}</td>
                <td className="py-1 pr-4 text-gray-500">{item.color_name || item.color_code || '-'}</td>
                <td className="py-1 pr-4 text-right">{fmtQty(item.stock_qty)}</td>
                <td className="py-1 pr-4 text-right">{fmtMoney(parseFloat(item.warehouse_price))}</td>
                <td className="py-1 text-right">{val > 0 ? val.toLocaleString('th-TH', { minimumFractionDigits: 2, maximumFractionDigits: 2 }) : '-'}</td>
              </tr>
            )
          })}
        </tbody>
        <tfoot>
          <tr className="border-t-2 border-black font-bold">
            <td colSpan={4} className="text-right pt-2 pr-4">รวมมูลค่าทั้งหมด</td>
            <td className="text-right pt-2">
              {printTotal.toLocaleString('th-TH', { minimumFractionDigits: 2, maximumFractionDigits: 2 })}
            </td>
          </tr>
        </tfoot>
      </table>
    </div>
    </>
  )
}

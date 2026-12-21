'use client'

import { useState, useEffect, useCallback, useMemo } from 'react'
import Link from 'next/link'
import * as XLSX from 'xlsx'

// ── Types ────────────────────────────────────────────────────────────────────
interface Product { id: number; group_name: string; product_name: string; show_in_booking: boolean }
interface PriceRow { product_id: number; kind: string; min_qty: number; unit_price: number }
interface Info { product_id: number; unit: string | null; ship_group: string | null; brochure_name: string | null; show_on_web: boolean }
interface SetItem { set_product_id: number; component_product_id: number; qty: number }
interface ApiData {
  products: Product[]; prices: PriceRow[]; info: Info[]; sets: SetItem[]
  webGroupNames: Record<string, string>
  seed: { version: string; count: number; importedAt: string | null }
  renames: { count: number; appliedAt: string | null }
}
interface RenameItem {
  id: number; group: string; old: string; new: string; current: string | null
  status: 'pending' | 'done' | 'changed' | 'missing'
  booking: { id: number; product_name: string; section_name: string; subgroup_name: string }[]
}
type TierEdit = { min_qty: string; unit_price: string }

const SHIP_GROUPS = ['ทั่วไป', 'บับเบิล', 'โฟม 2 มิล', 'แอร์แบ็ค', 'ฟิล์มยืด']
const TABS: [string, string][] = [
  ['/', '📦 สต็อค'], ['/stock', '🌿 สต็อคฝอย'], ['/orders', '📋 ใบจอง'], ['/branches', '🏪 สาขาและตัวแทน'],
  ['/delivery', '🚚 จัดส่ง'], ['/withdrawal', '📤 เบิกของ'], ['/restock', '📥 ใบPO'], ['/suppliers', '🏭 ซัพพลายเออร์'],
  ['/foy-line', '🌀 ไลน์ผลิตกระดาษฝอย'], ['/finance', '💰 การเงิน'], ['/branch-stock', '🏬 สต็อคสาขา'],
  ['/branch-foy-stock', '🌿 สต็อคฝอยสาขา'], ['/ocha-import', '📊 นำเข้า Ocha'],
]
const fmt = (n: number) => n.toLocaleString('th-TH', { maximumFractionDigits: 2 })

export default function RetailPricesPage() {
  const [data, setData]       = useState<ApiData | null>(null)
  const [loading, setLoading] = useState(true)
  const [msg, setMsg]         = useState<{ text: string; ok: boolean } | null>(null)
  const [search, setSearch]   = useState('')
  const [onlyPriced, setOnlyPriced] = useState(false)
  const [editing, setEditing] = useState<{ id: number; kind: string; tiers: TierEdit[]; unit: string; ship: string } | null>(null)
  const [busy, setBusy]       = useState(false)
  const [renames, setRenames] = useState<RenameItem[] | null>(null)
  const [renamePick, setRenamePick] = useState<Record<number, { on: boolean; booking: number[] }>>({})

  // หน้านี้สำหรับแอดมินเท่านั้น (เหมือนหน้าอื่น ๆ)
  useEffect(() => {
    try {
      const s = localStorage.getItem('branch_session')
      // ผู้จัดการใช้หน้านี้ได้ทุกปุ่มเหมือนแอดมิน
      const ss = s ? JSON.parse(s) : null
      if (ss && !ss.is_admin && !ss.is_manager) window.location.replace('/booking2')
    } catch { /* ignore */ }
  }, [])

  const load = useCallback(async () => {
    setLoading(true)
    const res = await fetch('/api/retail-prices')
    setData(await res.json())
    setLoading(false)
  }, [])
  useEffect(() => { load() }, [load])

  const flash = (text: string, ok = true) => { setMsg({ text, ok }); setTimeout(() => setMsg(null), 4000) }

  const priceMap = useMemo(() => {
    const m = new Map<string, PriceRow[]>()
    for (const p of data?.prices ?? []) {
      const k = `${p.product_id}|${p.kind}`
      m.set(k, [...(m.get(k) ?? []), p])
    }
    return m
  }, [data])
  const infoMap = useMemo(() => new Map((data?.info ?? []).map(i => [i.product_id, i])), [data])
  const nameMap = useMemo(() => new Map((data?.products ?? []).map(p => [p.id, p])), [data])
  const setMap = useMemo(() => {
    const m = new Map<number, SetItem[]>()
    for (const s of data?.sets ?? []) m.set(s.set_product_id, [...(m.get(s.set_product_id) ?? []), s])
    return m
  }, [data])

  const groups = useMemo(() => {
    const q = search.trim().toLowerCase()
    const g = new Map<string, Product[]>()
    for (const p of data?.products ?? []) {
      const hasPrice = priceMap.has(`${p.id}|ชิ้น`) || priceMap.has(`${p.id}|ชุด`)
      if (onlyPriced && !hasPrice) continue
      const hay = `${p.group_name} ${p.product_name} ${infoMap.get(p.id)?.brochure_name ?? ''}`.toLowerCase()
      if (q && !hay.includes(q)) continue
      g.set(p.group_name, [...(g.get(p.group_name) ?? []), p])
    }
    return [...g.entries()]
  }, [data, search, onlyPriced, priceMap, infoMap])

  const pricedCount = useMemo(() => new Set((data?.prices ?? []).map(p => p.product_id)).size, [data])

  // ── แก้ไขราคา ──
  function startEdit(p: Product, kind: string) {
    const rows = priceMap.get(`${p.id}|${kind}`) ?? []
    const info = infoMap.get(p.id)
    setEditing({
      id: p.id, kind,
      tiers: rows.length ? rows.map(r => ({ min_qty: String(r.min_qty), unit_price: String(r.unit_price) })) : [{ min_qty: '1', unit_price: '' }],
      unit: info?.unit ?? '', ship: info?.ship_group ?? 'ทั่วไป',
    })
  }
  async function saveEdit() {
    if (!editing) return
    const tiers = editing.tiers.filter(t => t.min_qty !== '' && t.unit_price !== '')
    const qtys = tiers.map(t => Number(t.min_qty))
    if (new Set(qtys).size !== qtys.length) { flash('จำนวนขั้นต่ำซ้ำกัน', false); return }
    setBusy(true)
    const res = await fetch('/api/retail-prices', {
      method: 'PUT', headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({
        product_id: editing.id, kind: editing.kind,
        tiers: tiers.map(t => ({ min_qty: Number(t.min_qty), unit_price: Number(t.unit_price) })),
        unit: editing.unit, ship_group: editing.ship,
      }),
    })
    setBusy(false)
    const j = await res.json()
    if (!res.ok) { flash(j.error ?? 'บันทึกไม่สำเร็จ', false); return }
    flash('บันทึกราคาแล้ว'); setEditing(null); load()
  }

  // ── เปิด/ปิด แสดงบนเว็บ ──
  async function toggleWeb(p: Product, on: boolean) {
    const res = await fetch('/api/retail-prices', {
      method: 'PUT', headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ product_id: p.id, show_on_web: on }),
    })
    if (!res.ok) { flash('บันทึกไม่สำเร็จ', false); return }
    flash(on ? `แสดง ${p.product_name} บนเว็บแล้ว` : `ซ่อน ${p.product_name} จากเว็บแล้ว`)
    load()
  }

  // ── นำเข้าราคาโบรชัวร์ (ครั้งเดียว) ──
  async function importSeed() {
    if (!data) return
    if (!confirm(`นำเข้าราคาขายปลีกจากโบรชัวร์ ${data.seed.count} รายการ?\n\n• ไม่แตะราคาสาขาและใบจอง\n• จะเพิ่มสินค้า "สายรัด PP 10มิล" (ซ่อนจากใบจองไว้ก่อน)`)) return
    setBusy(true)
    const res = await fetch('/api/retail-prices', { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ action: 'import-seed' }) })
    const j = await res.json(); setBusy(false)
    if (!res.ok) { flash(j.error ?? 'นำเข้าไม่สำเร็จ', false); return }
    flash(`นำเข้าแล้ว ${j.added} ระดับราคา${j.missing?.length ? ` (หาไม่เจอ ${j.missing.length} รายการ)` : ''}`)
    load()
  }

  // ── เปลี่ยนชื่อสินค้าตามโบรชัวร์ (ครั้งเดียว) ──
  async function openRenames() {
    setBusy(true)
    const res = await fetch('/api/retail-prices', { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ action: 'preview-renames' }) })
    const j = await res.json(); setBusy(false)
    const items: RenameItem[] = j.items ?? []
    setRenames(items)
    const pick: Record<number, { on: boolean; booking: number[] }> = {}
    for (const it of items) {
      // เลือกเฉพาะแถวใบจองที่อยู่หมวดเดียวกัน (ชื่อหมวดใกล้เคียง) ให้ก่อน ที่เหลือให้ติ๊กเอง
      const key = it.group.replace(/\s/g, '').slice(0, 4)
      pick[it.id] = {
        on: it.status === 'pending',
        booking: it.booking.filter(b => (b.subgroup_name || b.section_name || '').replace(/\s/g, '').includes(key)).map(b => b.id),
      }
    }
    setRenamePick(pick)
  }
  async function applyRenames() {
    if (!renames) return
    const items = renames.filter(r => renamePick[r.id]?.on && r.status === 'pending')
      .map(r => ({ id: r.id, booking_ids: renamePick[r.id].booking }))
    if (!items.length) { flash('ไม่ได้เลือกรายการ', false); return }
    if (!confirm(`เปลี่ยนชื่อสินค้า ${items.length} รายการ?`)) return
    setBusy(true)
    const res = await fetch('/api/retail-prices', { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ action: 'apply-renames', items }) })
    const j = await res.json(); setBusy(false)
    if (!res.ok) { flash(j.error ?? 'เปลี่ยนชื่อไม่สำเร็จ', false); return }
    flash(`เปลี่ยนชื่อแล้ว: สต็อค ${j.catalog} รายการ, ใบจอง LINE ${j.booking} รายการ`)
    setRenames(null); load()
  }

  // ── ดาวน์โหลด Excel ──
  function downloadExcel() {
    if (!data) return
    const rows: (string | number)[][] = [['หมวด', 'สินค้า', 'ชื่อในโบรชัวร์', 'แบบ', 'หน่วย', 'กลุ่มค่าส่ง', 'ซื้อตั้งแต่', 'ราคาต่อหน่วย']]
    for (const p of data.products) {
      for (const kind of ['ชุด', 'ชิ้น']) {
        const ps = priceMap.get(`${p.id}|${kind}`)
        if (!ps) continue
        const info = infoMap.get(p.id)
        for (const r of ps) rows.push([p.group_name, p.product_name, info?.brochure_name ?? '', kind, info?.unit ?? '', info?.ship_group ?? '', r.min_qty, r.unit_price])
      }
    }
    const ws = XLSX.utils.aoa_to_sheet(rows)
    ws['!cols'] = [{ wch: 22 }, { wch: 22 }, { wch: 40 }, { wch: 6 }, { wch: 10 }, { wch: 12 }, { wch: 10 }, { wch: 12 }]
    const wb = XLSX.utils.book_new()
    XLSX.utils.book_append_sheet(wb, ws, 'ราคาขายปลีก')
    XLSX.writeFile(wb, `ราคาขายปลีก ${new Date().toISOString().slice(0, 10)}.xlsx`)
  }

  const tierText = (rows: PriceRow[] | undefined) =>
    rows?.map(r => <span key={r.min_qty} className="inline-block mr-1.5 mb-1 px-2 py-0.5 rounded bg-orange-50 border border-orange-200 text-[12px] whitespace-nowrap">
      {fmt(r.min_qty)}+ = <b>{fmt(r.unit_price)}</b>
    </span>) ?? <span className="text-gray-300 text-xs">ยังไม่มีราคา</span>

  return (
    <div className="min-h-screen bg-gray-100">
      <header className="bg-[#9b9484] text-white px-6 py-3 shadow flex items-center justify-between gap-4">
        <div>
          <h1 className="text-xl font-bold">CF ระบบจัดการข้อมูล</h1>
          <p className="text-orange-100 text-xs mt-0.5">ราคาขายปลีก (หน้าร้าน / เว็บไซต์) — แยกจากราคาสาขา</p>
        </div>
        <div className="flex items-center gap-3">
          {msg && <span className={`text-sm px-3 py-1 rounded-full text-white ${msg.ok ? 'bg-green-500' : 'bg-red-500'}`}>{msg.text}</span>}
          <button onClick={downloadExcel} disabled={!data}
            className="px-4 py-1.5 text-sm rounded bg-white hover:bg-gray-100 text-green-600 font-semibold border border-white/50 whitespace-nowrap">
            ⬇️ ดาวน์โหลด Excel
          </button>
        </div>
      </header>

      <div className="bg-white border-b border-gray-200 px-4 shadow-sm flex overflow-x-auto">
        {TABS.map(([href, label]) => (
          <Link key={href} href={href} className="inline-block px-4 py-3 text-sm font-medium text-gray-500 hover:text-green-400 hover:bg-green-50 transition-colors whitespace-nowrap">{label}</Link>
        ))}
        <span className="inline-block px-4 py-3 text-sm font-medium border-b-2 border-gray-500 text-green-400 bg-green-50 whitespace-nowrap">🏷️ ราคาขายปลีก</span>
        <Link href="/reviews" className="inline-block px-4 py-3 text-sm font-medium text-gray-500 hover:text-green-400 hover:bg-green-50 transition-colors whitespace-nowrap">⭐ รีวิว</Link>
        <Link href="/web-orders" className="inline-block px-4 py-3 text-sm font-medium text-gray-500 hover:text-green-400 hover:bg-green-50 transition-colors whitespace-nowrap">🛒 ออเดอร์เว็บ</Link>
        <Link href="/foy-bot" className="inline-block px-4 py-3 text-sm font-medium text-gray-500 hover:text-green-400 hover:bg-green-50 transition-colors whitespace-nowrap">🤖 บอทฝอย</Link>
      </div>

      <main className="p-4 space-y-3">
        {loading || !data ? (
          <div className="flex items-center justify-center h-40 text-gray-400">กำลังโหลดข้อมูล...</div>
        ) : (
          <>
            {/* งานครั้งเดียว */}
            {(!data.seed.importedAt || !data.renames.appliedAt) && (
              <div className="rounded-lg border border-orange-300 bg-orange-50 p-3 space-y-2 text-sm">
                {!data.seed.importedAt && (
                  <div className="flex items-center justify-between gap-3">
                    <span>📥 ยังไม่ได้นำเข้าราคาจากโบรชัวร์ 2026 ({data.seed.count} รายการ)</span>
                    <button onClick={importSeed} disabled={busy} className="px-3 py-1.5 rounded bg-orange-500 hover:bg-orange-400 text-white font-semibold disabled:opacity-50">นำเข้าราคาโบรชัวร์</button>
                  </div>
                )}
                {!data.renames.appliedAt && (
                  <div className="flex items-center justify-between gap-3">
                    <span>✏️ ยังไม่ได้เปลี่ยนชื่อสินค้าตามโบรชัวร์ ({data.renames.count} รายการ) — ตรวจรายการก่อนกดยืนยัน</span>
                    <button onClick={openRenames} disabled={busy} className="px-3 py-1.5 rounded bg-white border border-orange-400 text-orange-600 font-semibold disabled:opacity-50">ดูรายการเปลี่ยนชื่อ</button>
                  </div>
                )}
              </div>
            )}

            {renames && (
              <div className="rounded-lg border border-gray-300 bg-white p-3 text-sm">
                <div className="flex items-center justify-between mb-2">
                  <b>รายการเปลี่ยนชื่อ (เปลี่ยนเฉพาะสินค้าตัวนั้น ไม่กระทบหมวดอื่น)</b>
                  <div className="flex gap-2">
                    <button onClick={() => setRenames(null)} className="px-3 py-1 rounded border">ปิด</button>
                    <button onClick={applyRenames} disabled={busy} className="px-3 py-1 rounded bg-green-500 text-white font-semibold disabled:opacity-50">ยืนยันเปลี่ยนชื่อ</button>
                  </div>
                </div>
                <table className="w-full text-[13px]">
                  <thead><tr className="text-left text-gray-500 border-b">
                    <th className="py-1 w-8"></th><th>หมวด</th><th>ชื่อเดิม</th><th>ชื่อใหม่</th><th>สถานะ</th><th>ใบจอง LINE ที่ใช้ชื่อเดิม (ติ๊กเพื่อเปลี่ยนด้วย)</th>
                  </tr></thead>
                  <tbody>
                    {renames.map(r => (
                      <tr key={r.id} className="border-b align-top">
                        <td className="py-1">
                          <input type="checkbox" disabled={r.status !== 'pending'} checked={!!renamePick[r.id]?.on}
                            onChange={e => setRenamePick(p => ({ ...p, [r.id]: { ...p[r.id], on: e.target.checked } }))} />
                        </td>
                        <td>{r.group}</td><td>{r.old}</td><td className="font-semibold">{r.new}</td>
                        <td>{{ pending: 'รอเปลี่ยน', done: '✅ เปลี่ยนแล้ว', changed: `⚠️ ชื่อตอนนี้คือ "${r.current}"`, missing: '⚠️ ไม่พบสินค้า' }[r.status]}</td>
                        <td>
                          {r.booking.length === 0 && <span className="text-gray-400">ไม่มี</span>}
                          {r.booking.map(b => (
                            <label key={b.id} className="block">
                              <input type="checkbox" className="mr-1" disabled={r.status !== 'pending'}
                                checked={renamePick[r.id]?.booking.includes(b.id) ?? false}
                                onChange={e => setRenamePick(p => {
                                  const cur = p[r.id]?.booking ?? []
                                  return { ...p, [r.id]: { ...p[r.id], booking: e.target.checked ? [...cur, b.id] : cur.filter(x => x !== b.id) } }
                                })} />
                              {b.section_name}{b.subgroup_name ? ` › ${b.subgroup_name}` : ''} — {b.product_name}
                            </label>
                          ))}
                        </td>
                      </tr>
                    ))}
                  </tbody>
                </table>
              </div>
            )}

            {/* ตัวกรอง */}
            <div className="flex flex-wrap items-center gap-3 text-sm">
              <input value={search} onChange={e => setSearch(e.target.value)} placeholder="ค้นหาสินค้า..."
                className="px-3 py-1.5 rounded border border-gray-300 w-64" />
              <label className="flex items-center gap-1.5">
                <input type="checkbox" checked={onlyPriced} onChange={e => setOnlyPriced(e.target.checked)} /> แสดงเฉพาะที่มีราคาแล้ว
              </label>
              <span className="text-gray-500">มีราคาขายปลีกแล้ว {pricedCount} จาก {data.products.length} สินค้า · กระดาษฝอยแก้ราคาที่หน้าสต็อคฝอย</span>
            </div>

            {groups.map(([group, items]) => (
              <div key={group} className="rounded-lg border border-gray-200 bg-white shadow-sm overflow-hidden">
                <div className="px-3 py-2 bg-gray-50 border-b text-sm font-bold text-gray-700">
                  {group}
                  {data.webGroupNames[group] && <span className="ml-2 font-normal text-gray-500">(บนเว็บแสดงว่า &quot;{data.webGroupNames[group]}&quot;)</span>}
                </div>
                <table className="w-full text-sm">
                  <tbody>
                    {items.map(p => {
                      const info = infoMap.get(p.id)
                      const comps = setMap.get(p.id)
                      const kinds = comps ? (p.group_name === 'กระบอก' ? ['ชุด', 'ชิ้น'] : ['ชุด']) : ['ชิ้น']
                      return kinds.map((kind, ki) => {
                        const isEdit = editing?.id === p.id && editing.kind === kind
                        return (
                          <tr key={`${p.id}-${kind}`} className="border-b last:border-0 align-top">
                            <td className="px-3 py-2 w-56">
                              {ki === 0 && <>
                                <div className="font-semibold">{p.product_name}{!p.show_in_booking && <span className="ml-1 text-[11px] text-gray-400">(ซ่อนในใบจอง)</span>}</div>
                                {info?.brochure_name && <div className="text-[11px] text-gray-500">โบรชัวร์: {info.brochure_name}</div>}
                              </>}
                              {comps && <div className="text-[11px] text-blue-600">
                                {kind === 'ชุด'
                                  ? `ขายเป็นชุด: ตัดสต็อก ${[...(p.group_name === 'กระบอก' ? [`${p.product_name} x1`] : []), ...comps.map(c => `${nameMap.get(c.component_product_id)?.product_name ?? c.component_product_id} x${c.qty}`)].join(' + ')}`
                                  : 'ขายแยกชิ้น'}
                              </div>}
                            </td>
                            <td className="px-2 py-2 w-32 text-[12px] text-gray-500">
                              {ki === 0 && <>{info?.unit && <div>หน่วย: {info.unit}</div>}{info?.ship_group && <div>ส่ง: {info.ship_group}</div>}
                                <label className={`mt-1 inline-flex items-center gap-1 cursor-pointer font-semibold ${info?.show_on_web === false ? 'text-red-500' : 'text-green-600'}`}>
                                  <input type="checkbox" checked={info?.show_on_web !== false} onChange={e => toggleWeb(p, e.target.checked)} />
                                  {info?.show_on_web === false ? 'ซ่อนจากเว็บ' : 'แสดงบนเว็บ'}
                                </label></>}
                            </td>
                            <td className="px-2 py-2">
                              {!isEdit ? tierText(priceMap.get(`${p.id}|${kind}`)) : (
                                <div className="space-y-1">
                                  {editing.tiers.map((t, i) => (
                                    <div key={i} className="flex items-center gap-1 text-[13px]">
                                      ซื้อตั้งแต่
                                      <input value={t.min_qty} inputMode="decimal" className="w-16 px-1 py-0.5 border rounded text-right"
                                        onChange={e => setEditing(ed => ed && { ...ed, tiers: ed.tiers.map((x, j) => j === i ? { ...x, min_qty: e.target.value } : x) })} />
                                      ราคาต่อหน่วย
                                      <input value={t.unit_price} inputMode="decimal" className="w-20 px-1 py-0.5 border rounded text-right"
                                        onChange={e => setEditing(ed => ed && { ...ed, tiers: ed.tiers.map((x, j) => j === i ? { ...x, unit_price: e.target.value } : x) })} />
                                      บาท
                                      <button className="text-red-500 px-1" onClick={() => setEditing(ed => ed && { ...ed, tiers: ed.tiers.filter((_, j) => j !== i) })}>✕</button>
                                    </div>
                                  ))}
                                  <button className="text-[12px] text-blue-600" onClick={() => setEditing(ed => ed && { ...ed, tiers: [...ed.tiers, { min_qty: '', unit_price: '' }] })}>+ เพิ่มระดับราคา</button>
                                  <div className="flex items-center gap-2 text-[12px] pt-1">
                                    หน่วย <input value={editing.unit} onChange={e => setEditing(ed => ed && { ...ed, unit: e.target.value })} className="w-24 px-1 py-0.5 border rounded" />
                                    กลุ่มค่าส่ง <select value={editing.ship} onChange={e => setEditing(ed => ed && { ...ed, ship: e.target.value })} className="px-1 py-0.5 border rounded">
                                      {SHIP_GROUPS.map(s => <option key={s}>{s}</option>)}
                                    </select>
                                  </div>
                                </div>
                              )}
                            </td>
                            <td className="px-3 py-2 w-40 text-right whitespace-nowrap">
                              {!isEdit ? (
                                <button onClick={() => startEdit(p, kind)} className="px-3 py-1 text-[12px] rounded border border-gray-300 hover:bg-gray-50">แก้ราคา{kinds.length > 1 ? kind : ''}</button>
                              ) : (
                                <>
                                  <button onClick={() => setEditing(null)} className="px-3 py-1 text-[12px] rounded border mr-1">ยกเลิก</button>
                                  <button onClick={saveEdit} disabled={busy} className="px-3 py-1 text-[12px] rounded bg-green-500 text-white font-semibold disabled:opacity-50">บันทึก</button>
                                </>
                              )}
                            </td>
                          </tr>
                        )
                      })
                    })}
                  </tbody>
                </table>
              </div>
            ))}
          </>
        )}
      </main>
    </div>
  )
}

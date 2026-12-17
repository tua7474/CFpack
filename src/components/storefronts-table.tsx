'use client'

import { useCallback, useEffect, useState } from 'react'

// ตาราง "หน้าร้าน (ข้อมูลสำหรับลูกค้า)" — แอดมินแก้ได้ บอท LINE กระดาษฝอยไทยใช้ตอบลูกค้า
// แยกจากตารางสาขา (ใบจอง/สต็อก) ไม่กระทบระบบเดิม

type Row = {
  id: number; name: string; keywords: string; phone: string; line_id: string
  hours_weekday: string; hours_sat: string; hours_sun: string; parking: string
  directions: string; map_url: string; active: boolean; sort_order: number
}
type Field = keyof Omit<Row, 'id' | 'active' | 'sort_order'>

const COLS: { key: Field; label: string; w: string; area?: boolean }[] = [
  { key: 'name', label: 'ชื่อร้าน', w: 'w-36' },
  { key: 'phone', label: 'เบอร์โทร', w: 'w-36' },
  { key: 'line_id', label: 'LINE ID', w: 'w-32' },
  { key: 'hours_weekday', label: 'จ–ศ', w: 'w-28' },
  { key: 'hours_sat', label: 'เสาร์', w: 'w-28' },
  { key: 'hours_sun', label: 'อาทิตย์', w: 'w-28' },
  { key: 'parking', label: 'ที่จอดรถ', w: 'w-44' },
  { key: 'directions', label: 'คำบอกทาง', w: 'w-72', area: true },
  { key: 'map_url', label: 'ลิงก์แผนที่', w: 'w-48' },
  { key: 'keywords', label: 'คำค้น (คั่นด้วย ,)', w: 'w-48', area: true },
]

export default function StorefrontsTable() {
  const [rows, setRows] = useState<Row[]>([])
  const [orig, setOrig] = useState<Record<number, Row>>({})
  const [loading, setLoading] = useState(true)
  const [err, setErr] = useState('')
  const [saving, setSaving] = useState<number | null>(null)
  const [open, setOpen] = useState(true)

  const load = useCallback(async () => {
    setLoading(true); setErr('')
    const res = await fetch('/api/storefronts')
    if (!res.ok) { setErr(res.status === 401 ? 'ต้องล็อกอินแอดมิน' : 'โหลดข้อมูลไม่สำเร็จ'); setLoading(false); return }
    const data: Row[] = await res.json()
    setRows(data); setOrig(Object.fromEntries(data.map(r => [r.id, r]))); setLoading(false)
  }, [])
  useEffect(() => { load() }, [load])

  const dirty = (r: Row) => {
    const o = orig[r.id]
    return !o || COLS.some(c => o[c.key] !== r[c.key]) || o.active !== r.active || o.sort_order !== r.sort_order
  }
  const edit = (id: number, patch: Partial<Row>) => setRows(rs => rs.map(r => r.id === id ? { ...r, ...patch } : r))

  async function save(r: Row) {
    if (!r.name.trim()) { alert('ชื่อร้านห้ามว่าง'); return }
    setSaving(r.id)
    const body: Record<string, unknown> = { id: r.id, active: r.active, sort_order: r.sort_order }
    for (const c of COLS) body[c.key] = r[c.key]
    const res = await fetch('/api/storefronts', { method: 'PATCH', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(body) })
    setSaving(null)
    if (!res.ok) { alert('บันทึกไม่สำเร็จ'); return }
    setOrig(o => ({ ...o, [r.id]: r }))
  }
  async function add() {
    const name = prompt('ชื่อร้านใหม่')?.trim()
    if (!name) return
    const res = await fetch('/api/storefronts', { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ name }) })
    if (!res.ok) { alert('เพิ่มไม่สำเร็จ'); return }
    load()
  }
  async function remove(r: Row) {
    if (!confirm(`ลบร้าน "${r.name}" ออกจากรายชื่อ?\n(ถ้าแค่ปิดชั่วคราว ให้เอาติ๊ก "แสดง" ออกแทน)`)) return
    const res = await fetch(`/api/storefronts?id=${r.id}`, { method: 'DELETE' })
    if (!res.ok) { alert('ลบไม่สำเร็จ'); return }
    load()
  }

  const shown = rows.filter(r => r.active).length

  return (
    <section className="mt-8 bg-white rounded shadow">
      <div className="flex items-center justify-between gap-3 px-4 py-3 border-b">
        <button type="button" onClick={() => setOpen(o => !o)} className="text-left">
          <h2 className="text-lg font-bold">🏪 หน้าร้าน (ข้อมูลสำหรับลูกค้า) {open ? '▾' : '▸'}</h2>
          <p className="text-xs text-gray-500">บอท LINE กระดาษฝอยไทยใช้ข้อมูลนี้ตอบลูกค้า · แสดงอยู่ {shown} ร้าน · แก้แล้วกด &quot;บันทึก&quot; ท้ายแถว</p>
        </button>
        <button type="button" onClick={add} className="px-3 py-1.5 text-sm rounded bg-[#9b9484] text-white hover:opacity-90">+ เพิ่มร้าน</button>
      </div>
      {open && (loading ? <p className="p-4 text-sm text-gray-500">กำลังโหลด…</p>
        : err ? <p className="p-4 text-sm text-red-600">{err}</p>
        : (
          <div className="overflow-x-auto">
            <table className="text-xs border-collapse">
              <thead className="bg-gray-50">
                <tr>
                  <th className="px-2 py-2 border text-center">ลำดับ</th>
                  {COLS.map(c => <th key={c.key} className="px-2 py-2 border text-left whitespace-nowrap">{c.label}</th>)}
                  <th className="px-2 py-2 border text-center">แสดง</th>
                  <th className="px-2 py-2 border" />
                </tr>
              </thead>
              <tbody>
                {rows.map(r => {
                  const d = dirty(r)
                  return (
                    <tr key={r.id} className={`${r.active ? '' : 'bg-gray-100 text-gray-400'} ${d ? 'bg-yellow-50' : ''}`}>
                      <td className="px-1 py-1 border">
                        <input type="number" value={r.sort_order} onChange={e => edit(r.id, { sort_order: Number(e.target.value) })}
                          className="w-14 px-1 py-1 border rounded text-center" />
                      </td>
                      {COLS.map(c => (
                        <td key={c.key} className="px-1 py-1 border align-top">
                          {c.area ? (
                            <textarea value={r[c.key]} onChange={e => edit(r.id, { [c.key]: e.target.value })} rows={2}
                              className={`${c.w} px-1.5 py-1 border rounded resize-y`} />
                          ) : (
                            <input value={r[c.key]} onChange={e => edit(r.id, { [c.key]: e.target.value })}
                              className={`${c.w} px-1.5 py-1 border rounded`} />
                          )}
                          {c.key === 'map_url' && r.map_url && (
                            <a href={r.map_url} target="_blank" rel="noopener noreferrer" className="block text-[10px] text-blue-600 underline mt-0.5">เปิดแผนที่</a>
                          )}
                        </td>
                      ))}
                      <td className="px-1 py-1 border text-center">
                        <input type="checkbox" checked={r.active} onChange={e => edit(r.id, { active: e.target.checked })} className="w-4 h-4" />
                      </td>
                      <td className="px-1 py-1 border whitespace-nowrap">
                        <button type="button" disabled={!d || saving === r.id} onClick={() => save(r)}
                          className="px-2 py-1 rounded bg-green-600 text-white disabled:bg-gray-300">{saving === r.id ? '…' : 'บันทึก'}</button>
                        <button type="button" onClick={() => remove(r)} className="ml-1 px-2 py-1 rounded text-red-600 hover:bg-red-50">ลบ</button>
                      </td>
                    </tr>
                  )
                })}
              </tbody>
            </table>
          </div>
        ))}
    </section>
  )
}

// ── ชื่อรถจัดส่ง (ที่เดียว ทุกหน้าดึงจากที่นี่) ─────────────────────────────────
// เปลี่ยนชื่อรถ แก้ไฟล์นี้ไฟล์เดียว
export const TRUCK_NAMES: Record<number, string> = {
  1: 'CHAMP 4 ฒญ',
  2: 'REVO 3 ฒท',
}

export function truckName(no: number | null | undefined): string {
  return (no != null && TRUCK_NAMES[no]) || `รถ ${no ?? ''}`.trim()
}

// คำที่ใช้ระบุรถในคำสั่งไลน์ เช่น "ตั้งคนขับ CHAMP" (รองรับชื่อเดิม CF01/CF02)
export const TRUCK_ALIASES: Record<number, string[]> = {
  1: ['1', 'cf01', 'champ', 'ฒญ'],
  2: ['2', 'cf02', 'revo', 'ฒท'],
}

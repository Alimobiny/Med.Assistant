import { describe, it, expect } from 'vitest';
import * as XLSX from 'xlsx';
import { arrayBufferToCsv, xlsxToCsv, EMPTY_SHEET_ERROR, READ_ERROR } from '../xlsxToCsv.js';
import { isoOf, isoToJalaliInput } from '../jalaliClient.js';

// «تبدیل اکسل به CSV»: the patients-import Excel conversion. Fixtures are REAL
// workbooks built with SheetJS in-memory (write → read round-trip), with date
// cells written the way Excel itself writes them — an integer day serial plus a
// date number format — never a JS Date (SheetJS's Date→serial writer carries a
// timezone artifact on this machine, which real files don't have).
// 32722 is the date-only serial for 1989-08-02 → Jalali 1368/05/11.

const realJalali = (date) => isoToJalaliInput(isoOf(date)); // exactly what PatientImportModal wires in

const buildXlsx = (aoa, extraCells = {}, { date1904 = false } = {}) => {
  const wb = XLSX.utils.book_new();
  if (date1904) wb.Workbook = { WBProps: { date1904: true } };
  const ws = XLSX.utils.aoa_to_sheet(aoa);
  Object.assign(ws, extraCells);
  XLSX.utils.book_append_sheet(wb, ws, 'Sheet1');
  return XLSX.write(wb, { type: 'array', bookType: 'xlsx' });
};

describe('xlsxToCsv — Excel → CSV for the patients import', () => {
  it('converts the first sheet: header verbatim, Jalali dates, numbers, RFC 4180 quoting, empty cells', () => {
    const buf = buildXlsx(
      [
        ['نام', 'موبایل', 'تاریخ تولد'], // real backend FIELD_ALIASES strings
        ['بیمار', 9123456789, ''],
        ['رضا "کوچک", جون', '', ''],
        ['سطر\nدو', '', ''],
        ['', '', ''], // used-range padding — dropped
      ],
      { C2: { t: 'n', v: 32722, z: 'yyyy-mm-dd' } }
    );
    expect(arrayBufferToCsv(buf, realJalali)).toBe(
      'نام,موبایل,تاریخ تولد\n' +
        'بیمار,9123456789,1368/05/11\n' +
        '"رضا ""کوچک"", جون",,\n' +
        '"سطر\nدو",,'
    );
  });

  it('a date+time serial stays on its own day (the time part is dropped, not rounded up)', () => {
    const buf = buildXlsx([['نام', 'تاریخ تولد'], ['بیمار', '']], {
      B2: { t: 'n', v: 32722.6, z: 'yyyy-mm-dd hh:mm' },
    });
    expect(arrayBufferToCsv(buf, realJalali)).toBe('نام,تاریخ تولد\nبیمار,1368/05/11');
  });

  it('date cells in a date1904 workbook (old Mac Excel) shift by the 1462-day offset', () => {
    const buf = buildXlsx([['نام', 'تاریخ تولد'], ['بیمار', '']], { B2: { t: 'n', v: 32722, z: 'yyyy-mm-dd' } }, { date1904: true });
    // 1904-serial 32722 = 1993-08-03 (SheetJS's own formatter agrees); isoOf keeps this test Jalali-table-free.
    expect(arrayBufferToCsv(buf, isoOf)).toBe('نام,تاریخ تولد\nبیمار,1993-08-03');
  });

  it('the Jalali converter is injected — it receives a clean local Date built from the serial', () => {
    const seen = [];
    const fake = (d) => {
      seen.push(d);
      return `FAKE(${d.getFullYear()}-${d.getMonth() + 1}-${d.getDate()})`;
    };
    const buf = buildXlsx([['نام', 'تاریخ تولد'], ['بیمار', '']], { B2: { t: 'n', v: 32722, z: 'yyyy-mm-dd' } });
    expect(arrayBufferToCsv(buf, fake)).toBe('نام,تاریخ تولد\nبیمار,FAKE(1989-8-2)');
    expect(seen[0] instanceof Date).toBe(true);
  });

  it('strips a stray BOM inside string cells and leaves everything else verbatim', () => {
    const buf = buildXlsx([['نام', 'یادداشت'], ['\uFEFFعلی', ' متن با فاصله ']]);
    expect(arrayBufferToCsv(buf, realJalali)).toBe('نام,یادداشت\nعلی, متن با فاصله ');
  });

  it('only the FIRST sheet is considered — a blank first sheet is an empty-file error even if later sheets have data', () => {
    const wb = XLSX.utils.book_new();
    XLSX.utils.book_append_sheet(wb, XLSX.utils.aoa_to_sheet([['', ''], ['', '']]), 'خالی');
    XLSX.utils.book_append_sheet(wb, XLSX.utils.aoa_to_sheet([['نام'], ['بیمار']]), 'پر');
    const buf = XLSX.write(wb, { type: 'array', bookType: 'xlsx' });
    expect(() => arrayBufferToCsv(buf, realJalali)).toThrow(EMPTY_SHEET_ERROR);
  });

  it('a corrupt workbook is rejected with the Persian read error', () => {
    const corruptZip = new Uint8Array([0x50, 0x4b, 0x03, 0x04, 0x00, 0x01, 0x02, 0x03, 0x04, 0x05]);
    expect(() => arrayBufferToCsv(corruptZip, realJalali)).toThrow(READ_ERROR);
  });

  it('xlsxToCsv reads a real File/Blob and returns the same conversion', async () => {
    const buf = buildXlsx([['نام', 'تاریخ تولد'], ['بیمار', '']], { B2: { t: 'n', v: 32722, z: 'yyyy-mm-dd' } });
    const file = new File([buf], 'patients.xlsx', { type: 'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet' });
    await expect(xlsxToCsv(file, realJalali)).resolves.toBe('نام,تاریخ تولد\nبیمار,1368/05/11');
  });
});

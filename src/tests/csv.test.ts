import { describe, expect, it } from 'vitest';
import { csvCell, toCsv } from '../infra/csv/csv.js';

describe('csv', () => {
  it('quotes cells that contain commas, quotes or line breaks', () => {
    expect(csvCell('plain')).toBe('plain');
    expect(csvCell('a,b')).toBe('"a,b"');
    expect(csvCell('say "hi"')).toBe('"say ""hi"""');
    expect(csvCell('two\nlines')).toBe('"two\nlines"');
  });

  it('neutralizes spreadsheet formulas in text, but not real numbers', () => {
    expect(csvCell('=HYPERLINK("http://evil.test")')).toBe(`"'=HYPERLINK(""http://evil.test"")"`);
    expect(csvCell('+1+1')).toBe("'+1+1");
    expect(csvCell('-2+3')).toBe("'-2+3");
    expect(csvCell('@SUM(A1)')).toBe("'@SUM(A1)");
    expect(csvCell(-5)).toBe('-5');
    expect(csvCell(0)).toBe('0');
  });

  it('writes empty cells for missing values, with a byte order mark and CRLF lines', () => {
    const csv = toCsv(
      ['Name', 'Score'],
      [
        ['Ada', 90],
        ['Bob', null],
      ],
    );
    expect(csv.startsWith('\uFEFF')).toBe(true);
    expect(csv).toBe('\uFEFFName,Score\r\nAda,90\r\nBob,\r\n');
  });
});

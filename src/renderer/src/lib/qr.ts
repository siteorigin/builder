import { encode } from 'uqr';

/**
 * The dark modules of a QR code of `text` as one SVG path, in module units, with the four-module quiet zone a phone's
 * camera needs around it: `size` is the whole square, quiet zone included.
 */
export function qrPath(text: string): { size: number; d: string } {
  const { data, size } = encode(text, { ecc: 'M', border: 4 });
  let d = '';
  data.forEach((row, y) => {
    // Each run of dark modules in a row is one rectangle.
    for (let x = 0; x < size; x++) {
      if (!row[x]) continue;
      let end = x;
      while (end + 1 < size && row[end + 1]) end++;
      d += `M${x} ${y}h${end - x + 1}v1h${-(end - x + 1)}z`;
      x = end;
    }
  });
  return { size, d };
}

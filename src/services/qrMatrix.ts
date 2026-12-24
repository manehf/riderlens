import QRCode from "qrcode";

export type QrSvgMatrix = {
  size: number;
  path: string;
};

/** Encode a string (e.g. share URL) into a single compact SVG path representing
 * every dark QR module in a `0..size` coordinate space. */
export function buildQrSvgPath(value: string): QrSvgMatrix {
  const qr = QRCode.create(value, { errorCorrectionLevel: "M" });
  const size = qr.modules.size;
  const data = qr.modules.data;
  const parts: string[] = [];

  for (let row = 0; row < size; row++) {
    let runStart = -1;
    for (let col = 0; col <= size; col++) {
      const dark = col < size && Boolean(data[row * size + col]);
      if (dark && runStart === -1) {
        runStart = col;
      } else if (!dark && runStart !== -1) {
        const width = col - runStart;
        parts.push(`M${runStart},${row}h${width}v1h-${width}z`);
        runStart = -1;
      }
    }
  }

  return { size, path: parts.join("") };
}

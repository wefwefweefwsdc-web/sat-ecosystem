/**
 * "Investor report": the dashboard as a PNG, or as an A4 PDF to attach to an email.
 *
 * The page is photographed rather than re-typeset - html-to-image clones the dashboard into an
 * SVG and paints it onto a canvas - so the report is exactly what the investor saw, charts and
 * all, and there is no second layout to keep in step with the first. Anything carrying
 * `data-export-hide` (the period switcher, the menus, the "Show table" toggles) is left out.
 *
 * The PDF is written by hand: one JPEG of the whole page as a single image, and one A4 page per
 * slice of it, each page drawing the same image shifted up and clipped to its margins. A PDF
 * library would add a few hundred kilobytes to do what one function does here, and html-to-image
 * itself is only fetched when someone actually exports.
 */

/** A4 portrait in PDF points, with a 24 pt margin on every side. */
const PAGE_WIDTH = 595.28;
const PAGE_HEIGHT = 841.89;
const MARGIN = 24;
const CONTENT_WIDTH = 547.28;
const CONTENT_HEIGHT = 793.89;

/** Enough pixels to stay sharp on paper, few enough that no browser refuses the canvas. */
const MAX_PIXELS = 16e6;

export async function exportInvestorReport(
  el: HTMLElement,
  format: 'pdf' | 'png',
  period: string,
  today: string,
): Promise<void> {
  const { toCanvas } = await import('html-to-image');
  const w = el.offsetWidth;
  const h = el.offsetHeight;
  if (!w || !h) throw new Error('The report has nothing on screen to capture.');

  const canvas = await toCanvas(el, {
    // Twice the CSS pixels for print, scaled down for a page long enough to pass 16 megapixels.
    pixelRatio: Math.min(2, Math.sqrt(MAX_PIXELS / (w * h))),
    // Painted under the page before it is drawn, so the JPEG has white where the page is clear.
    backgroundColor: '#ffffff',
    // The clone hands text nodes to the filter as well, hence the instanceof.
    filter: (node) => !(node instanceof HTMLElement && node.hasAttribute('data-export-hide')),
  });

  const filename = `sat-ecosystem-investor-report-${period}-${today}.${format}`;
  if (format === 'png') {
    const blob = await new Promise<Blob | null>((resolve) => canvas.toBlob(resolve, 'image/png'));
    if (!blob) throw new Error('The browser could not encode the image.');
    download(blob, filename);
    return;
  }

  const jpeg = canvas.toDataURL('image/jpeg', 0.92);
  // A browser that cannot write JPEG silently hands back a PNG, which DCTDecode cannot read.
  if (!jpeg.startsWith('data:image/jpeg')) throw new Error('The browser could not encode a JPEG.');
  const pdf = buildImagePdf(dataUrlBytes(jpeg), canvas.width, canvas.height);
  download(new Blob([pdf], { type: 'application/pdf' }), filename);
}

/**
 * A PDF 1.4 file showing one JPEG across as many A4 portrait pages as its height needs: scaled
 * to the content width, sliced top to bottom. Pure - no DOM - so it can be checked anywhere.
 *
 * Objects: 1 catalog, 2 page tree, 3 the image (stored once), then for page k the page itself
 * (4 + 2k) and its content stream (5 + 2k). Every page names the same image as /Im0, draws it
 * shifted up by k content-heights, and clips it to the margins.
 */
export function buildImagePdf(
  jpeg: Uint8Array,
  widthPx: number,
  heightPx: number,
): Uint8Array<ArrayBuffer> {
  if (!Number.isInteger(widthPx) || widthPx <= 0 || !Number.isInteger(heightPx) || heightPx <= 0) {
    throw new RangeError('The image needs a positive whole number of pixels on each side.');
  }

  const drawW = CONTENT_WIDTH;
  const drawH = (drawW * heightPx) / widthPx;
  // The epsilon keeps an image exactly N pages tall from gaining a blank page to rounding.
  const pages = Math.max(1, Math.ceil(drawH / CONTENT_HEIGHT - 1e-9));

  const encoder = new TextEncoder();
  const parts: Uint8Array[] = [];
  const offsets: number[] = [];
  let size = 0;

  const write = (part: string | Uint8Array): void => {
    const bytes = typeof part === 'string' ? encoder.encode(part) : part;
    parts.push(bytes);
    size += bytes.length;
  };
  const object = (id: number, body: string): void => {
    offsets[id] = size;
    write(`${id} 0 obj\n${body}\nendobj\n`);
  };
  const stream = (id: number, dict: string, data: Uint8Array): void => {
    offsets[id] = size;
    // /Length counts the data alone: not the newline after `stream`, not the one before `endstream`.
    write(`${id} 0 obj\n<< ${dict ? dict + ' ' : ''}/Length ${data.length} >>\nstream\n`);
    write(data);
    write('\nendstream\nendobj\n');
  };

  // The second line is the customary binary comment: it tells transfer tools this is not text.
  write('%PDF-1.4\n');
  write(new Uint8Array([0x25, 0xe2, 0xe3, 0xcf, 0xd3, 0x0a]));

  const pageIds = Array.from({ length: pages }, (_, k) => 4 + 2 * k);
  object(1, '<< /Type /Catalog /Pages 2 0 R >>');
  object(
    2,
    `<< /Type /Pages /Kids [${pageIds.map((id) => `${id} 0 R`).join(' ')}] /Count ${pages} >>`,
  );
  stream(
    3,
    `/Type /XObject /Subtype /Image /Width ${widthPx} /Height ${heightPx} /ColorSpace /DeviceRGB /BitsPerComponent 8 /Filter /DCTDecode`,
    jpeg,
  );

  const box = `${num(MARGIN)} ${num(MARGIN)} ${num(CONTENT_WIDTH)} ${num(CONTENT_HEIGHT)}`;
  for (let k = 0; k < pages; k++) {
    // Page k shows the image shifted up by k content-heights, so its k-th slice sits in the box.
    const y = MARGIN + CONTENT_HEIGHT - drawH + k * CONTENT_HEIGHT;
    const content = encoder.encode(
      `q ${box} re W n q ${num(drawW)} 0 0 ${num(drawH)} ${num(MARGIN)} ${num(y)} cm /Im0 Do Q Q`,
    );
    object(
      4 + 2 * k,
      `<< /Type /Page /Parent 2 0 R /MediaBox [0 0 ${num(PAGE_WIDTH)} ${num(PAGE_HEIGHT)}] ` +
        `/Resources << /XObject << /Im0 3 0 R >> >> /Contents ${5 + 2 * k} 0 R >>`,
    );
    stream(5 + 2 * k, '', content);
  }

  // Every xref entry is exactly 20 bytes, its own line ending included.
  const objects = 3 + 2 * pages;
  const xref = size;
  let table = `xref\n0 ${objects + 1}\n0000000000 65535 f \n`;
  for (let id = 1; id <= objects; id++)
    table += `${String(offsets[id]).padStart(10, '0')} 00000 n \n`;
  write(`${table}trailer\n<< /Size ${objects + 1} /Root 1 0 R >>\nstartxref\n${xref}\n%%EOF\n`);

  const out = new Uint8Array(size);
  let at = 0;
  for (const part of parts) {
    out.set(part, at);
    at += part.length;
  }
  return out;
}

/** A PDF number: at most three decimals, never an exponent, never `-0`. */
function num(value: number): string {
  const rounded = Math.round(value * 1000) / 1000;
  return String(rounded === 0 ? 0 : rounded);
}

function dataUrlBytes(dataUrl: string): Uint8Array {
  const binary = atob(dataUrl.slice(dataUrl.indexOf(',') + 1));
  const bytes = new Uint8Array(binary.length);
  for (let i = 0; i < binary.length; i++) bytes[i] = binary.charCodeAt(i);
  return bytes;
}

function download(blob: Blob, filename: string): void {
  const url = URL.createObjectURL(blob);
  const link = document.createElement('a');
  link.href = url;
  link.download = filename;
  link.style.display = 'none';
  document.body.appendChild(link);
  link.click();
  link.remove();
  // Firefox and Safari start the download after click() has returned; revoking at once can cancel it.
  setTimeout(() => URL.revokeObjectURL(url), 10_000);
}

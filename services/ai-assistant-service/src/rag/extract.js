/**
 * Text extraction with page numbers, so answers can cite "document + page".
 *  - PDF : real pages (unpdf / pdf.js)
 *  - DOCX: pages split on explicit page breaks in word/document.xml
 *  - TXT/MD: pages split on form-feed characters (\f); otherwise one page
 */
import JSZip from 'jszip';

const clean = (t) => t.replace(/\r/g, '').replace(/[ \t]+/g, ' ').replace(/ *\n */g, '\n').replace(/\n{3,}/g, '\n\n').trim();

async function pdfPages(buffer) {
  const { extractText, getDocumentProxy } = await import('unpdf');
  const pdf = await getDocumentProxy(new Uint8Array(buffer));
  const { text } = await extractText(pdf, { mergePages: false });
  return text.map((t, i) => ({ page: i + 1, text: clean(t) }));
}

async function docxPages(buffer) {
  const zip = await JSZip.loadAsync(buffer);
  const xml = await zip.file('word/document.xml')?.async('string');
  if (!xml) throw new Error('Not a valid DOCX file');
  const body = xml.replace(/<w:br [^>]*w:type="page"[^>]*\/>/g, '\f').replace(/<w:lastRenderedPageBreak\/>/g, '\f');
  const text = body
    .replace(/<w:tab\/>/g, '\t')
    .replace(/<\/w:p>/g, '\n')
    .replace(/<[^>]+>/g, '')
    .replace(/&amp;/g, '&').replace(/&lt;/g, '<').replace(/&gt;/g, '>').replace(/&quot;/g, '"').replace(/&apos;/g, "'").replace(/&#8377;/g, '₹');
  return text.split('\f').map((t, i) => ({ page: i + 1, text: clean(t) }));
}

function textPages(buffer) {
  return buffer.toString('utf8').split('\f').map((t, i) => ({ page: i + 1, text: clean(t) }));
}

export async function extractPages(name, buffer) {
  const ext = name.toLowerCase().slice(name.lastIndexOf('.'));
  let pages;
  if (ext === '.pdf') pages = await pdfPages(buffer);
  else if (ext === '.docx') pages = await docxPages(buffer);
  else if (ext === '.txt' || ext === '.md') pages = textPages(buffer);
  else throw new Error(`Unsupported document type: ${ext}`);
  return pages.filter((p) => p.text.length > 0);
}

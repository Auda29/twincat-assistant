import { spawn } from 'node:child_process';
import { win32 } from 'node:path';
import { fileURLToPath } from 'node:url';
import { ProjectDocsError } from './project-docs-store.mjs';

const MiB = 1024 * 1024;
const stdoutLimit = 6 * MiB;
const pngLimit = 3 * MiB;
const pngSignature = Buffer.from('89504e470d0a1a0a', 'hex');
const scriptPath = fileURLToPath(new URL('./project-docs-render-pdf.ps1', import.meta.url));

function renderError(code = 'pdf_render_unavailable', details) {
  const messages = {
    pdf_render_unavailable: 'The PDF page could not be rendered',
    pdf_encrypted: 'The PDF is password-protected',
    pdf_input_limit: 'The PDF exceeds the rendering input limit',
    page_out_of_range: 'The page is outside the PDF page range',
    png_size_limit: 'The rendered PNG exceeds the output limit',
    pdf_render_timeout: 'PDF rendering timed out',
    pdf_render_cancelled: 'PDF rendering was cancelled',
  };
  return Object.assign(new ProjectDocsError(messages[code]), { code, ...details });
}

function runRenderer(pdfBytes, page, maxDimension, signal) {
  return new Promise((resolve, reject) => {
    if (signal.aborted) { reject(signal.reason); return; }
    const executable = win32.join(process.env.SystemRoot || 'C:\\Windows',
      'System32', 'WindowsPowerShell', 'v1.0', 'powershell.exe');
    let child;
    try {
      child = spawn(executable, ['-NoProfile', '-NonInteractive', '-ExecutionPolicy', 'Bypass',
        '-File', scriptPath, '-Page', String(page), '-MaxDimension', String(maxDimension)], {
        windowsHide: true, shell: false, stdio: ['pipe', 'pipe', 'ignore'],
      });
    } catch {
      reject(renderError());
      return;
    }

    let size = 0, failure;
    const output = [];
    const stop = error => {
      if (failure) return;
      failure = error;
      child.kill();
    };
    const onAbort = () => stop(signal.reason);
    signal.addEventListener('abort', onAbort, { once: true });
    child.once('error', () => { failure ??= renderError(); });
    child.stdout.on('error', () => stop(renderError()));
    child.stdin.on('error', error => {
      if (error.code !== 'EPIPE') stop(renderError());
    });
    child.stdout.on('data', chunk => {
      if (failure) return;
      size += chunk.length;
      if (size > stdoutLimit) stop(renderError('png_size_limit'));
      else output.push(chunk);
    });
    child.once('close', code => {
      signal.removeEventListener('abort', onAbort);
      if (failure || code !== 0) { reject(failure ?? renderError()); return; }
      try { resolve(JSON.parse(Buffer.concat(output, size).toString('utf8'))); }
      catch { reject(renderError()); }
    });
    child.stdin.end(pdfBytes);
  });
}

function readPng(result, page, maxDimension) {
  if (result?.ok === false) {
    if (result.code === 'page_out_of_range' && Number.isSafeInteger(result.pageCount) && result.pageCount >= 0)
      throw renderError(result.code, { pageCount: result.pageCount });
    if (['pdf_encrypted', 'pdf_input_limit', 'png_size_limit'].includes(result.code)) throw renderError(result.code);
    throw renderError();
  }
  if (result?.ok !== true || result.page !== page || !Number.isSafeInteger(result.pageCount)
    || result.pageCount < page || result.mimeType !== 'image/png' || typeof result.dataBase64 !== 'string')
    throw renderError();
  const png = Buffer.from(result.dataBase64, 'base64');
  if (png.length > pngLimit) throw renderError('png_size_limit');
  if (png.length < 33 || png.toString('base64') !== result.dataBase64 || !png.subarray(0, 8).equals(pngSignature)
    || png.readUInt32BE(8) !== 13 || png.readUInt32BE(12) !== 0x49484452)
    throw renderError();
  const width = png.readUInt32BE(16), height = png.readUInt32BE(20);
  if (width < 1 || height < 1 || width > maxDimension || height > maxDimension
    || width !== result.width || height !== result.height) throw renderError();
  return { page, pageCount: result.pageCount, width, height, mimeType: 'image/png',
    sizeBytes: png.length, dataBase64: result.dataBase64 };
}

export async function renderPdfPageBytes(pdfBytes, { page = 1, maxDimension = 1536, signal } = {}) {
  if (!Buffer.isBuffer(pdfBytes)) throw new ProjectDocsError('Expected PDF bytes as a Buffer');
  if (pdfBytes.length > 25 * MiB) throw renderError('pdf_input_limit');
  if (!Number.isSafeInteger(page) || page < 1) throw new ProjectDocsError('Invalid PDF page number');
  if (!Number.isInteger(maxDimension) || maxDimension < 256 || maxDimension > 2048)
    throw new ProjectDocsError('Invalid PDF render dimension');
  if (process.platform !== 'win32') throw renderError();

  const timeout = AbortSignal.timeout(15_000);
  const deadline = signal ? AbortSignal.any([signal, timeout]) : timeout;
  for (;;) {
    try {
      const result = await runRenderer(pdfBytes, page, maxDimension, deadline);
      deadline.throwIfAborted();
      return readPng(result, page, maxDimension);
    } catch (error) {
      if (deadline.aborted) throw renderError(deadline.reason === timeout.reason ? 'pdf_render_timeout' : 'pdf_render_cancelled');
      if (error.code !== 'png_size_limit' || maxDimension <= 1024) throw error;
      maxDimension = 1024;
    }
  }
}

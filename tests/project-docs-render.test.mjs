import assert from 'node:assert/strict';
import { randomBytes } from 'node:crypto';
import { link, mkdir, mkdtemp, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import test from 'node:test';
import { fileURLToPath } from 'node:url';
import { Client } from '@modelcontextprotocol/client';
import { StdioClientTransport } from '@modelcontextprotocol/client/stdio';
import { renderPdfPageBytes } from '../src/project-docs-render.mjs';
import { ProjectDocsError } from '../src/project-docs-store.mjs';
import { pdfStream, romanFont, tablePdf } from './fixtures/project-docs.mjs';

const MiB = 1024 * 1024;
const windowsOnly = { skip: process.platform !== 'win32' && 'Windows PDF rendering requires WinRT', timeout: 30_000 };
const invalidPdf = Buffer.from('%PDF-1.7\ntruncated PDF');
const catalog = '<< /Type /Catalog /Pages 2 0 R >>';

function schematicPdf() {
  const contents = '0.1 0.3 0.6 RG 2 w 24 24 m 80 24 l 80 70 l 124 70 l S ';
  return tablePdf([
    catalog, '<< /Type /Pages /Count 2 /Kids [3 0 R 4 0 R] >>',
    '<< /Type /Page /Parent 2 0 R /MediaBox [0 0 320 160] /Resources << /Font << /F1 7 0 R >> >> /Contents 5 0 R >>',
    '<< /Type /Page /Parent 2 0 R /MediaBox [0 0 160 320] /Resources << /Font << /F1 7 0 R >> >> /Contents 6 0 R >>',
    pdfStream(contents + 'BT /F1 12 Tf 24 100 Td (Power supply) Tj ET'),
    pdfStream(contents + 'BT /F1 12 Tf 24 100 Td (Motor control) Tj ET'),
    romanFont,
  ]);
}

function encryptedPdf() {
  // Standard Security Handler values for the test passwords fixture-user and fixture-owner.
  const id = '<3735353236396637613639616438666533643132366661353764636532353932>';
  return tablePdf([
    catalog, '<< /Type /Pages /Count 1 /Kids [3 0 R] >>',
    '<< /Type /Page /Parent 2 0 R /MediaBox [0 0 160 320] /Resources << >> >>',
    '<< /Filter /Standard /V 1 /R 2 /P -4 '
      + '/O <b808eec1af4f505d267712f756ae10835a6150f5a117296d549b2d07ec2d2c00> '
      + '/U <359bc5d4b396c1b3e7bf87d0890fbcc755661abd9f894ecf4cb5023dfab54161> >>',
  ], '/Encrypt 4 0 R /ID [' + id + ' ' + id + ']');
}

function checkPng(data, width, height) {
  const png = Buffer.from(data, 'base64');
  assert.equal(png.subarray(0, 8).toString('hex'), '89504e470d0a1a0a');
  assert.equal(png.subarray(12, 16).toString('ascii'), 'IHDR');
  assert.deepEqual([png.readUInt32BE(16), png.readUInt32BE(20)], [width, height]);
  assert.ok(png.length <= 3 * MiB);
  return png.length;
}

function safeError(code, fields = {}) {
  return error => {
    assert.ok(error instanceof ProjectDocsError);
    assert.equal(error.code, code);
    assert.doesNotMatch(error.message, /[:\\/]/);
    for (const [key, value] of Object.entries(fields)) assert.equal(error[key], value);
    return true;
  };
}

test('Windows renders a proportional PNG for each selected PDF page', windowsOnly, async () => {
  const pdf = schematicPdf();
  for (const [page, width, height] of [[1, 512, 256], [2, 256, 512]]) {
    const { dataBase64, ...metadata } = await renderPdfPageBytes(pdf, { page, maxDimension: 512 });
    const sizeBytes = checkPng(dataBase64, width, height);
    assert.deepEqual(metadata, { page, pageCount: 2, width, height, mimeType: 'image/png', sizeBytes });
  }
  await assert.rejects(renderPdfPageBytes(pdf, { page: 3 }), safeError('page_out_of_range', { pageCount: 2 }));
});

test('Windows retries a PNG that exceeds the byte limit at 1024 pixels', windowsOnly, async () => {
  const pdf = tablePdf([
    catalog, '<< /Type /Pages /Count 1 /Kids [3 0 R] >>',
    '<< /Type /Page /Parent 2 0 R /MediaBox [0 0 1024 1024] /Contents 4 0 R '
      + '/Resources << /XObject << /Im1 5 0 R >> >> >>',
    pdfStream('q 1024 0 0 1024 0 0 cm /Im1 Do Q'),
    pdfStream(randomBytes(2048 * 2048), '', '/Type /XObject /Subtype /Image /ColorSpace /DeviceGray '
      + '/BitsPerComponent 8 /Width 2048 /Height 2048'),
  ]);
  const result = await renderPdfPageBytes(pdf, { maxDimension: 2048 });
  assert.equal(checkPng(result.dataBase64, 1024, 1024), result.sizeBytes);
});

test('Windows sanitizes encrypted and corrupt PDFs, child launch failures and cancellation', windowsOnly, async t => {
  await assert.rejects(renderPdfPageBytes(encryptedPdf()), safeError('pdf_encrypted'));
  await assert.rejects(renderPdfPageBytes(invalidPdf), safeError('pdf_render_unavailable'));
  const controller = new AbortController();
  const rendering = renderPdfPageBytes(schematicPdf(), { signal: controller.signal });
  controller.abort(new Error('Private path: ' + tmpdir()));
  await assert.rejects(rendering, safeError('pdf_render_cancelled'));
  await assert.rejects(renderPdfPageBytes(schematicPdf(), { signal: controller.signal }), safeError('pdf_render_cancelled'));

  const timeout = AbortSignal.timeout;
  const timeoutMock = t.mock.method(AbortSignal, 'timeout', milliseconds => {
    assert.equal(milliseconds, 15_000);
    return timeout(10);
  });
  try { await assert.rejects(renderPdfPageBytes(schematicPdf()), safeError('pdf_render_timeout')); }
  finally { timeoutMock.mock.restore(); }

  const systemRoot = process.env.SystemRoot;
  try {
    process.env.SystemRoot = join(tmpdir(), 'missing-winrt-test-root');
    await assert.rejects(renderPdfPageBytes(schematicPdf()), safeError('pdf_render_unavailable'));
  } finally {
    if (systemRoot === undefined) delete process.env.SystemRoot;
    else process.env.SystemRoot = systemRoot;
  }
});

test('rendering validates buffers, byte size, page number and dimensions before launching Windows', async () => {
  await assert.rejects(renderPdfPageBytes(new Uint8Array(1)), { message: 'Expected PDF bytes as a Buffer' });
  await assert.rejects(renderPdfPageBytes(Buffer.alloc(25 * MiB + 1)), safeError('pdf_input_limit'));
  for (const page of [0, -1, 1.5, '2'])
    await assert.rejects(renderPdfPageBytes(invalidPdf, { page }), { message: 'Invalid PDF page number' });
  for (const maxDimension of [255, 2049, 512.5, '512'])
    await assert.rejects(renderPdfPageBytes(invalidPdf, { maxDimension }), { message: 'Invalid PDF render dimension' });
});

test('stdio render_page returns PNG and metadata, and enforces project file scope', { timeout: 30_000 }, async t => {
  const workspace = await mkdtemp(join(tmpdir(), 'tc-project-render-'));
  let transport, client;
  t.after(async () => {
    try { await client?.close(); }
    finally {
      try { await transport?.close(); }
      finally { await rm(workspace, { recursive: true, force: true }); }
    }
  });
  const config = join(workspace, 'project-docs.json');
  const root = join(workspace, 'documents');
  await mkdir(join(root, 'electrical'), { recursive: true });
  await mkdir(join(root, 'excluded'));
  await writeFile(config, JSON.stringify({ version: 1, folders: [root], exclusions: ['excluded'] }));
  const pdf = schematicPdf();
  const path = 'electrical/schematic.PDF';
  const outside = join(workspace, 'outside.pdf');
  await Promise.all([
    writeFile(join(root, path), pdf), writeFile(outside, pdf), writeFile(join(root, 'excluded/hidden.pdf'), pdf),
    writeFile(join(root, 'wrong.txt'), pdf), writeFile(join(root, 'invalid.pdf'), invalidPdf),
  ]);
  await link(outside, join(root, 'linked.pdf'));

  transport = new StdioClientTransport({
    command: process.execPath, cwd: workspace, stderr: 'inherit',
    args: [fileURLToPath(new URL('../src/project-docs-mcp.mjs', import.meta.url)), config],
  });
  client = new Client({ name: 'project-docs-render-tests', version: '1.0.0' },
    { versionNegotiation: { mode: { pin: '2026-07-28' } } });
  await client.connect(transport);
  const { tools } = await client.listTools();
  const tool = tools.find(item => item.name === 'render_page');
  assert.deepEqual(tool.inputSchema.required, ['path']);
  const call = args => client.callTool({ name: 'render_page', arguments: args });
  const refuse = async args => {
    const result = await call(args);
    assert.equal(result.isError, true);
    assert.deepEqual(result.content, [{ type: 'text', text: JSON.stringify(result.structuredContent) }]);
    assert.ok(result.structuredContent.error);
    assert.doesNotMatch(result.structuredContent.error, /[\\/]/);
    return result.structuredContent;
  };
  for (const args of [
    { path: 'excluded/hidden.pdf' }, { path: 'wrong.txt' }, { path: '../outside.pdf' }, { path: outside },
    { path: 'linked.pdf' }, { path, page: 0 }, { path, page: 10001 }, { path, maxDimension: 2049 },
  ]) await refuse(args);

  if (process.platform !== 'win32') {
    assert.equal((await refuse({ path })).code, 'pdf_render_unavailable');
    return;
  }
  const result = await call({ path, page: 2, maxDimension: 512 });
  assert.equal(result.isError, false);
  const [text, image] = result.content;
  assert.equal(result.content.length, 2);
  assert.equal(text.type, 'text');
  assert.equal(image.type, 'image');
  assert.equal(image.mimeType, 'image/png');
  const sizeBytes = checkPng(image.data, 256, 512);
  assert.deepEqual(JSON.parse(text.text), result.structuredContent);
  assert.deepEqual(result.structuredContent, {
    folderIndex: 0, path, page: 2, pageCount: 2, width: 256, height: 512,
    mimeType: 'image/png', sizeBytes, evidenceLabel: 'project_document_image',
  });
  const outOfRange = await refuse({ path, page: 3 });
  assert.deepEqual([outOfRange.code, outOfRange.pageCount], ['page_out_of_range', 2]);
  assert.equal((await refuse({ path: 'invalid.pdf' })).code, 'pdf_render_unavailable');
});

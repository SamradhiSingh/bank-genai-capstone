import { randomUUID } from 'node:crypto';
import multer from 'multer';
import { BlobServiceClient } from '@azure/storage-blob';
import { createApp, healthRoute, finishApp, listen } from './lib/app.js';
import { requireAuth, requireRole } from './lib/auth.js';
import { createRedis, publish } from './lib/events.js';
import { AppError, badRequest, notFound } from './lib/errors.js';
import { log } from './lib/logger.js';

const PORT = Number(process.env.PORT || 3006);
const CONTAINER = process.env.AZURE_STORAGE_CONTAINER || 'bank-policies';
const MAX_MB = Number(process.env.MAX_UPLOAD_MB || 15);
const TYPES = {
  '.pdf': 'application/pdf',
  '.docx': 'application/vnd.openxmlformats-officedocument.wordprocessingml.document',
  '.txt': 'text/plain; charset=utf-8',
  '.md': 'text/markdown; charset=utf-8',
};

if (!process.env.AZURE_STORAGE_CONNECTION_STRING) {
  log.error('AZURE_STORAGE_CONNECTION_STRING is not set');
  process.exit(1);
}
const blobService = BlobServiceClient.fromConnectionString(process.env.AZURE_STORAGE_CONNECTION_STRING);
const container = blobService.getContainerClient(CONTAINER);
const redis = createRedis(log);
const upload = multer({ storage: multer.memoryStorage(), limits: { fileSize: MAX_MB * 1024 * 1024, files: 1 } });

/** "Fees & Charges (2026).PDF" -> "fees-charges-2026.pdf": safe, stable blob names */
function blobName(original) {
  const dot = original.lastIndexOf('.');
  const ext = (dot >= 0 ? original.slice(dot) : '').toLowerCase();
  const base = (dot >= 0 ? original.slice(0, dot) : original).toLowerCase().normalize('NFKD')
    .replace(/[^a-z0-9]+/g, '-').replace(/^-+|-+$/g, '').slice(0, 80) || 'document';
  return { name: base + ext, ext };
}
const view = (b) => ({
  name: b.name, size: b.properties.contentLength, contentType: b.properties.contentType,
  etag: b.properties.etag, lastModified: b.properties.lastModified, md5: b.properties.contentMD5 ? Buffer.from(b.properties.contentMD5).toString('base64') : undefined,
  uploadedBy: b.metadata?.uploadedby, originalName: b.metadata?.originalname ? decodeURIComponent(b.metadata.originalname) : undefined,
  blobPath: `${CONTAINER}/${b.name}`,
});

const app = createApp();
healthRoute(app, {
  blobStorage: async () => { await container.getProperties(); return `container ${CONTAINER} reachable`; },
  broker: async () => (await redis.ping()) === 'PONG' || 'down',
});
app.use('/documents', requireAuth, requireRole('ADMIN'));

/** Upload (or replace) a document. Replacing changes the ETag, which triggers re-ingestion. */
app.post('/documents', (req, res, next) => upload.single('file')(req, res, (err) => {
  if (err?.code === 'LIMIT_FILE_SIZE') return next(new AppError(413, 'FILE_TOO_LARGE', `Files must be under ${MAX_MB} MB`));
  if (err) return next(badRequest(err.message));
  next();
}), async (req, res) => {
  if (!req.file) throw badRequest('Attach a file in the "file" form field (PDF, DOCX, TXT or MD)');
  const { name, ext } = blobName(req.file.originalname);
  if (!TYPES[ext]) throw badRequest('Only PDF, DOCX, TXT and MD documents are accepted');
  const blob = container.getBlockBlobClient(name);
  const replaced = await blob.exists();
  const r = await blob.uploadData(req.file.buffer, {
    blobHTTPHeaders: { blobContentType: TYPES[ext] },
    metadata: { uploadedby: req.user.id, originalname: encodeURIComponent(req.file.originalname), uploadedat: new Date().toISOString() },
  });
  req.log.info(replaced ? 'document replaced in blob storage' : 'document uploaded to blob storage', { blob: name, size: req.file.size, etag: r.etag });
  // Tell ai-assistant-service a document changed so it can (re-)ingest it
  publish(redis, 'document.uploaded', { eventId: randomUUID(), name, etag: r.etag, uploadedBy: req.user.id }, req.correlationId)
    .catch((e) => req.log.warn('could not publish document event; run POST /ai/ingest manually', { error: e.message }));
  res.status(replaced ? 200 : 201).json({ name, blobPath: `${CONTAINER}/${name}`, size: req.file.size, etag: r.etag, lastModified: r.lastModified, replaced });
});

app.get('/documents', async (req, res) => {
  const items = [];
  for await (const b of container.listBlobsFlat({ includeMetadata: true })) items.push(view(b));
  res.json({ container: CONTAINER, count: items.length, items });
});

app.get('/documents/:name', async (req, res) => {
  const blob = container.getBlobClient(req.params.name);
  if (!(await blob.exists())) throw notFound('No document with that name');
  const d = await blob.download();
  res.setHeader('content-type', d.contentType || 'application/octet-stream');
  res.setHeader('content-disposition', `inline; filename="${req.params.name}"`);
  d.readableStreamBody.pipe(res);
});

app.delete('/documents/:name', async (req, res) => {
  const blob = container.getBlobClient(req.params.name);
  const r = await blob.deleteIfExists();
  if (!r.succeeded) throw notFound('No document with that name');
  req.log.info('document deleted from blob storage', { blob: req.params.name });
  publish(redis, 'document.deleted', { eventId: randomUUID(), name: req.params.name }, req.correlationId).catch(() => {});
  res.json({ deleted: req.params.name });
});

finishApp(app);

for (let i = 1; ; i++) {
  try {
    const r = await container.createIfNotExists();
    log.info(r.succeeded ? 'blob container created' : 'blob container ready', { container: CONTAINER });
    break;
  } catch (e) {
    if (i >= 20) throw e;
    log.warn('blob storage not reachable yet, retrying', { error: e.message });
    await new Promise((r) => setTimeout(r, 2000));
  }
}
listen(app, PORT, log);

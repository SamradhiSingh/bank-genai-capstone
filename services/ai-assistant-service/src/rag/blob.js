import { BlobServiceClient } from '@azure/storage-blob';
import { config } from '../config.js';

let container;
export function blobContainer() {
  if (!container) {
    if (!config.blob.connectionString) throw new Error('AZURE_STORAGE_CONNECTION_STRING is not set');
    container = BlobServiceClient.fromConnectionString(config.blob.connectionString).getContainerClient(config.blob.container);
  }
  return container;
}

/** All blobs in the bank-policies container with the properties ingestion needs */
export async function listBlobs() {
  const out = [];
  for await (const b of blobContainer().listBlobsFlat({ includeMetadata: true })) {
    out.push({
      name: b.name,
      blobPath: `${config.blob.container}/${b.name}`,
      etag: b.properties.etag,
      size: b.properties.contentLength,
      contentType: b.properties.contentType,
      lastModified: b.properties.lastModified,
      uploadedAt: b.metadata?.uploadedat || b.properties.lastModified?.toISOString(),
    });
  }
  return out;
}

export async function downloadBlob(name) {
  return blobContainer().getBlobClient(name).downloadToBuffer();
}

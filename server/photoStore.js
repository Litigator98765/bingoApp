// Where photo files are kept: a private S3 bucket when PHOTOS_BUCKET is set (production; grows
// as needed), otherwise a folder on this computer (development and tests).
// Both have: put(name, bytes), get(name) -> { stream, length } or null if missing, remove(names).
const fs = require('fs');
const path = require('path');

function diskStore(dir) {
  const fileFor = (name) => path.join(dir, name);
  return {
    dir,
    async put(name, bytes) {
      await fs.promises.mkdir(dir, { recursive: true });
      const tmp = fileFor(name + '.tmp');
      await fs.promises.writeFile(tmp, bytes);
      await fs.promises.rename(tmp, fileFor(name));
    },
    async get(name) {
      try {
        const file = await fs.promises.open(fileFor(name));
        return { stream: file.createReadStream(), length: (await file.stat()).size };
      } catch (e) {
        if (e.code === 'ENOENT') return null;
        throw e;
      }
    },
    async remove(names) {
      await Promise.all(names.map((n) => fs.promises.rm(fileFor(n), { force: true })));
    },
  };
}

function s3Store(bucket, client) {
  const { S3Client, PutObjectCommand, GetObjectCommand, DeleteObjectCommand } = require('@aws-sdk/client-s3');
  const s3 = client || new S3Client({
    region: process.env.AWS_REGION,
    // Enough connections for several people scrolling through big goals at once.
    requestHandler: { connectionTimeout: 5000, requestTimeout: 30000, httpsAgent: { keepAlive: true, maxSockets: 200 } },
  });
  return {
    async put(name, bytes) {
      await s3.send(new PutObjectCommand({ Bucket: bucket, Key: name, Body: bytes, ContentType: 'image/jpeg' }));
    },
    async get(name) {
      try {
        const res = await s3.send(new GetObjectCommand({ Bucket: bucket, Key: name }));
        return { stream: res.Body, length: res.ContentLength };
      } catch (e) {
        if (e.name === 'NoSuchKey') return null;
        throw e;
      }
    },
    async remove(names) {
      for (let i = 0; i < names.length; i += 20) {
        await Promise.all(names.slice(i, i + 20).map((Key) => s3.send(new DeleteObjectCommand({ Bucket: bucket, Key }))));
      }
    },
  };
}

function defaultPhotoStore(photosDir) {
  if (photosDir) return diskStore(photosDir);
  if (process.env.PHOTOS_BUCKET) return s3Store(process.env.PHOTOS_BUCKET);
  if (process.env.PHOTOS_DIR) return diskStore(process.env.PHOTOS_DIR);
  return diskStore(process.env.DB_PATH ? path.join(path.dirname(process.env.DB_PATH), 'photos') : 'photos');
}

module.exports = { diskStore, s3Store, defaultPhotoStore };

const {
  PutObjectCommand,
  DeleteObjectCommand,
  GetObjectCommand,
  CopyObjectCommand,
} = require("@aws-sdk/client-s3");
const { getSignedUrl } = require("@aws-sdk/s3-request-presigner");
const { Upload } = require("@aws-sdk/lib-storage");
const fs = require("fs");
const path = require("path");
const { pipeline } = require("stream/promises");
const s3 = require("../config/s3");

const bucket = () => process.env.S3_BUCKET_NAME;

const publicBaseUrl = () =>
  process.env.S3_PUBLIC_URL ||
  `https://${process.env.S3_BUCKET_NAME}.s3.${process.env.AWS_REGION}.amazonaws.com`;

const PUBLIC_CACHE = "public, max-age=31536000, immutable";

// Uploads an in-memory buffer to a PUBLIC key (profile avatars). Returns the public URL.
const uploadBuffer = async (buffer, key, contentType) => {
  await s3.send(
    new PutObjectCommand({
      Bucket: bucket(),
      Key: key,
      Body: buffer,
      ContentType: contentType,
      CacheControl: PUBLIC_CACHE,
    }),
  );
  return `${publicBaseUrl()}/${key}`;
};

// Streams a file from disk to a PUBLIC key. Returns the public URL.
const uploadFile = async (filePath, key, contentType) => {
  const upload = new Upload({
    client: s3,
    params: {
      Bucket: bucket(),
      Key: key,
      Body: fs.createReadStream(filePath),
      ContentType: contentType,
      CacheControl: PUBLIC_CACHE,
    },
  });
  await upload.done();
  return `${publicBaseUrl()}/${key}`;
};

// Uploads a buffer to a PRIVATE key (pending/ and tmp/ are not publicly readable).
// Returns the key.
const uploadPrivateBuffer = async (buffer, key, contentType) => {
  await s3.send(
    new PutObjectCommand({
      Bucket: bucket(),
      Key: key,
      Body: buffer,
      ContentType: contentType,
    }),
  );
  return key;
};

// Streams a file from disk to a PRIVATE key (multipart). Returns the key.
const uploadPrivateFile = async (filePath, key, contentType) => {
  const upload = new Upload({
    client: s3,
    params: {
      Bucket: bucket(),
      Key: key,
      Body: fs.createReadStream(filePath),
      ContentType: contentType,
    },
  });
  await upload.done();
  return key;
};

// Raw (uncompressed) videos waiting for the worker. Private. Returns the key.
const uploadTempBuffer = async (buffer, key, contentType) => {
  const upload = new Upload({
    client: s3,
    params: {
      Bucket: bucket(),
      Key: key,
      Body: buffer,
      ContentType: contentType,
    },
  });
  await upload.done();
  return key;
};

// Streams an S3 object to a local file (no full-file buffering in RAM).
const downloadToFile = async (key, destPath) => {
  const res = await s3.send(
    new GetObjectCommand({ Bucket: bucket(), Key: key }),
  );
  await pipeline(res.Body, fs.createWriteStream(destPath));
};

// Time-limited link to a private object (computed locally, no network call).
const signedGetUrl = (key, expiresInSeconds = 3600) =>
  getSignedUrl(s3, new GetObjectCommand({ Bucket: bucket(), Key: key }), {
    expiresIn: expiresInSeconds,
  });

// Copies a pending/ object to a public uploads/ key. The name gets a random suffix,
// so two concurrent approvals can never share (and delete) each other's files.
// Returns { key, url } of the public copy.
const copyToPublic = async (privateKey, contentType) => {
  const base = privateKey.replace(/^pending\//, "uploads/");
  if (base === privateKey) {
    throw new Error(`Not a pending key: ${privateKey}`);
  }

  const suffix = Math.random().toString(36).slice(2, 8);
  const publicKey = base.replace(/(\.[^./]+)$/, `-${suffix}$1`);

  await s3.send(
    new CopyObjectCommand({
      Bucket: bucket(),
      Key: publicKey,
      CopySource: encodeURI(`${bucket()}/${privateKey}`),
      MetadataDirective: "REPLACE",
      ContentType: contentType,
      CacheControl: PUBLIC_CACHE,
    }),
  );

  return { key: publicKey, url: `${publicBaseUrl()}/${publicKey}` };
};

// Deletes by raw S3 key. Never throws.
const deleteByKey = async (key) => {
  if (!key) return;
  try {
    await s3.send(new DeleteObjectCommand({ Bucket: bucket(), Key: key }));
  } catch (err) {
    console.error("Failed to delete key:", key, err.message);
  }
};

// Deletes a stored file by URL. Handles S3 URLs and legacy local /uploads URLs.
// Never throws: a failed cleanup shouldn't break the user's request.
const deleteByUrl = async (url) => {
  if (!url) return;

  try {
    const base = publicBaseUrl();

    if (url.startsWith(`${base}/`)) {
      await deleteByKey(url.slice(base.length + 1));
      return;
    }

    // Legacy: file stored locally under /uploads
    if (url.includes("uploads/")) {
      const filePath = path.join(
        __dirname,
        "..",
        url.replace(`${process.env.BASE_URL}/`, ""),
      );
      if (fs.existsSync(filePath)) {
        fs.unlinkSync(filePath);
      }
    }
  } catch (err) {
    console.error("Failed to delete file:", url, err.message);
  }
};

// Deletes the file behind a post media item (new items have a key, old ones only a url)
const deleteMedia = (item) =>
  item?.key ? deleteByKey(item.key) : deleteByUrl(item?.url);

// Reads a whole S3 object into memory (images are small after compression)
const getObjectBuffer = async (key) => {
  const res = await s3.send(
    new GetObjectCommand({ Bucket: bucket(), Key: key }),
  );
  return Buffer.from(await res.Body.transformToByteArray());
};

// "https://<bucket>.s3.<region>.amazonaws.com/uploads/images/x.webp" -> "uploads/images/x.webp"
// Returns null for URLs that aren't ours (legacy local files).
const keyFromUrl = (url) => {
  if (!url) return null;
  const base = publicBaseUrl();
  return url.startsWith(`${base}/`) ? url.slice(base.length + 1) : null;
};

module.exports = {
  uploadBuffer,
  uploadFile,
  uploadPrivateBuffer,
  uploadPrivateFile,
  uploadTempBuffer,
  downloadToFile,
  signedGetUrl,
  copyToPublic,
  deleteByKey,
  deleteByUrl,
  deleteMedia,
  getObjectBuffer,
  keyFromUrl,
};

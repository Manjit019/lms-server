import {
  DeleteObjectCommand,
  GetObjectCommand,
  HeadBucketCommand,
  ListObjectsV2Command,
  S3Client,
} from '@aws-sdk/client-s3';
import { Upload } from '@aws-sdk/lib-storage';
import { getSignedUrl } from '@aws-sdk/s3-request-presigner';
import type { Readable } from 'node:stream';

export type StorageService = {
  put(key: string, body: Readable, opts: { contentType: string }): Promise<void>;
  getDownloadUrl(
    key: string,
    opts: { fileName: string; contentType: string; expiresInSeconds: number; inline?: boolean },
  ): Promise<string>;
  delete(key: string): Promise<void>;
  list(
    prefix: string,
    opts: { maxKeys: number; continuationToken?: string },
  ): Promise<{
    objects: { key: string; lastModified: Date }[];
    nextToken?: string;
  }>;
  ping(): Promise<void>;
  read(key: string): Promise<Buffer>;
};

type S3Config = {
  endpoint: string;
  publicEndpoint?: string;
  region: string;
  bucket: string;
  accessKeyId: string;
  secretAccessKey: string;
  forcePathStyle: boolean;
};

const contentDisposition = (name: string, inline = false) => {
  const ascii = name.replace(/[^\x20-\x7e]/g, '_').replace(/["\\]/g, '_');
  return `${inline ? 'inline' : 'attachment'}; filename="${ascii}"; filename*=UTF-8''${encodeURIComponent(name)}`;
};

export function createS3Storage(cfg: S3Config): StorageService {
  const base = {
    region: cfg.region,
    forcePathStyle: cfg.forcePathStyle,
    credentials: {
      accessKeyId: cfg.accessKeyId,
      secretAccessKey: cfg.secretAccessKey,
    },
    requestChecksumCalculation: 'WHEN_REQUIRED' as const,
    responseChecksumValidation: 'WHEN_REQUIRED' as const,
  };

  const client = new S3Client({
    ...base,
    endpoint: cfg.endpoint,
  });

  const signer = cfg.publicEndpoint
    ? new S3Client({ ...base, endpoint: cfg.publicEndpoint })
    : client;

  return {
    async put(key, body, opts) {
      const upload = new Upload({
        client,
        params: {
          Bucket: cfg.bucket,
          Key: key,
          Body: body,
          ContentType: opts.contentType,
        },
      });
      await upload.done();
    },

    getDownloadUrl(key, opts) {
      return getSignedUrl(
        signer,
        new GetObjectCommand({
          Bucket: cfg.bucket,
          Key: key,
          ResponseContentDisposition: contentDisposition(opts.fileName, opts.inline),
          ResponseContentType: opts.contentType,
        }),
        { expiresIn: opts.expiresInSeconds },
      );
    },

    async delete(key) {
      await client.send(new DeleteObjectCommand({ Bucket: cfg.bucket, Key: key }));
    },

    async read(key) {
      const res = await client.send(new GetObjectCommand({ Bucket: cfg.bucket, Key: key }));
      return Buffer.from((await res.Body?.transformToByteArray()) ?? []);
    },

    async list(prefix, opts) {
      const res = await client.send(
        new ListObjectsV2Command({
          Bucket: cfg.bucket,
          Prefix: prefix,
          MaxKeys: opts.maxKeys,
          ContinuationToken: opts.continuationToken,
        }),
      );
      return {
        objects: (res.Contents ?? []).flatMap((o) =>
          o.Key && o.LastModified ? [{ key: o.Key, lastModified: o.LastModified }] : [],
        ),
        nextToken: res.IsTruncated ? res.NextContinuationToken : undefined,
      };
    },

    async ping() {
      await client.send(new HeadBucketCommand({ Bucket: cfg.bucket }));
    },
  };
}

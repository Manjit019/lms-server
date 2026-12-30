import { PutBucketCorsCommand, S3Client } from '@aws-sdk/client-s3';

// pnpm tsx scripts/set-bucket-cors.ts
// Needs: CORS_ENDPOINT (e.g. http://localhost:8333), CORS_ORIGINS (comma separated),
// EGRESS_S3_BUCKET, EGRESS_S3_ACCESS_KEY, EGRESS_S3_SECRET
const endpoint = process.env.CORS_ENDPOINT ?? 'http://localhost:8333';
const bucket = process.env.EGRESS_S3_BUCKET ?? '';
const origins = (process.env.CORS_ORIGINS ?? 'http://localhost:5173').split(',');

const client = new S3Client({
  endpoint,
  region: process.env.EGRESS_S3_REGION ?? 'us-east-1',
  forcePathStyle: true,
  credentials: {
    accessKeyId: process.env.EGRESS_S3_ACCESS_KEY ?? '',
    secretAccessKey: process.env.EGRESS_S3_SECRET ?? '',
  },
});

await client.send(
  new PutBucketCorsCommand({
    Bucket: bucket,
    CORSConfiguration: {
      CORSRules: [
        {
          AllowedMethods: ['GET', 'HEAD'],
          AllowedOrigins: origins,
          AllowedHeaders: ['*'],
          MaxAgeSeconds: 3600,
        },
      ],
    },
  }),
);
console.log('CORS rules set for', bucket);

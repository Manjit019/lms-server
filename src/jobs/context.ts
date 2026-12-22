import { PrismaClient } from '../generated/prisma/client.js';
import { Mailer } from '../infra/mail/mailer.js';
import { StorageService } from '../infra/storage/storage.js';

export type JobLogger = {
  info(obj: object, msg?: string): void;
  warn(obj: object, msg?: string): void;
  error(obj: object, msg?: string): void;
};

export type JobContext = {
  prisma: PrismaClient;
  storage: StorageService;
  mailer: Mailer;
  log: JobLogger;
};

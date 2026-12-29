import { AccessToken, RoomServiceClient, WebhookReceiver } from 'livekit-server-sdk';
import { AppError } from '../../shared/errors/app-error.js';

export type TokenOptions = {
  roomName: string;
  identity: string;
  name: string;
  canPublish: boolean;
  admin: boolean;
  ttlSeconds: number;
  metadata?: string;
};

export type RoomOptions = { maxParticipants: number; emptyTimeoutSeconds: number };

export type LiveWebhook = {
  id: string;
  event: string;
  roomName: string | null;
  identity: string | null;
  at: number; // ms since epoch
};

export interface LiveKitService {
  enabled: boolean;
  url: string;
  createToken(options: TokenOptions): Promise<string>;
  ensureRoom(name: string, options: RoomOptions): Promise<void>;
  deleteRoom(name: string): Promise<void>;
  verifyWebhook(body: string, authorization: string | undefined): Promise<LiveWebhook>;
}

export function createLiveKit(config: {
  url: string;
  apiKey: string;
  apiSecret: string;
}): LiveKitService {
  const rooms = new RoomServiceClient(config.url, config.apiKey, config.apiSecret);
  const receiver = new WebhookReceiver(config.apiKey, config.apiSecret);

  return {
    enabled: true,
    url: config.url,

    async createToken(o) {
      const token = new AccessToken(config.apiKey, config.apiSecret, {
        identity: o.identity,
        name: o.name,
        ttl: o.ttlSeconds,
        metadata: o.metadata,
      });
      token.addGrant({
        roomJoin: true,
        room: o.roomName,
        canPublish: o.canPublish,
        canSubscribe: true,
        canPublishData: true,
        roomAdmin: o.admin,
      });
      return token.toJwt();
    },

    async ensureRoom(name, o) {
      // Creating a room that already exists returns the existing one
      await rooms.createRoom({
        name,
        maxParticipants: o.maxParticipants,
        emptyTimeout: o.emptyTimeoutSeconds,
      });
    },

    async deleteRoom(name) {
      await rooms.deleteRoom(name);
    },

    async verifyWebhook(body, authorization) {
      const event = await receiver.receive(body, authorization);
      const seconds = Number(event.createdAt);
      return {
        id: event.id,
        event: event.event,
        roomName: event.room?.name ?? null,
        identity: event.participant?.identity ?? null,
        at: seconds > 0 ? seconds * 1000 : Date.now(),
      };
    },
  };
}

export function createDisabledLiveKit(): LiveKitService {
  const unavailable = () => {
    throw new AppError(503, 'LIVE_UNAVAILABLE', 'Live classes are not configured on this server');
  };
  return {
    enabled: false,
    url: '',
    createToken: async () => unavailable(),
    ensureRoom: async () => unavailable(),
    deleteRoom: async () => unavailable(),
    verifyWebhook: async () => unavailable(),
  };
}

// For tests: no network, tokens are readable, webhooks are trusted JSON
export type FakeLiveKit = LiveKitService & { rooms: string[]; deleted: string[] };

export function createFakeLiveKit(): FakeLiveKit {
  const rooms: string[] = [];
  const deleted: string[] = [];
  return {
    enabled: true,
    url: 'ws://fake.livekit.test',
    rooms,
    deleted,
    async createToken(o) {
      return `fake.${Buffer.from(JSON.stringify(o)).toString('base64url')}`;
    },
    async ensureRoom(name) {
      rooms.push(name);
    },
    async deleteRoom(name) {
      deleted.push(name);
    },
    async verifyWebhook(body) {
      const event: unknown = JSON.parse(body);

      if (
        !event ||
        typeof event !== 'object' ||
        Array.isArray(event) ||
        typeof (event as Record<string, unknown>).id !== 'string' ||
        typeof (event as Record<string, unknown>).event !== 'string'
      ) {
        throw new Error('Invalid webhook payload');
      }

      return event as LiveWebhook;
    },
  };
}

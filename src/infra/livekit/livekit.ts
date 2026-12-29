//     async verifyWebhook(body) {
//       const event: unknown = JSON.parse(body);

//       if (
//         !event ||
//         typeof event !== 'object' ||
//         Array.isArray(event) ||
//         typeof (event as Record<string, unknown>).id !== 'string' ||
//         typeof (event as Record<string, unknown>).event !== 'string'
//       ) {
//         throw new Error('Invalid webhook payload');
//       }

//       return event as LiveWebhook;
//     },
//   };
// }

import {
  AccessToken,
  DataPacket_Kind,
  EgressClient,
  EgressStatus,
  EncodedFileOutput,
  EncodedFileType,
  RoomServiceClient,
  S3Upload,
  SegmentedFileOutput,
  type TrackSource,
  WebhookReceiver,
} from 'livekit-server-sdk';
import { AppError } from '../../shared/errors/app-error.js';

export type TokenOptions = {
  roomName: string;
  identity: string;
  name: string;
  canPublish: boolean;
  canPublishData: boolean;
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
  egress?: {
    id: string;
    status: string; // STARTING, ACTIVE, ENDING, COMPLETE, FAILED, ABORTED, LIMIT_REACHED
    error: string | null;
    durationSeconds: number | null;
    sizeBytes: number | null;
  };
};

export type ParticipantView = {
  identity: string;
  name: string;
  joinedAt: number; // ms
  handRaisedAt: number | null; // ms, null when the hand is down
  canPublish: boolean;
  canPublishData: boolean;
  tracks: { sid: string; muted: boolean }[];
};

export type ParticipantChange = {
  canPublish?: boolean;
  canPublishData?: boolean;
  handRaisedAt?: number | null;
};

export interface LiveKitService {
  enabled: boolean;
  url: string;
  createToken(options: TokenOptions): Promise<string>;
  ensureRoom(name: string, options: RoomOptions): Promise<void>;
  deleteRoom(name: string): Promise<void>;
  verifyWebhook(body: string, authorization: string | undefined): Promise<LiveWebhook>;
  listParticipants(room: string): Promise<ParticipantView[]>;
  setParticipant(room: string, identity: string, change: ParticipantChange): Promise<void>;
  muteParticipant(room: string, identity: string): Promise<number>; // returns how many tracks were muted
  removeParticipant(room: string, identity: string): Promise<void>;
  sendData(room: string, topic: string, payload: unknown, to?: string[]): Promise<void>;
  recording: boolean; // whether this server can record
  startRecording(room: string, filepath: string): Promise<{ egressId: string }>;
  stopRecording(egressId: string): Promise<void>;
  startStream(room: string, dir: string): Promise<{ egressId: string }>; // HLS segments into `dir`
}

const HAND = 'hand';

export function createLiveKit(config: {
  url: string;
  apiKey: string;
  apiSecret: string;
  recording?: {
    endpoint: string;
    bucket: string;
    accessKey: string;
    secret: string;
    region: string;
  };
}): LiveKitService {
  const rooms = new RoomServiceClient(config.url, config.apiKey, config.apiSecret);
  const receiver = new WebhookReceiver(config.apiKey, config.apiSecret);
  const egress = new EgressClient(config.url, config.apiKey, config.apiSecret);

  const toView = (p: Awaited<ReturnType<RoomServiceClient['getParticipant']>>): ParticipantView => {
    const hand = Number(p.attributes?.[HAND] ?? '');
    return {
      identity: p.identity,
      name: p.name,
      joinedAt: Number(p.joinedAt) * 1000,
      handRaisedAt: Number.isFinite(hand) && hand > 0 ? hand : null,
      canPublish: p.permission?.canPublish ?? false,
      canPublishData: p.permission?.canPublishData ?? false,
      tracks: p.tracks.map((t) => ({ sid: t.sid, muted: t.muted })),
    };
  };

  return {
    enabled: true,
    url: config.url,
    recording: Boolean(config.recording),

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
        canPublishData: o.canPublishData,
        roomAdmin: o.admin,
      });
      return token.toJwt();
    },

    async ensureRoom(name, o) {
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
      const info = event.egressInfo;
      const file = info?.fileResults?.[0];
      return {
        id: event.id,
        event: event.event,
        roomName: event.room?.name ?? info?.roomName ?? null,
        identity: event.participant?.identity ?? null,
        at: seconds > 0 ? seconds * 1000 : Date.now(),
        ...(info && {
          egress: {
            id: info.egressId,
            status: (EgressStatus[info.status] ?? 'UNKNOWN').replace('EGRESS_', ''),
            error: info.error || null,
            durationSeconds: file ? Math.round(Number(file.duration) / 1_000_000_000) : null,
            sizeBytes: file ? Number(file.size) : null,
          },
        }),
      };
    },

    async listParticipants(room) {
      return (await rooms.listParticipants(room)).map(toView);
    },

    async setParticipant(room: string, identity: string, change: ParticipantChange): Promise<void> {
      const options: {
        attributes?: Record<string, string>;
        permission?: {
          canSubscribe: boolean;
          canPublish: boolean;
          canPublishData: boolean;
          canPublishSources: TrackSource[];
        };
      } = {};

      if (change.handRaisedAt !== undefined) {
        options.attributes = {
          [HAND]: change.handRaisedAt === null ? '' : String(change.handRaisedAt),
        };
      }

      if (change.canPublish !== undefined || change.canPublishData !== undefined) {
        const current = await rooms.getParticipant(room, identity);

        options.permission = {
          canSubscribe: true,
          canPublish: change.canPublish ?? current.permission?.canPublish ?? false,
          canPublishData: change.canPublishData ?? current.permission?.canPublishData ?? false,
          canPublishSources: current.permission?.canPublishSources ?? [],
        };
      }

      await rooms.updateParticipant(room, identity, options);
    },
    async muteParticipant(room, identity) {
      const participant = await rooms.getParticipant(room, identity);
      let muted = 0;
      for (const track of participant.tracks) {
        if (track.muted) continue;
        await rooms.mutePublishedTrack(room, identity, track.sid, true);
        muted += 1;
      }
      return muted;
    },

    async removeParticipant(room, identity) {
      await rooms.removeParticipant(room, identity);
    },

    async sendData(room, topic, payload, to) {
      await rooms.sendData(
        room,
        new TextEncoder().encode(JSON.stringify(payload)),
        DataPacket_Kind.RELIABLE,
        { topic, ...(to && { destinationIdentities: to }) },
      );
    },

    async startRecording(room, filepath) {
      const target = config.recording;
      if (!target)
        throw new AppError(
          503,
          'RECORDING_UNAVAILABLE',
          'Recording is not configured on this server',
        );
      const output = new EncodedFileOutput({
        fileType: EncodedFileType.MP4,
        filepath,
        output: {
          case: 's3',
          value: new S3Upload({
            accessKey: target.accessKey,
            secret: target.secret,
            region: target.region,
            endpoint: target.endpoint,
            bucket: target.bucket,
            forcePathStyle: true, // SeaweedFS uses path-style addressing
          }),
        },
      });
      const info = await egress.startRoomCompositeEgress(
        room,
        { file: output },
        { layout: 'speaker' },
      );
      return { egressId: info.egressId };
    },

    async startStream(room, dir) {
      const target = config.recording;
      if (!target)
        throw new AppError(
          503,
          'STREAMING_UNAVAILABLE',
          'Streaming is not configured on this server',
        );
      const segments = new SegmentedFileOutput({
        filenamePrefix: `${dir}/seg`,
        playlistName: 'index.m3u8',
        livePlaylistName: 'live.m3u8', // a sliding window of the last few segments
        segmentDuration: 4,
        output: {
          case: 's3',
          value: new S3Upload({
            accessKey: target.accessKey,
            secret: target.secret,
            region: target.region,
            endpoint: target.endpoint,
            bucket: target.bucket,
            forcePathStyle: true,
          }),
        },
      });
      const info = await egress.startRoomCompositeEgress(room, { segments }, { layout: 'speaker' });
      return { egressId: info.egressId };
    },

    async stopRecording(egressId) {
      await egress.stopEgress(egressId);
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
    recording: false,
    createToken: async () => unavailable(),
    ensureRoom: async () => unavailable(),
    deleteRoom: async () => unavailable(),
    verifyWebhook: async () => unavailable(),
    listParticipants: async () => unavailable(),
    setParticipant: async () => unavailable(),
    muteParticipant: async () => unavailable(),
    removeParticipant: async () => unavailable(),
    sendData: async () => unavailable(),
    startRecording: async () => unavailable(),
    stopRecording: async () => unavailable(),
    startStream: async () => unavailable(),
  };
}

// For tests: no network. Tokens are readable, webhooks are trusted JSON, and the room's
// participants are whatever the test adds.
export type FakeLiveKit = LiveKitService & {
  rooms: string[];
  deleted: string[];
  removed: string[];
  muted: string[];
  sent: { room: string; topic: string; payload: unknown; to?: string[] }[];
  participants: Map<string, ParticipantView[]>;
  addParticipant(room: string, identity: string, name: string): void;
  recordings: { room: string; filepath: string; egressId: string }[];
  stopped: string[];
  streams: { room: string; dir: string; egressId: string }[];
};

export function createFakeLiveKit(): FakeLiveKit {
  const participants = new Map<string, ParticipantView[]>();
  const find = (room: string, identity: string) =>
    participants.get(room)?.find((p) => p.identity === identity);

  const fake: FakeLiveKit = {
    enabled: true,
    url: 'ws://fake.livekit.test',
    rooms: [],
    deleted: [],
    removed: [],
    muted: [],
    sent: [],
    participants,
    recording: true,
    recordings: [],
    stopped: [],
    streams: [],
    addParticipant(room, identity, name) {
      const list = participants.get(room) ?? [];
      list.push({
        identity,
        name,
        joinedAt: Date.now(),
        handRaisedAt: null,
        canPublish: false,
        canPublishData: true,
        tracks: [{ sid: `TR_${identity}`, muted: false }],
      });
      participants.set(room, list);
    },
    async createToken(o) {
      return `fake.${Buffer.from(JSON.stringify(o)).toString('base64url')}`;
    },
    async ensureRoom(name) {
      fake.rooms.push(name);
    },
    async deleteRoom(name) {
      fake.deleted.push(name);
    },
    async verifyWebhook(body) {
      return JSON.parse(body) as LiveWebhook;
    },
    async listParticipants(room) {
      return (participants.get(room) ?? []).map((p) => ({ ...p, tracks: [...p.tracks] }));
    },
    async setParticipant(room, identity, change) {
      const p = find(room, identity);
      if (!p) return;
      if (change.canPublish !== undefined) p.canPublish = change.canPublish;
      if (change.canPublishData !== undefined) p.canPublishData = change.canPublishData;
      if (change.handRaisedAt !== undefined) p.handRaisedAt = change.handRaisedAt;
    },

    async muteParticipant(room, identity) {
      const p = find(room, identity);
      if (!p) return 0;
      const open = p.tracks.filter((t) => !t.muted);
      for (const t of open) t.muted = true;
      fake.muted.push(identity);
      return open.length;
    },
    async removeParticipant(room, identity) {
      fake.removed.push(identity);
      participants.set(
        room,
        (participants.get(room) ?? []).filter((p) => p.identity !== identity),
      );
    },
    async sendData(room, topic, payload, to) {
      fake.sent.push({ room, topic, payload, to });
    },

    async startRecording(room, filepath) {
      const egressId = `EG_${fake.recordings.length + 1}_${Math.random().toString(36).slice(2, 8)}`;
      fake.recordings.push({ room, filepath, egressId });
      return { egressId };
    },
    async stopRecording(egressId) {
      fake.stopped.push(egressId);
    },
    async startStream(room, dir) {
      const egressId = `EG_STREAM_${fake.streams.length + 1}_${Math.random().toString(36).slice(2, 8)}`;
      fake.streams.push({ room, dir, egressId });
      return { egressId };
    },
  };
  return fake;
}

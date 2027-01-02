/**
 * The two boundaries a radio room crosses, faked for the tests that exercise it:
 * LiveKit (a radio room must create no ingress: `ingressRequests` proves it, and
 * `deletedIngresses` shows a legacy one going) and the upstream probe of a station's stream. Installed once per process and active only between `on()` and `off()`:
 * the suite shares one process and other files use the real ones.
 *
 * Import this module BEFORE the code under test.
 */

import { Readable } from 'node:stream';
import { mock } from 'bun:test';
import * as realLiveKit from '../utils/livekit';
import * as realUpstream from '../utils/safeUpstreamFetch';

let active = false;
const realEnsure = realLiveKit.ensureLiveKitRoomForRoom;
const realCreateIngress = realLiveKit.createRoomUrlIngress;
const realDeleteIngress = realLiveKit.deleteIngress;
const realDeleteRoom = realLiveKit.deleteLiveKitRoomForRoom;
const realFetch = realUpstream.fetchUpstreamFollowingRedirects;

export const radioFakes = {
  /** Ingress creations, in order. */
  ingressRequests: [] as Array<{ roomId: string; url: string }>,
  deletedIngresses: [] as string[],
  running: new Set<string>(),
  /** What the station's server answers the probe with. */
  upstream: { statusCode: 200, contentType: 'audio/mpeg' } as {
    statusCode: number;
    contentType: string;
    /** What the station sends; a relayed stream passes these bytes through. */
    chunks?: Buffer[];
    /** Or a stream the test controls (slow, endless). */
    body?: Readable;
  },
  counter: 0,
  on() {
    active = true;
  },
  off() {
    active = false;
  },
  reset() {
    this.ingressRequests.length = 0;
    this.deletedIngresses.length = 0;
    this.running.clear();
    this.upstream = { statusCode: 200, contentType: 'audio/mpeg' };
  },
};

mock.module('../utils/livekit', () => ({
  ...realLiveKit,
  ensureLiveKitRoomForRoom: async (...args: Parameters<typeof realEnsure>) =>
    active ? undefined : realEnsure(...args),
  createRoomUrlIngress: async (roomId: string, url: string) => {
    if (!active) return realCreateIngress(roomId, url);
    radioFakes.ingressRequests.push({ roomId, url });
    radioFakes.counter += 1;
    const ingressId = `ingress-${radioFakes.counter}`;
    radioFakes.running.add(ingressId);
    return { ingressId } as Awaited<ReturnType<typeof realCreateIngress>>;
  },
  deleteIngress: async (ingressId: string) => {
    if (!active) return realDeleteIngress(ingressId);
    radioFakes.deletedIngresses.push(ingressId);
    radioFakes.running.delete(ingressId);
  },
  deleteLiveKitRoomForRoom: async (roomId: string) => (active ? undefined : realDeleteRoom(roomId)),
}));

mock.module('../utils/safeUpstreamFetch', () => ({
  ...realUpstream,
  fetchUpstreamFollowingRedirects: async (...args: Parameters<typeof realFetch>) => {
    if (!active) return realFetch(...args);
    const { statusCode, contentType, chunks, body } = radioFakes.upstream;
    const headers = { 'content-type': contentType };
    const source = body ?? (chunks ? Readable.from(chunks) : undefined);
    const response = source
      ? Object.assign(source, { statusCode, headers })
      : { statusCode, headers, destroy: () => {} };
    return { response, finalUrl: String(args[0]) } as Awaited<ReturnType<typeof realFetch>>;
  },
}));

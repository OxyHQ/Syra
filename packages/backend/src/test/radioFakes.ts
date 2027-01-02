/**
 * The two boundaries a radio room crosses, faked for the tests that exercise it:
 * LiveKit (ingress create/delete/status: an `https:` station must create none, and
 * `ingressRequests` proves it) and the upstream probe of a station's stream. Installed once per process and active only between `on()` and `off()`:
 * the suite shares one process and other files use the real ones.
 *
 * Import this module BEFORE the code under test.
 */

import { mock } from 'bun:test';
import * as realLiveKit from '../utils/livekit';
import * as realUpstream from '../utils/safeUpstreamFetch';

let active = false;
const realEnsure = realLiveKit.ensureLiveKitRoomForRoom;
const realCreateIngress = realLiveKit.createRoomUrlIngress;
const realDeleteIngress = realLiveKit.deleteIngress;
const realDeleteRoom = realLiveKit.deleteLiveKitRoomForRoom;
const realIsRunning = realLiveKit.isIngressRunning;
const realFetch = realUpstream.fetchUpstreamFollowingRedirects;

export const radioFakes = {
  /** Ingress creations, in order. */
  ingressRequests: [] as Array<{ roomId: string; url: string }>,
  deletedIngresses: [] as string[],
  /** Ingresses LiveKit reports as taking audio in; `dropAll()` ends them. */
  running: new Set<string>(),
  /** Make LiveKit's status API fail, as an outage does. */
  livekitDown: false,
  /** What the station's server answers the probe with. */
  upstream: { statusCode: 200, contentType: 'audio/mpeg' },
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
    this.livekitDown = false;
  },
  /** Every ingress ends on LiveKit's side. */
  dropAll() {
    this.running.clear();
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
  isIngressRunning: async (ingressId: string) => {
    if (!active) return realIsRunning(ingressId);
    if (radioFakes.livekitDown) throw new Error('livekit unreachable');
    return radioFakes.running.has(ingressId);
  },
}));

mock.module('../utils/safeUpstreamFetch', () => ({
  ...realUpstream,
  fetchUpstreamFollowingRedirects: async (...args: Parameters<typeof realFetch>) => {
    if (!active) return realFetch(...args);
    return {
      response: {
        statusCode: radioFakes.upstream.statusCode,
        headers: { 'content-type': radioFakes.upstream.contentType },
        destroy: () => {},
      },
      finalUrl: String(args[0]),
    };
  },
}));

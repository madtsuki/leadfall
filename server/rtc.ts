import type { Lane } from '../src/net/lanes';
import type { Udp } from './config';
import type { Log } from './log';

interface Signal {
  type?: string;
  sdp?: string;
  candidate?: string;
  mid?: string;
}
type Lib = typeof import('node-datachannel');
/** Opens UDP to one player. */
export type OpenRtc = (...to: Parameters<typeof open> extends [Lib, Udp, ...infer R] ? R : never) => Rtc;
export type Rtc = ReturnType<typeof open>;

/** UDP to browsers, through WebRTC. Every player shares one port. Null when it is off, or can't be used here. */
export async function readyRtc(udp: Udp | null, log: Log): Promise<OpenRtc | null> {
  if (!udp) return null;
  try {
    const lib = await import('node-datachannel');
    return (...to) => open(lib, udp, ...to);
  } catch (error) {
    log.warn('udp unavailable, using WebSocket only', { error });
    return null;
  }
}

function open(
  lib: Lib,
  { port, ip }: Udp,
  say: (s: Signal) => void,
  hear: (b: Uint8Array) => void,
  opened: (lane: Lane) => void,
  closed: (lane: Lane) => void,
) {
  const pc = new lib.PeerConnection('player', {
    iceServers: [],
    enableIceUdpMux: true,
    portRangeBegin: port,
    portRangeEnd: port,
    maxMessageSize: 16384,
  });
  pc.onLocalDescription((sdp, type) => say({ sdp: strip(sdp, ip), type }));
  pc.onLocalCandidate((candidate, mid) => {
    const c = address(candidate, ip);
    if (c) say({ candidate: c, mid });
  });
  const ch = pc.createDataChannel('game', { unordered: true, maxRetransmits: 0 });
  let up = false;
  const lane: Lane = {
    first: true,
    open: () => up,
    waiting: () => 0,
    send: b => {
      try {
        // Behind already: this one would only make the next later.
        if (ch.bufferedAmount() < 8000) ch.sendMessageBinary(b);
      } catch {
        up = false;
      }
    },
  };
  ch.onOpen(() => {
    up = true;
    opened(lane);
  });
  ch.onMessage(m => {
    if (typeof m === 'string') return;
    hear(m instanceof ArrayBuffer ? new Uint8Array(m) : new Uint8Array(m.buffer, m.byteOffset, m.byteLength));
  });
  const end = () => {
    if (up) closed(lane);
    up = false;
  };
  ch.onClosed(end);
  ch.onError(end);
  pc.onStateChange(s => (s === 'failed' || s === 'closed' || s === 'disconnected') && end());
  return {
    signal(s: Signal) {
      try {
        if (typeof s.sdp === 'string' && s.type === 'answer') pc.setRemoteDescription(s.sdp, 'answer');
        else if (typeof s.candidate === 'string' && s.candidate)
          pc.addRemoteCandidate(s.candidate, s.mid ?? '0');
      } catch {
        /* a bad one only means this player stays on WebSocket */
      }
    },
    close() {
      end();
      try {
        ch.close();
        pc.close();
      } catch {
        /* already gone */
      }
    },
  };
}

/** Candidates are sent one by one, each with the address players can really reach. */
const strip = (sdp: string, ip: string) =>
  sdp
    .split('\r\n')
    .flatMap(l => {
      if (!l.startsWith('a=candidate')) return l;
      const c = address(l.slice(2), ip);
      return c ? `a=${c}` : [];
    })
    .join('\r\n');
function address(c: string, ip: string) {
  if (!ip) return c;
  const part = c.split(' ');
  if (part[7] !== 'host' || part[4].includes(':')) return null;
  part[4] = ip;
  return part.join(' ');
}

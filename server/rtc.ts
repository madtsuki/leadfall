import type { Lane } from '../src/net/lanes';

interface Signal {
  type?: string;
  sdp?: string;
  candidate?: string;
  mid?: string;
}
type Lib = typeof import('node-datachannel');
let lib: Lib | null = null;

/** UDP to browsers, through WebRTC. Every player shares one port. Off unless UDP_PORT is set. */
const PORT = Number(process.env.UDP_PORT) || 0,
  /** The address players reach this machine at, when it doesn't know that itself. Most cloud machines don't. */
  IP = process.env.UDP_IP ?? '';

export async function readyRtc() {
  if (!PORT) return false;
  try {
    lib = await import('node-datachannel');
    return true;
  } catch (e) {
    console.error('UDP is not available here, using WebSocket only.', e);
    return false;
  }
}

export function openRtc(
  say: (s: Signal) => void,
  hear: (b: Uint8Array) => void,
  opened: (lane: Lane) => void,
  closed: (lane: Lane) => void,
) {
  if (!lib) return null;
  const pc = new lib.PeerConnection('player', {
    iceServers: [],
    enableIceUdpMux: true,
    portRangeBegin: PORT,
    portRangeEnd: PORT,
    maxMessageSize: 16384,
  });
  pc.onLocalDescription((sdp, type) => say({ sdp: strip(sdp), type }));
  pc.onLocalCandidate((candidate, mid) => {
    const c = address(candidate);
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
const strip = (sdp: string) =>
  IP
    ? sdp
        .split('\r\n')
        .filter(l => !l.startsWith('a=candidate') || address(l.slice(2)))
        .map(l => (l.startsWith('a=candidate') ? `a=${address(l.slice(2))}` : l))
        .join('\r\n')
    : sdp;
function address(c: string) {
  if (!IP) return c;
  const part = c.split(' ');
  if (part[7] !== 'host' || part[4].includes(':')) return null;
  part[4] = IP;
  return part.join(' ');
}

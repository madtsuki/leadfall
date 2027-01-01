/** Packs numbers into as few bits as they need. Lowest bit first. */
export class Writer {
  bytes = new Uint8Array(256);
  bits = 0;

  private room(n: number) {
    const need = ((this.bits + n + 7) >> 3) + 4;
    if (need <= this.bytes.length) return;
    const more = new Uint8Array(Math.max(need, this.bytes.length * 2));
    more.set(this.bytes);
    this.bytes = more;
  }
  /** Up to 32 bits of a whole number that isn't negative. */
  u(v: number, n: number) {
    this.room(n);
    let left = n,
      from = v >>> 0;
    while (left > 0) {
      const at = this.bits & 7,
        take = Math.min(8 - at, left);
      this.bytes[this.bits >> 3] |= (from & ((1 << take) - 1)) << at;
      from = take === 32 ? 0 : from >>> take;
      this.bits += take;
      left -= take;
    }
    return this;
  }
  flag(v: boolean) {
    this.u(v ? 1 : 0, 1);
    return v;
  }
  /** Small numbers in few bits, any size up to 32 bits: groups of `n` bits, each saying whether more follow. */
  v(v: number, n = 4) {
    v >>>= 0;
    const top = 2 ** n;
    while (v >= top) {
      this.u((v % top) + top, n + 1);
      v = Math.floor(v / top);
    }
    return this.u(v, n + 1);
  }
  /** The same for numbers either side of zero. */
  s(v: number, n = 4) {
    return this.v(v < 0 ? -v * 2 - 1 : v * 2, n);
  }
  f(v: number) {
    F[0] = v;
    return this.u(U[0], 32);
  }
  /** Copies in what another writer holds. */
  add(o: Writer) {
    let left = o.bits,
      i = 0;
    for (; left >= 8; left -= 8) this.u(o.bytes[i++], 8);
    if (left) this.u(o.bytes[i], left);
    return this;
  }
  /** A copy of what was written, padded to whole bytes. */
  done() {
    return this.bytes.slice(0, (this.bits + 7) >> 3);
  }
  clear() {
    this.bytes.fill(0, 0, (this.bits + 7) >> 3);
    this.bits = 0;
    return this;
  }
}

const F = new Float32Array(1),
  U = new Uint32Array(F.buffer);

/** Reads what a Writer wrote. Running off the end throws, so a damaged message is dropped whole. */
export class Reader {
  at = 0;
  constructor(private bytes: Uint8Array) {}
  u(n: number) {
    if (this.at + n > this.bytes.length * 8) throw new RangeError('message ends early');
    let out = 0,
      got = 0;
    while (got < n) {
      const off = this.at & 7,
        take = Math.min(8 - off, n - got);
      out += ((this.bytes[this.at >> 3] >> off) & ((1 << take) - 1)) * 2 ** got;
      got += take;
      this.at += take;
    }
    return out;
  }
  flag() {
    return this.u(1) === 1;
  }
  v(n = 4) {
    const top = 2 ** n;
    let out = 0;
    for (let k = 1; ; k *= top) {
      const g = this.u(n + 1);
      out += (g % top) * k;
      if (g < top) return out;
      if (k > 2 ** 32) throw new RangeError('number too long');
    }
  }
  s(n = 4) {
    const v = this.v(n);
    return v % 2 ? -(v + 1) / 2 : v / 2;
  }
  f() {
    U[0] = this.u(32);
    return F[0];
  }
}

/** Full number for one sent as its lowest bits, given a recent one. */
export const unwrap = (low: number, near: number, bits: number) => {
  const n = 2 ** bits,
    d = (((low - near) % n) + n) % n;
  return near + (d >= n / 2 ? d - n : d);
};

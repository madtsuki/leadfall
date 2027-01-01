/** Counts things by name, such as connections by address, and forgets names that are back at none. */
export class Tally {
  private counts = new Map<string, number>();
  of(name: string) {
    return this.counts.get(name) ?? 0;
  }
  add(name: string) {
    this.counts.set(name, this.of(name) + 1);
  }
  drop(name: string) {
    const left = this.of(name) - 1;
    if (left > 0) this.counts.set(name, left);
    else this.counts.delete(name);
  }
}

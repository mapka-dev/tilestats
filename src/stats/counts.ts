import type { Counts } from "../types.ts";

export type CountsJSON = Counts;

export class ZoomCounts {
  private total = 0;
  private readonly byZoom = new Map<number, number>();

  private readonly zoomed: boolean;

  constructor(zoomed: boolean) {
    this.zoomed = zoomed;
  }

  add(zooms: readonly number[] | null): void {
    if (!this.zoomed) {
      this.total += zooms === null ? 1 : zooms.length;
      return;
    }
    if (zooms === null) {
      throw new TypeError("A zoomed count needs the zooms of the tile");
    }
    for (const zoom of zooms) {
      this.byZoom.set(zoom, (this.byZoom.get(zoom) ?? 0) + 1);
    }
  }

  merge(other: ZoomCounts): void {
    this.total += other.total;
    for (const [zoom, n] of other.byZoom) {
      this.byZoom.set(zoom, (this.byZoom.get(zoom) ?? 0) + n);
    }
  }

  toJSON(): CountsJSON {
    // Integer-like keys enumerate in ascending order.
    return this.zoomed ? Object.fromEntries(this.byZoom) : this.total;
  }

  static fromJSON(json: CountsJSON, zoomed: boolean): ZoomCounts {
    const counts = new ZoomCounts(zoomed);
    if (typeof json === "number") {
      counts.total = json;
    } else {
      for (const [zoom, n] of Object.entries(json)) {
        counts.byZoom.set(Number(zoom), n);
      }
    }
    return counts;
  }
}

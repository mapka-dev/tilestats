export type CountsJSON = number | Record<string, number>;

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

  static fromJSON(json: unknown, zoomed: boolean): ZoomCounts {
    const counts = new ZoomCounts(zoomed);
    if (!zoomed) {
      counts.total = asCount(json, "count");
      return counts;
    }
    if (!isRecord(json)) {
      throw new TypeError("A zoomed count must be a record keyed by zoom");
    }
    for (const [zoom, n] of Object.entries(json)) {
      if (!/^(0|[1-9]\d*)$/.test(zoom)) {
        throw new TypeError(`Zoom must be a non-negative integer, got ${zoom}`);
      }
      counts.byZoom.set(Number(zoom), asCount(n, `count of zoom ${zoom}`));
    }
    return counts;
  }
}

export function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === "object" && value !== null && !Array.isArray(value);
}

export function asCount(value: unknown, what: string): number {
  if (typeof value !== "number" || !Number.isSafeInteger(value) || value < 0) {
    throw new TypeError(`The ${what} must be a non-negative integer, got ${String(value)}`);
  }
  return value;
}

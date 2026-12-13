// 아공간의 축 계산(v3.3 Wiki). 파일·네트워크를 모르는 순수 코드.
// 빈 칸은 저장하지 않고 요소마다 좌표만 갖는다 — 축이 몇 개든, 칸 수가 얼마든 쓴 만큼만 자리를 차지한다.
// 좌표는 끝의 0을 뗀 모양으로 다룬다([1,0,0] = [1]). 그래서 축을 늘려도 있던 좌표가 하나도 바뀌지 않는다.

/** 끝의 0을 뗀 좌표. 번호는 0 이상 정수. */
export type Coord = readonly number[];
/** 축 번호 → 고를 값들. 여러 축은 모두 맞아야 한다(한 축이면 슬라이스, 여럿이면 다이스). */
export type Where = ReadonlyMap<number, ReadonlySet<number>>;

const VALUE_LIMIT = 2 ** 31;

/** 바깥에서 온 값을 좌표로. 축보다 길거나 이상한 값이 있으면 null. */
export function parseCoord(x: unknown, dims: number): Coord | null {
  if (!Array.isArray(x) || x.length > dims) return null;
  if (!x.every((n) => Number.isSafeInteger(n) && n >= 0 && n < VALUE_LIMIT)) return null;
  return trim(x as number[]);
}

function trim(at: readonly number[]): number[] {
  let n = at.length;
  while (n > 0 && at[n - 1] === 0) n--;
  return at.slice(0, n);
}

const keyOf = (at: readonly number[]): string => trim(at).join(",");
const valueAt = (at: readonly number[], axis: number): number => at[axis] ?? 0;

export interface Group<T> { at: number[]; items: T[] }
export interface Neighbors<T> { axis: number; items: T[]; empty: number[] }

export class Cube<T extends { uuid: string; at: Coord }> {
  private cells = new Map<string, T>(); // 좌표 → 요소(한 번에 찾기)
  private places = new Map<string, string>(); // uuid → 좌표

  constructor(private n: number) {}

  get dims(): number { return this.n; }
  get size(): number { return this.cells.size; }

  /** 축 늘리기. 줄이면 다른 칸들이 한 칸으로 겹칠 수 있어 거절한다. */
  extend(dims: number): boolean {
    if (!Number.isSafeInteger(dims) || dims < this.n) return false;
    this.n = dims;
    return true;
  }

  get(at: readonly number[]): T | undefined {
    return this.cells.get(keyOf(at));
  }

  /** 그 칸이 이미 찼거나 같은 요소가 있으면 false. */
  add(item: T): boolean {
    const key = keyOf(item.at);
    if (this.cells.has(key) || this.places.has(item.uuid)) return false;
    this.cells.set(key, item);
    this.places.set(item.uuid, key);
    return true;
  }

  remove(uuid: string): void {
    const key = this.places.get(uuid);
    if (key === undefined) return;
    this.places.delete(uuid);
    this.cells.delete(key);
  }

  /** 요소를 새 내용(좌표 포함)으로 바꾼다. 다른 요소가 있는 칸이면 false이고 그대로 남는다. */
  move(uuid: string, to: T): boolean {
    const other = this.cells.get(keyOf(to.at));
    if (!this.places.has(uuid) || (other && other.uuid !== uuid)) return false;
    this.remove(uuid);
    return this.add(to);
  }

  /** 슬라이스·다이스. 조건이 없으면 전부. */
  select(where: Where): T[] {
    const conds = [...where];
    return [...this.cells.values()].filter((i) => conds.every(([axis, values]) => values.has(valueAt(i.at, axis))));
  }

  /** 롤업: axes만 남기고 나머지 축을 접는다. 묶음은 번호 순서. where를 더하며 부르면 드릴다운. */
  group(axes: readonly number[], where: Where): Group<T>[] {
    const out = new Map<string, Group<T>>();
    for (const i of this.select(where)) {
      const at = axes.map((a) => valueAt(i.at, a));
      const key = at.join(",");
      const g = out.get(key);
      if (g) g.items.push(i);
      else out.set(key, { at, items: [i] });
    }
    return [...out.values()].sort((a, b) => {
      for (let k = 0; k < a.at.length; k++) if (a.at[k] !== b.at[k]) return a.at[k] - b.at[k];
      return 0;
    });
  }

  /** 축마다 그 축의 값만 다른 칸들. sizes[축] = 그 축에 쓰인 값의 개수(빈 칸을 알려 주는 범위). */
  neighbors(at: readonly number[], sizes: readonly number[]): Neighbors<T>[] {
    return sizes.slice(0, this.n).map((size, axis) => {
      const items: T[] = [], empty: number[] = [];
      const cell = Array.from({ length: Math.max(at.length, axis + 1) }, (_, k) => valueAt(at, k));
      for (let v = 0; v < size; v++) {
        if (v === valueAt(at, axis)) continue;
        cell[axis] = v;
        const found = this.get(cell);
        if (found) items.push(found);
        else empty.push(v);
      }
      return { axis, items, empty };
    });
  }
}

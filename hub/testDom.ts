// 시험용 DOM 흉내(화면 코드가 쓰는 만큼만). 새 UI의 Wiki 화면과 브라우저 뷰어의 시험이 함께 쓴다. 배포물에는 들어가지 않는다.
export class Node {
  parent: Element | null = null;
  constructor(public data = "") {}
  get textContent(): string { return this.data; }
  get parentElement(): Element | null { return this.parent; }
  remove(): void { if (this.parent) this.parent.childNodes.splice(this.parent.childNodes.indexOf(this), 1); this.parent = null; }
  replaceWith(...nodes: Node[]): void {
    const p = this.parent;
    if (!p) return;
    for (const n of nodes) p.insertBefore(n, this);
    this.remove();
  }
  after(...nodes: Node[]): void {
    const p = this.parent;
    if (!p) return;
    const next = p.childNodes[p.childNodes.indexOf(this) + 1] ?? null;
    for (const n of nodes) p.insertBefore(n, next);
  }
}
export class Element extends Node {
  childNodes: Node[] = [];
  className = ""; value = ""; type = ""; title = ""; placeholder = ""; hidden = false; disabled = false; scrollTop = 0;
  style: Record<string, string> = {};
  dataset: Record<string, string> = {};
  checked = false;
  attrs: Record<string, string> = {};
  private on: Record<string, ((e: unknown) => unknown)[]> = {};
  constructor(public tagName: string) { super(); }
  get textContent(): string { return this.data + this.childNodes.map((c) => c.textContent).join(""); }
  set textContent(v: string) { for (const c of [...this.childNodes]) c.remove(); this.data = v; }
  append(...nodes: (Node | string)[]): void { for (const n of nodes) this.insertBefore(typeof n === "string" ? new Node(n) : n, null); }
  insertBefore(n: Node, ref: Node | null): void {
    n.remove();
    n.parent = this;
    this.childNodes.splice(ref ? this.childNodes.indexOf(ref) : this.childNodes.length, 0, n);
  }
  replaceChildren(...nodes: Node[]): void { this.textContent = ""; this.append(...nodes); }
  setAttribute(k: string, v: string): void { this.attrs[k] = v; }
  appendChild(n: Node): void { this.append(n); }
  prepend(...nodes: Node[]): void { for (const n of [...nodes].reverse()) this.insertBefore(n, this.childNodes[0] ?? null); }
  addEventListener(type: string, fn: (e: unknown) => unknown): void { (this.on[type] ??= []).push(fn); }
  fire(type: string): void {
    if (type === "click" && this.disabled) return;
    for (const fn of this.on[type] ?? []) fn({ currentTarget: this, preventDefault() {} });
  }
  get options(): Node[] { return this.childNodes; }
  get classList() {
    const list = () => this.className.split(" ").filter(Boolean);
    const toggle = (c: string, on = !list().includes(c)) => { this.className = [...list().filter((x) => x !== c), ...(on ? [c] : [])].join(" "); };
    return { add: (c: string) => toggle(c, true), remove: (c: string) => toggle(c, false), toggle, contains: (c: string) => list().includes(c) };
  }
  focus(): void {}
  showModal(): void {}
  close(): void {}
  contains(n: Node | null): boolean { return n === this || (n !== null && this.contains(n.parent)); }
  scrollIntoView(): void {}
  getBoundingClientRect() { return { top: 0, bottom: 0 }; }
  all(match: (e: Element) => boolean): Element[] {
    return this.childNodes.flatMap((c) => (c instanceof Element ? [...(match(c) ? [c] : []), ...c.all(match)] : []));
  }
}

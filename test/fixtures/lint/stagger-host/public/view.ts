// STAGGER-HOST fixture: the marked calls name no list carrier.
declare const stagger: (rows: Iterable<Element>, options?: { host?: Element; delay?: number }) => void;
declare const host: Element;
declare const rows: (options: { host: Element }) => Element[];
export function draw(list: Element[]) {
  stagger(list); // stagger-1
  stagger(list, { delay: 20 }); // stagger-2
  // A `host` of an inner call is not the carrier of this one.
  stagger(rows({ host })); // stagger-3
  stagger(list, { host });
  stagger(list, { delay: 20, host: list[0] });
}

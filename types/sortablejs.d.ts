// sortablejs brings no types. utils/sortable.ts is its only importer and keeps the options it
// passes and the events it reads in its own types.
declare module 'sortablejs' {
  const Sortable: {
    active?: boolean;
    create(listEl: object, options: object): { destroy(): void };
  };
  export default Sortable;
}

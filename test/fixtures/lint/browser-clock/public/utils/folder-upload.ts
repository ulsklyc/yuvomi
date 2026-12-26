// The known place (KNOWN in browser-clock.mjs) is silent, its neighbour is not.
export function formatFolderUploadTimestamp(value: Date = new Date()): string {
  return `${value.getFullYear()}-${value.getMonth()}`;
}
export function neighbour(value: Date = new Date()): number {
  return value.getHours(); // clock-17
}

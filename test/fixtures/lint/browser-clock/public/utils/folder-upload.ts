// This was the last known place (#3748): it is reported like its neighbour.
export function formatFolderUploadTimestamp(value: Date = new Date()): string {
  return `${value.getFullYear()}-${value.getMonth()}`; // clock-19
}
export function neighbour(value: Date = new Date()): number {
  return value.getHours(); // clock-17
}

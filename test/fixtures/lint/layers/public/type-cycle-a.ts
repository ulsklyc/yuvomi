// A cycle made of type-only imports is gone after type stripping, so no-circular stays silent on it.
import type { B } from './type-cycle-b.ts';
export interface A { b?: B }

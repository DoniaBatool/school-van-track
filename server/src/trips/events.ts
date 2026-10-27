import type { PositionView } from './service.js';

export interface StoredPosition extends PositionView {
  tripId: string;
}

/**
 * What the REST routes tell the live-tracking layer. Failures here must never fail the request:
 * the database is the truth, live delivery is best effort (the parent app can poll as a fallback).
 */
export interface TripEvents {
  tripStarted(schoolId: string, vanId: string, tripId: string): Promise<void>;
  position(schoolId: string, vanId: string, position: StoredPosition): Promise<void>;
  tripEnded(schoolId: string, vanId: string, tripId: string): Promise<void>;
}

export const noTripEvents: TripEvents = {
  async tripStarted() {},
  async position() {},
  async tripEnded() {},
};

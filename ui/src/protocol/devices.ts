import { z } from "zod";

/**
 * Device management on channel N. A paired device lists, renames and
 * revokes the devices of one machine, makes pairing codes and registers
 * invites. The sealed endpoint of the node answers. The message schemas
 * live in clientMessages.ts and serverMessages.ts. This file holds the
 * parts they share. Go mirrors it in internal/protocol/device.go.
 */

/** Longest name `device:rename` sets. */
export const DEVICE_NAME_MAX = 64;
/** Most devices one machine lists. */
export const DEVICES_MAX = 256;

/** A device ID: 16 bytes as lowercase hex. */
export const DeviceId = z.string().regex(/^[0-9a-f]{32}$/);

/**
 * A new device name. The node trims it and refuses a blank one. It holds
 * no control characters and no bidi controls (U+061C, U+200E, U+200F,
 * U+202A to U+202E, U+2066 to U+2069), which could make one name read as
 * another. Go checks the same list in DeviceNamePattern and the trust
 * store.
 */
export const DeviceName = z
  .string()
  .min(1)
  .max(DEVICE_NAME_MAX)
  .regex(/^[^\p{Cc}\u061C\u200E\u200F\u202A-\u202E\u2066-\u2069]*$/u);

/** Public ID of a pairing code: four base32 characters. */
export const PairCodeId = z.string().regex(/^[A-Z2-7]{4}$/);

/** A full pairing code as shown: six groups of five base32 characters. */
export const PairCodeText = z.string().regex(/^[A-Z2-7]{5}(-[A-Z2-7]{5}){5}$/);

/** psk_pair in standard base64: 32 bytes. */
export const InvitePsk = z.string().regex(/^[A-Za-z0-9+/]{43}=$/);

/** An RFC 3339 timestamp from the node. */
export const DeviceTime = z.string().min(1).max(64);

/**
 * One paired device of a machine. `current` marks the device that asked.
 * Names are at most 64 characters, which can be 128 UTF-16 units.
 */
export const DeviceInfoSchema = z.object({
  id: DeviceId,
  name: z.string().min(1).max(128),
  added: DeviceTime,
  addedBy: z.string().max(256),
  current: z.boolean(),
});
export type DeviceInfo = z.infer<typeof DeviceInfoSchema>;

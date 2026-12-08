import { z } from "zod";
import { MachineId } from "./fileOpen";

/**
 * Device management on channel N. A paired device lists, renames and
 * revokes the devices of one machine and makes pairing codes. It also asks
 * the server for the node keys of the agents. The sealed endpoint of the
 * node answers. The message schemas live in clientMessages.ts and
 * serverMessages.ts. This file holds the parts they share. Go mirrors it
 * in internal/protocol/device.go.
 */

/** Longest name `device:rename` sets. */
export const DEVICE_NAME_MAX = 64;
/** Most devices one machine lists. */
export const DEVICES_MAX = 256;
/** Most node keys `node-key:listed` carries. */
export const NODE_KEYS_MAX = 256;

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

/** A full pairing code as shown: six groups of five base32 characters. */
export const PairCodeText = z.string().regex(/^[A-Z2-7]{5}(-[A-Z2-7]{5}){5}$/);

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

/**
 * pk_A in standard base64: 1216 bytes make 1624 characters. The last
 * group holds one byte, so it ends in A, Q, g or w and then "==". Go
 * checks the same in NodeKeyTextLength and NodeKeyPattern.
 */
export const NodePublicKey = z
  .string()
  .length(1624)
  .regex(/^[A-Za-z0-9+/]*[AQgw]==$/);

/**
 * The pinned node key of one agent, as the server lists it. The server
 * never lists itself, `local`. Machine names are at most 128 bytes in the
 * machine registry, so at most 128 UTF-16 units.
 */
export const NodeKeyInfoSchema = z.object({
  machineId: MachineId.refine((id) => id !== "local", "The server does not list itself"),
  name: z.string().min(1).max(128),
  publicKey: NodePublicKey,
});
export type NodeKeyInfo = z.infer<typeof NodeKeyInfoSchema>;

// SPDX-License-Identifier: MIT
// Copyright (c) 2026 Remote Aero AB

// Minimal MAVLink 2 framing: parse a byte stream into messages and encode
// messages, for the message layouts in messages.ts. No signing.

import { messageDefs, type Messages } from "./messages";

export type FieldType =
  | "char"
  | "uint8_t"
  | "int8_t"
  | "uint16_t"
  | "int16_t"
  | "uint32_t"
  | "int32_t"
  | "float"
  | "uint64_t"
  | "int64_t"
  | "double";

export interface FieldDef {
  name: string;
  type: FieldType;
  offset: number;
  /** Array length, 0 for a scalar. */
  length: number;
}

export interface MessageDef<T> {
  id: number;
  name: string;
  crcExtra: number;
  minLength: number;
  fields: FieldDef[];
  /** Phantom, for type inference. */
  _type?: T;
}

export type MessageName = keyof Messages;

export interface Received<N extends MessageName = MessageName> {
  name: N;
  systemId: number;
  componentId: number;
  message: Messages[N];
}

/**
 * Adds message layouts the parser should decode too (e.g. the whole dialect,
 * for the MAVLink inspector). The typed ones in messages.ts stay as they are;
 * the others reach listeners with their XML field names and `name` typed as
 * a MessageName although it isn't one.
 */
export function registerMessageDefs(defs: MessageDef<unknown>[]): void {
  for (const d of defs) {
    if (!byId.has(d.id)) byId.set(d.id, d);
    if (!byName.has(d.name)) byName.set(d.name, d);
  }
}

const STX = 0xfd;
const HEADER_LENGTH = 10;

const SIZES: Record<FieldType, number> = {
  char: 1,
  uint8_t: 1,
  int8_t: 1,
  uint16_t: 2,
  int16_t: 2,
  uint32_t: 4,
  int32_t: 4,
  float: 4,
  uint64_t: 8,
  int64_t: 8,
  double: 8,
};

const byId = new Map<number, MessageDef<unknown>>(
  messageDefs.map((d) => [d.id, d as MessageDef<unknown>]),
);
const byName = new Map<string, MessageDef<unknown>>(
  messageDefs.map((d) => [d.name, d as MessageDef<unknown>]),
);

function x25(data: Uint8Array, crc = 0xffff): number {
  for (const b of data) {
    let tmp = b ^ (crc & 0xff);
    tmp = (tmp ^ (tmp << 4)) & 0xff;
    crc = ((crc >> 8) ^ (tmp << 8) ^ (tmp << 3) ^ (tmp >> 4)) & 0xffff;
  }
  return crc;
}

function payloadLength(def: MessageDef<unknown>): number {
  const last = def.fields[def.fields.length - 1];
  return last.offset + SIZES[last.type] * Math.max(last.length, 1);
}

function readScalar(view: DataView, type: FieldType, at: number): number | bigint {
  switch (type) {
    case "char":
    case "uint8_t":
      return view.getUint8(at);
    case "int8_t":
      return view.getInt8(at);
    case "uint16_t":
      return view.getUint16(at, true);
    case "int16_t":
      return view.getInt16(at, true);
    case "uint32_t":
      return view.getUint32(at, true);
    case "int32_t":
      return view.getInt32(at, true);
    case "float":
      return view.getFloat32(at, true);
    case "double":
      return view.getFloat64(at, true);
    case "uint64_t":
      return view.getBigUint64(at, true);
    case "int64_t":
      return view.getBigInt64(at, true);
  }
}

function writeScalar(view: DataView, type: FieldType, at: number, value: unknown): void {
  switch (type) {
    case "char":
    case "uint8_t":
      return view.setUint8(at, Number(value) || 0);
    case "int8_t":
      return view.setInt8(at, Number(value) || 0);
    case "uint16_t":
      return view.setUint16(at, Number(value) || 0, true);
    case "int16_t":
      return view.setInt16(at, Number(value) || 0, true);
    case "uint32_t":
      return view.setUint32(at, Number(value) || 0, true);
    case "int32_t":
      return view.setInt32(at, Number(value) || 0, true);
    // NaN is MAVLink's "not set" for floats: keep it.
    case "float":
      return view.setFloat32(at, value === undefined ? 0 : Number(value), true);
    case "double":
      return view.setFloat64(at, value === undefined ? 0 : Number(value), true);
    case "uint64_t":
      return view.setBigUint64(at, BigInt((value as bigint) ?? 0), true);
    case "int64_t":
      return view.setBigInt64(at, BigInt((value as bigint) ?? 0), true);
  }
}

function decodePayload(def: MessageDef<unknown>, payload: Uint8Array): Record<string, unknown> {
  // MAVLink 2 trims trailing zero bytes: pad back to the full length.
  const full = new Uint8Array(payloadLength(def));
  full.set(payload.subarray(0, full.length));
  const view = new DataView(full.buffer);
  const out: Record<string, unknown> = {};
  for (const f of def.fields) {
    const size = SIZES[f.type];
    if (f.type === "char") {
      const bytes = full.subarray(f.offset, f.offset + Math.max(f.length, 1));
      const end = bytes.indexOf(0);
      out[f.name] = new TextDecoder().decode(end >= 0 ? bytes.subarray(0, end) : bytes);
    } else if (f.length) {
      out[f.name] = Array.from({ length: f.length }, (_, i) =>
        readScalar(view, f.type, f.offset + i * size),
      );
    } else {
      out[f.name] = readScalar(view, f.type, f.offset);
    }
  }
  return out;
}

/** Splits a MAVLink 2 byte stream into messages, dropping unknown ones. */
export class Parser {
  private buf = new Uint8Array(0);

  push(data: Uint8Array): Received[] {
    const joined = new Uint8Array(this.buf.length + data.length);
    joined.set(this.buf);
    joined.set(data, this.buf.length);
    const out: Received[] = [];
    let i = 0;
    while (i < joined.length) {
      if (joined[i] !== STX) {
        i++;
        continue;
      }
      if (joined.length - i < HEADER_LENGTH) break;
      const len = joined[i + 1];
      const incompat = joined[i + 2];
      const signed = (incompat & 0x01) !== 0;
      const frameLength = HEADER_LENGTH + len + 2 + (signed ? 13 : 0);
      if (joined.length - i < frameLength) break;
      const id = joined[i + 7] | (joined[i + 8] << 8) | (joined[i + 9] << 16);
      const def = byId.get(id);
      if (def === undefined) {
        // Unknown messages can't be checksummed; skip the frame as framed.
        i += frameLength;
        continue;
      }
      let crc = x25(joined.subarray(i + 1, i + HEADER_LENGTH + len));
      crc = x25(new Uint8Array([def.crcExtra]), crc);
      const got = joined[i + HEADER_LENGTH + len] | (joined[i + HEADER_LENGTH + len + 1] << 8);
      if (crc !== got) {
        i++;
        continue;
      }
      out.push({
        name: def.name as MessageName,
        systemId: joined[i + 5],
        componentId: joined[i + 6],
        message: decodePayload(
          def,
          joined.subarray(i + HEADER_LENGTH, i + HEADER_LENGTH + len),
        ) as unknown as Messages[MessageName],
      });
      i += frameLength;
    }
    this.buf = joined.slice(i);
    return out;
  }
}

/** Encodes messages as MAVLink 2 frames from one system/component. */
export class Encoder {
  private sequence = 0;

  constructor(
    private systemId: number,
    private componentId: number,
  ) {}

  encode<N extends MessageName>(name: N, message: Partial<Messages[N]>): Uint8Array {
    const def = byName.get(name);
    if (def === undefined) throw new Error(`unknown message ${name}`);
    const payload = new Uint8Array(payloadLength(def));
    const view = new DataView(payload.buffer);
    const values = message as Record<string, unknown>;
    for (const f of def.fields) {
      const v = values[f.name];
      const size = SIZES[f.type];
      if (f.type === "char") {
        const bytes = new TextEncoder().encode(String(v ?? ""));
        payload.set(bytes.subarray(0, Math.max(f.length, 1)), f.offset);
      } else if (f.length) {
        const arr = (v as unknown[] | undefined) ?? [];
        for (let k = 0; k < f.length; k++) writeScalar(view, f.type, f.offset + k * size, arr[k]);
      } else {
        writeScalar(view, f.type, f.offset, v);
      }
    }
    let len = payload.length;
    while (len > 1 && payload[len - 1] === 0) len--;
    const frame = new Uint8Array(HEADER_LENGTH + len + 2);
    frame.set([
      STX,
      len,
      0,
      0,
      this.sequence,
      this.systemId,
      this.componentId,
      def.id & 0xff,
      (def.id >> 8) & 0xff,
      (def.id >> 16) & 0xff,
    ]);
    this.sequence = (this.sequence + 1) & 0xff;
    frame.set(payload.subarray(0, len), HEADER_LENGTH);
    let crc = x25(frame.subarray(1, HEADER_LENGTH + len));
    crc = x25(new Uint8Array([def.crcExtra]), crc);
    frame[HEADER_LENGTH + len] = crc & 0xff;
    frame[HEADER_LENGTH + len + 1] = crc >> 8;
    return frame;
  }
}

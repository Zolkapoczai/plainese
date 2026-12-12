import { canonicalJson, type HopMeta } from '@plainese/core';
import type { CanaryKind } from './canary.ts';

/** One hop as an entry point sees it: metadata plus the payload to score. */
export interface Hop {
  meta: HopMeta;
  payload: unknown;
}

/** What goes through the queue. The payload never leaves the analysed copy: it is scored, not stored. */
export interface HopMsg extends Hop {
  tenantId: string;
  canary?: CanaryKind;
}

/** The bytes a payload hash and size are taken over: strings as sent, JSON values canonicalised. */
export const rawOf = (payload: unknown): string => (typeof payload === 'string' ? payload : canonicalJson(payload));

/** Drops undefined fields, so optional HopMeta fields are absent rather than undefined. */
export function compact<T extends object>(o: { [K in keyof T]: T[K] | undefined }): T {
  for (const k of Object.keys(o) as (keyof T)[]) if (o[k] === undefined) delete o[k];
  return o as T;
}

export class InputError extends Error {
  readonly status: number;
  constructor(message: string, status = 400) {
    super(message);
    this.status = status;
  }
}

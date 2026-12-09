/**
 * The limits of a Mist template: the values that the Mist API refuses, whatever the
 * switch that the file comes from accepts.
 *
 * A file that was edited by hand, cut, or that comes from a switch with wider ranges can
 * hold a value that Mist does not take. One such value makes Mist refuse the whole
 * template, so the value is brought back into the range, or left out, and the user is told.
 */
import { Port } from '../model';

/** The ranges of the Mist API for the settings of a port usage. */
export const MIST_LIMITS = {
  /** Mist counts the Ethernet header in the MTU, as Junos does. */
  mtu: { min: 256, max: 9216 },
  macLimit: { max: 16383 },
  /** Seconds. */
  reauthInterval: { min: 10, max: 65535 },
  stormControl: { min: 0, max: 100 },
  /** Characters of the name of a switch rule. */
  ruleName: 32,
  /** RADIUS: what Junos accepts for the retries and the timeout of a server. */
  radiusRetries: { min: 1, max: 100 },
  radiusTimeout: { min: 1, max: 1000 },
} as const;

/** Most Juniper switches number their link aggregations from ae0 to ae127. */
export const USUAL_MAX_AE_INDEX = 127;
/** No Juniper switch has a link aggregation above this number. */
export const MAX_AE_INDEX = 4095;

/** Says something about a port. Notes with the same text are written once, with the number of ports. */
export type PortNote = (code: string, text: string) => void;

const whole = (value: number): boolean => Number.isInteger(value);

/** A number brought back between two limits. */
export function clamp(value: number, min: number, max: number): number {
  return Math.min(max, Math.max(min, value));
}

/**
 * The port with every setting inside the limits of Mist. The port itself is not changed.
 * The extractors already refuse what is not a number: what is left here is a number that
 * the switch of the file accepts and Mist does not, or that a damaged file has.
 */
export function withinLimits(port: Port, note: PortNote): Port {
  const limited: Port = { ...port, auth: { ...port.auth } };

  if (limited.mtu !== undefined) {
    const { min, max } = MIST_LIMITS.mtu;
    if (!whole(limited.mtu) || limited.mtu < min) {
      note('mtu-out-of-range', `An MTU of ${limited.mtu} is under what Mist accepts (${min}): left out`);
      limited.mtu = undefined;
    } else if (limited.mtu > max) {
      note('mtu-out-of-range', `An MTU of ${limited.mtu} is above what Mist accepts: set to ${max}`);
      limited.mtu = max;
    }
  }

  if (!whole(limited.macLimit) || limited.macLimit < 0) {
    limited.macLimit = 0;
  } else if (limited.macLimit > MIST_LIMITS.macLimit.max) {
    note('mac-limit-out-of-range', `A limit of ${limited.macLimit} MAC addresses is above what Mist accepts: set to ${MIST_LIMITS.macLimit.max}`);
    limited.macLimit = MIST_LIMITS.macLimit.max;
  }

  const reauth = limited.auth.reauthInterval;
  if (reauth !== undefined) {
    const { min, max } = MIST_LIMITS.reauthInterval;
    if (!whole(reauth)) {
      limited.auth.reauthInterval = undefined;
    } else if (reauth < min || reauth > max) {
      limited.auth.reauthInterval = clamp(reauth, min, max);
      note('reauth-out-of-range', `A re-authentication every ${reauth} seconds is ${reauth < min ? 'under' : 'above'} what Mist accepts: set to ${limited.auth.reauthInterval}`);
    }
  }

  if (limited.stormControl) {
    const { min, max } = MIST_LIMITS.stormControl;
    const percentage = limited.stormControl.percentage;
    limited.stormControl = { ...limited.stormControl, percentage: whole(percentage) ? clamp(percentage, min, max) : max };
  }
  return limited;
}

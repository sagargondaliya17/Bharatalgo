import { isIP } from 'node:net';

export interface DhanOrderIpReadiness {
  sourceConfigured: boolean;
  sourceIpValid: boolean;
  brokerPrimaryConfigured: boolean;
  brokerSecondaryConfigured: boolean;
  matchesWhitelistedIp: boolean;
  ready: boolean;
  reason?: string;
}

function canonicalIp(value: unknown): string | null {
  if (typeof value !== 'string') return null;
  const input = value.trim().replace(/^\[|\]$/g, '');
  const version = isIP(input);
  if (!version) return null;
  if (version === 4) return input.split('.').map((part) => String(Number(part))).join('.');

  let address = input.toLowerCase();
  if (address.includes('.')) {
    const splitAt = address.lastIndexOf(':');
    if (splitAt < 0) return null;
    const bytes = address.slice(splitAt + 1).split('.').map(Number);
    if (bytes.length !== 4 || bytes.some((byte) => !Number.isInteger(byte) || byte < 0 || byte > 255)) return null;
    const first = ((bytes[0] << 8) | bytes[1]).toString(16);
    const second = ((bytes[2] << 8) | bytes[3]).toString(16);
    address = `${address.slice(0, splitAt)}:${first}:${second}`;
  }

  const halves = address.split('::');
  if (halves.length > 2) return null;
  const left = halves[0] ? halves[0].split(':') : [];
  const right = halves.length === 2 && halves[1] ? halves[1].split(':') : [];
  const missing = 8 - left.length - right.length;
  if ((halves.length === 1 && missing !== 0) || (halves.length === 2 && missing < 1)) return null;
  const groups = [...left, ...Array(Math.max(0, missing)).fill('0'), ...right];
  if (groups.length !== 8 || groups.some((group) => !/^[a-f0-9]{1,4}$/.test(group))) return null;
  return groups.map((group) => Number.parseInt(group, 16).toString(16).padStart(4, '0')).join(':');
}

function ipPayload(value: unknown): Record<string, unknown> {
  if (!value || typeof value !== 'object' || Array.isArray(value)) return {};
  const root = value as Record<string, unknown>;
  const data = root.data;
  return data && typeof data === 'object' && !Array.isArray(data) ? data as Record<string, unknown> : root;
}

/** Compares the configured server egress IP with Dhan's read-only static-IP response. */
export function assessDhanOrderIpReadiness(sourceIp: string | undefined, configuredIps: unknown): DhanOrderIpReadiness {
  const sourceConfigured = Boolean(sourceIp?.trim());
  const source = canonicalIp(sourceIp);
  const data = ipPayload(configuredIps);
  const primaryRaw = typeof data.primaryIP === 'string' ? data.primaryIP.trim() : '';
  const secondaryRaw = typeof data.secondaryIP === 'string' ? data.secondaryIP.trim() : '';
  const primary = canonicalIp(primaryRaw);
  const secondary = canonicalIp(secondaryRaw);
  const matchesWhitelistedIp = Boolean(source && [primary, secondary].some((address) => address !== null && address === source));
  const ready = Boolean(source && matchesWhitelistedIp);
  let reason: string | undefined;
  if (!sourceConfigured) reason = 'Configure the server fixed outbound IP in DHAN_ORDER_SOURCE_IP.';
  else if (!source) reason = 'DHAN_ORDER_SOURCE_IP is not a valid IPv4 or IPv6 address.';
  else if (!primary && !secondary) reason = 'Dhan has no valid primary or secondary static IP configured.';
  else if (!matchesWhitelistedIp) reason = 'The server outbound IP does not match Dhan primary or secondary IP.';

  return {
    sourceConfigured,
    sourceIpValid: source !== null,
    brokerPrimaryConfigured: Boolean(primaryRaw),
    brokerSecondaryConfigured: Boolean(secondaryRaw),
    matchesWhitelistedIp,
    ready,
    ...(reason ? { reason } : {}),
  };
}


const blockedHostnames = new Set([
  "localhost",
  "localhost.localdomain",
  "ip6-localhost",
  "ip6-loopback",
  "metadata",
  "metadata.google.internal",
  "metadata.goog",
  "metadata.tencentyun.com",
  "instance-data",
  "instance-data.ec2.internal",
]);

const blockedIpv4Ranges: ReadonlyArray<readonly [string, number]> = [
  ["0.0.0.0", 8], // "this" network
  ["10.0.0.0", 8], // RFC 1918
  ["100.64.0.0", 10], // CGNAT / tailnet
  ["127.0.0.0", 8], // loopback
  ["169.254.0.0", 16], // link-local, cloud metadata
  ["172.16.0.0", 12], // RFC 1918
  ["192.0.0.0", 24], // IETF protocol assignments
  ["192.0.2.0", 24], // TEST-NET-1
  ["192.88.99.0", 24], // deprecated 6to4 relay anycast
  ["192.168.0.0", 16], // RFC 1918
  ["198.18.0.0", 15], // benchmarking
  ["198.51.100.0", 24], // TEST-NET-2
  ["203.0.113.0", 24], // TEST-NET-3
  ["224.0.0.0", 4], // multicast
  ["240.0.0.0", 4], // reserved, includes broadcast
];

const blockedIpv6Ranges: ReadonlyArray<readonly [string, number]> = [
  ["::", 128], // unspecified
  ["::1", 128], // loopback
  ["100::", 64], // discard-only
  ["2001::", 32], // Teredo, embeds IPv4
  ["2001:db8::", 32], // documentation
  ["2002::", 16], // 6to4, embeds IPv4
  ["64:ff9b::", 96], // NAT64 well-known prefix
  ["64:ff9b:1::", 48], // NAT64 local-use prefix
  ["fc00::", 7], // unique local
  ["fec0::", 10], // deprecated site-local
  ["fe80::", 10], // link-local
  ["ff00::", 8], // multicast
];

// Standard HTTPS plus the common alt-HTTP ports used by self-hosted
// fediverse instances (e.g. https://host:8080, https://host:8443).
const allowedRemotePorts = new Set(["80", "443", "8080", "8443"]);

// Wildcard DNS services resolve an embedded IPv4 address straight from the
// hostname, which bypasses hostname-only checks.
const wildcardDnsSuffixes = [".nip.io", ".sslip.io", ".xip.io"] as const;

function ipv4ToNumber(value: string): number | null {
  const parts = value.split(".");
  if (parts.length !== 4) return null;
  let result = 0;
  for (const part of parts) {
    if (!/^\d{1,3}$/.test(part)) return null;
    const octet = Number(part);
    if (octet > 255) return null;
    result = result * 256 + octet;
  }
  return result >>> 0;
}

function ipv6ToWords(value: string): number[] | null {
  let input = value.toLowerCase();
  const zone = input.indexOf("%");
  if (zone !== -1) input = input.slice(0, zone);

  if (input.includes(".")) {
    const lastColon = input.lastIndexOf(":");
    if (lastColon === -1) return null;
    const embedded = ipv4ToNumber(input.slice(lastColon + 1));
    if (embedded === null) return null;
    input = `${input.slice(0, lastColon + 1)}${(embedded >>> 16).toString(16)}:${(embedded & 0xffff).toString(16)}`;
  }

  const halves = input.split("::");
  if (halves.length > 2) return null;
  const left = halves[0] ? halves[0].split(":") : [];
  const right = halves.length === 2 && halves[1] ? halves[1].split(":") : [];
  const missing = 8 - left.length - right.length;

  if (halves.length === 2 ? missing < 0 : missing !== 0) return null;

  const groups = [
    ...left,
    ...Array<string>(halves.length === 2 ? missing : 0).fill("0"),
    ...right,
  ];
  const words: number[] = [];
  for (const group of groups) {
    if (!/^[0-9a-f]{1,4}$/.test(group)) return null;
    words.push(parseInt(group, 16));
  }
  return words.length === 8 ? words : null;
}

function ipv6ToBigInt(words: readonly number[]): bigint {
  return words.reduce((result, word) => (result << 16n) | BigInt(word), 0n);
}

function ipv4InRange(value: number, base: string, bits: number) {
  const baseValue = ipv4ToNumber(base);
  if (baseValue === null) return false;
  const size = 2 ** (32 - bits);
  return Math.floor(value / size) === Math.floor(baseValue / size);
}

function ipv6InRange(value: bigint, base: string, bits: number) {
  const baseWords = ipv6ToWords(base);
  if (baseWords === null) return false;
  const shift = 128n - BigInt(bits);
  return value >> shift === ipv6ToBigInt(baseWords) >> shift;
}

function mappedIpv4(words: readonly number[]): number | null {
  // ::/96 and ::ffff:0:0/96 carry an IPv4 address in the last 32 bits.
  if (!words.slice(0, 5).every((word) => word === 0)) return null;
  if (words[5] !== 0 && words[5] !== 0xffff) return null;
  return ((words[6]! << 16) | words[7]!) >>> 0;
}

/**
 * Whether a hostname is an IP literal inside a private, loopback, link-local,
 * CGNAT, multicast or otherwise reserved range. Hostnames return false: the
 * Workers runtime does not expose the resolved peer address of `fetch()`.
 */
export function isReservedIpAddress(hostname: string): boolean {
  const host = hostname.replace(/^\[|\]$/g, "");
  const ipv4 = ipv4ToNumber(host);
  if (ipv4 !== null) {
    return blockedIpv4Ranges.some(([base, bits]) =>
      ipv4InRange(ipv4, base, bits),
    );
  }

  const words = ipv6ToWords(host);
  if (words === null) return false;
  const value = ipv6ToBigInt(words);
  if (
    blockedIpv6Ranges.some(([base, bits]) => ipv6InRange(value, base, bits))
  ) {
    return true;
  }
  const embedded = mappedIpv4(words);
  return (
    embedded !== null &&
    blockedIpv4Ranges.some(([base, bits]) => ipv4InRange(embedded, base, bits))
  );
}

function normalizeHostname(hostname: string) {
  return hostname
    .replace(/^\[|\]$/g, "")
    .replace(/\.$/, "")
    .toLowerCase();
}

function isBlockedHostname(hostname: string) {
  return (
    blockedHostnames.has(hostname) ||
    hostname.endsWith(".localhost") ||
    hostname.endsWith(".local")
  );
}

function wildcardDnsSuffix(hostname: string) {
  return wildcardDnsSuffixes.find(
    (suffix) => hostname === suffix.slice(1) || hostname.endsWith(suffix),
  );
}

function embeddedIpv4InWildcardHost(hostname: string, suffix: string) {
  const name =
    hostname === suffix.slice(1) ? "" : hostname.slice(0, -suffix.length);
  const labels = name.split(".").filter(Boolean);

  // Dotted form, optionally behind a prefix: 127.0.0.1.nip.io,
  // app.10.0.0.1.nip.io.
  for (let index = labels.length - 4; index >= 0; index -= 1) {
    const value = ipv4ToNumber(labels.slice(index, index + 4).join("."));
    if (value !== null) return value;
  }
  for (const label of labels) {
    // Dashed form: 127-0-0-1.sslip.io.
    const dashed = ipv4ToNumber(label.replace(/-/g, "."));
    if (dashed !== null) return dashed;
    // Hex form: 7f000001.nip.io.
    if (/^[0-9a-f]{8}$/i.test(label)) return parseInt(label, 16) >>> 0;
  }
  return null;
}

function isBlockedWildcardDnsHostname(hostname: string) {
  const suffix = wildcardDnsSuffix(hostname);
  if (!suffix) return false;
  const embedded = embeddedIpv4InWildcardHost(hostname, suffix);
  // If no IPv4 address can be extracted, the name cannot be verified.
  if (embedded === null) return true;
  return blockedIpv4Ranges.some(([base, bits]) =>
    ipv4InRange(embedded, base, bits),
  );
}

export function isSafeRemoteUrl(value: string) {
  try {
    const url = new URL(value);
    if (url.protocol !== "https:" || url.username || url.password) return false;
    if (url.port && !allowedRemotePorts.has(url.port)) return false;
    const host = normalizeHostname(url.hostname);
    if (
      !host ||
      isBlockedHostname(host) ||
      isBlockedWildcardDnsHostname(host)
    ) {
      return false;
    }
    return !isReservedIpAddress(host);
  } catch {
    return false;
  }
}

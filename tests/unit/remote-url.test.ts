import { describe, expect, it } from "vitest";

import {
  isReservedIpAddress,
  isSafeRemoteUrl,
} from "@/modules/federation/remote-url";

describe("reserved address classification", () => {
  it.each([
    "0.0.0.0",
    "10.0.0.1",
    "10.255.255.255",
    "100.64.0.1",
    "100.100.100.200",
    "127.0.0.1",
    "169.254.169.254",
    "172.16.0.1",
    "172.31.255.255",
    "192.168.1.1",
    "198.18.0.1",
    "224.0.0.1",
    "255.255.255.255",
    "::",
    "::1",
    "::ffff:127.0.0.1",
    "::ffff:169.254.169.254",
    "::ffff:7f00:1",
    "::a9fe:a9fe",
    "64:ff9b::a9fe:a9fe",
    "fe80::1",
    "fec0::1",
    "fc00::1",
    "fd12:3456::1",
    "ff02::1",
    "2001:db8::1",
    "2002:a9fe:a9fe::1",
  ])("flags %s as reserved", (host) => {
    expect(isReservedIpAddress(host)).toBe(true);
  });

  it.each([
    "1.1.1.1",
    "8.8.8.8",
    "93.184.216.34",
    "2606:4700:4700::1111",
    "::ffff:8.8.8.8",
  ])("allows public address %s", (host) => {
    expect(isReservedIpAddress(host)).toBe(false);
  });

  it("does not treat hostnames as IP literals", () => {
    expect(isReservedIpAddress("social.example.test")).toBe(false);
    expect(isReservedIpAddress("169.254.169.254.example.test")).toBe(false);
  });
});

describe("remote federation URLs", () => {
  it("accepts public HTTPS URLs", () => {
    expect(isSafeRemoteUrl("https://social.example.test/actor")).toBe(true);
    expect(isSafeRemoteUrl("https://8.8.8.8/actor")).toBe(true);
    expect(isSafeRemoteUrl("https://[2606:4700:4700::1111]/actor")).toBe(true);
    expect(isSafeRemoteUrl("https://social.example.test:443/actor")).toBe(true);
  });

  it("rejects metadata, CGNAT and other reserved IP literals", () => {
    for (const url of [
      "https://169.254.169.254/latest/meta-data/",
      "https://100.64.0.1/actor",
      "https://100.100.100.200/latest/meta-data/",
      "https://127.0.0.1/admin",
      "https://10.0.0.1/",
      "https://172.20.0.1/",
      "https://192.168.1.2/",
      "https://0.0.0.0/",
      "https://198.18.0.1/",
      "https://[::1]/",
      "https://[::]/",
      "https://[::ffff:169.254.169.254]/",
      "https://[::ffff:a9fe:a9fe]/",
      "https://[fe80::1]/",
      "https://[fd00::1]/",
      "https://[64:ff9b::a9fe:a9fe]/",
    ]) {
      expect(isSafeRemoteUrl(url), url).toBe(false);
    }
  });

  it("normalizes obfuscated IPv4 literals before checking ranges", () => {
    expect(isSafeRemoteUrl("https://2130706433/admin")).toBe(false);
    expect(isSafeRemoteUrl("https://0x7f.0.0.1/admin")).toBe(false);
    expect(isSafeRemoteUrl("https://0177.0.0.1/admin")).toBe(false);
  });

  it("rejects metadata hostnames and local aliases", () => {
    for (const url of [
      "https://localhost/actor",
      "https://localhost./actor",
      "https://app.localhost/actor",
      "https://metadata.google.internal/computeMetadata/v1/",
      "https://metadata.goog/",
      "https://metadata/",
      "https://instance-data/latest/",
      "https://instance-data.ec2.internal/",
      "https://printer.local/actor",
    ]) {
      expect(isSafeRemoteUrl(url), url).toBe(false);
    }
  });

  it("checks IPs embedded in nip.io, sslip.io and xip.io hostnames", () => {
    for (const url of [
      "https://127.0.0.1.nip.io/actor",
      "https://10.0.0.1.sslip.io/actor",
      "https://169.254.169.254.xip.io/latest/meta-data/",
      "https://100.64.0.1.nip.io/actor",
      "https://app.10.0.0.1.nip.io/actor",
      "https://127-0-0-1.sslip.io/actor",
      "https://7f000001.nip.io/actor",
      "https://a9fea9fe.xip.io/actor",
      "https://nip.io/actor",
      "https://unparseable.nip.io/actor",
    ]) {
      expect(isSafeRemoteUrl(url), url).toBe(false);
    }
    expect(isSafeRemoteUrl("https://8.8.8.8.nip.io/actor")).toBe(true);
    expect(isSafeRemoteUrl("https://1-1-1-1.sslip.io/actor")).toBe(true);
    expect(isSafeRemoteUrl("https://08080808.xip.io/actor")).toBe(true);
  });

  it("allows standard and common alt-HTTP ports only", () => {
    for (const port of [80, 443, 8080, 8443]) {
      expect(
        isSafeRemoteUrl(`https://social.example.test:${port}/actor`),
        String(port),
      ).toBe(true);
    }
    expect(isSafeRemoteUrl("https://social.example.test:22/actor")).toBe(false);
    expect(isSafeRemoteUrl("https://social.example.test:9443/actor")).toBe(
      false,
    );
    expect(isSafeRemoteUrl("https://social.example.test:6379/actor")).toBe(
      false,
    );
  });

  it("rejects unsafe protocols and embedded credentials", () => {
    expect(isSafeRemoteUrl("http://social.example.test/actor")).toBe(false);
    expect(isSafeRemoteUrl("ftp://social.example.test/actor")).toBe(false);
    expect(
      isSafeRemoteUrl("https://username:password@social.example.test/actor"),
    ).toBe(false);
  });
});

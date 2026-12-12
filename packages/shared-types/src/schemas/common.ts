import { z } from "zod";

export const IdSchema = z.string().trim().min(1).max(64);

export const HexSeedSchema = z
  .string()
  .regex(/^[0-9a-f]{16}$/, "Seed must be 16 lowercase hexadecimal characters");

export const HexChecksumSchema = z
  .string()
  .regex(/^[0-9a-f]{64}$/, "Checksum must be 64 lowercase hexadecimal characters");

export const CountryCodeSchema = z
  .string()
  .regex(/^[A-Z]{2}$/, "Country code must be an ISO 3166-1 alpha-2 code");

export const JsonObjectSchema = z.record(z.string(), z.unknown());

import { getAddress } from "viem";

const ZERO_EVM_ADDRESS = "0x0000000000000000000000000000000000000000";

export function toEip55Checksum(addr: string): string {
  return getAddress(addr.trim().toLowerCase() as `0x${string}`);
}

export type AddressValidationResult = {
  valid: boolean;
  status: "empty" | "invalid" | "wrong_network" | "checksum_error" | "valid";
  normalized?: string;
  checksumVerified?: boolean;
  canChecksumFormat?: boolean;
  message: string;
};

export function validateBep20Address(address: string): AddressValidationResult {
  const trimmed = typeof address === "string" ? address.trim() : "";

  if (!trimmed) {
    return { valid: false, status: "empty", message: "" };
  }

  if (/^T[1-9A-HJ-NP-Za-km-z]{33}$/.test(trimmed)) {
    return {
      valid: false,
      status: "wrong_network",
      message:
        "This looks like a TRON (TRC-20) address, but withdrawals use Binance Smart Chain (BEP-20) and must start with 0x.",
    };
  }

  if (!trimmed.startsWith("0x") && !trimmed.startsWith("0X")) {
    return {
      valid: false,
      status: "invalid",
      message: "Wallet address must start with 0x for Binance Smart Chain (BEP-20).",
    };
  }

  if (trimmed.length !== 42) {
    return {
      valid: false,
      status: "invalid",
      message: `BEP-20 wallet address must be 42 characters (${trimmed.length}/42).`,
    };
  }

  if (!/^0x[a-fA-F0-9]{40}$/.test(trimmed)) {
    return {
      valid: false,
      status: "invalid",
      message: "Address contains invalid characters (only 0-9 and A-F allowed after 0x).",
    };
  }

  if (trimmed.toLowerCase() === ZERO_EVM_ADDRESS) {
    return {
      valid: false,
      status: "invalid",
      message: "Burn (zero) address cannot be used for withdrawals.",
    };
  }

  const hexBody = trimmed.slice(2);
  const hasMixedCase = /[a-f]/.test(hexBody) && /[A-F]/.test(hexBody);
  const checksummed = toEip55Checksum(trimmed);

  if (hasMixedCase && trimmed !== checksummed) {
    return {
      valid: false,
      status: "checksum_error",
      normalized: checksummed,
      message:
        "Invalid EIP-55 address checksum — possible typo in mixed-case letters. Please double-check your address.",
    };
  }

  return {
    valid: true,
    status: "valid",
    normalized: checksummed,
    checksumVerified: hasMixedCase,
    canChecksumFormat: !hasMixedCase,
    message: hasMixedCase
      ? "Valid BEP-20 address (EIP-55 checksum verified)"
      : "Valid BEP-20 wallet address",
  };
}

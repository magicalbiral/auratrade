const ZERO_EVM_ADDRESS = "0x0000000000000000000000000000000000000000";

const KECCAK_ROUNDS = 24;
const KECCAK_RC = [
  0x0000000000000001n, 0x0000000000008082n, 0x800000000000808an, 0x8000000080008000n,
  0x000000000000808bn, 0x0000000080000001n, 0x8000000080008081n, 0x0000000000008009n,
  0x000000000000008an, 0x0000000000000088n, 0x0000000080008009n, 0x000000008000000an,
  0x000000008000808bn, 0x800000000000008bn, 0x0000000000008089n, 0x0000000000008003n,
  0x0000000000008002n, 0x0000000000000080n, 0x000000000000800an, 0x800000008000000an,
  0x8000000080008081n, 0x0000000000008080n, 0x0000000080000001n, 0x8000000080008008n,
];
const KECCAK_ROTC = [
  1, 3, 6, 10, 15, 21, 28, 36, 45, 55, 2, 14,
  27, 41, 56, 8, 25, 43, 62, 18, 39, 61, 20, 44,
];
const KECCAK_PILN = [
  10, 7, 11, 17, 18, 3, 5, 16, 8, 21, 24, 4,
  15, 23, 19, 13, 12, 2, 20, 14, 22, 9, 6, 1,
];
const MASK64 = 0xffffffffffffffffn;

function rotl64(x: bigint, n: number): bigint {
  const s = BigInt(n);
  return ((x << s) | (x >> (64n - s))) & MASK64;
}

function keccak256Hex(asciiStr: string): string {
  const bytes = new TextEncoder().encode(asciiStr);
  const rate = 136;
  const paddedLen = Math.ceil((bytes.length + 1) / rate) * rate;
  const padded = new Uint8Array(paddedLen);
  padded.set(bytes);
  padded[bytes.length] = 0x01;
  padded[paddedLen - 1] |= 0x80;

  const state = new Array<bigint>(25).fill(0n);
  const bc = new Array<bigint>(5).fill(0n);

  for (let offset = 0; offset < paddedLen; offset += rate) {
    for (let i = 0; i < rate / 8; i++) {
      let lane = 0n;
      for (let b = 0; b < 8; b++) {
        lane |= BigInt(padded[offset + i * 8 + b]) << BigInt(b * 8);
      }
      state[i] ^= lane;
    }

    for (let round = 0; round < KECCAK_ROUNDS; round++) {
      for (let i = 0; i < 5; i++) {
        bc[i] = state[i] ^ state[i + 5] ^ state[i + 10] ^ state[i + 15] ^ state[i + 20];
      }
      for (let i = 0; i < 5; i++) {
        const t = bc[(i + 4) % 5] ^ rotl64(bc[(i + 1) % 5], 1);
        for (let j = 0; j < 25; j += 5) state[j + i] ^= t;
      }
      let t = state[1];
      for (let i = 0; i < 24; i++) {
        const j = KECCAK_PILN[i];
        bc[0] = state[j];
        state[j] = rotl64(t, KECCAK_ROTC[i]);
        t = bc[0];
      }
      for (let j = 0; j < 25; j += 5) {
        for (let i = 0; i < 5; i++) bc[i] = state[j + i];
        for (let i = 0; i < 5; i++) state[j + i] ^= (~bc[(i + 1) % 5] & MASK64) & bc[(i + 2) % 5];
      }
      state[0] ^= KECCAK_RC[round];
    }
  }

  let hex = "";
  for (let i = 0; i < 4; i++) {
    const lane = state[i];
    for (let b = 0; b < 8; b++) {
      hex += Number((lane >> BigInt(b * 8)) & 0xffn)
        .toString(16)
        .padStart(2, "0");
    }
  }
  return hex;
}

export function toEip55Checksum(addr: string): string {
  const clean = addr.toLowerCase().replace(/^0x/, "");
  const hash = keccak256Hex(clean);
  let out = "0x";
  for (let i = 0; i < 40; i++) {
    out += parseInt(hash[i], 16) >= 8 ? clean[i].toUpperCase() : clean[i];
  }
  return out;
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

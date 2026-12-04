import { checkMissedDeposits } from "./crypto-service.server";

/**
 * Cron-callable: scans all user permanent BEP-20 deposit wallets on BSC,
 * auto-credits incoming USDT deposits, notifies both user and admin,
 * and sweeps USDT to the hot wallet.
 */
export async function verifyAllPendingDeposits() {
  return checkMissedDeposits();
}

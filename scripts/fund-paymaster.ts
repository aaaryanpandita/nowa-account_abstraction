// fund-paymaster.ts
import { ethers } from "ethers";

const NODE_RPC    = "https://node2.nowa.finance"; // RPC endpoint for Nowa network
const OWNER_PK    = "4a11810d3ac4588b5556762d69a3a88db464d865c86139f68b62a194547896d1";
const ENTRY_POINT = "0x28329579235c7b8B6eC7d2A32a65075C3A1cCE5C";
const PAYMASTER   = "0xc0eAf73Ed82dB1134341684e717EFf8cC90b4AcC";

const ENTRY_POINT_ABI = [
  "function depositTo(address account) external payable",
  "function balanceOf(address account) view returns (uint256)",
  "function addStake(uint32 unstakeDelaySec) external payable",
];

async function main() {
  const provider   = new ethers.providers.JsonRpcProvider(NODE_RPC);
  const owner      = new ethers.Wallet(OWNER_PK, provider);
  const entryPoint = new ethers.Contract(ENTRY_POINT, ENTRY_POINT_ABI, owner);

  // ── Check current deposit ────────────────────────────────
  const currentDeposit = await entryPoint.balanceOf(PAYMASTER);
  console.log(`Paymaster deposit in EntryPoint: ${ethers.utils.formatEther(currentDeposit)} NOWA`);

  // ── Step 1: Deposit NOWA for paymaster ──────────────────
  // This is the CORRECT way — NOT sending directly to paymaster address
  console.log("Depositing 10 NOWA to EntryPoint for Paymaster...");
  const depositTx = await entryPoint.depositTo(PAYMASTER, {
    value: ethers.utils.parseEther("10"), // 10 NOWA as gas reserve
  });
  await depositTx.wait();
  console.log(`✅ Deposited! tx: ${depositTx.hash}`);

  // ── Step 2: Stake the paymaster (required by most bundlers) ─
  console.log("Staking Paymaster...");
  const stakeTx = await entryPoint.addStake(86400, { // 1 day unstake delay
    value: ethers.utils.parseEther("1"),
  });
  await stakeTx.wait();
  console.log(`✅ Staked! tx: ${stakeTx.hash}`);

  // ── Verify ───────────────────────────────────────────────
  const newDeposit = await entryPoint.balanceOf(PAYMASTER);
  console.log(`\nNew Paymaster deposit: ${ethers.utils.formatEther(newDeposit)} NOWA`);
  console.log("✅ Paymaster is ready to sponsor gas!");
}

main().catch(console.error);
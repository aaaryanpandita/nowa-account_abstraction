/**
 * ============================================================
 *  EIP-4337 v0.7 Gasless Transaction Test — USDT as Gas
 *
 *  KEY FIX: Off-chain hash computation removed entirely.
 *  We always call EntryPoint.getUserOpHash() on-chain and sign
 *  that result directly. There is no point maintaining a parallel
 *  off-chain formula that can drift from the contract's actual logic.
 * ============================================================
 */

import { ethers } from "ethers";

// ─── Config ───────────────────────────────────────────────────────────────────

const NODE_RPC    = "https://node2.nowa.finance";
const BUNDLER_RPC = "http://localhost:3000/rpc";

const ENTRY_POINT = "0x28329579235c7b8B6eC7d2A32a65075C3A1cCE5C";
const FACTORY     = "0xD7fD92D832e59BC998B9c9A0bD71A7c77325eB1f";
const PAYMASTER   = "0xc0eAf73Ed82dB1134341684e717EFf8cC90b4AcC";
const USDT        = "0xC3786d9b8c6d5f5A402360057564B3B6aBeF465E";

const OWNER_PK  = "11c9f87126eb0863acd0a5601938e8fe4f4e909ad827f52c6b5c969e270bc078";
const RECIPIENT = "0x000000000000000000000000000000000000dEaD";
const SALT      = 0;

// ─── ABIs ─────────────────────────────────────────────────────────────────────

const FACTORY_ABI = [
  "function createAccount(address owner, uint256 salt) returns (address)",
  "function getAddress(address owner, uint256 salt) view returns (address)",
];

const SIMPLE_ACCOUNT_ABI = [
  "function execute(address dest, uint256 value, bytes calldata func) external",
];

const ENTRY_POINT_ABI = [
  "function getNonce(address sender, uint192 key) view returns (uint256)",
  "function depositTo(address account) payable",
  "function balanceOf(address account) view returns (uint256)",
  // NOTE: This ABI must exactly match the on-chain PackedUserOperation struct.
  // v0.7 keeps initCode + paymasterAndData as flat bytes in the hash input.
  `function getUserOpHash(
    (address sender,
     uint256 nonce,
     bytes initCode,
     bytes callData,
     bytes32 accountGasLimits,
     uint256 preVerificationGas,
     bytes32 gasFees,
     bytes paymasterAndData,
     bytes signature) op
  ) view returns (bytes32)`,
];

const ERC20_ABI = [
  "function transfer(address to, uint256 amount) returns (bool)",
  "function approve(address spender, uint256 amount) returns (bool)",
  "function allowance(address owner, address spender) view returns (uint256)",
  "function balanceOf(address account) view returns (uint256)",
  "function decimals() view returns (uint8)",
];

// ─── Types ────────────────────────────────────────────────────────────────────

interface UserOperationV07 {
  sender: string;
  nonce:  ethers.BigNumber;

  // Deployment fields (optional — omit if already deployed)
  factory?:     string;
  factoryData?: string;

  callData: string;

  verificationGasLimit: ethers.BigNumber;
  callGasLimit:         ethers.BigNumber;
  preVerificationGas:   ethers.BigNumber;

  maxFeePerGas:         ethers.BigNumber;
  maxPriorityFeePerGas: ethers.BigNumber;

  // Paymaster fields (optional — omit for EP-deposit gas)
  paymaster?:                     string;
  paymasterVerificationGasLimit?: ethers.BigNumber;
  paymasterPostOpGasLimit?:       ethers.BigNumber;
  paymasterData?:                 string;

  signature: string;
}

// ─── Helpers ──────────────────────────────────────────────────────────────────

async function bundlerRPC(method: string, params: any[]): Promise<any> {
  const json = await ethers.utils.fetchJson(
    BUNDLER_RPC,
    JSON.stringify({ jsonrpc: "2.0", id: 1, method, params })
  );
  if (json.error) {
    throw new Error(`Bundler RPC [${method}]: ${JSON.stringify(json.error)}`);
  }
  return json.result;
}

/**
 * Pack two uint128 values into a single bytes32.
 * hi → upper 16 bytes, lo → lower 16 bytes.
 */
function packUint(hi: ethers.BigNumberish, lo: ethers.BigNumberish): string {
  return ethers.utils.hexZeroPad(
    ethers.BigNumber.from(hi).shl(128).or(ethers.BigNumber.from(lo)).toHexString(),
    32
  );
}

/**
 * Build initCode for the wire format AND the on-chain hash call.
 * = concat(factory, factoryData) or "0x" if already deployed.
 */
function buildInitCode(op: UserOperationV07): string {
  return op.factory
    ? ethers.utils.hexConcat([op.factory, op.factoryData ?? "0x"])
    : "0x";
}

/**
 * Build paymasterAndData for wire format AND on-chain hash call.
 * Layout: paymaster(20) | verifGas<<128|postOpGas(32) | extraData
 */
function buildPaymasterAndData(op: UserOperationV07): string {
  if (!op.paymaster) return "0x";
  return ethers.utils.hexConcat([
    op.paymaster,
    packUint(op.paymasterVerificationGasLimit!, op.paymasterPostOpGasLimit!),
    op.paymasterData ?? "0x",
  ]);
}

/**
 * Build the packed struct that EntryPoint.getUserOpHash() accepts.
 * Signature is always "0x" — it is NOT part of the hash.
 */
function buildPackedForHash(op: UserOperationV07) {
  return {
    sender:             op.sender,
    nonce:              op.nonce,
    initCode:           buildInitCode(op),
    callData:           op.callData,
    accountGasLimits:   packUint(op.verificationGasLimit, op.callGasLimit),
    preVerificationGas: op.preVerificationGas,
    gasFees:            packUint(op.maxPriorityFeePerGas, op.maxFeePerGas),
    paymasterAndData:   buildPaymasterAndData(op),
    signature:          "0x",   // ← must be empty when hashing
  };
}

/**
 * Fetch the authoritative userOpHash from the EntryPoint on-chain.
 * This is the ONLY hash we sign — no off-chain formula to drift.
 */
async function getUserOpHash(
  op: UserOperationV07,
  epContract: ethers.Contract
): Promise<string> {
  return epContract.getUserOpHash(buildPackedForHash(op));
}

/**
 * Sign a raw hash with raw ECDSA (no Ethereum prefix).
 * SimpleAccount._validateSignature uses ECDSA.recover(hash, sig)
 * which expects a plain digest signature — NOT signMessage().
 */
function signUserOp(hash: string, privateKey: string): string {
  const signingKey = new ethers.utils.SigningKey(privateKey);
  const sig        = signingKey.signDigest(hash);
  const signature  = ethers.utils.joinSignature(sig);

  // Sanity check — catches key/hash mismatches immediately
  const recovered = ethers.utils.recoverAddress(hash, signature);
  const expected  = ethers.utils.computeAddress(privateKey);
  if (recovered.toLowerCase() !== expected.toLowerCase()) {
    throw new Error(`❌ Local sig check failed! Got ${recovered}, want ${expected}`);
  }

  return signature;
}

/**
 * Convert our internal op to the v0.7 bundler wire format.
 * factory/factoryData and paymaster fields are top-level (not packed).
 */
function toWire(op: UserOperationV07): any {
  const wire: any = {
    sender:               op.sender,
    nonce:                ethers.utils.hexlify(op.nonce),
    callData:             op.callData,
    verificationGasLimit: ethers.utils.hexlify(op.verificationGasLimit),
    callGasLimit:         ethers.utils.hexlify(op.callGasLimit),
    preVerificationGas:   ethers.utils.hexlify(op.preVerificationGas),
    maxFeePerGas:         ethers.utils.hexlify(op.maxFeePerGas),
    maxPriorityFeePerGas: ethers.utils.hexlify(op.maxPriorityFeePerGas),
    signature:            op.signature,
  };

  if (op.factory) {
    wire.factory     = op.factory;
    wire.factoryData = op.factoryData ?? "0x";
  }

  if (op.paymaster) {
    wire.paymaster                     = op.paymaster;
    wire.paymasterVerificationGasLimit = ethers.utils.hexlify(op.paymasterVerificationGasLimit!);
    wire.paymasterPostOpGasLimit       = ethers.utils.hexlify(op.paymasterPostOpGasLimit!);
    wire.paymasterData                 = op.paymasterData ?? "0x";
  }

  return wire;
}

/**
 * Diagnostics: log all fields, fetch on-chain hash, verify signer recovery.
 * Does NOT throw on mismatch — there is no off-chain hash to mismatch against.
 * Returns the on-chain hash to sign.
 */
async function runDiagnostics(
  label: string,
  op: UserOperationV07,
  epContract: ethers.Contract,
  ownerAddress: string
): Promise<string> {
  console.log(`\n🔬 DIAGNOSTICS [${label}]`);
  console.log("─".repeat(55));

  const packed = buildPackedForHash(op);

  console.log(`   sender              : ${packed.sender}`);
  console.log(`   nonce               : ${ethers.utils.hexlify(op.nonce)}`);
  console.log(`   initCode            : ${packed.initCode.length > 10
    ? packed.initCode.slice(0, 42) + "..." : packed.initCode}`);
  console.log(`   initCode keccak     : ${ethers.utils.keccak256(packed.initCode)}`);
  console.log(`   callData keccak     : ${ethers.utils.keccak256(packed.callData)}`);
  console.log(`   accountGasLimits    : ${packed.accountGasLimits}`);
  console.log(`   preVerificationGas  : ${ethers.utils.hexlify(op.preVerificationGas)}`);
  console.log(`   gasFees             : ${packed.gasFees}`);
  console.log(`   paymasterAndData    : ${packed.paymasterAndData}`);
  console.log(`   pmAndData keccak    : ${ethers.utils.keccak256(packed.paymasterAndData)}`);

  // ── Fetch hash from chain (single source of truth) ───────────────────────
  let onChainHash: string;
  try {
    onChainHash = await epContract.getUserOpHash(packed);
    console.log(`\n   On-chain hash       : ${onChainHash}`);
    console.log(`   ✅ Hash fetched — will sign this`);
  } catch (e: any) {
    throw new Error(`❌ Could not fetch on-chain hash: ${e.message}`);
  }

  // ── Verify signature recovery before returning ────────────────────────────
  const sig       = signUserOp(onChainHash, OWNER_PK);
  const recovered = ethers.utils.recoverAddress(onChainHash, sig);

  console.log(`\n   Owner address       : ${ownerAddress}`);
  console.log(`   Recovered from sig  : ${recovered}`);
  console.log(
    `   Signer match?       : ${
      recovered.toLowerCase() === ownerAddress.toLowerCase() ? "✅ Yes" : "❌ No"
    }`
  );
  console.log("─".repeat(55));

  return onChainHash;
}

/**
 * Fetch hash, sign, send to bundler, poll for receipt.
 */
async function sendAndWait(
  label: string,
  op: UserOperationV07,
  epContract: ethers.Contract,
  ownerAddress: string
): Promise<any> {
  // ── 1. Diagnostics + get authoritative hash ──────────────────────────────
  const hashToSign = await runDiagnostics(label, op, epContract, ownerAddress);

  // ── 2. Sign ──────────────────────────────────────────────────────────────
  op.signature = signUserOp(hashToSign, OWNER_PK);

  console.log(`\n🔑 Signing [${label}]`);
  console.log(`   Hash      : ${hashToSign}`);
  console.log(`   Signature : ${op.signature.slice(0, 22)}...${op.signature.slice(-6)}`);

  // ── 3. Wire format ───────────────────────────────────────────────────────
  const wire = toWire(op);

  console.log("\n📡 Wire format:");
  console.log(`   sender               : ${wire.sender}`);
  console.log(`   nonce                : ${wire.nonce}`);
  console.log(`   factory              : ${wire.factory ?? "(none)"}`);
  console.log(`   verificationGasLimit : ${wire.verificationGasLimit}`);
  console.log(`   callGasLimit         : ${wire.callGasLimit}`);
  console.log(`   preVerificationGas   : ${wire.preVerificationGas}`);
  console.log(`   maxFeePerGas         : ${wire.maxFeePerGas}`);
  console.log(`   maxPriorityFeePerGas : ${wire.maxPriorityFeePerGas}`);
  console.log(`   paymaster            : ${wire.paymaster ?? "(none)"}`);

  // ── 4. Submit ────────────────────────────────────────────────────────────
  const opHash = await bundlerRPC("eth_sendUserOperation", [wire, ENTRY_POINT]);

  console.log(`\n✅ Bundler accepted [${label}]! opHash: ${opHash}`);
  console.log(`⏳ Polling for receipt...`);

  // ── 5. Poll ──────────────────────────────────────────────────────────────
  for (let i = 0; i < 30; i++) {
    await new Promise((r) => setTimeout(r, 3000));
    process.stdout.write(`   Attempt ${i + 1}/30...`);

    try {
      const receipt = await bundlerRPC("eth_getUserOperationReceipt", [opHash]);
      if (receipt) {
        console.log(" ✅ Got it!\n");
        return receipt;
      }
      console.log(" ⏳ Pending...");
    } catch {
      console.log(" ⏳ Not yet...");
    }
  }

  throw new Error(`Timed out waiting for receipt [${label}]`);
}

// ─── Main ─────────────────────────────────────────────────────────────────────

async function main() {
  console.log("\n╔══════════════════════════════════════════════════╗");
  console.log("║   EIP-4337 v0.7 Gasless Test — USDT as Gas     ║");
  console.log("╚══════════════════════════════════════════════════╝\n");

  const provider    = new ethers.providers.JsonRpcProvider(NODE_RPC);
  const owner       = new ethers.Wallet(OWNER_PK, provider);
  const { chainId } = await provider.getNetwork();

  console.log(`🌐 Chain ID     : ${chainId}`);
  console.log(`👤 Owner EOA    : ${owner.address}`);
  console.log(`💰 Owner Balance: ${ethers.utils.formatEther(await provider.getBalance(owner.address))} ETH\n`);

  const factory         = new ethers.Contract(FACTORY,     FACTORY_ABI,     owner);
  const entryPoint      = new ethers.Contract(ENTRY_POINT, ENTRY_POINT_ABI, provider); // read-only
  const entryPointSigner = new ethers.Contract(ENTRY_POINT, ENTRY_POINT_ABI, owner);   // for depositTo
  const usdt            = new ethers.Contract(USDT,        ERC20_ABI,       owner);
  const usdtView        = new ethers.Contract(USDT,        ERC20_ABI,       provider);

  const decimals = await usdt.decimals();

  // ── STEP 1: Derive smart account address ──────────────────────────────────
  console.log("━".repeat(49));
  console.log("STEP 1 — Derive Smart Account Address");
  console.log("━".repeat(49));

  const smartAccount = await factory.getAddress(owner.address, SALT);
  let isDeployed     = (await provider.getCode(smartAccount)) !== "0x";

  console.log(`📦 SmartAccount : ${smartAccount}`);
  console.log(`🔍 Deployed?    : ${isDeployed ? "✅ Yes" : "❌ No — will deploy in Phase 1 UserOp"}\n`);

  // ── STEP 2: Fund smart account with USDT ──────────────────────────────────
  console.log("━".repeat(49));
  console.log("STEP 2 — Fund SmartAccount with USDT");
  console.log("━".repeat(49));

  const fundAmount    = ethers.utils.parseUnits("100", decimals);
  const balanceBefore = await usdt.balanceOf(smartAccount);
  console.log(`💳 Before : ${ethers.utils.formatUnits(balanceBefore, decimals)} USDT`);

  if (balanceBefore.lt(fundAmount)) {
    const tx = await usdt.transfer(smartAccount, fundAmount);
    await tx.wait();
    console.log(`✅ Funded! tx: ${tx.hash}`);
  } else {
    console.log(`✅ Already funded — skipping`);
  }

  const balanceAfterFund = await usdt.balanceOf(smartAccount);
  console.log(`💳 After  : ${ethers.utils.formatUnits(balanceAfterFund, decimals)} USDT\n`);

  // ── STEP 3: Ensure EntryPoint ETH deposit ─────────────────────────────────
  console.log("━".repeat(49));
  console.log("STEP 3 — Ensure EntryPoint ETH deposit for SmartAccount");
  console.log("━".repeat(49));

  const epDeposit  = await entryPoint.balanceOf(smartAccount);
  const minDeposit = ethers.utils.parseEther("0.05");
  console.log(`💰 Current EP deposit : ${ethers.utils.formatEther(epDeposit)} ETH`);

  if (epDeposit.lt(minDeposit)) {
    const tx = await entryPointSigner.depositTo(smartAccount, { value: minDeposit });
    await tx.wait();
    const newDeposit = await entryPoint.balanceOf(smartAccount);
    console.log(`✅ Deposited! New EP deposit: ${ethers.utils.formatEther(newDeposit)} ETH`);
  } else {
    console.log(`✅ Sufficient deposit — skipping`);
  }
  console.log();

  // ── STEP 4: Check if Phase 1 is needed ───────────────────────────────────
  console.log("━".repeat(49));
  console.log("STEP 4 — Check Phase 1 status (deploy + approve)");
  console.log("━".repeat(49));

  const currentAllowance = await usdtView.allowance(smartAccount, PAYMASTER);
  const approveAmount    = ethers.utils.parseUnits("10", decimals);

  console.log(`🔍 Deployed?           : ${isDeployed ? "✅ Yes" : "❌ No"}`);
  console.log(`🔍 Paymaster allowance : ${ethers.utils.formatUnits(currentAllowance, decimals)} USDT`);

  const phase1Needed = !isDeployed || currentAllowance.lt(approveAmount);
  console.log(`📋 Phase 1 needed?     : ${phase1Needed ? "✅ Yes" : "⏭️  No — already done"}\n`);

  // ── PHASE 1: Deploy + Approve (gas from EP deposit) ──────────────────────
  if (phase1Needed) {
    console.log("━".repeat(49));
    console.log("PHASE 1 — Deploy SmartAccount + Approve Paymaster");
    console.log("  Gas: paid from EntryPoint ETH deposit");
    console.log("━".repeat(49));

    let deployFactory:     string | undefined;
    let deployFactoryData: string | undefined;

    if (!isDeployed) {
      const iface       = new ethers.utils.Interface(FACTORY_ABI);
      deployFactory     = FACTORY;
      deployFactoryData = iface.encodeFunctionData("createAccount", [owner.address, SALT]);
      console.log(`🏗️  Will deploy SmartAccount via factory`);
    }

    const erc20Iface   = new ethers.utils.Interface(ERC20_ABI);
    const accountIface = new ethers.utils.Interface(SIMPLE_ACCOUNT_ABI);

    const approveCall = erc20Iface.encodeFunctionData("approve", [PAYMASTER, approveAmount]);
    const callData1   = accountIface.encodeFunctionData("execute", [USDT, 0, approveCall]);

    console.log(`📋 CallData: approve(paymaster, ${ethers.utils.formatUnits(approveAmount, decimals)} USDT)\n`);

    const feeData1 = await provider.getFeeData();
    const nonce1   = await entryPoint.getNonce(smartAccount, 0);

    const phase1Op: UserOperationV07 = {
      sender: smartAccount,
      nonce:  nonce1,

      factory:     deployFactory,
      factoryData: deployFactoryData,

      callData: callData1,

      verificationGasLimit: ethers.BigNumber.from(800_000),
      callGasLimit:         ethers.BigNumber.from(300_000),
      preVerificationGas:   ethers.BigNumber.from(200_000),

      maxFeePerGas:         feeData1.maxFeePerGas         ?? ethers.BigNumber.from("3500000000"),
      maxPriorityFeePerGas: feeData1.maxPriorityFeePerGas ?? ethers.BigNumber.from("1500000000"),

      // No paymaster — gas comes from EP ETH deposit
      signature: "0x",
    };

    // ── FIX: sign AFTER diagnostics, not with dummy sig ──────────────────
    const receipt1 = await sendAndWait("Phase 1", phase1Op, entryPoint, owner.address);

    if (!receipt1.success) {
      throw new Error(`Phase 1 UserOp failed!\nReceipt: ${JSON.stringify(receipt1, null, 2)}`);
    }

    console.log(`✅ Phase 1 success!`);
    console.log(`   Tx Hash : ${receipt1.receipt?.transactionHash}`);
    console.log(`   Block   : ${receipt1.receipt?.blockNumber}`);
    console.log(`   Gas Used: ${receipt1.actualGasUsed}\n`);

    isDeployed = true;

    const newAllowance = await usdtView.allowance(smartAccount, PAYMASTER);
    console.log(`✅ Paymaster allowance confirmed: ${ethers.utils.formatUnits(newAllowance, decimals)} USDT\n`);
  }

  // ── PHASE 2: Gasless USDT Transfer (gas paid in USDT via paymaster) ───────
  console.log("━".repeat(49));
  console.log("PHASE 2 — Gasless USDT Transfer (paymaster pays)");
  console.log("  Gas: paid in USDT via paymaster");
  console.log("━".repeat(49));

  const transferAmount  = ethers.utils.parseUnits("1", decimals);
  const erc20Iface2     = new ethers.utils.Interface(ERC20_ABI);
  const accountIface2   = new ethers.utils.Interface(SIMPLE_ACCOUNT_ABI);

  const transferCall = erc20Iface2.encodeFunctionData("transfer", [RECIPIENT, transferAmount]);
  const callData2    = accountIface2.encodeFunctionData("execute", [USDT, 0, transferCall]);

  console.log(`📋 CallData: transfer(${RECIPIENT}, ${ethers.utils.formatUnits(transferAmount, decimals)} USDT)\n`);

  const feeData2 = await provider.getFeeData();
  const nonce2   = await entryPoint.getNonce(smartAccount, 0);

  const phase2Op: UserOperationV07 = {
    sender: smartAccount,
    nonce:  nonce2,

    callData: callData2,

    verificationGasLimit: ethers.BigNumber.from(300_000),
    callGasLimit:         ethers.BigNumber.from(300_000),
    preVerificationGas:   ethers.BigNumber.from(200_000),

    maxFeePerGas:         feeData2.maxFeePerGas         ?? ethers.BigNumber.from("3500000000"),
    maxPriorityFeePerGas: feeData2.maxPriorityFeePerGas ?? ethers.BigNumber.from("1500000000"),

    paymaster:                     PAYMASTER,
    paymasterVerificationGasLimit: ethers.BigNumber.from(200_000),
    paymasterPostOpGasLimit:       ethers.BigNumber.from(100_000),
    paymasterData:                 "0x",

    signature: "0x",
  };

  const balanceBeforePhase2 = await usdt.balanceOf(smartAccount);
  const receipt2 = await sendAndWait("Phase 2", phase2Op, entryPoint, owner.address);

  // ── VERIFICATION ──────────────────────────────────────────────────────────
  console.log("━".repeat(49));
  console.log("VERIFICATION");
  console.log("━".repeat(49));

  const balanceAfterPhase2 = await usdt.balanceOf(smartAccount);
  const recipientBalance   = await usdt.balanceOf(RECIPIENT);
  const paymasterBalance   = await usdt.balanceOf(PAYMASTER);
  const totalDeducted      = balanceBeforePhase2.sub(balanceAfterPhase2);
  const usdtGasFee         = totalDeducted.sub(transferAmount);

  console.log(`\n📊 SmartAccount USDT Phase 2:`);
  console.log(`   Before : ${ethers.utils.formatUnits(balanceBeforePhase2, decimals)} USDT`);
  console.log(`   After  : ${ethers.utils.formatUnits(balanceAfterPhase2, decimals)} USDT`);

  console.log(`\n📊 Breakdown:`);
  console.log(`   Sent to recipient   : ${ethers.utils.formatUnits(transferAmount, decimals)} USDT`);
  console.log(`   Gas fee (USDT)      : ${ethers.utils.formatUnits(usdtGasFee, decimals)} USDT`);
  console.log(`   Recipient balance   : ${ethers.utils.formatUnits(recipientBalance, decimals)} USDT`);
  console.log(`   Paymaster USDT bal  : ${ethers.utils.formatUnits(paymasterBalance, decimals)} USDT`);

  console.log(`\n📄 Phase 2 Receipt:`);
  console.log(`   Tx Hash  : ${receipt2.receipt?.transactionHash}`);
  console.log(`   Block    : ${receipt2.receipt?.blockNumber}`);
  console.log(`   Success  : ${receipt2.success ? "✅ Yes" : "❌ No"}`);
  console.log(`   Gas Used : ${receipt2.actualGasUsed}`);
  console.log(`   Gas Cost : ${receipt2.actualGasCost}`);

  console.log("\n╔══════════════════════════════════════════════════╗");
  if (receipt2.success && usdtGasFee.gt(0)) {
    console.log("║  🎉 GASLESS TX CONFIRMED — USDT USED AS GAS!    ║");
  } else if (receipt2.success) {
    console.log("║  ✅ TX SUCCESS — Verify paymaster USDT deduction ║");
  } else {
    console.log("║  ❌ TX FAILED — Check revert reason in logs      ║");
  }
  console.log("╚══════════════════════════════════════════════════╝\n");
}

main().catch((err) => {
  console.error("\n❌ Fatal Error:", err.message ?? err);
  process.exit(1);
});
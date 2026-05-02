import { ethers } from "ethers";

const provider     = new ethers.providers.JsonRpcProvider("https://node2.nowa.finance");
const FACTORY      = "0xD7fD92D832e59BC998B9c9A0bD71A7c77325eB1f";
const ENTRY_POINT  = "0x28329579235c7b8B6eC7d2A32a65075C3A1cCE5C";
const SENDER_CREATOR = "0x449ED7C3e6Fee6a97311d4b55475DF59C44AdD33";
const OWNER        = "0xBa2dF2424b6AC806C16Ebba254fc93b468102274";

async function main() {
  const iface = new ethers.utils.Interface([
    "function createAccount(address owner, uint256 salt) returns (address)",
    "function getAddress(address owner, uint256 salt) view returns (address)",
  ]);

  const data = iface.encodeFunctionData("createAccount", [OWNER, 0]);

  for (const [label, from] of [
    ["SenderCreator", SENDER_CREATOR],
    ["EntryPoint",    ENTRY_POINT],
    ["zero address",  ethers.constants.AddressZero],
  ]) {
    try {
      const result = await provider.call({ from, to: FACTORY, data });
      // Decode returned address
      const deployed = ethers.utils.defaultAbiCoder.decode(["address"], result)[0];
      console.log(`✅ from ${label}: returned ${deployed}`);
    } catch (e: any) {
      const errData = e?.error?.data ?? e?.data ?? "no data";
      console.log(`❌ from ${label}: REVERT — data: ${errData}`);
      console.log(`   message: ${e.message?.slice(0, 150)}`);
    }
  }

  // Check if account somehow already has code
  const smartAccount = "0x4E935361bc99573668B0f9dd59D8A5B9e545aF8A";
  const code = await provider.getCode(smartAccount);
  console.log(`\nCode at smartAccount: ${code === "0x" ? "empty (not deployed)" : `DEPLOYED (${code.length/2-1} bytes)`}`);

  const factoryCode = await provider.getCode(FACTORY);
  console.log(`Code at factory:      ${factoryCode === "0x" ? "NO CODE!" : `${factoryCode.length/2-1} bytes`}`);
}

main().catch(e => console.error(e.message));